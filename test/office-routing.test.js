import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from '../scripts/fixture.js';
import { normalizeConfig, normalizeIntake } from '../src/model.js';
import { closestOffice, eligibleField } from '../src/office-routing.js';
import { makeService } from '../src/service.js';
import { config, intake } from './fixtures.js';

const employee = (accountId, role, ...areas) => ({ accountId, role, areas });
const west = {
  id: 'w',
  name: 'West office',
  coordinates: '27, 75',
  areas: ['03001', 'West Park'],
  employees: [
    employee('office', 'office'),
    employee('dual', 'both', '03001'),
    employee('field', 'field', '03001', 'West Park'),
    employee('other', 'field', '03002'),
  ],
};
const east = {
  id: 'e',
  name: 'East office',
  coordinates: '27, 76',
  areas: ['04002'],
  employees: [employee('east-desk', 'office'), employee('remote', 'field', '04002', '03001')],
};
const locations = [west, east];
const meta = { workTypes: ['10'], subTypes: ['11'], statusIds: Object.values(config.mapping) };
const ctx = (accountId) => ({ projectId: '20', accountId });
const at = new Date('2026-12-20T08:00:00Z');
const body = {
  instructions: 'Check the deed and verify the site boundaries.',
  questions: [{ section: 'Visit', label: 'Where is the main entrance?' }],
};

async function open(property = { postalCode: '03001' }, options = {}) {
  const site = fixture();
  const draws = [];
  function service(actor, api = site.api(actor)) {
    return makeService(
      api,
      site.store,
      () => at,
      (n) => {
        draws.push(n);
        return n - 1;
      },
    );
  }
  const admin = service('admin');
  await admin.configure(ctx('admin'), {
    revision: 0,
    config: { ...config, reviewers: ['review'], locations, ...options },
  });
  const issue = site.createIssue('Office routing');
  const scope = { issueId: issue.id };
  const read = () => site.store.read('case:20:' + issue.id);
  await service('office').enroll(ctx('office'), { ...scope, intake: { ...intake, ...property } });
  const reply = (svc = service('office')) =>
    svc.receiveAgentReport(ctx('office'), {
      ...scope,
      response: issue.key + '/case-v1\n' + JSON.stringify(body),
    });
  async function act(actor, command, args, revision) {
    return service(actor).change(ctx(actor), {
      ...scope,
      revision: revision ?? (await read()).revision,
      command,
      args,
    });
  }
  return { site, issue, scope, service, draws, read, reply, act };
}

test('office onboarding validates unique locations and staff, field coverage and desk roles, and derives both rosters', async () => {
  const normalize = (locations) => normalizeConfig({ ...config, locations }, meta);
  const saved = normalize(locations);
  assert.deepEqual(saved.offices, ['office', 'dual', 'east-desk']);
  assert.deepEqual(saved.fieldTeam, ['dual', 'field', 'other', 'remote']);
  assert.throws(() => normalize([]), /office location/);
  for (const copy of [
    { ...east, name: ' WEST   OFFICE ' },
    { ...east, id: west.id },
    { ...east, coordinates: '27.00,75.0' },
  ])
    assert.throws(() => normalize([west, copy]), /one office per location/);
  assert.throws(
    () => normalize([west, { ...east, employees: [employee('dual', 'office')] }]),
    /one office/,
  );
  assert.throws(
    () => normalize([{ ...west, employees: [employee('staff', 'field', '03001')] }]),
    /in-office/,
  );
  for (const role of ['both', 'field'])
    assert.throws(
      () =>
        normalize([
          { ...west, employees: [employee('office', 'office'), employee('staff', role)] },
        ]),
      /PIN\/ZIP/,
    );
  assert.throws(() => normalize([{ ...west, coordinates: '91, 1' }]), /latitude/);
  assert.throws(() => normalizeIntake({ ...intake, coordinates: '0, -181' }, config), /longitude/);
  const site = fixture();
  const admin = makeService(site.api('admin'), site.store);
  await assert.rejects(admin.configure(ctx('admin'), { revision: 0, config }), /office locations/);
  await admin.configure(ctx('admin'), { revision: 0, config: saved });
  await assert.rejects(admin.configure(ctx('admin'), { revision: 1, config }), /office locations/);
});

