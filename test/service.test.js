import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeService } from '../src/service.js';
import { fixture } from '../scripts/fixture.js';
import { config, intake, form, env, legacySubmission } from './fixtures.js';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
async function pdfText(base64) {
  const task = getDocument({
    data: Uint8Array.from(Buffer.from(base64, 'base64')),
    useSystemFonts: false,
  });
  const pdf = await task.promise;
  try {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++)
      pages.push(
        (await (await pdf.getPage(n)).getTextContent()).items.map((item) => item.str).join(' '),
      );
    return pages.join('\n');
  } finally {
    await task.destroy();
  }
}
const ctx = (accountId) => ({ projectId: '20', accountId });
async function setup({ prepare = true, formats = [] } = {}) {
  const site = fixture(),
    api = site.api('office'),
    svc = makeService(api, site.store);
  await site.store.write('config:20', 0, config);
  await makeService(site.api('admin'), site.store).configure(ctx('admin'), {
    revision: 1,
    config: { ...config, formats },
  });
  const row = site.createIssue('Test');
  await svc.enroll(ctx('office'), { issueId: row.id, intake });
  if (prepare)
    await svc.receiveAgentReport(ctx('office'), {
      issueId: row.id,
      response:
        row.key +
        '/case-v1\n' +
        JSON.stringify({
          instructions: 'Verify the property against the firm case document.',
          questions: [],
        }),
    });
  return { site, api, svc, row };
}
test('marking intake ready assigns the case immediately and a brief replay preserves the accepted assignment', async () => {
  const { site, svc, row } = await setup({ prepare: false });
  const scope = { issueId: row.id };
  const initial = await svc.detail(ctx('office'), scope);
  assert.equal(initial.record.data.casePreparation.state, 'waiting');
  assert.ok(row.labels.includes('appraise-rovo-requested'));
  assert.equal(initial.record.data.status, 'Assigned');
  assert.equal(row.assignee, 'field');
  const field = makeService(site.api('field'), site.store);
  await field.change(ctx('field'), {
    ...scope,
    revision: initial.record.revision,
    command: 'start',
  });
  const started = await field.detail(ctx('field'), scope);
  await assert.rejects(
    field.change(ctx('field'), {
      ...scope,
      revision: started.record.revision,
      command: 'checkData',
      args: { form, evidence: [] },
    }),
    /prepared case document/,
  );
  const task = await svc.draftingTask(ctx('office'), scope);
  assert.equal(task.task, 'case-document');
  assert.equal(task.draftReference, row.key + '/case-v1');
  assert.ok(
    (
      await svc.agentKnowledge(ctx('office'), { ...scope, documentId: 'field-skill' })
    ).text.includes('engagement'),
  );
  const response =
    task.draftReference +
    '\n' +
    JSON.stringify({
      instructions: 'Verify the filed plan.',
      questions: [{ section: 'Access', label: 'Is the terrace accessible?' }],
    });
  await Promise.all(
    [1, 2].map(() => svc.receiveAgentReport(ctx('office'), { ...scope, response })),
  );
  const ready = (await svc.detail(ctx('office'), scope)).record;
  assert.equal(ready.data.casePreparation.state, 'ready');
  assert.equal(ready.data.casePreparation.questions[0].required, false);
  assert.equal(
    ready.data.audit.filter((a) => a.event.includes('Rovo prepared the field case document'))
      .length,
    1,
  );
  assert.equal(ready.data.phase, 'Inspection in progress');
  assert.equal(row.assignee, 'field');
  assert.equal(site.issues.get(row.id).labels.includes('appraise-rovo-requested'), false);
});
test('a firm’s published case and report formats govern intake, field checks, Rovo, the officer draft and the filed PDF', async () => {
  const site = fixture();
  const p = (s) => ({ type: 'paragraph', content: [{ type: 'text', text: s }] });
  const h = (s) => ({ ...p(s), type: 'heading', attrs: { level: 2 } });
  const registry = new Map([
    ['601', [h('Access inspection'), p('Required: Gate width')]],
    [
      '602',
      [h('Firm opinion'), p('Applicant {{applicant}}'), p('Gate {{Gate width}}'), p('{{section}}')],
    ],
  ]);
  let publishedVersion = 3,
    reportPrivate = false;
  const service = (actor) => {
    const api = site.api(actor),
      basePage = api.page;
    api.page = async (id) => {
      if (!registry.has(id)) return basePage(id);
      if (reportPrivate && id === '602' && actor === 'field') throw Error('Access denied');
      return {
        id,
        title: 'Firm ' + id,
        version: { number: publishedVersion },
        body: {
          atlas_doc_format: {
            value: JSON.stringify({ type: 'doc', version: 1, content: registry.get(id) }),
          },
        },
      };
    };
    return makeService(api, site.store);
  };
  const office = service('office'),
    field = service('field'),
    admin = service('admin');
  await site.store.write('config:20', 0, config);
  await admin.configure(ctx('admin'), {
    revision: 1,
    config: {
      ...config,
      reviewers: ['valuer'],
      formats: [
        { kind: 'case', pageId: '601' },
        { kind: 'report', pageId: '602', requester: intake.bank },
      ],
    },
  });
  const issue = site.createIssue('Firm workflow'),
    scope = { issueId: issue.id };
  await office.enroll(ctx('office'), { ...scope, intake });
  publishedVersion = 4;
  registry.set('602', [h('Replacement policy for future cases')]);
  const first = await office.draftingTask(ctx('office'), scope);
  assert.equal(first.format.version, 3);
  await office.receiveAgentReport(ctx('office'), {
    ...scope,
    response:
      first.draftReference +
      '\n' +
      JSON.stringify({ instructions: 'Record site access.', questions: [] }),
  });
  const change = async (who, action, args = {}) => {
    const svc = service(who);
    const { record } = await svc.detail(ctx(who), scope);
    return svc.change(ctx(who), { ...scope, revision: record.revision, command: action, args });
  };
  reportPrivate = true;
  await change('field', 'start');
  const evidence = site.sampleEvidence(issue.id, true);
  await change('field', 'checkData', { form, evidence });
  assert.equal((await field.detail(ctx('field'), scope)).draftCheck.passed, false);
  const responseField = first.format.fields.find((f) => f.label === 'Gate width');
  await change('field', 'checkData', {
    form: { ...form, handoff: { formatAnswers: { [responseField.key]: '4 metres' } } },
    evidence,
  });
  await change('field', 'submit');
  await assert.rejects(
    field.agentKnowledge(ctx('field'), { ...scope, documentId: 'report-format' }),
    /reviewer/i,
  );
  const task = await office.draftingTask(ctx('office'), scope);
  assert.deepEqual(task.sectionHeadings, ['Firm opinion']);
  assert.equal(task.format.version, 3);
  const original = await office.agentKnowledge(ctx('office'), {
    ...scope,
    documentId: 'report-format',
  });
  assert.match(original.text, /Firm opinion/);
  await office.receiveAgentReport(ctx('office'), {
    ...scope,
    response:
      task.draftReference +
      '\n' +
      JSON.stringify({ sections: { 'Firm opinion': 'Physical measurement reconciled.' } }),
  });
  const rendered = (await field.detail(ctx('field'), scope)).record.data.reports[0].document;
  const fieldCopy = structuredClone(rendered);
  fieldCopy.content.push(p('Field executive verified the gate on site.'));
  const completion = { version: 1, document: fieldCopy, checks: [true, true, true, true] };
  await assert.rejects(change('office', 'submitReport', completion), /assigned/i);
  await assert.rejects(change('field', 'submitReport', completion), /office for review/i);
  await change('field', 'saveReport', completion);
  assert.equal(issue.assignee, 'field');
  const fieldRecord = (await field.detail(ctx('field'), scope)).record;
  const handoff = {
    ...scope,
    revision: fieldRecord.revision,
    command: 'sendForReview',
    args: completion,
  };
  const attempts = await Promise.allSettled([
    field.change(ctx('field'), handoff),
    field.change(ctx('field'), handoff),
  ]);
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(issue.assignee, 'valuer');
  const received = (await office.detail(ctx('office'), scope)).record.data;
  assert.equal(received.status, 'Report review');
  assert.equal(received.approval, null);
  assert.match(JSON.stringify(received.reports[0].document), /verified the gate on site/);
  assert.deepEqual(received.reports[0].checks, [false, false, false, false]);
  assert.equal(received.reports[0].fieldCompletion.actor, 'field');
  assert.match(JSON.stringify(rendered), /4 metres/);
  assert.match(JSON.stringify(rendered), /Example owner/);
  assert.match(JSON.stringify(rendered), /Physical measurement reconciled/);
  const edited = {
    type: 'doc',
    content: [
      h('Officer-adopted heading'),
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'The reviewed figure is pending a current comparable.',
            marks: [{ type: 'strong' }],
          },
        ],
      },
    ],
  };
  const args = { version: 1, document: edited, checks: [true, true, true, true] };
  await assert.rejects(change('field', 'saveReport', args), /reviewer|role/i);
  await assert.rejects(change('office', 'submitReport', args), /reviewer/i);
  await assert.rejects(
    change('valuer', 'saveReport', {
      ...args,
      document: {
        type: 'doc',
        content: [
          p('Image review'),
          { type: 'attachment_image', attrs: { id: '987654321', alt: 'Wrong case' } },
        ],
      },
    }),
    /accepted inspection/i,
  );
  await change('valuer', 'saveReport', args);
  const saved = (await office.detail(ctx('office'), scope)).record.data.reports[0].document;
  assert.deepEqual(saved.content[1].content[0].marks, [{ type: 'strong' }]);
  await change('valuer', 'submitReport', args);
  const file = await office.reportFile(ctx('office'), { ...scope, version: 1 });
  const content = await pdfText(file.base64);
  assert.match(content, /Officer-adopted heading/);
  assert.match(content, /reviewed figure is pending/);
  assert.doesNotMatch(content, /Firm opinion|Physical measurement reconciled/);
});
async function collect(site, row) {
  const scope = { issueId: row.id };
  async function change(actor, command, args = {}) {
    const service = makeService(site.api(actor), site.store);
    const { record } = await service.detail(ctx(actor), scope);
    await service.change(ctx(actor), { ...scope, revision: record.revision, command, args });
  }
  await change('field', 'start');
  await change('field', 'checkData', { form, evidence: site.sampleEvidence(row.id, true) });
  await change('field', 'submit');
  return { change, scope, key: 'case:20:' + row.id };
}
test('automation saves one draft across competing callbacks and retains the officer’s final PDF', async () => {
  const { site, svc, row } = await setup();
  const { change, scope, key } = await collect(site, row);
  assert.ok(row.labels.includes('appraise-rovo-requested'));
  await svc.receiveAgentReport(ctx('office'), {
    ...scope,
    response:
      row.key +
      '/case-v1\n' +
      JSON.stringify({ instructions: 'Delayed duplicate.', questions: [] }),
  });
  assert.ok(row.labels.includes('appraise-rovo-requested'));
  const request = await svc.draftingTask(ctx('office'), scope);
  assert.equal(request.inspection.documentId, 'accepted-inspection');
  assert.equal(
    request.exhibitCount,
    (await site.store.read(key)).data.submissions[0].evidence.length,
  );
  assert.ok(
    (
      await svc.agentKnowledge(ctx('office'), { ...scope, documentId: request.exhibitsDocument })
    ).text.includes('caption'),
  );
  const payload = {
    ...scope,
    response:
      request.draftReference +
      '\n' +
      JSON.stringify({
        summary: 'A measured 130 sq ft extension.',
        sections: { [request.sectionHeadings[0]]: 'A measured 130 sq ft extension.' },
      }),
  };
  for (const method of ['reportAgentInput', 'receiveAgentReport']) {
    await assert.rejects(svc[method](ctx('field'), payload), /reviewer/);
  }
  row.statusId = config.mapping['Report review'];
  for (const method of ['reportAgentInput', 'receiveAgentReport']) {
    await assert.rejects(svc[method](ctx('office'), payload), /Jira.*Data collection/);
  }
  assert.equal((await site.store.read(key)).data.reports.length, 0);
  row.statusId = config.mapping['Data collection'];
  await assert.rejects(
    svc.receiveAgentReport(ctx('office'), { ...scope, response: 'VAL-22/v1\nWrong case' }),
    /different/,
  );
  await Promise.all([1, 2].map(() => svc.receiveAgentReport(ctx('office'), payload)));
  assert.equal((await site.store.read(key)).data.reports.length, 1);
  assert.ok(!row.labels.includes('appraise-rovo-requested'));
  const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const report = (await site.store.read(key)).data.reports[0];
  const checks = [true, true, true, true];
  await change('field', 'sendForReview', { version: 1, document: report.document, checks });
  const amended = (text) => ({
    ...report.document,
    content: [paragraph(text), ...report.document.content],
  });
  const edits = {
    version: 1,
    document: amended('A surveyed extension accounts for the difference.'),
    checks,
  };
  await change('office', 'saveReport', edits);
  await svc.receiveAgentReport(ctx('office'), {
    ...scope,
    response: request.draftReference + '\nA delayed model response.',
  });
  assert.match((await site.store.read(key)).data.reports[0].conclusions, /^A surveyed extension/);
  const preview = await svc.reportFile(ctx('office'), { ...scope, version: 1 });
  assert.match(preview.name, /-draft\.pdf$/);
  await change('office', 'submitReport', {
    ...edits,
    document: amended('Final officer narrative with all exhibits verified.'),
  });
  const final = await svc.reportFile(ctx('office'), { ...scope, version: 1 });
  assert.equal(final.name, row.key + '-v1.pdf');
  assert.notEqual(preview.base64, final.base64);
  const pdf = await PDFDocument.load(Buffer.from(final.base64, 'base64'));
  assert.ok(pdf.getPageCount() > 1);
  const text = await pdfText(final.base64);
  assert.match(text, /Final officer narrative with all exhibits verified/);
  assert.doesNotMatch(text, /A delayed model response/);
  assert.match(
    (await site.store.read(key)).data.reports[0].conclusions,
    /^Final officer narrative/,
  );
});
test('acceptance migrates once from Ready for report, including a response received during the Jira write', async () => {
  const { site, svc, row, api } = await setup();
  const { scope, key } = await collect(site, row);
  const old = await site.store.read(key);
  old.data.status = 'Data collection';
  old.data.phase = 'Ready for report';
  delete old.data.reportRequest;
  delete old.data.casePreparation;
  row.statusId = config.mapping['Data collection'];
  row.labels = ['appraise-ai'];
  await site.store.write(key, old.revision, old.data);
  const nativeAlign = api.align;
  let calls = 0;
  api.align = async (...args) => {
    await nativeAlign(...args);
    calls++;
    await svc.receiveAgentReport(ctx('office'), {
      ...scope,
      response: row.key + '/v1\nThe accepted property was measured.',
    });
  };
  assert.equal((await svc.list(ctx('office'), {})).rows[0].status, 'Report review');
  const migrated = await svc.detail(ctx('office'), scope);
  assert.equal(migrated.record.data.reportRequest.state, 'ready');
  assert.equal((await svc.detail(ctx('office'), scope)).record.revision, migrated.record.revision);
  assert.equal(calls, 1);
  assert.equal(migrated.record.data.reports.length, 1);
  assert.equal(migrated.record.data.submissions.length, 1);
  assert.equal(row.statusId, config.mapping['Report review']);
});
test('project mismatch and inaccessible issues are rejected before exposing case data', async () => {
  const { site, svc, row } = await setup();
  await assert.rejects(
    svc.detail({ ...ctx('office'), projectId: '21' }, { issueId: row.id }),
    /another Jira project/,
  );
  await assert.rejects(
    makeService(site.api('other'), site.store).detail(ctx('other'), { issueId: row.id }),
    /not assigned/,
  );
  await assert.rejects(
    svc.detail({ ...ctx('office'), issueId: row.id }, { issueId: '900' }),
    /selected Jira issue/,
  );
});
test('client roles cannot grant configuration or intake privileges', async () => {
  const { site, svc, row } = await setup();
  await assert.rejects(
    svc.configure(ctx('office'), { config, roles: { admin: true }, revision: 1 }),
    /administrator/,
  );
  const field = makeService(site.api('field'), site.store);
  await assert.rejects(
    field.enroll(ctx('field'), { issueId: row.id, intake, roles: { office: true } }),
    /assigned|office/,
  );
});
test('stale commands lose the revision race without a second Jira mutation', async () => {
  const { svc, row } = await setup();
  const r = (await svc.detail(ctx('office'), { issueId: row.id })).record;
  const field = ctx('field');
  const cmd = {
    issueId: row.id,
    revision: r.revision,
    command: 'decline',
    args: { reason: 'Outside my territory' },
  };
  const results = await Promise.allSettled([svc.change(field, cmd), svc.change(field, cmd)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(row.assignee, 'office');
  const returned = await svc.detail(ctx('office'), { issueId: row.id });
  assert.equal(returned.record.data.phase, 'Assignment rejected');
  assert.equal(returned.record.data.assignmentRejection.reason, 'Outside my territory');
  await assert.rejects(svc.detail(field, { issueId: row.id }), /not assigned/);
  await svc.change(ctx('office'), {
    issueId: row.id,
    revision: returned.record.revision,
    command: 'readyForProcessing',
  });
  assert.equal(row.assignee, 'other');
  assert.equal(row.statusId, config.mapping.Assigned);
});

test('a saved pass survives refresh, a missing original invalidates it, and competing submits lock just one document', async () => {
  const { site, svc, row } = await setup();
  const field = makeService(site.api('field'), site.store);
  const scope = ctx('field'),
    issue = { issueId: row.id };
  async function act(service, actor, command, args = {}) {
    const { record } = await service.detail(actor, issue);
    await service.change(actor, { ...issue, revision: record.revision, command, args });
  }
  await act(field, scope, 'start');
  const evidence = site.sampleEvidence(row.id, true);
  await act(field, scope, 'checkData', { form, evidence });
  const checked = await field.detail(scope, issue);
  assert.equal(checked.draftCheck.current && checked.draftCheck.passed, true);
  await act(field, scope, 'checkData', { form, evidence });
  assert.equal((await field.detail(scope, issue)).record.revision, checked.record.revision);
  const submit = { ...issue, revision: checked.record.revision, command: 'submit' };
  const original = row.attachments.pop();
  const stale = await field.detail(scope, issue);
  assert.equal(stale.draftCheck.current, false);
  assert.equal(stale.draftCheck.passed, false);
  await assert.rejects(field.change(scope, submit), /Check data/i);
  assert.equal((await field.detail(scope, issue)).record.data.submissions.length, 0);
  row.attachments.push(original);
  const outcomes = await Promise.allSettled([
    field.change(scope, submit),
    field.change(scope, submit),
  ]);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  const final = await svc.detail(ctx('office'), issue);
  assert.equal(final.record.data.accepted, 1);
  assert.equal(final.record.data.submissions.length, 1);
  assert.equal(row.assignee, 'field');
  assert.equal(final.record.data.phase, 'Field report');
  await assert.rejects(act(field, scope, 'submit'), /locked/i);
});
test('failed Jira updates remain pending, survive refresh, then reconcile without reapplying the domain command', async () => {
  const { svc, api, row } = await setup();
  const get = async () => (await svc.detail(ctx('office'), { issueId: row.id })).record;
  const original = api.align;
  api.align = async () => {
    throw Error('No Jira transition');
  };
  await svc.change(ctx('field'), {
    issueId: row.id,
    revision: (await get()).revision,
    command: 'decline',
    args: { reason: 'Off shift' },
  });
  let r = await get();
  assert.match(r.data.pending.error, /No Jira transition/);
  await assert.rejects(
    svc.change(ctx('office'), {
      issueId: row.id,
      revision: r.revision,
      command: 'exception',
      args: {},
    }),
    /pending/,
  );
  api.align = original;
  await svc.change(ctx('office'), { issueId: row.id, revision: r.revision, command: 'sync' });
  r = await get();
  assert.equal(r.data.pending, undefined);
  assert.equal(r.data.audit.filter((a) => a.event.startsWith('Assignment rejected')).length, 1);
});
test('a changed Jira assignee requires reconciliation; other field users cannot read the roster of cases', async () => {
  const { svc, site, row } = await setup();
  row.assignee = 'somebody';
  const detail = await svc.detail(ctx('office'), { issueId: row.id });
  assert.ok(detail.drift);
  await assert.rejects(
    svc.change(ctx('office'), {
      issueId: row.id,
      revision: detail.record.revision,
      command: 'assign',
      args: { accountId: 'field' },
    }),
    /changed outside/,
  );
  assert.deepEqual(
    (await makeService(site.api('other'), site.store).list(ctx('other'), {})).rows,
    [],
  );
});
test('the office can confirm the current Jira field assignee before the visit starts', async () => {
  const { site, svc, row } = await setup();
  const scope = { issueId: row.id };
  async function act(actor, command, args = {}) {
    const service = makeService(site.api(actor), site.store);
    const { record } = await service.detail(ctx(actor), scope);
    return service.change(ctx(actor), { ...scope, revision: record.revision, command, args });
  }
  assert.equal(row.assignee, 'field');
  await act('field', 'appointment', { appointment: '2026-12-18T09:00' });
  row.assignee = 'other';
  const before = await svc.detail(ctx('office'), scope);
  assert.equal(before.canUseJiraAssignee, true);
  assert.equal(before.record.data.fieldOwner, 'field');
  await assert.rejects(act('field', 'useJiraAssignee', { accountId: 'other' }), /office/i);
  await assert.rejects(act('other', 'start'), /not assigned/i);
  await assert.rejects(act('office', 'useJiraAssignee', { accountId: 'field' }), /refresh/i);
  row.assignee = 'outsider';
  assert.equal((await svc.detail(ctx('office'), scope)).canUseJiraAssignee, false);
  await assert.rejects(act('office', 'useJiraAssignee', { accountId: 'outsider' }), /refresh/i);
  row.assignee = 'other';
  const assignedStatus = row.statusId;
  row.statusId = config.mapping['Data collection'];
  assert.equal((await svc.detail(ctx('office'), scope)).canUseJiraAssignee, false);
  await assert.rejects(act('office', 'useJiraAssignee', { accountId: 'other' }), /refresh/i);
  row.statusId = assignedStatus;
  await act('office', 'useJiraAssignee', { accountId: 'other' });
  const after = await svc.detail(ctx('office'), scope);
  assert.equal(after.drift, false);
  assert.equal(after.record.data.fieldOwner, 'other');
  assert.equal(after.record.data.status, 'Assigned');
  assert.equal(after.record.data.officeOwner, 'office');
  assert.equal(after.record.data.appointment, '');
  assert.equal(after.record.data.audit.at(-1).actor, 'office');
  assert.match(after.record.data.audit.at(-1).event, /field.*other/);
  await assert.rejects(act('field', 'start'), /not assigned/i);
  await act('other', 'start');
  assert.equal(row.statusId, config.mapping['Data collection']);
  row.assignee = 'field';
  assert.equal((await svc.detail(ctx('office'), scope)).canUseJiraAssignee, false);
  await assert.rejects(act('office', 'useJiraAssignee', { accountId: 'field' }), /refresh/i);
});
test('an ambiguous Jira subtask creation is recovered once and linked to the right inspection', async () => {
  const { site, api, svc, row } = await setup();
  const field = makeService(site.api('field'), site.store);
  async function command(service, actor, name, args = {}) {
    const scope = ctx(actor),
      p = { issueId: row.id };
    const rev = (await service.detail(scope, p)).record.revision;
    return service.change(scope, { ...p, command: name, args, revision: rev });
  }
  await assert.rejects(
    field.authorizeUpload(ctx('field'), { issueId: row.id, mime: 'image/jpeg' }),
    /stage/,
  );
  await command(field, 'field', 'start');
  await field.authorizeUpload(ctx('field'), { issueId: row.id, mime: 'image/jpeg' });
  const evidence = site.sampleEvidence(row.id, false);
  const stored = await site.store.read('case:20:' + row.id);
  const previous = legacySubmission(
    stored.data,
    { form, evidence },
    env('field', {
      attachments: row.attachments,
      sources: { pages: [] },
    }),
  );
  await site.store.write('case:20:' + row.id, stored.revision, previous);
  row.assignee = previous.officeOwner;
  await command(svc, 'office', 'decide', {
    id: 'photos',
    choice: 'Request correction',
    reason: 'Capture both missing interiors',
  });
  const create = api.createCorrection;
  let requests = 0;
  api.createCorrection = async (...args) => {
    requests++;
    await create(...args);
    throw Error('Response lost after creation');
  };
  await command(svc, 'office', 'requestChanges');
  let rec = (await svc.detail(ctx('office'), { issueId: row.id })).record;
  assert.ok(rec.data.pending.attempted);
  await command(svc, 'office', 'sync');
  rec = (await svc.detail(ctx('office'), { issueId: row.id })).record;
  assert.equal(requests, 1);
  assert.equal(rec.data.pending, undefined);
  assert.equal(rec.data.corrections[0].key, 'VAL-25');
  assert.equal(rec.data.corrections[0].version, 1);
});
