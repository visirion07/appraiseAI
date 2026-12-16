import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from '../scripts/fixture.js';
import { makeRequestIdentity } from '../src/request-identity.js';
import { makeStore } from '../src/store.js';
import { makeService } from '../src/service.js';
import { config, intake } from './fixtures.js';

const request = { ...intake, reference: 'REQ-0103', effectiveDate: '2026-12-14' };
const marker = (n) => 'appraise-mail-' + n.toString(16).padStart(64, '0');
const proposal = (intake, n = 1, extra = {}) => ({
  projectId: '20',
  intake,
  owner: marker(n),
  ...extra,
});
const prior = (store, id, intake, projectId = '20') =>
  store.write('case:' + projectId + ':' + id, 0, {
    issueId: String(id),
    key: 'VAL-' + id,
    projectId,
    intake,
  });

test('a normalized requester and explicit reference finds a manual case beyond the first page and excludes other projects', async () => {
  const { store } = fixture();
  const identity = makeRequestIdentity(store);
  for (let id = 100; id < 126; id++)
    await prior(store, id, { ...request, reference: 'unrelated-' + id, address: 'other ' + id });
  await prior(store, 127, request);
  await prior(store, 127, request, '200');
  const result = await identity.screen(proposal({ bank: ' MERIDIAN ', reference: ' req - 0103 ' }));
  assert.equal(result.state, 'duplicate');
  assert.equal(result.issueKey, 'VAL-127');
  const isolated = await identity.screen(proposal(request, 1, { projectId: '2' }));
  assert.equal(isolated.state, 'new');
});

test('matching property details can identify a dated duplicate and preserve separate repeat engagements', async () => {
  const { store } = fixture();
  const identity = makeRequestIdentity(store);
  const composite = { ...request, reference: '', program: 'Residential lending' };
  await prior(store, 450, composite);
  assert.equal((await identity.screen(proposal(composite))).state, 'duplicate');
  assert.equal(
    (await identity.screen(proposal({ ...composite, effectiveDate: '2027-12-14' }, 2))).state,
    'new',
  );
  assert.equal(
    (await identity.screen(proposal({ ...composite, program: 'Different instruction' }, 3))).state,
    'new',
  );
  const onlySite = await identity.screen(proposal({ address: composite.address }, 4));
  assert.equal(onlySite.state, 'new');
  assert.equal(onlySite.weak, true);
  // An absent discriminator is not proof of a repeat or of a duplicate.
  assert.equal(
    (await identity.screen(proposal({ ...intake, reference: 'N/A' }, 5))).state,
    'review',
  );
  assert.equal(
    (
      await identity.screen(
        proposal({ bank: intake.bank, address: intake.address, applicant: intake.applicant }, 6),
      )
    ).state,
    'review',
  );
});

test('two plausible old cases or a reused reference with conflicting property details requires office review', async () => {
  const { store } = fixture();
  const identity = makeRequestIdentity(store);
  await prior(store, 101, request);
  const disputed = await identity.screen(proposal({ ...request, propertyId: 'Another plot' }));
  assert.equal(disputed.state, 'review');
  await prior(store, 102, request);
  const ambiguous = await identity.screen(proposal(request));
  assert.equal(ambiguous.state, 'review');
  assert.equal(ambiguous.issueId, undefined);
  assert.equal(
    (await identity.screen(proposal({ ...request, reference: 'REQ-2000' }, 2))).state,
    'new',
  );
});

test('a recurring loan program alone does not collapse future undated valuations', async () => {
  const { store } = fixture();
  const undated = { ...intake, program: 'Annual mortgage review' };
  await prior(store, 105, undated);
  assert.equal((await makeRequestIdentity(store).screen(proposal(undated))).state, 'review');
});

