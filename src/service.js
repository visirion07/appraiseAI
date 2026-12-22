import { recommendDispatch } from './dispatch.js';
import { beforeAcceptance, canReplaceFailedAssignment, dispatchReady } from './office-routing.js';
import { readMailProvenance, readMailSummary } from './mail-intake.js';
import { makeRequestIdentity } from './request-identity.js';
import { randomInt, randomUUID } from 'node:crypto';
import { normalizeConfig, guidancePageIds, openCase, capabilities, requireThat, clean } from './model.js';
import { applyCommand, ownerOf } from './workflow.js';
import { checkDraft, evaluate, acceptanceCriteria } from './checks.js';
import { readGuidancePages, readSources } from './sources.js';
import { renderReport } from './pdf.js';
import { previewDownloads } from './report-download.js';
import { isReportEdit } from './report-limits.js';
import { normalizeFormats, pinFormats, readFormat } from './formats.js';
import { envelope, caseTask, receiveCaseBrief, routeReport, reportOutline } from './drafting.js';
import { skillKnowledge } from './knowledge.js';
import { valuationDraft } from './valuation/draft.js';
import {
  canReviewReport,
  canEditReport,
  isFieldReport,
  needsReportRequest,
  requestReport,
  draftingContext,
  receiveDraft,
} from './report.js';

const caseKey = (issue) => 'case:' + issue.projectId + ':' + issue.id;
const configKey = (projectId) => 'config:' + projectId;
const awaitingCase = (c) => c.casePreparation?.state === 'waiting';
const awaitingDraft = (c) => awaitingCase(c) || c.reportRequest?.state === 'waiting';
const hasMailLabel = (issue) =>
  issue.labels?.some((label) => /^appraise-mail-[a-f0-9]{64}$/.test(label));
const heldMail = (mail) =>
  mail?.state === 'held' ||
  ['irrelevant', 'uncertain', 'review', 'duplicate'].includes(mail?.screeningDecision);
const heldMessage = (mail) =>
  mail?.screeningDecision === 'withdrawn'
    ? 'The office withdrew the ready-for-processing tag before intake finished.'
    : 'This Jira ticket was held after mail screening. A valuation cannot be opened on this ticket.';
function embeddedExhibits(c, r, doc) {
  const ids = new Set(),
    snapshot = c.submissions.find((s) => s.version === r.submission);
  function visit(n) {
    if (n.type === 'attachment_image') ids.add(String(n.attrs.id));
    for (const child of n.content || []) visit(child);
  }
  visit(doc);
  for (const id of ids)
    requireThat(
      snapshot?.evidence.some((e) => String(e.id) === id && /^image\/(png|jpeg)$/i.test(e.mime)),
      'Only photographs in the report’s accepted inspection can be embedded.',
    );
  return ids;
}
const permitted = (c, roles, who) =>
  roles.office ||
  roles.review ||
  roles.approve ||
  (roles.field && (c.fieldOwner === who || beforeAcceptance(c)));
function canUseJiraAssignee(ws, c, issue) {
  return (
    (ws.roles.office || (beforeAcceptance(c) && Object.values(ws.roles).some(Boolean))) &&
    c.status === 'Assigned' &&
    !c.phase &&
    !c.accepted &&
    !c.pending &&
    issue.statusId === ws.config.mapping.Assigned &&
    issue.assignee !== c.fieldOwner &&
    ws.config.fieldTeam.includes(issue.assignee)
  );
}
function revision(record, expected) {
  requireThat(
    (record?.revision || 0) === expected,
    'Another update arrived. Refresh before saving.',
  );
}
const officeRosterCheck = (projectId, expected) => [
  { key: configKey(projectId), expected, checkOnly: true },
];

