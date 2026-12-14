import { randomUUID } from 'node:crypto';
import { normalizeConfig, openCase, capabilities, requireThat, clean } from './model.js';
import { applyCommand, ownerOf } from './workflow.js';
import { checkDraft, evaluate, acceptanceCriteria } from './checks.js';
import { readSources } from './sources.js';
import { renderReport } from './pdf.js';
import {
  canReviewReport,
  needsReportRequest,
  requestReport,
  draftingContext,
  receiveDraft,
} from './report.js';

const caseKey = (issue) => 'case:' + issue.projectId + ':' + issue.id;
const configKey = (projectId) => 'config:' + projectId;
const permitted = (c, roles, who) =>
  roles.office || roles.review || roles.approve || (roles.field && c.fieldOwner === who);
function revision(record, expected) {
  requireThat(
    (record?.revision || 0) === expected,
    'Another update arrived. Refresh before saving.',
  );
}

export function makeService(api, store, now = () => new Date()) {
  async function workspace(ctx) {
    requireThat(
      ctx.accountId && /^\d+$/.test(ctx.projectId || ''),
      'Open appraise.ai from a Jira project or issue.',
    );
    const permission = await api.permissions(ctx.projectId);
    requireThat(permission.browse, 'Jira project access is required.');
    const record = await store.read(configKey(ctx.projectId));
    const config = record?.data || null;
    return {
      config,
      configRevision: record?.revision || 0,
      roles: capabilities(config, ctx.accountId, permission),
      actor: ctx.accountId,
      projectId: ctx.projectId,
      projectKey: ctx.projectKey || '',
      issueId: ctx.issueId || '',
      permission,
    };
  }
  async function locate(ctx, p) {
    if (ctx.issueId && p.issueId)
      requireThat(String(p.issueId) === String(ctx.issueId), 'Open the selected Jira issue.');
    const id = String(ctx.issueId || p.issueId || '');
    requireThat(/^\d+$/.test(id), 'Choose a Jira issue.');
    const issue = await api.issue(id);
    requireThat(issue.projectId === ctx.projectId, 'Issue belongs to another Jira project.');
    return issue;
  }
  async function access(ctx, p, write = false) {
    const [ws, issue] = await Promise.all([workspace(ctx), locate(ctx, p)]);
    requireThat(ws.config, 'Activate this project first.');
    const record = await store.read(caseKey(issue));
    if (record)
      requireThat(permitted(record.data, ws.roles, ws.actor), 'You are not assigned to this case.');
    if (write)
      requireThat(
        (await api.permissions(ctx.projectId, issue.id)).edit,
        'Jira edit permission is required for this issue.',
      );
    return { ws, issue, record };
  }
  function pack(ws, c) {
    return readSources(c.brief, api, store, async (prior, issue) => {
      if (issue.projectId === ws.projectId) return permitted(prior, ws.roles, ws.actor);
      const other = await workspace({ accountId: ws.actor, projectId: issue.projectId });
      return permitted(prior, other.roles, ws.actor);
    });
  }
  async function migrateReport(ws, issue, record) {
    if (
      needsReportRequest(record.data) &&
      !record.data.pending &&
      canReviewReport(record.data, ws.roles, ws.actor) &&
      (await api.permissions(ws.projectId, issue.id)).edit
    ) {
      const c = structuredClone(record.data);
      const time = now().toISOString();
      requestReport(c, time);
      c.audit.push({
        event: 'Requested a Rovo draft for the accepted case document',
        actor: ws.actor,
        time,
      });
      c.pending = pending(c, ws.config);
      try {
        await store.write(caseKey(issue), record.revision, c);
      } catch (error) {
        if (!error.message.includes('Another update')) throw error;
      }
      const fresh = await store.read(caseKey(issue));
      if (
        fresh.revision === record.revision + 1 &&
        fresh.data.pending &&
        !fresh.data.pending.token
      ) {
        try {
          await syncRecord(issue, fresh);
        } catch (error) {
          if (!error.message.includes('Another update')) throw error;
        }
      }
      record = await store.read(caseKey(issue));
      issue = await api.issue(issue.id);
    }
    return { issue, record };
  }
  async function detail(ctx, p) {
    let { ws, issue, record } = await access(ctx, p);
    if (!record) {
      requireThat(ws.roles.office, 'This issue has no appraisal case.');
      return { issue, record: null };
    }
    ({ issue, record } = await migrateReport(ws, issue, record));
    if (!record.data.pending && record.data.reportRequest?.state === 'waiting') {
      record = await adoptDraft(issue, record);
    }
    const c = record.data;
    const sources = await pack(ws, c);
    const review = evaluate(c, sources, issue.attachments);
    const draftCheck = c.fieldCheck ? checkDraft(c, sources, issue.attachments) : null;
    if (draftCheck) draftCheck.current = draftCheck.stamp === c.fieldCheck.stamp;
    const criteria = acceptanceCriteria(c, review);
    return {
      issue,
      record,
      sources,
      review,
      draftCheck,
      criteria,
      ready: criteria.every((check) => check.ok),
      drift:
        !c.pending &&
        (issue.statusId !== ws.config.mapping[c.status] || issue.assignee !== ownerOf(c)),
    };
  }
  async function configure(ctx, p) {
    const ws = await workspace(ctx);
    requireThat(ws.roles.admin, 'Project administrator permission is required.');
    revision({ revision: ws.configRevision }, p.revision);
    const types = await api.types(ctx.projectId);
    const config = normalizeConfig(p.config, {
      workTypes: types.filter((t) => !t.subtask).map((t) => t.id),
      subTypes: types.filter((t) => t.subtask).map((t) => t.id),
      statusIds: types.find((t) => t.id === p.config.workType)?.statuses.map((s) => s.id) || [],
    });
    const sources = await readSources(config, api, store);
    requireThat(
      !sources.pages.some((x) => x.unavailable) && !sources.history?.unavailable,
      'Verify access to every configured source before activation.',
    );
    await store.write(configKey(ctx.projectId), p.revision, config);
    return true;
  }
  async function catalog(ctx) {
    const ws = await workspace(ctx);
    requireThat(ws.roles.admin, 'Project administrator permission is required.');
    return api.types(ctx.projectId);
  }
  async function people(ctx, p) {
    const ws = await workspace(ctx);
    requireThat(ws.roles.admin || ws.roles.office, 'Office access is required.');
    return api.people(ctx.projectId, clean(p.query, 80));
  }
  async function list(ctx, p) {
    const ws = await workspace(ctx);
    const page = await api.search(ctx.projectId, clean(p.cursor, 1200));
    const rows = await Promise.all(
      page.issues.map(async (issue) => {
        if (issue.projectId !== ctx.projectId) return null;
        const rec = await (store.summary || store.read)(caseKey(issue));
        let c = rec?.data;
        if (!c || !permitted(c, ws.roles, ws.actor)) return null;
        if (needsReportRequest(c) && canReviewReport(c, ws.roles, ws.actor)) {
          // Summary records omit immutable submissions and earlier audit pages.
          const result = await migrateReport(ws, issue, await store.read(caseKey(issue)));
          c = result.record.data;
          issue = result.issue;
        }
        return {
          id: issue.id,
          key: issue.key,
          address: c.intake.address,
          bank: c.intake.bank,
          status: c.status,
          phase: c.phase,
          drafting: c.reportRequest?.state === 'waiting',
          assignee: issue.assignee,
          assigneeName: issue.assigneeName,
          due: c.intake.due,
          escalated: c.escalated,
          open: c.accepted
            ? 0
            : (c.fieldCheck?.open ??
              (c.checks?.flags.filter(
                (f) =>
                  f.mandatory ||
                  !c.decisions[f.id] ||
                  c.decisions[f.id].choice.startsWith('Request '),
              ).length ||
                0)),
          audit: c.audit.at(-1),
          pending: !!c.pending,
        };
      }),
    );
    return { rows: rows.filter(Boolean), cursor: page.cursor || '' };
  }
  async function workload(ctx, p) {
    const ws = await workspace(ctx);
    requireThat(
      ws.roles.office && ws.config?.fieldTeam.includes(p.accountId),
      'Select a field executive from this firm.',
    );
    return api.workload(p.accountId);
  }
  async function activity(ctx, p) {
    const page = await list(ctx, p);
    const histories = await Promise.all(
      page.rows.map(async (row) => {
        const { issue, record } = await access(ctx, { issueId: row.id });
        return record.data.audit.map((a, index) => ({
          ...a,
          id: issue.id + '-' + index,
          event: issue.key + ' · ' + a.event,
        }));
      }),
    );
    return { rows: histories.flat(), cursor: page.cursor };
  }

  // Save the intended business change before product writes. A fresh Jira read makes ordinary retries idempotent.
  function pending(c, config, kind = 'align') {
    return {
      kind,
      statusId: config.mapping[c.status],
      owner: ownerOf(c),
      correctionType: config.correctionType,
      token: null,
      until: 0,
    };
  }
  const inboxKey = (issue, c) => caseKey(issue) + ':rovo:' + c.accepted;
  async function adoptDraft(issue, record) {
    const key = caseKey(issue);
    const inbox = await store.read(inboxKey(issue, record.data));
    if (!inbox) return record;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (record.data.pending || record.data.reportRequest?.state !== 'waiting') return record;
      const next = structuredClone(record.data);
      receiveDraft(next, inbox.data.response, inbox.data.time);
      try {
        await store.write(key, record.revision, next);
        return { revision: record.revision + 1, data: next };
      } catch (error) {
        if (!error.message.includes('Another update')) throw error;
        record = await store.read(key);
      }
    }
    return record;
  }
  async function reportAgentInput(ctx, p) {
    const { ws, record } = await access(ctx, p);
    requireThat(
      record && canReviewReport(record.data, ws.roles, ws.actor),
      'The Rovo connection requires an office reviewer for this case.',
    );
    return draftingContext(record.data);
  }
  // Invoked only by the authenticated Automation module. The durable inbox also covers a
  // callback arriving before Jira has finished updating the assignee and status.
  async function receiveAgentReport(ctx, p) {
    const { ws, issue, record } = await access(ctx, p, true);
    requireThat(
      record && canReviewReport(record.data, ws.roles, ws.actor),
      'The automation connection requires an office reviewer for this case.',
    );
    if (record.data.reportRequest?.state === 'ready') {
      await api.clearDraftLabel(issue.id);
      return;
    }
    const time = now().toISOString();
    receiveDraft(structuredClone(record.data), p.response, time);
    try {
      await store.write(inboxKey(issue, record.data), 0, { response: p.response, time });
    } catch (error) {
      if (!error.message.includes('Another update')) throw error;
    }
    await adoptDraft(issue, await store.read(caseKey(issue)));
    await api.clearDraftLabel(issue.id);
  }
  async function syncRecord(issue, rec) {
    const key = caseKey(issue);
    let data = structuredClone(rec.data);
    let rev = rec.revision;
    if (!data.pending) return true;
    const job = data.pending;
    requireThat(
      !job.token || job.until <= now().getTime(),
      'A Jira update is running. Refresh in a moment.',
    );
    job.token = randomUUID();
    job.until = now().getTime() + 45000;
    const write = async () => {
      await store.write(key, rev, data);
      rev++;
    };
    await write();
    try {
      if (job.kind === 'requestChanges') {
        const t = data.corrections.at(-1);
        let child = await api.findCorrection(issue, t.number);
        if (!child) {
          requireThat(
            !job.attempted,
            'Jira has not confirmed the previous creation. Check the parent subtasks before authorizing another attempt.',
          );
          job.attempted = true;
          await write();
          try {
            child = await api.createCorrection(issue, t, data.fieldOwner, job.correctionType);
          } catch (error) {
            if (error.status >= 400 && error.status < 500 && error.status !== 408)
              job.attempted = false;
            throw error;
          }
        }
        t.key = child.key;
        await write();
      }
      if (job.kind === 'resolveCorrection') {
        const t = data.corrections.find((t) => t.number === job.number);
        requireThat(t?.key, 'The linked correction has no Jira issue key.');
        await api.finishCorrection(issue, t);
      }
      await api.align(issue, job, data);
      delete data.pending;
      await write();
      if (data.reportRequest?.state === 'waiting') await adoptDraft(issue, { revision: rev, data });
      return true;
    } catch (error) {
      if (data.pending) {
        job.token = null;
        job.until = 0;
        job.error = String(error.message).slice(0, 380);
        await write();
      }
      return false;
    }
  }
  async function enroll(ctx, p) {
    const { ws, issue, record } = await access(ctx, p, true);
    requireThat(ws.roles.office, 'An office user opens valuation cases.');
    if (record) return { id: issue.id, existing: true };
    requireThat(issue.typeId === ws.config.workType, 'Choose the configured valuation work type.');
    const data = openCase(p.intake, ws.config, issue, ws.actor, now().toISOString());
    data.pending = pending(data, ws.config);
    await store.write(caseKey(issue), 0, data);
    await syncRecord(issue, { revision: 1, data });
    return { id: issue.id };
  }
  async function change(ctx, p) {
    const { ws, issue, record } = await access(ctx, p, true);
    requireThat(record, 'Open a valuation case first.');
    revision(record, p.revision);
    const c = record.data;
    if (p.command === 'sync' || p.command === 'retryCreation') {
      requireThat(
        ws.roles.office ||
          ws.roles.review ||
          ws.roles.approve ||
          (ws.roles.field && c.fieldOwner === ws.actor),
        'Case access required.',
      );
      if (p.command === 'retryCreation') {
        requireThat(
          ws.roles.review && c.pending?.attempted && p.args?.confirm === true && !c.pending.token,
          'Check the Jira subtasks and confirm the retry.',
        );
        c.pending.attempted = false;
        await store.write(caseKey(issue), record.revision, c);
        record.revision++;
      }
      if (!c.pending) {
        requireThat(ws.roles.office || ws.roles.admin, 'An office user can reconcile Jira.');
        c.pending = pending(c, ws.config);
        await store.write(caseKey(issue), record.revision, c);
        record.revision++;
      }
      return syncRecord(issue, record);
    }
    requireThat(!c.pending, 'Retry the pending Jira update first.');
    requireThat(
      issue.statusId === ws.config.mapping[c.status] && issue.assignee === ownerOf(c),
      'Jira changed outside the case. Reconcile Jira before continuing.',
    );
    const sources = await pack(ws, c);
    const next = applyCommand(c, p.command, p.args || {}, {
      ...ws,
      time: now().toISOString(),
      attachments: issue.attachments,
      sources,
    });
    // A repeated check of identical inputs keeps the existing receipt and case revision.
    if (next === c) return true;
    const doSync =
      next.status !== c.status ||
      ownerOf(next) !== ownerOf(c) ||
      ['requestChanges', 'resolveCorrection', 'retryDraft'].includes(p.command);
    if (doSync) {
      next.pending = pending(next, ws.config, p.command);
      if (p.command === 'resolveCorrection') next.pending.number = p.args.number;
    }
    let artifact;
    if (p.command === 'submitReport' && !next.reports.at(-1).attachmentId) {
      const r = next.reports.at(-1);
      const bytes = await renderReport(ws.config.firm, next, r);
      artifact = {
        key: caseKey(issue) + ':pdf:' + r.version,
        base64: Buffer.from(bytes).toString('base64'),
      };
    }
    await store.write(caseKey(issue), record.revision, next, artifact);
    if (doSync) await syncRecord(issue, { revision: record.revision + 1, data: next });
    return true;
  }
  async function authorizeUpload(ctx, p) {
    const { ws, record } = await access(ctx, p, true);
    requireThat(record && !record.data.pending, 'Open an active case before uploading.');
    const c = record.data;
    const field =
      ws.roles.field &&
      c.fieldOwner === ws.actor &&
      ['Inspection in progress', 'Corrections required'].includes(c.phase);
    const report = canReviewReport(c, ws.roles, ws.actor) && c.status === 'Report review';
    requireThat(field || report, 'File upload is unavailable at this stage.');
    requireThat(field || p.mime === 'application/pdf', 'Choose a PDF for the report.');
    return true;
  }
  async function reportFile(ctx, p) {
    const { ws, issue, record } = await access(ctx, p);
    const r = record?.data.reports.find((r) => r.version === p.version);
    requireThat(r && !r.attachmentId, 'Choose a generated report version.');
    const base64 = r.editable
      ? Buffer.from(await renderReport(ws.config.firm, record.data, r)).toString('base64')
      : await store.file(caseKey(issue) + ':pdf:' + r.version);
    requireThat(base64, 'The report file is unavailable.');
    return { base64, name: issue.key + '-v' + r.version + (r.editable ? '-draft' : '') + '.pdf' };
  }
  async function knowledge(ctx) {
    const ws = await workspace(ctx);
    requireThat(ws.config && Object.values(ws.roles).some(Boolean), 'A firm role is required.');
    return pack(ws, { brief: ws.config });
  }
  async function visibleWorkspace(ctx) {
    const ws = await workspace(ctx);
    requireThat(
      !ws.config || Object.values(ws.roles).some(Boolean),
      'Ask your project administrator to assign an appraisal role.',
    );
    return ws;
  }
  return {
    workspace: visibleWorkspace,
    detail,
    configure,
    catalog,
    people,
    list,
    activity,
    workload,
    enroll,
    change,
    authorizeUpload,
    reportFile,
    knowledge,
    reportAgentInput,
    receiveAgentReport,
  };
}
