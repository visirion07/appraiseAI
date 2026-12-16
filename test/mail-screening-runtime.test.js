import assert from 'node:assert/strict';
import test from 'node:test';
import { makeMailScreeningActions } from '../src/mail-screening-runtime.js';

function setup() {
  const state = {
    actor: 'office-actor',
    roles: { office: true },
    offices: ['owner'],
    active: { connectionId: 'consent-2', grant: 'grant-ref', ownerId: 'owner' },
    calls: [],
  };
  const actions = makeMailScreeningActions({
    currentAccountId: async () => state.actor,
    workspace: async ({ accountId, projectId }) => {
      assert.equal(accountId, 'office-actor');
      return {
        projectId,
        config: { offices: state.offices, types: ['Apartment'] },
        roles: state.roles,
      };
    },
    activeConnection: async () => state.active,
    screening: {
      async claim(scope) {
        await state.beforeCheck?.();
        await scope.assertActive();
        state.calls.push(['claim', scope.connectionId]);
        return { available: true, reference: 'one-use', message: 'envelope' };
      },
      async save(scope) {
        await state.beforeCheck?.();
        await scope.assertActive();
        state.calls.push(['save', scope.connectionId, scope.reference]);
        return {};
      },
    },
  });
  return { state, actions };
}
test('an authorized Automation connection passes declared scalar outputs directly, bound to the current generation', async () => {
  const { actions, state } = setup();
  const data = { projectId: '123', accountId: 'fabricated', ownerId: 'fake', connectionId: 'old' };
  assert.deepEqual(await actions.claim(data), {
    available: true,
    reference: 'one-use',
    message: 'envelope',
  });
  assert.deepEqual(
    await actions.save({ payload: { ...data, reference: 'one-use', response: 'secret' } }),
    {},
  );
  assert.deepEqual(state.calls, [
    ['claim', 'consent-2'],
    ['save', 'consent-2', 'one-use'],
  ]);
});
test('unauthorized actors and malformed project selectors cannot access either action', async () => {
  for (const change of [{ actor: '' }, { roles: { office: false, admin: false } }]) {
    const { actions, state } = setup();
    Object.assign(state, change);
    for (const op of ['claim', 'save'])
      assert.ok((await actions[op]({ projectId: '123', accountId: 'office-actor' })).errors);
    assert.deepEqual(state.calls, []);
  }
  const { actions } = setup();
  assert.ok((await actions.claim({ projectId: '{{issue.project.id}}' })).errors);
});
test('disconnected and removed owners return an idle claim, and reject a saved decision', async () => {
  for (const change of [{ active: null }, { offices: [] }]) {
    const { actions, state } = setup();
    Object.assign(state, change);
    assert.deepEqual(await actions.claim({ projectId: '123' }), {
      available: false,
      reference: '',
      message: '',
    });
    assert.ok((await actions.save({ projectId: '123', response: 'private content' })).errors);
    assert.deepEqual(state.calls, []);
  }
});
test('connection and permissions get rechecked immediately before using or publishing a pending candidate', async () => {
  for (const change of [
    { active: null },
    { roles: {} },
    { offices: [] },
    { active: { connectionId: 'new', grant: 'grant', ownerId: 'owner' } },
  ]) {
    for (const op of ['claim', 'save']) {
      const { actions, state } = setup();
      state.beforeCheck = () => Object.assign(state, change);
      const result = await actions[op]({ projectId: '123', response: 'private content' });
      assert.ok(result.errors);
      assert.doesNotMatch(JSON.stringify(result), /private content/);
      assert.deepEqual(state.calls, []);
    }
  }
});
