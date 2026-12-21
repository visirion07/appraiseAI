import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from '../scripts/fixture.js';
import { makeService } from '../src/service.js';
import { config, form, intake } from './fixtures.js';

test('the field team sees its case copy while raw formats, agent guidance and report targets honor current source access', async () => {
  const site = fixture();
  const account = (accountId) => ({ projectId: '20', accountId });
  const title = (id) =>
    ({ 70: 'Firm source notes', 71: 'Firm visit format', 72: 'Confidential office template' })[id];
  const paragraph = (value) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });
  const bodies = new Map([
    ['70', ['Fictional procedure. '.repeat(420) + 'Final instruction for the report maker.']],
    ['71', ['Required: Roof access']],
    ['72', ['Applicant {{case.applicant}}', '{{working}}']],
  ]);
  const canRead = new Map();
  function service(actor) {
    const api = site.api(actor);
    api.page = async (id) => {
      if (canRead.get(actor + '/' + id) === false) throw Error('Confluence page unavailable');
      const body = { type: 'doc', version: 1, content: bodies.get(id).map(paragraph) };
      return {
        id,
        title: title(id),
        version: { number: 1 },
        body: { atlas_doc_format: { value: JSON.stringify(body) } },
      };
    };
    return makeService(api, site.store);
  }
  const admin = service('admin'),
    office = service('office'),
    field = service('field');
  await site.store.write('config:20', 0, config);
  await admin.configure(account('admin'), {
    revision: 1,
    config: {
      ...config,
      sopPage: '70',
      formats: [
        { kind: 'case', pageId: '71' },
        { kind: 'report', pageId: '72' },
      ],
    },
  });
  const issue = site.createIssue('Fictional inspection with private office report'),
    scope = { issueId: issue.id };
  await office.enroll(account('office'), { ...scope, intake });
  const task = await office.draftingTask(account('office'), scope);
  assert.deepEqual(task.reportTarget, {
    title: title(72),
    version: 1,
    documentId: 'report-format',
  });
  canRead.set('office/72', false);
  const partial = await office.draftingTask(account('office'), scope);
  assert.deepEqual(partial.reportTarget, { configured: true, unavailable: true });
  const relevant = await office.agentKnowledge(account('office'), {
    ...scope,
    documentId: 'firm-sop',
    page: 2,
  });
  assert.match(relevant.text, /Final instruction for the report maker/);
  await office.receiveAgentReport(account('office'), {
    ...scope,
    response:
      task.draftReference +
      '\n' +
      JSON.stringify({ instructions: 'Verify the site.', questions: [] }),
  });
  const { record } = await office.detail(account('office'), scope);
  await office.change(account('office'), {
    ...scope,
    revision: record.revision,
    command: 'assign',
    args: { accountId: 'field' },
  });
  canRead.set('field/72', false);
  const before = (await field.detail(account('field'), scope)).record.data;
  assert.match(JSON.stringify(before.caseFormat.document), /Roof access/);
  assert.deepEqual(before.reportFormat, { kind: 'report', configured: true });
  assert.doesNotMatch(
    JSON.stringify((await field.knowledge(account('field'))).formats),
    /Confidential office template/,
  );
  const raw = await field.agentKnowledge(account('field'), { ...scope, documentId: 'case-format' });
  assert.match(raw.text, /Roof access/);
  await assert.rejects(
    field.agentKnowledge(account('field'), { ...scope, documentId: 'report-format' }),
    /reviewer/i,
  );
  const changeField = async (command, args = {}) => {
    const { record } = await field.detail(account('field'), scope);
    return field.change(account('field'), { ...scope, revision: record.revision, command, args });
  };
  await changeField('start');
  await changeField('checkData', {
    form: {
      ...form,
      handoff: {
        formatAnswers: {
          [before.caseFormat.fields[0].key]: 'Roof accessible from the internal stair.',
        },
      },
    },
    evidence: site.sampleEvidence(issue.id, true),
  });
  assert.equal((await field.detail(account('field'), scope)).draftCheck.passed, true);
  canRead.set('field/71', false);
  const publishedCopy = await field.detail(account('field'), scope);
  assert.equal(publishedCopy.draftCheck.current, true);
  await changeField('submit');
  assert.equal((await field.detail(account('field'), scope)).record.data.accepted, 1);
  canRead.set('field/70', false);
  const after = (await field.detail(account('field'), scope)).record.data;
  assert.equal(after.caseFormat.document, undefined);
  assert.equal(after.caseFormat.unavailable, true);
  assert.equal(after.caseFormat.fields[0].label, 'Roof access');
  await assert.rejects(
    field.agentKnowledge(account('field'), { ...scope, documentId: 'case-format' }),
    /access/i,
  );
  await assert.rejects(
    field.agentKnowledge(account('field'), { ...scope, documentId: 'firm-sop' }),
    /unavailable/i,
  );
  await assert.rejects(
    service('other').agentKnowledge(account('other'), { ...scope, documentId: 'field-skill' }),
    /assigned/i,
  );
});
