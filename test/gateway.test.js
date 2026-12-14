import test from 'node:test';
import assert from 'node:assert/strict';
import { makeAtlassian } from '../src/atlassian.js';
import { postOriginal } from '../ui/jira-file.js';
import { readAgentContext } from '../src/agent.js';
import { fixture } from '../scripts/fixture.js';
import { makeService } from '../src/service.js';
import { config, intake } from './fixtures.js';

const response = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const row = {
  id: '24',
  key: 'VAL-24',
  fields: {
    project: { id: '20' },
    issuetype: { id: '10' },
    status: { id: '1', name: 'New request' },
    summary: 'Example',
    assignee: { accountId: 'office' },
    labels: ['appraise-ai'],
    duedate: '2026-12-21',
    attachment: [],
    subtasks: [],
  },
};
test('product adapter uses caller-scoped Jira reads, assignment, and an available transition ID', async () => {
  const calls = [];
  const api = makeAtlassian({
    requestJira: async (path, opts = {}) => {
      calls.push([path.value, opts]);
      if (opts.method) return response(null, 204);
      return response(
        path.value.endsWith('/transitions')
          ? { transitions: [{ id: '31', to: { id: '2' } }] }
          : row,
      );
    },
  });
  await api.align({ id: '24' }, { owner: 'field', statusId: '2' }, { intake, status: 'Assigned' });
  assert.deepEqual(JSON.parse(calls[1][1].body).fields, { assignee: { accountId: 'field' } });
  assert.deepEqual(JSON.parse(calls[3][1].body), { transition: { id: '31' } });
  calls.length = 0;
  await api.align(
    { id: '24' },
    { owner: 'office', statusId: '1' },
    { intake, status: 'New request' },
  );
  assert.equal(calls.length, 1);
});
test('registration reads real Confluence page bodies and distinguishes access denial', async () => {
  const api = makeAtlassian({
    requestConfluence: async (path) => {
      assert.equal(path.value, '/wiki/api/v2/pages/901?body-format=atlas_doc_format');
      return response({}, 403);
    },
  });
  await assert.rejects(api.page('901'), (e) => e.status === 403);
});
test('Jira enters report review before its Rovo trigger fires, even after a failed transition', async () => {
  const issue = structuredClone(row);
  issue.fields.status = { id: '3', name: 'Data collection' };
  const fires = [];
  let blocked = true;
  const api = makeAtlassian({
    requestJira: async (path, opts = {}) => {
      if (path.value.endsWith('/transitions')) {
        if (!opts.method) return response({ transitions: [{ id: '45', to: { id: '4' } }] });
        if (blocked) return response({}, 409);
        issue.fields.status = { id: '4', name: 'Report review' };
      } else if (!opts.method) {
        return response(issue);
      } else {
        for (const label of JSON.parse(opts.body).update?.labels || []) {
          if (label.add === 'appraise-rovo-requested') {
            fires.push(issue.fields.status.name);
            issue.fields.labels.push(label.add);
          }
        }
      }
      return response(null, 204);
    },
  });
  const job = { owner: 'office', statusId: '4' };
  const data = { intake, status: 'Report review', reportRequest: { state: 'waiting' } };
  await assert.rejects(api.align(issue, job, data), /Transition Jira issue/);
  assert.deepEqual(fires, []);
  blocked = false;
  await api.align(issue, job, data);
  await api.align(issue, job, data);
  assert.deepEqual(fires, ['Report review']);
});
test('Teamwork Graph uses its curated assignment query and distinguishes missing access from zero results', async () => {
  const run = (body) =>
    makeAtlassian({
      requestTeamworkGraph: async (query, variables, operationName) => {
        assert.equal(operationName, 'appraise_assignedWork');
        assert.match(query, /^query appraise_assignedWork\(/);
        assert.match(query, /on JiraWorkItem\s*\{\s*id key summary\s*\}/);
        assert.match(query, /atlassianUserAssignedJiraWorkItems/);
        assert.deepEqual(variables, { userId: 'ari:cloud:identity::user/account-1' });
        return response(body);
      },
    }).workload('account-1');
  assert.deepEqual(
    await run({
      data: {
        atlassianUserAssignedJiraWorkItems: {
          edges: [
            { node: { id: 'item-1', key: 'VAL-1', summary: 'Survey A' } },
            { node: { id: 'item-2', key: 'VAL-2' } },
            { node: null },
          ],
          pageInfo: { hasNextPage: true },
        },
      },
    }),
    { titles: ['Survey A', 'VAL-2'], more: true },
  );
  assert.deepEqual(
    await run({
      data: { atlassianUserAssignedJiraWorkItems: { edges: [], pageInfo: { hasNextPage: false } } },
    }),
    { titles: [], more: false },
  );
  await assert.rejects(run({ errors: [{ message: 'access denied' }] }), /access denied/);
  await assert.rejects(
    run({
      errors: [
        {
          message: 'Unsupported operation name',
          extensions: { classification: 'DataFetchingException' },
        },
      ],
    }),
    /Unsupported operation name/,
  );
});
test('phone-sized originals reach the native Jira attachment API intact', async () => {
  const bytes = new Uint8Array(1_200_000).fill(72);
  const file = new File([bytes], 'field.jpg', { type: 'image/jpeg' });
  const request = async (path, opts) => {
    assert.equal(path, '/rest/api/3/issue/24/attachments');
    assert.equal(opts.headers['X-Atlassian-Token'], 'no-check');
    const uploaded = opts.body.get('file');
    assert.equal(uploaded.name, file.name);
    assert.deepEqual(new Uint8Array(await uploaded.arrayBuffer()), bytes);
    return response([{ id: '123', filename: file.name, mimeType: file.type, size: file.size }]);
  };
  assert.equal((await postOriginal(request, '24', file)).size, file.size);
});
test('Rovo uses authenticated context for access, reads the selected case, and leaves its revision unchanged', async () => {
  const f = fixture(),
    api = f.api('admin'),
    svc = makeService(api, f.store),
    ctx = { accountId: 'admin', projectId: '20' };
  await svc.configure(ctx, { revision: 0, config });
  const native = f.createIssue('Valuation');
  await svc.enroll(ctx, { intake, issueId: native.id });
  const rev = (await svc.detail(ctx, { issueId: native.id })).record.revision;
  const data = await readAgentContext({ context: { jira: { issueId: native.id } } }, ctx, api, svc);
  assert.equal(data.caseKey, native.key);
  assert.equal((await svc.detail(ctx, { issueId: native.id })).record.revision, rev);
  const unassigned = f.api('field');
  await assert.rejects(
    readAgentContext(
      { issueKey: native.key, accountId: 'admin' },
      { accountId: 'field' },
      unassigned,
      makeService(unassigned, f.store),
    ),
    /not assigned/,
  );
});

test('Rovo resolves a missing caller from the signed-in Jira session and ignores identity supplied in the prompt', async () => {
  const f = fixture();
  const service = makeService(f.api('admin'), f.store);
  const ctx = { projectId: '20', accountId: 'admin' };
  await service.configure(ctx, { revision: 0, config });
  const native = f.createIssue('Fictional valuation');
  await service.enroll(ctx, { intake, issueId: native.id });
  const asActor = (actor) => ({
    ...f.api(actor),
    currentAccountId: makeAtlassian({
      requestJira: async (path) => {
        assert.equal(path.value, '/rest/api/3/myself');
        return response({ accountId: actor });
      },
    }).currentAccountId,
  });
  const request = { issueKey: native.key, context: { accountId: 'admin' } };
  const office = asActor('admin');
  assert.equal(
    (await readAgentContext(request, {}, office, makeService(office, f.store))).caseKey,
    native.key,
  );
  const field = asActor('field');
  await assert.rejects(
    readAgentContext(request, {}, field, makeService(field, f.store)),
    /not assigned/,
  );
});