test('physical distance, exact PINs, whole localities and unresolved ties select the right office', () => {
  assert.equal(closestOffice(locations, { coordinates: '27, 75.96', postalCode: '03001' }), east);
  assert.equal(closestOffice(locations, { coordinates: '27, 75.5' }), null);
  assert.equal(closestOffice(locations, { postalCode: '03001' }), west);
  assert.equal(closestOffice(locations, { postalCode: '3001' }), null);
  assert.equal(closestOffice(locations, { territory: ' west  PARK ' }), west);
  assert.equal(closestOffice(locations, { address: '42, West Park, Main Road' }), west);
  assert.equal(closestOffice(locations, { address: '42 West Parkway' }), null);
  assert.equal(closestOffice(locations, { postalCode: '03002', address: 'East office' }), west);
  assert.equal(
    closestOffice([west, { ...east, areas: [...east.areas, '03001'] }], { postalCode: '03001' }),
    null,
  );
  // If some coordinates are missing, the uncovered branch cannot be excluded by distance.
  assert.equal(
    closestOffice([west, { ...east, coordinates: '' }], {
      coordinates: '27,75',
      postalCode: '04002',
    })?.id,
    east.id,
  );
  assert.deepEqual(
    eligibleField(west, { postalCode: '03001' }).map((p) => p.accountId),
    ['dual', 'field'],
  );
  assert.deepEqual(eligibleField(west, { territory: 'uncovered' }), []);
  assert.equal(
    eligibleField({ employees: [employee('canada', 'both', 'K1A 0B1')] }, { postalCode: 'k1a0b1' })
      .length,
    1,
  );
});

test('Rovo routes once to a random desk or dual-role employee, whose verification automatically assigns a covered field employee', async () => {
  const f = await open();
  assert.equal(f.issue.assignee, null);
  assert.equal((await f.read()).data.officeOwner, null);
  assert.deepEqual(f.draws, []);
  assert.equal(
    (await f.service('office').draftingTask(ctx('office'), f.scope)).task,
    'case-document',
  );
  await assert.rejects(f.act('office', 'assign', { confirm: true }), /preparing/);
  await f.reply();
  const ready = await f.read();
  assert.equal(ready.data.routing.officeId, 'w');
  assert.equal(ready.data.officeOwner, 'dual');
  assert.equal(f.issue.assignee, 'dual');
  assert.deepEqual(f.draws, [2]);
  await f.reply();
  assert.equal((await f.read()).revision, ready.revision);
  for (const actor of ['office', 'admin', 'field'])
    await assert.rejects(f.act(actor, 'assign', { confirm: true }), /assigned in-office/);
  await assert.rejects(f.act('dual', 'assign', {}), /Confirm/);
  await assert.rejects(
    f.act('field', 'overrideField', { accountId: 'remote' }),
    /after verification/,
  );
  await f.act('dual', 'assign', { confirm: true, accountId: 'remote' });
  const assigned = (await f.read()).data;
  assert.deepEqual(assigned.routing.verified, { actor: 'dual', time: at.toISOString() });
  assert.equal(assigned.fieldOwner, 'field');
  assert.equal(f.issue.assignee, 'field');
  assert.equal(f.issue.statusId, config.mapping.Assigned);
  assert.deepEqual(f.draws, [2, 2]);
  await f.reply();
  assert.deepEqual(f.draws, [2, 2]);
  await f.act('field', 'appointment', { appointment: 'Monday at 9' });
  await assert.rejects(f.act('outsider', 'overrideField', { accountId: 'remote' }), /not assigned/);
  await assert.rejects(f.act('other', 'overrideField', { accountId: 'office' }), /field or dual/);
  await f.act('other', 'overrideField', { accountId: 'remote' });
  assert.equal(f.issue.assignee, 'remote');
  assert.equal((await f.read()).data.appointment, '');
  assert.equal((await f.read()).data.audit.at(-1).actor, 'other');
  await assert.rejects(f.act('field', 'start'), /assigned field executive/);
  await f.act('remote', 'start');
  await assert.rejects(
    f.act('office', 'overrideField', { accountId: 'field' }),
    /before acceptance/,
  );
  await assert.rejects(f.act('other', 'overrideField', { accountId: 'field' }), /not assigned/);
  assert.equal(f.issue.assignee, 'remote');
});