export function makeService(api, store, now = () => new Date(), pickIndex = randomInt) {
  const requestIdentity = makeRequestIdentity(store);
  async function workspace(ctx) {
    requireThat(
      ctx.accountId && /^\d+$/.test(ctx.projectId || ''),
      'Open appraise.ai from a Jira project or issue.',
    );
    const permission = await api.permissions(ctx.projectId);
    requireThat(permission.browse, 'Jira project access is required.');
    const record = await store.read(configKey(ctx.projectId));
    const config = record?.data ? { ...record.data } : null;
    if (config) delete config.historyKey;
    return {
      config,
      configRevision: record?.revision || 0,
      confluenceConnected: api.confluenceConnected ?? null,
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
  async function access(ctx, p, write = false, summary = false) {
    const [ws, issue] = await Promise.all([workspace(ctx), locate(ctx, p)]);
    requireThat(ws.config, 'Activate this project first.');
    const key = caseKey(issue);
    const record = summary && store.summary ? await store.summary(key) : await store.read(key);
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
  async function requireFormatAccess(c, report) {
    for (const format of [c.caseFormat, report && c.reportFormat].filter(Boolean)) {
      try {
        await api.page(format.pageId);
      } catch {
        throw Error(
          'Access to the Confluence ' + format.kind + ' format for this case is required.',
        );
      }
    }
  }
  async function registeredFormats(config) {
    return Promise.all(
      (config.formats || []).map(async (rule) => {
        try {
          const { title, version, href } = readFormat(await api.page(rule.pageId), rule.kind);
          return { ...rule, title, version, href };
        } catch {
          return { kind: rule.kind, unavailable: true };
        }
      }),
    );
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
      const receipt = await readMailProvenance(store, issue.projectId, issue.id);
      requireThat(
        receipt || !hasMailLabel(issue),
        'No email receipt in this environment. Refresh after import or open the originating app.',
      );
      return { issue, record: null, mail: receipt };
    }
    ({ issue, record } = await migrateReport(ws, issue, record));
    if (!record.data.pending && awaitingDraft(record.data)) {
      const previousRevision = record.revision;
      record = await adoptDraft(issue, record);
      if (record.data.routing && record.revision !== previousRevision) issue = await api.issue(issue.id);
    }
    const c = record.data;
    const sources = await pack(ws, c);
    const review = evaluate(c, sources, issue.attachments);
    const draftCheck = c.fieldCheck ? checkDraft(c, sources, issue.attachments) : null;
    if (draftCheck) draftCheck.current = draftCheck.stamp === c.fieldCheck.stamp;
    const criteria = acceptanceCriteria(c, review);
    for (const r of c.reports) {
      if (!r.document && !r.attachmentId && r.editable) r.document = routeReport(c, r);
      if (
        !r.document &&
        !r.editable &&
        r === c.reports.at(-1) &&
        c.status === 'Report review' &&
        !r.rejection &&
        r.submission === c.accepted &&
        canReviewReport(c, ws.roles, ws.actor)
      ) {
        r.workingCopy = routeReport(c, { ...r, version: r.version + 1 });
      }
    }
    if (c.caseFormat) {
      try {
        await api.page(c.caseFormat.pageId);
      } catch {
        // Published questions are part of the enrolled case. The original source is permission-checked.
        c.caseFormat = {
          kind: 'case',
          configured: true,
          unavailable: true,
          fields: c.caseFormat.fields,
        };
      }
    }
    if (c.reportFormat) {
      const format = c.reportFormat;
      c.reportFormat = { kind: 'report', configured: true };
      if (canReviewReport(c, ws.roles, ws.actor)) {
        try {
          await api.page(format.pageId);
          const { document, ...metadata } = format;
          c.reportFormat = metadata;
        } catch {
          c.reportFormat.unavailable = true;
        }
      }
    }
    return {
      issue,
      record,
      sources,
      mail: ws.roles.office ? await readMailProvenance(store, issue.projectId, issue.id) : null,
      review,
      draftCheck,
      criteria,
      ready: criteria.every((check) => check.ok),
      canUseJiraAssignee: canUseJiraAssignee(ws, c, issue),
      drift:
        !c.pending &&
        (issue.statusId !== ws.config.mapping[c.status] || issue.assignee !== ownerOf(c)),
    };
  }
  async function inspectSources(config) {
    const [pages, formats] = await Promise.all([
      readGuidancePages(config, api),
      registeredFormats(config),
    ]);
    // Configuration needs a title and version for each checked page, never its contents.
    const results = [
      ...pages.map(({ role, source }) => ({
        label: role === 'sop' ? 'Firm SOP' : 'Requester guideline',
        pageId: config[role + 'Page'],
        title: source?.label,
        version: source?.version,
      })),
      ...formats.map(({ kind, title, version }, index) => ({
        label: kind === 'case' ? 'Field case format' : 'Officer report format',
        pageId: config.formats[index].pageId,
        title,
        version,
      })),
    ];
    return {
      connected: results.some((r) => r.title) ? true : api.confluenceConnected ?? null,
      results,
    };
  }
  async function checkKnowledgeSources(ctx, input = {}) {
    const ws = await workspace(ctx);
    requireThat(ws.roles.admin, 'Project administrator permission is required.');
    return inspectSources({ ...guidancePageIds(input), formats: normalizeFormats(input.formats) });
  }
  async function configure(ctx, p) {
    const ws = await workspace(ctx);
    requireThat(ws.roles.admin, 'Project administrator permission is required.');
    revision({ revision: ws.configRevision }, p.revision);
    if (!ws.config || ws.config.locations)
      requireThat(Array.isArray(p.config?.locations), 'Add the firm’s office locations and employees before activation.');
    const types = await api.types(ctx.projectId);
    const config = normalizeConfig(p.config, {
      workTypes: types.filter((t) => !t.subtask).map((t) => t.id),
      subTypes: types.filter((t) => t.subtask).map((t) => t.id),
      statusIds: types.find((t) => t.id === p.config.workType)?.statuses.map((s) => s.id) || [],
    });
    // Already-open cases can still use their earlier shift/workload workflow after migration.
    if (config.locations && ws.config?.dispatch) {
      config.dispatch = {
        ...ws.config.dispatch,
        profiles: ws.config.dispatch.profiles.filter((p) => config.fieldTeam.includes(p.accountId)),
      };
    }
    config.formats = normalizeFormats(p.config.formats);
    const { results } = await inspectSources(config);
    const missing = results.find((r) => !r.title);
    if (missing)
      throw Error(
        'Cannot use ' + missing.label + ' (page ' + missing.pageId +
          '). Go to Knowledge sources and check the Confluence connection, page ID, access and format.',
      );
    await store.write(configKey(ctx.projectId), p.revision, config);
    return true;
  }
  async function catalog(ctx) {
    const ws = await workspace(ctx);
    requireThat(ws.roles.admin, 'Project administrator permission is required.');
    return api.types(ctx.projectId);
  }
  async function people(ctx, p = {}) {
    if (p.roster === 'routing') {
      const { ws, record } = await access(ctx, { issueId: p.issueId }, false, true);
      requireThat(record && beforeAcceptance(record.data), 'Open a case awaiting assignment.');
      return api.savedPeople([...new Set([...ws.config.offices, ...ws.config.fieldTeam])]);
    }
    const ws = await workspace(ctx);
    requireThat(ws.roles.admin || ws.roles.office, 'Office access is required.');
    if (p.roster === undefined) return api.people(ctx.projectId, clean(p.query, 80));
    requireThat(['team', 'offices', 'fieldTeam'].includes(p.roster), 'Choose a saved roster.');
    if (p.roster !== 'fieldTeam')
      requireThat(ws.roles.admin, 'Project administrator permission is required.');
    const roles = p.roster === 'team' ? ['offices', 'fieldTeam', 'reviewers'] : [p.roster];
    const ids = [...new Set(roles.flatMap((role) => ws.config?.[role] || []))];
    return ids.length ? api.savedPeople(ids) : [];
  }
  async function list(ctx, p) {
    const ws = await workspace(ctx);
    const page = await api.search(ctx.projectId, clean(p.cursor, 1200));
    const rows = await Promise.all(
      page.issues.map(async (issue) => {
        if (issue.projectId !== ctx.projectId) return null;
        const rec = await (store.summary || store.read)(caseKey(issue));
        let c = rec?.data;
        if (!c) {
          if (!ws.roles.office) return null;
          const mail = await readMailSummary(store, issue.projectId, issue.id);
          // A Jira label can belong to a different Forge environment. Only the
          // local receipt pointer proves this installation is importing the issue.
          if (!mail) return null;
          return {
            id: issue.id,
            key: issue.key,
            address: mail?.intake?.address || issue.summary,
            bank: mail?.intake?.bank || '',
            status: 'New request',
            phase: heldMail(mail)
              ? mail.screeningDecision === 'withdrawn'
                ? 'Office tag withdrawn'
                : 'Held after mail screening'
              : mail?.state === 'triage'
                ? 'Office triage'
                : 'Importing email',
            assignee: issue.assignee,
            assigneeName: issue.assigneeName,
            open: 0,
            audit: mail?.receivedAt
              ? {
                  actor: 'Mailbox intake',
                  event: 'Valuation email received',
                  time: mail.receivedAt,
                }
              : null,
          };
        }
        if (!permitted(c, ws.roles, ws.actor)) return null;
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
  async function dispatchRecommendation(ctx, p) {
    const { ws, record } = await access(ctx, p, true);
    requireThat(
      ws.roles.office && record?.data.status === 'New request',
      'An office user can request a recommendation on a new valuation.',
    );
    revision(record, p.revision);
    requireThat(!record.data.routing, 'This case uses its office location and field coverage for assignment.');
    return {
      ...(await recommendDispatch(
        ws.config,
        p.territory ?? record.data.intake.territory,
        now(),
        api.workload,
      )),
      configRevision: ws.configRevision,
    };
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
        const events = record?.data.audit || (row.audit ? [row.audit] : []);
        return events.map((a, index) => ({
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
  const inboxKey = (issue, c) =>
    caseKey(issue) + ':rovo:' + (awaitingCase(c) ? 'case-v1' : c.accepted);
  async function adoptDraft(issue, record) {
    const key = caseKey(issue);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (record.data.pending || !awaitingDraft(record.data)) return record;
      const usedInbox = inboxKey(issue, record.data);
      const inbox = await store.read(usedInbox);
      if (!inbox) return record;
      const next = structuredClone(record.data);
      let rosterCheck;
      if (awaitingCase(next)) {
        receiveCaseBrief(next, inbox.data.response, inbox.data.time);
        if (next.routing && next.status === 'New request' && !next.routing.dispatchAttempted && !next.declines) {
          const roster = await store.read(configKey(issue.projectId));
          rosterCheck = officeRosterCheck(issue.projectId, roster.revision);
          const event = dispatchReady(next, roster.data, pickIndex);
          next.audit.push({ event, actor: 'Office routing', time: inbox.data.time });
          next.pending = pending(next, roster.data, 'readyForProcessing');
        }
      } else receiveDraft(next, inbox.data.response, inbox.data.time);
      next.pending ??= { kind: 'clearDraftLabel', token: null, until: 0 };
      try {
        await store.write(key, record.revision, next, undefined, usedInbox, rosterCheck);
      } catch (error) {
        if (!error.message.includes('Another update')) throw error;
        record = await store.read(key);
        continue;
      }
      const saved = { revision: record.revision + 1, data: next };
      if (next.pending) {
        await syncRecord(issue, saved);
        return store.read(key);
      }
      return saved;
    }
    return record;
  }
  function requireDraftStage(ws, issue, c) {
    const preparingCase = awaitingCase(c);
    const stageEligible = preparingCase
      ? ['New request', 'Assigned'].includes(c.status) || c.phase === 'Inspection in progress'
      : isFieldReport(c) || c.status === 'Report review';
    requireThat(
      stageEligible && issue.statusId === ws.config.mapping[c.status],
      'Jira must reach ' +
        c.status +
        ' before Rovo can prepare the ' +
        (preparingCase ? 'case document.' : 'report.'),
    );
  }
  async function reportAgentInput(ctx, p) {
    const { ws, issue, record } = await access(ctx, p);
    requireThat(
      record && canReviewReport(record.data, ws.roles, ws.actor),
      'The Rovo connection requires an office reviewer for this case.',
    );
    requireDraftStage(ws, issue, record.data);
    await requireFormatAccess(record.data, true);
    return draftingContext(record.data);
  }
  async function draftingTask(ctx, p) {
    const { ws, issue, record } = await access(ctx, p);
    requireThat(
      record && (canReviewReport(record.data, ws.roles, ws.actor) ||
        (record.data.routing && awaitingCase(record.data) && ws.roles.office)),
      'A Rovo office reviewer connection is required.',
    );
    const c = record.data;
    requireDraftStage(ws, issue, c);
    await requireFormatAccess(c, !awaitingCase(c));
    const sources = await pack(ws, c);
    const knowledge = {
      ...skillKnowledge(),
      firmGuidance: sources.pages.map((page) => ({
        ...page,
        documentId: page.role === 'sop' ? 'firm-sop' : 'requester-guidance-page',
      })),
      history: sources.history,
    };
    if (awaitingCase(c)) {
      let reportTarget = null;
      if (c.reportFormat) {
        try {
          await api.page(c.reportFormat.pageId);
          reportTarget = {
            title: c.reportFormat.title,
            version: c.reportFormat.version,
            documentId: 'report-format',
          };
        } catch {
          reportTarget = { configured: true, unavailable: true };
        }
      }
      return { ...caseTask(c), knowledge, reportTarget };
    }
    const context = draftingContext(c);
    const working = valuationDraft(
      c,
      c.submissions.find((s) => s.version === c.accepted),
    );
    const { inspection, exhibits, ...identity } = context;
    return {
      ...identity,
      task: 'valuation-report',
      skill: 'prepare-real-appraiser-valuation',
      knowledge,
      inspection: {
        visitDate: inspection.visitDate,
        area: inspection.area,
        unit: inspection.unit,
        basis: inspection.basis,
        documentId: 'accepted-inspection',
      },
      exhibitCount: exhibits.length,
      exhibitsDocument: 'accepted-exhibits',
      workingDocument: 'report-working',
      format: c.reportFormat
        ? {
            title: c.reportFormat.title,
            pageId: c.reportFormat.pageId,
            version: c.reportFormat.version,
          }
        : { title: working.plan.title, status: working.plan.status },
      sectionHeadings: reportOutline(c, working),
      reviewQuestions: working.reviewQuestions.slice(0, 12),
      returnFormat:
        'First the draftReference on its own line, then JSON containing summary and sections keyed by the exact section headings. Read the working and format with read-appraisal-knowledge.',
    };
  }
  async function agentKnowledge(ctx, p) {
    const { ws, record } = await access(ctx, p);
    requireThat(
      record && permitted(record.data, ws.roles, ws.actor),
      'Case access required to read knowledge.',
    );
    const c = record.data;
    if (
      [
        'firm-sop',
        'requester-guidance-page',
        'report-working',
        'report-format',
        'case-format',
        'accepted-inspection',
        'accepted-exhibits',
      ].includes(p.documentId)
    ) {
      const isCase = p.documentId === 'case-format';
      let source;
      if (p.documentId === 'firm-sop' || p.documentId === 'requester-guidance-page') {
        const id = p.documentId === 'firm-sop' ? c.brief.sopPage : c.brief.bankPage;
        requireThat(id, 'No guidance page of this type is configured on this case.');
        const page = await api.page(id);
        source = {
          title: page.title,
          version: page.version.number,
          content: page.body?.atlas_doc_format?.value,
        };
      } else {
        requireThat(
          isCase || canReviewReport(c, ws.roles, ws.actor) ||
            (p.documentId === 'report-format' && c.routing && awaitingCase(c) && ws.roles.office),
          'An office reviewer is required for report sources.',
        );
        await requireFormatAccess(c, !isCase);
        const snap = c.submissions.find((s) => s.version === c.accepted && c.accepted);
        if (['report-working', 'accepted-inspection', 'accepted-exhibits'].includes(p.documentId)) {
          requireThat(snap, 'An accepted inspection is required.');
          source =
            p.documentId === 'report-working'
              ? valuationDraft(c, snap)
              : p.documentId === 'accepted-inspection'
                ? snap.form
                : snap.evidence;
        } else source = isCase ? c.caseFormat : c.reportFormat;
      }
      requireThat(source, 'The selected format or accepted inspection is unavailable.');
      const value = JSON.stringify(source),
        page = Number(p.page || 1),
        pages = Math.ceil(value.length / 6500);
      requireThat(
        Number.isSafeInteger(page) && page >= 1 && page <= pages,
        'Choose an available knowledge page.',
      );
      return { id: p.documentId, page, pages, text: value.slice((page - 1) * 6500, page * 6500) };
    }
    return skillKnowledge(p.documentId, Number(p.page || 1));
  }
  // Invoked only by the authenticated Automation module. The durable inbox also covers a
  // callback arriving before Jira has finished updating the assignee and status.
  async function receiveAgentReport(ctx, p) {
    const { ws, issue, record } = await access(ctx, p, true);
    const reference = envelope(p.response).reference;
    const forCase = !!record?.data.casePreparation && reference === record.data.casePreparation.reference;
    requireThat(
      record && (canReviewReport(record.data, ws.roles, ws.actor) || (forCase && record.data.routing && ws.roles.office)),
      'The automation connection requires an office reviewer for this case.',
    );
    const c = record.data;
    // Assignment clears the intake trigger. A delayed case callback cannot clear the report trigger.
    if (forCase && c.casePreparation.state === 'ready') {
      if (['routeOffice', 'readyForProcessing', 'clearDraftLabel'].includes(c.pending?.kind) && (!c.pending.token || c.pending.until <= now().getTime()))
        await syncRecord(issue, record);
      return;
    }
    if (!forCase && c.reportRequest?.state === 'ready') {
      requireThat(
        reference === c.key + '/v' + c.accepted,
        'Rovo returned a draft for a different case or inspection.',
      );
      return;
    }
    requireDraftStage(ws, issue, c);
    await requireFormatAccess(c, !forCase);
    const time = now().toISOString();
    if (forCase) receiveCaseBrief(structuredClone(c), p.response, time);
    else receiveDraft(structuredClone(c), p.response, time);
    try {
      await store.write(inboxKey(issue, record.data), 0, { response: p.response, time });
    } catch (error) {
      if (!error.message.includes('Another update')) throw error;
    }
    await adoptDraft(issue, await store.read(caseKey(issue)));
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
      if (job.kind === 'clearDraftLabel') await api.clearDraftLabel(issue.id);
      else await api.align(issue, job, data);
      delete data.pending;
      await write();
      if (awaitingDraft(data)) await adoptDraft(issue, { revision: rev, data });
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
  async function rankedLegacyCandidates(config, territory) {
    if (!config.dispatch?.profiles.length) return;
    const { recommendedId, candidates } = await recommendDispatch(config, territory, now(), api.workload);
    const ids = candidates.map((person) => person.accountId);
    return recommendedId ? [recommendedId, ...ids.filter((id) => id !== recommendedId)] : ids;
  }
  async function prepareEnrollment(config, issue, intake, owner, actor, fromMail) {
    requireThat(issue.typeId === config.workType, 'Choose the configured valuation work type.');
    const time = now().toISOString();
    const data = openCase(intake, config, issue, owner, time);
    if (fromMail) {
      data.mailIntake = true;
      data.audit[0] = { actor, time, event: 'Valuation opened from incoming email' };
    }
    const rankedCandidates = data.routing ? undefined : await rankedLegacyCandidates(config, data.intake.territory);
    const event = dispatchReady(data, config, pickIndex, { rankedCandidates });
    data.audit.push({ event, actor, time });
    Object.assign(data, await pinFormats(api, config.formats, data.intake));
    data.casePreparation = {
      state: 'waiting',
      reference: data.key + '/case-v1',
      time,
      questions: [],
    };
    data.pending = pending(data, config, 'readyForProcessing');
    return data;
  }
  async function enroll(ctx, p) {
    const { ws, issue, record } = await access(ctx, p, true);
    requireThat(ws.roles.office, 'An office user opens valuation cases.');
    async function existingEnrollment(saved) {
      if (
        saved && (saved.data.pending?.kind === 'readyForProcessing' || saved.data.status === 'New request') &&
        saved.data.casePreparation?.state === 'waiting' &&
        saved.data.pending &&
        (!saved.data.pending.token || saved.data.pending.until <= now().getTime())
      )
        await syncRecord(issue, saved);
      return { id: issue.id, existing: true };
    }
    if (record) return existingEnrollment(record);
    const mail = await readMailSummary(store, issue.projectId, issue.id);
    requireThat(!heldMail(mail), heldMessage(mail));
    requireThat(
      !(mail || hasMailLabel(issue)) || mail?.state === 'triage',
      'The email and its original attachments are still importing. Refresh before completing intake.',
    );
    const owner =
      mail && ws.config.offices.includes(mail.officeOwner) ? mail.officeOwner : ws.actor;
    const intake = mail ? { ...p.intake, source: 'Email' } : p.intake;
    const data = await prepareEnrollment(ws.config, issue, intake, owner, ws.actor, !!mail);
    const registered = await requestIdentity.enroll({
      projectId: issue.projectId,
      owner: mail?.marker || 'issue:' + issue.id,
      issueId: issue.id,
      issueKey: issue.key,
      intake: data.intake,
      data,
      receiptGuard: mail?.guard,
      rosterRevision: ws.configRevision,
    });
    requireThat(registered.state === 'enrolled', registered.reason);
    if (registered.existing) return existingEnrollment(await store.read(caseKey(issue)));
    await syncRecord(issue, { revision: 1, data });
    return { id: issue.id };
  }
  // Scheduled enrollment uses the installation's app client and the office owner stored with the receipt.
  // This method is never registered as a public resolver.
  async function enrollMail({ projectId, issueId, ownerId, isActive }) {
    async function checkConnection() {
      if (typeof isActive !== 'function' || !(await isActive())) {
        const error = new Error('The mailbox connection or office owner changed.');
        error.inactive = true;
        throw error;
      }
    }
    await checkConnection();
    requireThat(/^\d+$/.test(projectId) && /^\d+$/.test(issueId), 'Select a valid mail issue.');
    const [issue, cfg, mail] = await Promise.all([
      api.issue(issueId),
      store.read(configKey(projectId)),
      readMailSummary(store, projectId, issueId),
    ]);
    const config = cfg?.data;
    requireThat(
      issue.projectId === projectId &&
        mail &&
        mail.issueKey === issue.key &&
        mail.officeOwner === ownerId &&
        issue.labels?.includes(mail.marker),
      'The email receipt does not match this Jira issue.',
    );
    if (!config || (!config.locations && !config.offices.includes(ownerId)) || issue.typeId !== config.workType)
      return { triageReason: 'Confirm the configured office owner and valuation work type.' };
    const existing = await store.read(caseKey(issue));
    if (existing) {
      if (
        existing.data.pending &&
        existing.data.mailIntake &&
        (existing.data.pending.kind === 'readyForProcessing' || existing.data.status === 'New request') &&
        awaitingCase(existing.data)
      ) {
        await checkConnection();
        requireThat(await syncRecord(issue, existing), 'Retry the pending Jira mail enrollment.');
      }
      return { id: issue.id, existing: true };
    }
    requireThat(!heldMail(mail), heldMessage(mail));
    requireThat(mail.state === 'importing', 'A pending email receipt is required.');
    if (issue.assignee !== ownerId || !config.types.includes(mail.intake.type))
      return { triageReason: 'Confirm the office assignment and enabled property type.' };
    let data;
    try {
      data = await prepareEnrollment(config, issue, mail.intake, ownerId, 'Mailbox intake', true);
    } catch (error) {
      if (error.formatNeedsReview || [400, 403, 404].includes(error.status))
        return { triageReason: 'Review the configured document formats. ' + error.message };
      throw error;
    }
    await checkConnection();
    const registered = await requestIdentity.enroll({
      projectId,
      owner: mail.marker,
      issueId,
      issueKey: issue.key,
      intake: data.intake,
      data,
      isActive,
      automatic: true,
      receiptGuard: mail.guard,
      rosterRevision: cfg.revision,
    });
    if (registered.state === 'pending') throw Error(registered.reason);
    if (registered.state !== 'enrolled') return { triageReason: registered.reason };
    await checkConnection();
    const saved = registered.existing ? await store.read(caseKey(issue)) : { revision: 1, data };
    requireThat(
      !saved.data.pending || (await syncRecord(issue, saved)),
      'Retry the pending Jira mail enrollment.',
    );
    return { id: issue.id };
  }
  async function change(ctx, p) {
    const { ws, issue, record } = await access(ctx, p, true);
    requireThat(record, 'Open a valuation case first.');
    revision(record, p.revision);
    const c = record.data;
    if (p.command === 'useJiraAssignee') {
      if (!c.routing) requireThat(ws.roles.office, 'An office user must confirm the Jira assignment.');
      requireThat(
        canUseJiraAssignee(ws, c, issue) && issue.assignee === p.args?.accountId,
        'Refresh the case and confirm the current Jira field assignee before the visit starts.',
      );
      const previous = c.fieldOwner;
      c.fieldOwner = issue.assignee;
      c.appointment = '';
      c.audit.push({
        event: 'Field assignment confirmed from Jira · ' + previous + ' → ' + c.fieldOwner,
        actor: ws.actor,
        time: now().toISOString(),
      });
      // Jira already owns the reassignment. A later change there must not be overwritten.
      await store.write(caseKey(issue), record.revision, c, undefined, undefined,
        c.routing ? officeRosterCheck(ws.projectId, ws.configRevision) : undefined);
      return true;
    }
    if (p.command === 'sync' || p.command === 'retryCreation') {
      requireThat(
        ws.roles.office ||
          ws.roles.review ||
          ws.roles.approve ||
          (ws.roles.field && (c.fieldOwner === ws.actor || beforeAcceptance(c))),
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
        requireThat(ws.roles.office || beforeAcceptance(c), 'An office user can reconcile Jira.');
        c.pending = pending(c, ws.config);
        await store.write(caseKey(issue), record.revision, c);
        record.revision++;
      }
      return syncRecord(issue, record);
    }
    const replacingAssignment =
      ['routeOffice', 'overrideField'].includes(p.command) && canReplaceFailedAssignment(c, ws.config, issue);
    requireThat(!c.pending || replacingAssignment, 'Retry the pending Jira update first.');
    requireThat(
      replacingAssignment || (issue.statusId === ws.config.mapping[c.status] && issue.assignee === ownerOf(c)),
      'Jira changed outside the case. Reconcile Jira before continuing.',
    );
    const sources = await pack(ws, c);
    if (isReportEdit(p.command)) {
      requireThat(
        canEditReport(c, ws.roles, ws.actor),
        'The assigned field executive or office reviewer is required at this stage.',
      );
    }
    if (p.command === 'assign')
      requireThat(
        !awaitingCase(c),
        'Rovo is preparing the field case document. Assign the inspection when it is ready.',
      );
    if (!c.routing && p.command === 'assign' && p.args?.dispatchMode === 'recommended') {
      requireThat(ws.roles.office, 'Office permission required.');
      requireThat(
        ws.configRevision === p.args.dispatchConfigRevision,
        'The roster changed. Refresh before assigning.',
      );
      const result = await recommendDispatch(
        ws.config,
        p.args.territory ?? c.intake.territory,
        now(),
        api.workload,
      );
      requireThat(
        result.recommendedId && result.recommendedId === p.args.accountId,
        'Recommendation changed. Refresh or choose manually.',
      );
    }
    if (p.command === 'retryCasePreparation') {
      requireThat(
        awaitingCase(c) &&
          (canReviewReport(c, ws.roles, ws.actor) || (c.routing && ws.roles.office) || (ws.roles.field && c.fieldOwner === ws.actor)),
        'Only the responsible office or field executive can retry a pending field case document.',
      );
      requireThat(
        now().getTime() - Date.parse(c.casePreparation.time) >= 120000,
        'Allow two minutes for Rovo to prepare the case document.',
      );
      c.casePreparation.time = now().toISOString();
      c.pending = pending(c, ws.config, p.command);
      await store.write(caseKey(issue), record.revision, c);
      return syncRecord(issue, { revision: record.revision + 1, data: c });
    }
    const rankedCandidates = p.command === 'readyForProcessing' && !c.routing && ws.roles.office
      ? await rankedLegacyCandidates(ws.config, p.args?.territory ?? c.intake.territory)
      : undefined;
    const next = applyCommand(c, p.command, p.args || {}, {
      rankedCandidates,
      ...ws,
      pickIndex,
      time: now().toISOString(),
      attachments: issue.attachments,
      sources,
    });
    // A repeated check of identical inputs keeps the existing receipt and case revision.
    if (next === c) return true;
    const doSync =
      replacingAssignment ||
      next.status !== c.status ||
      ownerOf(next) !== ownerOf(c) ||
      (next.reportRequest?.state === 'waiting' && c.reportRequest?.state !== 'waiting') ||
      ['requestChanges', 'resolveCorrection', 'retryDraft'].includes(p.command);
    if (doSync) {
      next.pending = pending(next, ws.config, p.command);
      if (p.command === 'resolveCorrection') next.pending.number = p.args.number;
    }
    let artifact;
    if (isReportEdit(p.command)) {
      const r = next.reports.at(-1);
      if (r.document) embeddedExhibits(next, r, r.document);
    }
    if (p.command === 'submitReport' && !next.reports.at(-1).attachmentId) {
      const r = next.reports.at(-1);
      const bytes = await convertReport(ws, issue, next, r);
      artifact = {
        key: caseKey(issue) + ':pdf:' + r.version,
        base64: Buffer.from(bytes).toString('base64'),
      };
    }
    await store.write(caseKey(issue), record.revision, next, artifact, undefined,
      beforeAcceptance(c) || ['readyForProcessing', 'sendForReview', 'decline'].includes(p.command) ? officeRosterCheck(ws.projectId, ws.configRevision) : undefined);
    if (doSync) await syncRecord(issue, { revision: record.revision + 1, data: next });
    return true;
  }
  async function authorizeReportParts(ctx, p) {
    const { ws, issue, record } = await access(ctx, p, true, true);
    requireThat(
      record && canEditReport(record.data, ws.roles, ws.actor),
      'The assigned field executive or office reviewer is required to save a report.',
    );
    revision(record, p.revision);
    const c = record.data;
    requireThat(
      !c.pending && c.reportRequest?.state !== 'waiting',
      'Open the active report draft before saving.',
    );
    requireThat(
      issue.statusId === ws.config.mapping[c.status] && issue.assignee === ownerOf(c),
      'Jira changed outside the case. Reconcile Jira before continuing.',
    );
    const latest = c.reports.at(-1);
    requireThat(
      c.accepted &&
        latest &&
        !latest.rejection &&
        latest.submission === c.accepted &&
        latest.version === p.version,
      'Refresh and select the current report draft version.',
    );
    return true;
  }
  async function authorizeUpload(ctx, p) {
    const { ws, record } = await access(ctx, p, true);
    requireThat(record && !record.data.pending, 'Open an active case before uploading.');
    const c = record.data;
    const field =
      ws.roles.field &&
      c.fieldOwner === ws.actor &&
      !awaitingCase(c) &&
      ['Inspection in progress', 'Corrections required'].includes(c.phase);
    const report = canEditReport(c, ws.roles, ws.actor);
    requireThat(field || report, 'File upload is unavailable at this stage.');
    requireThat(field || p.mime === 'application/pdf', 'Choose a PDF for the report.');
    return true;
  }
  async function reportFile(ctx, p) {
    const { ws, issue, record } = await access(ctx, p, false, p.part !== undefined);
    const r = record?.data.reports.find((r) => r.version === p.version);
    requireThat(r && !r.attachmentId, 'Choose a generated report version.');
    const name = issue.key + '-v' + r.version + (r.editable ? '-draft' : '') + '.pdf';
    const fileKey = caseKey(issue) + ':pdf:' + r.version;
    let file;
    if (r.editable) {
      const scope = [ws.actor, fileKey, record.revision],
        cache = previewDownloads(store.previewCache);
      if (p.part !== undefined) {
        revision(record, p.revision);
        file = await cache.part(scope, p.digest, p.part);
      } else {
        const bytes = await convertReport(ws, issue, record.data, r);
        file = await cache.start(scope, Buffer.from(bytes).toString('base64'));
      }
    } else if (store.fileInfo) {
      file =
        p.part === undefined
          ? await store.fileInfo(fileKey)
          : await store.filePart(fileKey, p.part);
      if (file && !file.base64) file = await store.filePart(fileKey, 0);
      if (p.part !== undefined)
        requireThat(file?.digest === p.digest, 'The report changed while downloading.');
    } else file = { base64: await store.file(fileKey) };
    requireThat(file?.base64, 'The report file is unavailable.');
    return { ...file, name, revision: record.revision };
  }
  async function convertReport(ws, issue, c, r) {
    const document = r.document || routeReport(c, r);
    const ids = embeddedExhibits(c, r, document);
    const images = {};
    let bytes = 0;
    for (const id of ids) {
      requireThat(
        issue.attachments.some((a) => String(a.id) === id),
        'A photograph in the report is unavailable on the referenced inspection.',
      );
      images[id] = await api.reportImage(id);
      bytes += images[id].length;
      requireThat(
        bytes <= 4200000,
        'The embedded photographs exceed the report size limit. Use exhibit links for additional originals.',
      );
    }
    return renderReport(
      document,
      {
        key: c.key,
        version: r.version,
        firm: ws.config.firm,
        createdAt: r.time,
        updatedAt: r.submittedAt || r.editedAt || r.time,
        siteUrl: await api.siteUrl?.(),
      },
      images,
    );
  }
  async function knowledge(ctx, p = {}) {
    const ws = await workspace(ctx);
    requireThat(ws.config && Object.values(ws.roles).some(Boolean), 'A firm role is required.');
    if (p.documentId) return skillKnowledge(p.documentId, Number(p.page || 1));
    return {
      pages: await readGuidancePages(ws.config, api),
      skills: skillKnowledge(),
      formats: await registeredFormats(ws.config),
    };
  }
  async function visibleWorkspace(ctx) {
    const ws = await workspace(ctx);
    requireThat(
      !ws.config || Object.values(ws.roles).some(Boolean),
      'Ask your project administrator to assign an appraisal role.',
    );
    if (ws.config?.dispatch && !ws.roles.office) {
      const { dispatch, ...config } = ws.config;
      return { ...ws, config };
    }
    return ws;
  }
  return {
    workspace: visibleWorkspace,
    detail,
    checkKnowledgeSources,
    configure,
    catalog,
    people,
    list,
    activity,
    workload,
    dispatchRecommendation,
    enroll,
    enrollMail,
    change,
    authorizeReportParts,
    authorizeUpload,
    reportFile,
    knowledge,
    reportAgentInput,
    draftingTask,
    agentKnowledge,
    receiveAgentReport,
  };
}
