import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeConfig, normalizeIntake } from '../src/model.js';
import { recommendDispatch } from '../src/dispatch.js';
import { applyCommand } from '../src/workflow.js';
import { config, intake, startCase, env } from './fixtures.js';

const meta = { workTypes: ['10'], subTypes: ['11'], statusIds: Object.values(config.mapping) };
const profile = (accountId, changes = {}) => ({
  accountId,
  territories: ['Jaipur West'],
  days: [1],
  start: '09:00',
  end: '17:00',
  ...changes,
});
const firm = (profiles, timeZone = 'Asia/Kolkata') =>
  normalizeConfig(
    {
      ...config,
      fieldTeam: [...new Set(profiles.map((p) => p.accountId))],
      dispatch: { timeZone, profiles },
    },
    meta,
  );
const monday = new Date('2026-12-14T04:00:00.000Z');
const visibleWork = (n, more = false) => ({
  titles: Array(n).fill('Visible Jira assignment'),
  more,
});

test('a dispatch roster validates people, named territories, a time zone and working hours', () => {
  const validated = firm([
    profile('field', { territories: [' Jaipur West ', 'jaipur west'], days: [1, 5] }),
  ]);
  assert.deepEqual(validated.dispatch.profiles[0].territories, ['Jaipur West']);
  assert.throws(() => firm([profile('field')], 'Zzz/NoCity'), /time zone/i);
  for (const bad of [
    { start: '5:00' },
    { end: '24:45' },
    { end: '09:00' },
    { days: [] },
    { days: [9] },
    { territories: ['   '] },
  ]) {
    assert.throws(() => firm([profile('field', bad)]));
  }
  assert.throws(
    () =>
      normalizeConfig(
        { ...config, dispatch: { timeZone: 'UTC', profiles: [profile('stranger')] } },
        meta,
      ),
    /field executive/i,
  );
  assert.throws(() => firm([profile('field'), profile('field')]), /one.*profile|duplicate/i);
  assert.equal(
    normalizeIntake({ ...intake, address: 'Jaipur West', branch: 'Jaipur West' }, validated)
      .territory,
    '',
  );
});

test('only exact territory matches on shift reach Teamwork Graph; graph failures and partial counts stay explicit', async () => {
  const cfg = firm([
    profile('unreadable'),
    profile('many'),
    profile('tie-a'),
    profile('tie-b'),
    profile('partial'),
    profile('elsewhere', { territories: ['Jaipur'] }),
    profile('off', { days: [2] }),
  ]);
  const queried = [];
  const graph = async (id) => {
    queried.push(id);
    if (id === 'unreadable') throw Error('Forbidden');
    if (id === 'many') return visibleWork(11);
    if (id === 'partial') return visibleWork(25, true);
    return visibleWork(2);
  };
  const result = await recommendDispatch(cfg, '  jaipur west ', monday, graph);
  assert.equal(result.recommendedId, 'tie-a');
  assert.equal(result.territory, 'Jaipur West');
  assert.deepEqual(new Set(queried), new Set(['unreadable', 'many', 'tie-a', 'tie-b', 'partial']));
  assert.equal(result.candidates.find((p) => p.accountId === 'unreadable').workload, null);
  assert.deepEqual(result.candidates.find((p) => p.accountId === 'partial').workload, {
    count: 25,
    more: true,
  });
  assert.match(result.reason, /visible/i);
});

test('a partial Graph result cannot outrank a complete count by hiding work, and tied partials use team order', async () => {
  const cfg = firm([profile('first'), profile('second')]);
  const complete = await recommendDispatch(cfg, 'Jaipur West', monday, async (id) =>
    id === 'first' ? visibleWork(0, true) : visibleWork(4),
  );
  assert.equal(complete.recommendedId, 'second');
  const partial = await recommendDispatch(cfg, 'Jaipur West', monday, async () =>
    visibleWork(25, true),
  );
  assert.equal(partial.recommendedId, 'first');
  assert.match(partial.reason, /more results/i);
});

test('firm-local shifts use inclusive start, exclusive end and previous weekday for overnight work', async () => {
  const cfg = firm([profile('field', { start: '22:00', end: '06:00' })]);
  const check = async (iso) =>
    (await recommendDispatch(cfg, 'Jaipur West', new Date(iso), async () => visibleWork(0)))
      .recommendedId;
  assert.equal(await check('2026-12-14T16:29:00Z'), ''); // 21:59 Monday
  assert.equal(await check('2026-12-14T16:30:00Z'), 'field');
  assert.equal(await check('2026-12-15T00:29:00Z'), 'field'); // Tuesday 05:59
  assert.equal(await check('2026-12-15T00:30:00Z'), '');
  assert.equal(await check('2026-12-15T17:00:00Z'), '');
  const spring = firm(
    [profile('field', { days: [7], start: '03:00', end: '04:00' })],
    'America/New_York',
  );
  const dst = await recommendDispatch(
    spring,
    'Jaipur West',
    new Date('2026-03-08T07:15:00Z'),
    async () => visibleWork(0),
  );
  assert.equal(dst.recommendedId, 'field');
});