test('same delivery day alone holds a repeat, while different explicit effective dates remain separate', async () => {
  const { store } = fixture(),
    identity = makeRequestIdentity(store);
  const sameDay = { ...intake, received: '2026-12-16' };
  await prior(store, 444, sameDay);
  assert.equal((await identity.screen(proposal(sameDay))).state, 'review');
  const { store: dated } = fixture(),
    datedIdentity = makeRequestIdentity(dated);
  await prior(dated, 445, { ...sameDay, effectiveDate: '2026-09-30' });
  assert.equal(
    (await datedIdentity.screen(proposal({ ...sameDay, effectiveDate: '2026-12-31' }))).state,
    'new',
  );
  assert.equal(
    (await datedIdentity.screen(proposal({ ...sameDay, effectiveDate: '2026-09-30' }, 2))).state,
    'duplicate',
  );
  assert.equal((await datedIdentity.screen(proposal(sameDay, 3))).state, 'review');
});

test('after a mid-scan storage failure the next poll starts at the last completed page', async () => {
  const { store } = fixture(),
    calls = [];
  for (let id = 100; id < 135; id++)
    await prior(store, id, {
      ...request,
      reference: id === 131 ? request.reference : 'other' + id,
    });
  let failOnce = true;
  const interrupted = {
    ...store,
    caseIntakes: async (project, after) => {
      calls.push(after);
      if (calls.length === 3 && failOnce) {
        failOnce = false;
        throw Error('temporary interruption');
      }
      return store.caseIntakes(project, after);
    },
  };
  await assert.rejects(makeRequestIdentity(interrupted).screen(proposal(request)), /interruption/);
  const next = await makeRequestIdentity(interrupted).screen(proposal(request));
  assert.equal(calls[3], calls[2]);
  assert.equal(next.issueId, '131');
});

test('releasing an abandoned pre-POST reservation requires the saved receipt to remain untouched and unattempted', async () => {
  const { store } = fixture(),
    input = proposal(request),
    identity = makeRequestIdentity(store);
  const reservation = (await identity.screen(input)).reservation;
  assert.equal(await identity.reservation(input), reservation);
  const key = 'mail-receipt:20:' + input.owner.slice('appraise-mail-'.length);
  const release = (expected) =>
    identity.release({ ...input, reservation, receiptGuard: { key, expected } });
  await store.write(key, 0, { candidate: true });
  assert.equal(await release(0), false);
  await store.write(key, 1, { createAttempt: 'ambiguous' });
  assert.equal(await release(2), false);
  assert.equal(await identity.reservation(input), reservation);
  await store.write(key, 2, { createAttempt: false });
  assert.equal(await release(3), true);
  assert.equal(await identity.reservation(input), null);
  assert.equal((await store.read(key)).revision, 3);
});

test('concurrent deliveries reserve once and bind to one actual Jira issue across aliases and retries', async () => {
  const { store } = fixture();
  const identity = makeRequestIdentity(store);
  const candidates = [proposal(request), proposal({ ...request, reference: '' }, 2)];
  const decisions = await Promise.all(candidates.map((input) => identity.screen(input)));
  assert.deepEqual(decisions.map((x) => x.state).sort(), ['new', 'pending']);
  const winner = decisions.findIndex((x) => x.state === 'new');
  const args = { ...candidates[winner], issueId: '101', issueKey: 'VAL-101' };
  assert.equal((await identity.screen(candidates[winner])).state, 'new');
  assert.equal(
    await identity.release({ ...args, reservation: decisions[winner].reservation + 1 }),
    false,
  );
  await identity.bind(args);
  await identity.bind(args);
  assert.equal(
    await identity.release({ ...args, reservation: decisions[winner].reservation }),
    false,
  );
  await assert.rejects(
    identity.bind({ ...args, issueId: '102', issueKey: 'VAL-102' }),
    /different Jira/,
  );
  assert.equal((await identity.screen(candidates[1 - winner])).issueKey, 'VAL-101');
});

