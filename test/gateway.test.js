import test from 'node:test';
import assert from 'node:assert/strict';
import { makeAtlassian, confluenceConnection } from '../src/atlassian.js';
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
test('Confluence status uses the current Forge installation and handles missing metadata', () => {
  const jira = { resourceOwner: 'jira' };
  assert.equal(confluenceConnection({ contexts: [jira] }), false);
  assert.equal(confluenceConnection({ contexts: [jira, { resourceOwner: 'confluence' }] }), true);
  assert.equal(confluenceConnection({ contexts: [
    { toString: () => 'ari:cloud:jira::site/example' },
    { toString: () => 'ari:cloud:confluence::site/example' },
  ] }), true);
  assert.equal(confluenceConnection(), null);
  assert.equal(confluenceConnection({ contexts: [] }), null);
  assert.equal(confluenceConnection({ contexts: [jira, {}] }), null);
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
test('saved people outside assignable search are resolved by exact ID in bounded Jira bulk pages', async () => {
  const ordinary = Array.from({ length: 50 }, (_, i) => ({
    accountId: 'ordinary-' + i,
    displayName: 'Search result ' + i,
    active: true,
  }));
  const saved = Array.from({ length: 54 }, (_, i) => 'saved:' + i);
  saved[1] = 'saved:reserved&name';
  const use = new Set();
  const calls = [];
  const api = makeAtlassian({
    async requestJira(path) {
      const url = new URL(path.value, 'https://fixture.example');
      if (url.pathname === '/rest/api/3/project/20') return response({ key: 'VAL' });
      if (url.pathname === '/rest/api/3/user/assignable/search') {
        assert.equal(url.searchParams.get('project'), 'VAL');
        return response([...ordinary, { accountId: 'inactive', active: false }]);
      }
      assert.equal(url.pathname, '/rest/api/3/user/bulk');
      const requested = url.searchParams.getAll('accountId');
      assert.ok(requested.length > 0 && requested.length <= 25);
      requested.forEach((id) => use.add(id));
      const offset = Number(url.searchParams.get('startAt'));
      calls.push(offset);
      const entries = requested
        .filter((id) => id !== saved[53])
        .map((id) => ({
          accountId: id,
          displayName: id === saved[0] ? 'Saved field executive' : 'Member ' + id,
          active: id !== saved[1],
          accountType: id === saved[52] ? 'app' : 'atlassian',
          emailAddress: 'hidden@example.org',
        }));
      const values = entries.slice(offset, offset + 10);
      return response({
        values,
        total: entries.length,
        isLast: offset + values.length >= entries.length,
      });
    },
  });
  const page = await api.people('20', '');
  assert.equal(page.length, 50);
  assert.ok(!page.some((u) => u.id === saved[0]));
  const resolved = await api.savedPeople([...saved, saved[0]]);
  assert.deepEqual(use, new Set(saved));
  assert.ok(calls.some((offset) => offset > 0));
  assert.equal(resolved.length, 52);
  assert.deepEqual(
    resolved.find((u) => u.id === saved[0]),
    { id: saved[0], name: 'Saved field executive', active: true },
  );
  assert.deepEqual(
    resolved.find((u) => u.id === saved[1]),
    { id: saved[1], name: 'Member ' + saved[1], active: false },
  );
  assert.deepEqual(
    await makeAtlassian({ requestJira: async () => response({}, 403) }).savedPeople(saved),
    [],
  );
});

test('a roster lookup uses only saved IDs from the caller’s project and screen role', async () => {
  const site = fixture(),
    lookups = [];
  function people(actor, projectId, params, browse = true) {
    const actorApi = site.api(actor);
    const service = makeService(
      {
        ...actorApi,
        async permissions(id) {
          return { ...(await actorApi.permissions(id)), browse };
        },
        async savedPeople(ids) {
          lookups.push([...ids]);
          return ids.map((id) => ({ id, name: id }));
        },
      },
      site.store,
    );
    return service.people({ accountId: actor, projectId }, params);
  }
  assert.deepEqual(await people('admin', '20', { roster: 'team' }), []);
  assert.deepEqual(lookups, []);
  await site.store.write('config:20', 0, {
    ...config,
    offices: ['office'],
    fieldTeam: ['executive-outside-first-page', 'field'],
    reviewers: ['office', 'reviewer'],
    approvers: ['legacy-approver'],
  });
  await site.store.write('config:21', 0, { ...config, fieldTeam: ['other-project-person'] });
  const supplied = { ids: ['supplied-person'], projectId: '21', query: 'irrelevant' };
  await people('admin', '20', { roster: 'team', ...supplied });
  assert.deepEqual(
    new Set(lookups.at(-1)),
    new Set(['office', 'executive-outside-first-page', 'field', 'reviewer']),
  );
  assert.equal(lookups.at(-1).length, 4);
  await people('admin', '20', { roster: 'offices', ...supplied });
  assert.deepEqual(lookups.at(-1), ['office']);
  await people('office', '20', { roster: 'fieldTeam', ...supplied });
  assert.deepEqual(lookups.at(-1), ['executive-outside-first-page', 'field']);
  const count = lookups.length;
  for (const roster of ['team', 'offices']) {
    await assert.rejects(people('office', '20', { roster }), /administrator/i);
  }
  for (const actor of ['field', 'reviewer', 'stranger']) {
    await assert.rejects(people(actor, '20', { roster: 'fieldTeam' }), /office/i);
  }
  await assert.rejects(people('admin', '20', { roster: 'all-jira' }), /roster/i);
  await assert.rejects(people('admin', '20', { roster: 'team' }, false), /project access/i);
  assert.equal(lookups.length, count);
});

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
  await f.store.write('config:20', 0, config);
  const native = f.createIssue('Valuation');
  await svc.enroll(ctx, { intake, issueId: native.id });
  const rev = (await svc.detail(ctx, { issueId: native.id })).record.revision;
  const data = await readAgentContext({ context: { jira: { issueId: native.id } } }, ctx, api, svc);
  assert.equal(data.caseKey, native.key);
  assert.equal((await svc.detail(ctx, { issueId: native.id })).record.revision, rev);
  const unassigned = f.api('other');
  await assert.rejects(
    readAgentContext(
      { issueKey: native.key, accountId: 'admin' },
      { accountId: 'other' },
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
  await f.store.write('config:20', 0, config);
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
  const field = asActor('other');
  await assert.rejects(
    readAgentContext(request, {}, field, makeService(field, f.store)),
    /not assigned/,
  );
});

test('each Forge environment requests, retries and clears only its own draft label', async () => {
  for (const [environment, label] of [
    ['PRODUCTION', 'appraise-rovo-production'],
    ['STAGING', 'appraise-rovo-staging'],
    ['DEVELOPMENT', 'appraise-rovo-requested'],
  ]) {
    const issue = structuredClone(row);
    const other = environment === 'PRODUCTION' ? 'appraise-rovo-requested' : 'appraise-rovo-production';
    issue.fields.labels.push(other);
    const changes = [];
    const gateway = makeAtlassian({
      async requestJira(path, opts = {}) {
        if (!opts.method) return response(issue);
        for (const change of JSON.parse(opts.body).update.labels) {
          changes.push(change);
          if (change.add) issue.fields.labels.push(change.add);
          if (change.remove) issue.fields.labels = issue.fields.labels.filter((v) => v !== change.remove);
        }
        return response(null, 204);
      },
    }, environment);
    const job = { owner: 'office', statusId: '1' };
    const field = { intake, casePreparation: { state: 'waiting' } };
    await gateway.align(issue, job, field);
    await gateway.align(issue, job, field);
    await gateway.align(issue, { ...job, kind: 'retryCasePreparation' }, field);
    await gateway.clearDraftLabel(issue.id);
    await gateway.align(issue, job, { intake, reportRequest: { state: 'waiting' } });
    await gateway.align(issue, job, { intake, reportRequest: { state: 'ready' } });
    assert.deepEqual(changes, [
      { add: label }, { remove: label }, { add: label },
      { remove: label }, { add: label }, { remove: label },
    ]);
    assert.deepEqual(issue.fields.labels, ['appraise-ai', other]);
  }
});