test('ambiguous or uncovered locations stay actionable, and a declined visit returns to its office verifier', async () => {
  const f = await open({ territory: 'Unmapped' });
  await f.reply();
  assert.equal(f.issue.assignee, null);
  assert.deepEqual(f.draws, []);
  await f.act('other', 'routeOffice', { postalCode: '04002' });
  assert.equal(f.issue.assignee, 'east-desk');
  await assert.rejects(f.act('other', 'routeOffice', { accountId: 'field' }), /in-office/);
  await f.act('review', 'routeOffice', { accountId: 'office', postalCode: '09999' });
  assert.equal(f.issue.assignee, 'office');
  await f.act('office', 'assign', { confirm: true });
  const verified = (await f.read()).data;
  assert.equal(verified.status, 'New request');
  assert.ok(verified.routing.verified);
  assert.equal(verified.fieldOwner, null);
  await f.act('remote', 'overrideField', { accountId: 'dual' });
  await f.act('dual', 'decline', { reason: 'Unavailable for this visit' });
  assert.equal(f.issue.assignee, 'office');
  assert.equal((await f.read()).data.routing.verified, null);
  await f.act('office', 'routeOffice', { postalCode: '03001' });
  await f.act('office', 'assign', { confirm: true });
  assert.equal(f.issue.assignee, 'field');
});

test('an override racing acceptance at the same revision can change the Jira owner only before the visit starts', async () => {
  const f = await open();
  await f.reply();
  await f.act('dual', 'assign', { confirm: true });
  const { revision } = await f.read();
  const [accept, override] = await Promise.allSettled([
    f.act('field', 'start', {}, revision),
    f.act('remote', 'overrideField', { accountId: 'remote' }, revision),
  ]);
  assert.equal([accept, override].filter((r) => r.status === 'fulfilled').length, 1);
  const current = (await f.read()).data;
  assert.equal(f.issue.assignee, current.fieldOwner);
  assert.equal(f.issue.statusId, config.mapping[current.status]);
  if (accept.status === 'fulfilled') {
    assert.equal(current.status, 'Data collection');
    assert.equal(current.fieldOwner, 'field');
  } else {
    assert.equal(current.status, 'Assigned');
    assert.equal(current.fieldOwner, 'remote');
  }
});

test('a failed Jira write after Rovo persists the selected owner and a replay reconciles the same choice', async () => {
  const f = await open();
  const api = f.site.api('office');
  api.align = async () => {
    throw Error('Jira unavailable');
  };
  await f.reply(f.service('office', api));
  const pending = (await f.read()).data;
  assert.equal(pending.pending.owner, 'dual');
  assert.equal(f.issue.assignee, null);
  await f.reply();
  assert.equal(f.issue.assignee, 'dual');
  assert.equal((await f.read()).data.pending, undefined);
  assert.deepEqual(f.draws, [2]);
  assert.equal((await f.read()).data.audit.filter((a) => a.event.includes('routed to')).length, 1);
});

test('a colleague can replace a failed Jira assignment while the field visit is still unaccepted', async () => {
  const f = await open();
  await f.reply();
  const api = f.site.api('dual');
  api.align = async () => {
    throw Error('The selected account cannot be assigned in Jira');
  };
  await f.service('dual', api).change(ctx('dual'), {
    ...f.scope,
    revision: (await f.read()).revision,
    command: 'assign',
    args: { confirm: true },
  });
  assert.equal((await f.read()).data.pending.owner, 'field');
  await f.act('other', 'overrideField', { accountId: 'remote' });
  assert.equal(f.issue.assignee, 'remote');
  assert.equal((await f.read()).data.pending, undefined);
  assert.equal(f.issue.statusId, config.mapping.Assigned);
});

test('a roster edit during verification leaves the brief available and the next click selects from the updated coverage', async () => {
  const f = await open();
  await f.reply();
  const write = f.site.store.write;
  let changed = false;
  f.site.store.write = async (...args) => {
    if (!changed && args[0] === 'case:20:' + f.issue.id && args[2].status === 'Assigned') {
      changed = true;
      const old = await f.site.store.read('config:20');
      const offices = old.data.locations.map((o) => ({
        ...o,
        employees: o.employees.filter((p) => p.accountId !== 'field'),
      }));
      await f
        .service('admin')
        .configure(ctx('admin'), {
          revision: old.revision,
          config: { ...old.data, locations: offices },
        });
    }
    return write(...args);
  };
  await assert.rejects(f.act('dual', 'assign', { confirm: true }), /Another update/);
  assert.equal((await f.read()).data.routing.verified, null);
  assert.equal(f.issue.assignee, 'dual');
  await f.act('dual', 'assign', { confirm: true });
  assert.equal((await f.read()).data.fieldOwner, 'dual');
  assert.equal(f.issue.statusId, config.mapping.Assigned);
});