test('a case-page error or invalid page continuation never authorizes Jira creation', async () => {
  const { store } = fixture();
  let count = 0,
    writes = 0;
  const identity = makeRequestIdentity({
    ...store,
    caseIntakes: async () => {
      if (++count === 1) return { rows: [], after: 'case:20:100' };
      throw Error('offline');
    },
    commitRequestClaims: async () => {
      writes++;
      return true;
    },
  });
  await assert.rejects(identity.screen(proposal(request)), /offline/);
  assert.equal(writes, 0);
  const looping = makeRequestIdentity({
    ...store,
    caseIntakes: async () => ({ rows: [], after: 'case:20:100' }),
  });
  await assert.rejects(looping.screen(proposal(request)), /incomplete/);
});

test('manual registration and a worker racing the same intake cannot both enroll or acquire a ticket claim', async () => {
  const site = fixture(),
    ctx = (accountId) => ({ projectId: '20', accountId });
  const office = makeService(site.api('office'), site.store);
  await makeService(site.api('admin'), site.store).configure(ctx('admin'), { revision: 0, config });
  const issue = site.createIssue(),
    identity = makeRequestIdentity(site.store);
  const [manual, mail] = await Promise.allSettled([
    office.enroll(ctx('office'), { issueId: issue.id, intake: request }),
    identity.screen(proposal(request)),
  ]);
  assert.equal(mail.status, 'fulfilled');
  if (manual.status === 'fulfilled') {
    assert.equal(mail.value.state, 'duplicate');
    assert.equal(mail.value.issueId, issue.id);
  } else {
    assert.match(manual.reason.message, /progress|pending|processing/i);
    assert.equal(mail.value.state, 'new');
    assert.equal(await site.store.read('case:20:' + issue.id), undefined);
    assert.equal(
      await identity.release({ ...proposal(request), reservation: mail.value.reservation }),
      true,
    );
    await office.enroll(ctx('office'), { issueId: issue.id, intake: request });
    assert.equal((await identity.screen(proposal(request, 2))).issueKey, issue.key);
  }
});

test('a large legacy project resumes its scan and never reports a new request before the last page', async () => {
  const { store } = fixture();
  for (let id = 100; id < 192; id++)
    await prior(store, id, { ...request, reference: 'other-' + id });
  await prior(store, 192, request);
  await store.write('case:20:150:rovo:case-v1', 0, { consumed: true });
  const first = await makeRequestIdentity(store).screen(proposal(request));
  assert.equal(first.state, 'pending');
  const resumed = await makeRequestIdentity(store).screen(proposal(request));
  assert.equal(resumed.state, 'duplicate');
  assert.equal(resumed.issueId, '192');
});

test('a verified intake correction updates a bound ticket’s request keys and does not leave stale matches', async () => {
  const { store } = fixture(),
    identity = makeRequestIdentity(store);
  const original = proposal(request),
    next = { ...request, reference: 'REQ-0200', propertyId: 'Unit 9' };
  await identity.screen(original);
  assert.equal((await identity.screen({ ...original, intake: next })).state, 'review');
  const bound = { ...original, issueId: '442', issueKey: 'VAL-442' };
  await identity.bind(bound);
  await identity.enroll({
    ...bound,
    intake: next,
    data: { issueId: '442', key: 'VAL-442', projectId: '20', intake: next },
  });
  assert.equal((await identity.screen(proposal(request, 3))).state, 'new');
  assert.equal((await identity.screen(proposal(next, 4))).issueId, '442');
  assert.equal((await identity.screen({ ...original, intake: next })).state, 'new');
  await assert.rejects(identity.bind(original), /confirmed Jira/);
});

test('a missing, unauthorized or incomplete historic case fails closed before any reservation is written', async () => {
  const { store } = fixture();
  await store.write('case:20:104', 0, { projectId: '21', intake: request, key: 'OTHER-10' });
  await assert.rejects(makeRequestIdentity(store).screen(proposal(request)), /incomplete/);
  const other = await makeRequestIdentity(store).screen(proposal(request, 1, { projectId: '21' }));
  assert.equal(other.state, 'new');
  await assert.rejects(
    makeRequestIdentity(store).screen(proposal(request, 1, { isActive: async () => false })),
    (e) => e.inactive === true,
  );
});