test('legacy rosters, missing territory and inaccessible workloads leave assignment with the office', async () => {
  const configured = firm([profile('field', { days: [1], allDay: true })]);
  const unused = async () => assert.fail('Do not query out-of-scope people');
  assert.equal((await recommendDispatch(config, 'Jaipur West', monday, unused)).recommendedId, '');
  assert.equal((await recommendDispatch(configured, '', monday, unused)).recommendedId, '');
  assert.equal((await recommendDispatch(configured, 'Jaipur', monday, unused)).recommendedId, '');
  const unavailable = await recommendDispatch(configured, 'Jaipur West', monday, async () => {
    throw Error('Unavailable');
  });
  assert.equal(unavailable.recommendedId, '');
  assert.equal(unavailable.candidates[0].workload, null);
  assert.match(unavailable.reason, /unavailable/i);
});

test('a manual choice persists the explicit territory and preserves the current field handoff and decline', () => {
  const c = startCase();
  const assigned = applyCommand(
    c,
    'assign',
    { accountId: 'other', territory: 'South', dispatchMode: 'manual' },
    env('office'),
  );
  assert.equal(assigned.intake.territory, 'South');
  assert.equal(assigned.fieldOwner, 'other');
  assert.equal(assigned.status, 'Assigned');
  assert.match(assigned.audit.at(-1).event, /manual/i);
  const returned = applyCommand(assigned, 'decline', { reason: 'No access' }, env('other'));
  assert.equal(returned.status, 'New request');
  assert.equal(returned.intake.territory, 'South');
  assert.throws(
    () => applyCommand(c, 'assign', { accountId: 'field' }, env('field')),
    /responsible office role/i,
  );
  assert.throws(
    () => applyCommand(c, 'assign', { accountId: 'outsider' }, env('office')),
    /configured/i,
  );
});

test('office recommendations use the saved roster and current workload; a stale suggestion needs a fresh choice', async () => {
  const { fixture } = await import('../scripts/fixture.js');
  const { makeService } = await import('../src/service.js');
  const site = fixture();
  const ctx = (accountId) => ({ accountId, projectId: '20' });
  let loads = { field: 2, other: 1 };
  const service = (who) => {
    const api = site.api(who);
    api.workload = async (id) => visibleWork(loads[id]);
    return makeService(api, site.store, () => monday);
  };
  const office = service('office');
  const saved = firm([profile('field'), profile('other')]);
  await site.store.write('config:20', 0, saved);
  const row = site.createIssue('Field request'),
    scope = { issueId: row.id };
  // A valuation opened before automatic enrollment still supports office dispatch.
  const { openCase } = await import('../src/model.js');
  const existing = openCase({ ...intake, territory: 'Jaipur West' }, saved, row, 'office', monday.toISOString());
  existing.casePreparation = { state: 'waiting', reference: row.key + '/case-v1', time: monday.toISOString() };
  row.assignee = 'office';
  await site.store.write('case:20:' + row.id, 0, existing);
  const waiting = (await office.detail(ctx('office'), scope)).record;
  await assert.rejects(
    office.change(ctx('office'), {
      ...scope,
      revision: waiting.revision,
      command: 'assign',
      args: {
        accountId: 'other',
        territory: 'Jaipur West',
        dispatchMode: 'recommended',
        dispatchConfigRevision: 1,
      },
    }),
    /Rovo|case document/i,
  );
  await office.receiveAgentReport(ctx('office'), {
    ...scope,
    response:
      row.key +
      '/case-v1\n' +
      JSON.stringify({ instructions: 'Check site identity.', questions: [] }),
  });
  const ready = (await office.detail(ctx('office'), scope)).record;
  const request = { ...scope, revision: ready.revision, territory: 'Jaipur West' };
  await assert.rejects(
    service('field').dispatchRecommendation(ctx('field'), request),
    /office|assigned/i,
  );
  await assert.rejects(
    office.dispatchRecommendation(ctx('office'), { ...request, revision: ready.revision - 1 }),
    /refresh|update/i,
  );
  const advice = await office.dispatchRecommendation(ctx('office'), request);
  assert.equal(advice.recommendedId, 'other');
  const assign = (
    accountId,
    dispatchConfigRevision = advice.configRevision,
    dispatchMode = 'recommended',
  ) =>
    office.change(ctx('office'), {
      ...scope,
      revision: ready.revision,
      command: 'assign',
      args: { accountId, territory: 'Jaipur West', dispatchMode, dispatchConfigRevision },
    });
  await assert.rejects(assign('other', 0), /refresh|changed/i);
  loads = { field: 1, other: 6 };
  await assert.rejects(assign('other'), /refresh|recommendation|manually/i);
  assert.equal((await office.detail(ctx('office'), scope)).record.data.status, 'New request');
  await assign('other', advice.configRevision, 'manual');
  assert.equal(site.issues.get(row.id).assignee, 'other');
});