test('an early Rovo callback waits for Jira enrollment before publishing its chosen office', async () => {
  const f = await open();
  const native = f.site.createIssue('Second intake');
  const scope = { issueId: native.id };
  const api = f.site.api('office');
  const align = api.align;
  let received = false;
  api.align = async (...args) => {
    await align(...args);
    if (received) return;
    received = true;
    await f.service('office').receiveAgentReport(ctx('office'), {
      ...scope,
      response: native.key + '/case-v1\n' + JSON.stringify(body),
    });
    assert.equal(native.assignee, null);
  };
  await f.service('office', api).enroll(ctx('office'), {
    ...scope,
    intake: {
      ...intake,
      reference: 'EARLY-2',
      propertyId: 'East / 7',
      address: '7 East Street',
      postalCode: '04002',
    },
  });
  const { record } = await f.service('office').detail(ctx('office'), scope);
  assert.equal(record.data.routing.officeId, 'e');
  assert.equal(native.assignee, 'east-desk');
  assert.equal(record.data.pending, undefined);
  assert.deepEqual(f.draws, [1]);
});

test('the issue-level Jira edit permission applies to both automatic dispatch and a manual override', async () => {
  const f = await open();
  await f.reply();
  const api = f.site.api('dual');
  api.permissions = async (_project, issueId) => ({ browse: true, edit: !issueId });
  const readonly = f.service('dual', api);
  const change = async (command, args) =>
    readonly.change(ctx('dual'), {
      ...f.scope,
      revision: (await f.read()).revision,
      command,
      args,
    });
  await assert.rejects(change('assign', { confirm: true }), /edit permission/);
  await f.act('dual', 'assign', { confirm: true });
  await assert.rejects(change('overrideField', { accountId: 'remote' }), /edit permission/);
  assert.equal(f.issue.assignee, 'field');
});

test('activating office locations leaves an already-open inspection on its original workflow', async () => {
  const site = fixture();
  await site.store.write('config:20', 0, config);
  const office = makeService(site.api('office'), site.store);
  const existing = site.createIssue('Open before migration');
  const scope = { issueId: existing.id };
  await office.enroll(ctx('office'), { ...scope, intake });
  await makeService(site.api('admin'), site.store).configure(ctx('admin'), {
    revision: 1,
    config: { ...config, locations },
  });
  await office.receiveAgentReport(ctx('office'), {
    ...scope,
    response: existing.key + '/case-v1\n' + JSON.stringify(body),
  });
  const ready = (await office.detail(ctx('office'), scope)).record;
  assert.equal(ready.data.routing, undefined);
  assert.equal(existing.assignee, 'office');
  await office.change(ctx('office'), {
    ...scope,
    revision: ready.revision,
    command: 'assign',
    args: { accountId: 'field' },
  });
  assert.equal(existing.assignee, 'field');
});

test('old project history is ignored on activation and new intake; only an explicitly linked case reads its prior issue', async () => {
  const site = fixture();
  await site.store.write('config:20', 0, { ...config, historyKey: 'VAL-19' });
  const svc = makeService(site.api('office'), site.store);
  assert.equal(Object.hasOwn((await svc.workspace(ctx('office'))).config, 'historyKey'), false);
  assert.equal(Object.hasOwn(await svc.knowledge(ctx('office')), 'history'), false);
  for (const selected of ['', 'VAL-19']) {
    const issueId = site.createIssue('Prior valuation').id;
    await svc.enroll(ctx('office'), {
      issueId,
      intake: { ...intake, reference: 'PRIOR-' + issueId, historyKey: selected },
    });
    const detail = await svc.detail(ctx('office'), { issueId });
    assert.equal(detail.record.data.brief.historyKey, selected);
    assert.equal(detail.sources.history?.key || '', selected);
  }
});