test('Forge pages use its built-in project-key range and atomically fence case, reference and property claims', async () => {
  const records = new Map(),
    commits = [],
    windows = [];
  let fail = false;
  const client = {
    entity() {
      return {
        get: async (key) => structuredClone(records.get(key)),
        query() {
          return {
            index(name) {
              assert.equal(name, 'by-key');
              return this;
            },
            where(clause) {
              assert.equal(clause.condition, 'BETWEEN');
              this.range = clause.values;
              return this;
            },
            sort(order) {
              assert.equal(order, 'ASC');
              return this;
            },
            limit(size) {
              this.max = size;
              return this;
            },
            async getMany() {
              windows.push(this.range);
              const [start, end] = this.range;
              const keys = [...records.keys()].sort().filter((k) => k >= start && k <= end);
              return {
                results: keys.slice(0, this.max).map((key) => ({ key, value: records.get(key) })),
                nextCursor: keys.length > this.max ? 'ephemeral' : '',
              };
            },
          };
        },
      };
    },
    transact() {
      const writes = [];
      return {
        set(key, value, options) {
          writes.push({ key, value, options });
          return this;
        },
        check(key, options) {
          writes.push({ key, options, checkOnly: true });
          return this;
        },
        async execute() {
          if (fail && writes.some((w) => w.key === 'case:20:150'))
            throw Error('Forge storage unavailable');
          for (const w of writes) {
            const condition = w.options?.conditions?.filters()[0];
            if (condition) {
              assert.equal(condition.property, 'revision');
              const prior = records.get(w.key)?.revision;
              assert.equal(
                prior,
                condition.condition === 'NOT_EXISTS' ? undefined : condition.values[0],
              );
            }
          }
          for (const w of writes) if (!w.checkOnly) records.set(w.key, structuredClone(w.value));
          commits.push(writes.map((w) => w.key));
        },
      };
    },
  };
  const store = makeStore(client);
  for (let id = 100; id <= 111; id++) {
    const key = 'case:20:' + id;
    records.set(key, {
      revision: 1,
      data: { key: 'VAL-' + id, intake: { ...request, reference: 'other' + id } },
    });
  }
  records.set('case:20:101:rovo:case-v1', { revision: 1, data: { consumed: true } });
  records.set('case:200:90', { revision: 1, data: { key: 'WRONG-90', intake: request } });
  const identity = makeRequestIdentity(store),
    data = {
      projectId: '20',
      issueId: '150',
      key: 'VAL-150',
      intake: request,
      submissions: [],
      audit: [],
    };
  const receivedKey = 'mail-receipt:20:' + marker(7).slice('appraise-mail-'.length);
  records.set(receivedKey, { revision: 1, data: { state: 'importing' } });
  const args = {
    projectId: '20',
    owner: marker(7),
    issueId: '150',
    issueKey: 'VAL-150',
    intake: request,
    data,
    receiptGuard: { key: receivedKey, expected: 1 },
  };
  fail = true;
  await assert.rejects(identity.enroll(args), /Forge storage unavailable/);
  assert.equal(records.has('case:20:150'), false);
  assert.equal(
    commits.filter((keys) => keys.some((k) => k.startsWith('request-index:'))).length,
    0,
  );
  fail = false;
  assert.equal((await identity.enroll(args)).state, 'enrolled');
  const published = commits.filter((keys) => keys.some((k) => k.startsWith('request-index:')));
  assert.equal(published.length, 1);
  assert.ok(published[0].includes('case:20:150'));
  assert.ok(published[0].includes(receivedKey));
  assert.deepEqual(records.get(receivedKey), { revision: 1, data: { state: 'importing' } });
  assert.equal(published[0].filter((k) => k.startsWith('request-index:20:')).length, 3);
  assert.ok(
    windows.some(
      ([start, end]) => start > 'case:20:' && start.endsWith('#') && end === 'case:20::',
    ),
  );
  assert.equal((await identity.screen(proposal(request))).issueId, '150');
});
