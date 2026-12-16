import { clearHeldMail, makeMailIntake, readMailProgress } from './mail-intake.js';
import { mailRecipient } from './mail-provider.js';
import { requireThat } from './model.js';

const methods = [
  'mailboxStatus',
  'mailboxConnect',
  'mailboxDisconnect',
  'mailboxPoll',
  'mailboxConfirmAbsent',
  'mailboxSetScreeningFlow',
];
export const mailboxMethods = Object.freeze(methods);
const MAX_PROJECTS = 3;
const scheduleKey = 'mail-schedule:position';
const lastRunKey = (id, connection) => 'mail-run:' + id + ':' + connection;
const messages = {
  complete: 'The polling window is complete.',
  progress: 'More messages or originals remain in this window. The next poll will resume here.',
  busy: 'A poll is already running.',
  waiting: 'Review the pending Jira receipt below before retrying.',
  screening:
    'A matched email is waiting for its screening or duplicate check. The next poll resumes the check.',
  idle: 'The mailbox cursor is current.',
  inactive: 'The mailbox connection or routing changed.',
  reconnect: 'Reconnect the account to restore mailbox access.',
  ownerRequired:
    'The assigned office user is no longer on the project roster. Disconnect and choose an active office user.',
  error: 'The poll stopped before completing. The next run resumes from its saved cursor.',
};
const errors = {
  permission: 'Check the mailbox grant and the app’s Jira permissions, then poll again.',
  rate: 'The service rate limit was reached. The next scheduled poll will retry.',
  temporary: 'The mail provider or Jira is temporarily unavailable. The next poll will retry.',
};
function inactive() {
  return Object.assign(new Error(messages.inactive), { inactive: true });
}
const roster = (config, owner) =>
  typeof owner === 'string' && !!owner && config?.offices?.includes(owner);
export function makeMailControl({
  store,
  auth,
  provider,
  directory,
  jira,
  enroll,
  screen,
  identity,
  wake,
  adminWorkspace,
  makeWorker = makeMailIntake,
  now = () => new Date(),
}) {
  const config = (id) => store.read('config:' + id);
  async function note(id, connection, outcome) {
    const key = lastRunKey(id, connection);
    const latest = await store.read(key);
    const data = {
      status: outcome.status,
      processed: Number.isSafeInteger(outcome.processed) ? outcome.processed : 0,
      message: errors[outcome.errorCategory] || messages[outcome.status] || messages.error,
      at: new Date(now()).toISOString(),
    };
    try {
      await store.write(key, latest?.revision || 0, data);
    } catch (error) {
      if (!/Another update arrived/i.test(error.message)) throw error;
    }
    return data;
  }
  async function status(id) {
    const result = await auth.status(id);
    if (result.needsReconnect) await clearHeldMail(store, id, result.connectionId);
    const [progress, last, screeningFlowReady] = await Promise.all([
      result.connectionId && readMailProgress(store, id, result.connectionId),
      result.connectionId && store.read(lastRunKey(id, result.connectionId)),
      wake ? wake.configured(id) : null,
    ]);
    return {
      ...result,
      progress: progress || null,
      lastRun: last?.data || null,
      screeningFlowReady,
    };
  }
  async function run(id, { manual = false, confirmation } = {}) {
    const route = await auth.connection(id);
    if (!route.connected) {
      if (route.needsReconnect) await clearHeldMail(store, id, route.connectionId);
      requireThat(!confirmation, 'Reconnect the mailbox before confirming a missing Jira receipt.');
      return { status: route.needsReconnect ? 'reconnect' : 'inactive' };
    }
    const record = await config(id),
      owner = route.ownerId;
    if (!roster(record?.data, owner))
      return note(id, route.connectionId, { status: 'ownerRequired' });
    const isActive = async () => {
      const [enabled, current] = await Promise.all([
        auth.isActive(id, route.connectionId, owner),
        config(id),
      ]);
      return enabled && current?.revision === record.revision && roster(current?.data, owner);
    };
    const worker = makeWorker({
      store,
      jira,
      now,
      screen:
        screen &&
        (async (input) => {
          if (!(await isActive())) throw inactive();
          const decision = await screen(input);
          if (decision?.status === 'pending' && wake) {
            await wake.notify({
              projectId: id,
              connectionId: route.connectionId,
              marker: input.marker,
              isActive,
            });
          }
          return decision;
        }),
      identity,
      enroll: async (fields) => {
        if (!(await isActive())) throw inactive();
        return enroll({ ...fields, isActive });
      },
    });
    if (confirmation) {
      await worker.confirmAbsent({
        projectId: id,
        connectionId: route.connectionId,
        marker: confirmation.marker,
        confirmationId: confirmation.confirmationId,
        isActive,
      });
    }
    try {
      if (!(await isActive())) throw inactive();
      let grant = await auth.access(id);
      if (!grant || grant.connectionId !== route.connectionId) throw inactive();
      async function read(method, args) {
        if (!(await isActive())) throw inactive();
        try {
          return await provider[method]({ ...args, ...grant });
        } catch (error) {
          if (error.status !== 401) throw error;
          if (!(await isActive())) throw inactive();
          grant = await auth.access(id, { forceRefresh: true });
          if (!grant || grant.connectionId !== route.connectionId || !(await isActive()))
            throw inactive();
          return provider[method]({ ...args, ...grant });
        }
      }
      const source = {
        listMessages: (args) => read('listMessages', args),
        getMessage: (args) => read('getMessage', args),
        getAttachment: (args) => read('getAttachment', args),
      };
      const outcome = await worker.poll({
        projectId: id,
        provider: grant.provider,
        folder: grant.folder,
        recipient: mailRecipient(grant.provider, grant.folder),
        mailboxId: grant.mailboxId,
        connectionId: grant.connectionId,
        connectedAt: grant.connectedAt,
        ownerId: owner,
        config: record.data,
        isActive,
        source,
        maxMessages: manual ? 1 : 5,
        maxFiles: manual ? 1 : 4,
      });
      if (outcome.status === 'inactive' && (await auth.connection(id)).needsReconnect) {
        await clearHeldMail(store, id, route.connectionId);
        return note(id, route.connectionId, { ...outcome, status: 'reconnect' });
      }
      return await note(id, route.connectionId, outcome);
    } catch (error) {
      const latest = await auth.connection(id);
      const state = latest.needsReconnect ? 'reconnect' : error.inactive ? 'inactive' : 'error';
      if (state === 'reconnect') await clearHeldMail(store, id, route.connectionId);
      const errorCategory =
        state === 'error' &&
        ([401, 403].includes(error.status)
          ? 'permission'
          : error.status === 429
            ? 'rate'
            : error.status >= 500
              ? 'temporary'
              : '');
      return note(id, route.connectionId, { status: state, errorCategory });
    }
  }
  async function resolve(method, ctx, p = {}) {
    requireThat(mailboxMethods.includes(method), 'Choose a mailbox action.');
    requireThat(
      ctx.accountId && /^\d+$/.test(ctx.projectId || ''),
      'Open mailbox settings in a Jira project.',
    );
    const ws = await adminWorkspace(ctx);
    requireThat(ws.roles.admin, 'Project administrator permission is required.');
    const id = ctx.projectId;
    if (method === 'mailboxStatus') return status(id);
    if (method === 'mailboxSetScreeningFlow') {
      requireThat(wake, 'Open the installed Forge app to configure the Rovo screening flow.');
      await wake.configure(id, { url: p.url, token: p.token, cloudId: ctx.cloudId });
      return status(id);
    }
    if (method === 'mailboxDisconnect') {
      const { connectionId } = await auth.disconnect(id);
      await clearHeldMail(store, id, connectionId);
      return status(id);
    }
    if (method === 'mailboxConnect') {
      requireThat(
        roster(ws.config, p.ownerId),
        'Select a registered office user for incoming valuation tickets.',
      );
      return auth.start(id, {
        provider: p.provider,
        folder: p.folder,
        ownerId: p.ownerId,
        exclusive: true,
      });
    }
    if (method === 'mailboxConfirmAbsent') {
      requireThat(
        p.confirmed === true &&
          /^appraise-mail-[a-f0-9]{64}$/.test(p.marker || '') &&
          typeof p.confirmationId === 'string' &&
          p.confirmationId.length > 0 &&
          p.confirmationId.length <= 64,
        'Confirm the identified Jira ticket or original is absent before retrying.',
      );
      await run(id, { manual: true, confirmation: p });
    } else await run(id, { manual: true });
    return status(id);
  }
  async function callback(event) {
    try {
      requireThat(event?.method === 'GET', 'Invalid callback.');
      const query = event.queryParameters || {};
      function one(key) {
        const values = query[key];
        if (values === undefined) return '';
        requireThat(
          Array.isArray(values) && values.length === 1 && typeof values[0] === 'string',
          'Invalid callback.',
        );
        return values[0];
      }
      await auth.finish(
        { state: one('state'), code: one('code'), error: one('error') },
        async (project, owner) => {
          requireThat(
            roster((await config(project))?.data, owner),
            'Select an active office owner.',
          );
        },
      );
      return { outputKey: 'mail-connected' };
    } catch {
      return { outputKey: 'mail-failed' };
    }
  }
  async function scheduled() {
    const position = await store.read(scheduleKey),
      after = position?.data.lastId || '';
    let ids = await directory(after, MAX_PROJECTS);
    if (!ids.length && after) ids = await directory('', MAX_PROJECTS);
    if (!ids.length) return { projects: 0 };
    requireThat(
      ids.length <= MAX_PROJECTS && ids.every((id) => /^\d+$/.test(id)),
      'Invalid mailbox scheduler page.',
    );
    const lastId = ids.length === MAX_PROJECTS ? ids.at(-1) : '';
    try {
      await store.write(scheduleKey, position?.revision || 0, { lastId });
    } catch (error) {
      if (/Another update arrived/i.test(error.message)) return { projects: 0 };
      throw error;
    }
    const results = await Promise.allSettled(ids.map((id) => run(id)));
    return {
      projects: ids.length,
      failures: results.filter((r) => r.status === 'rejected' || r.value?.status === 'error')
        .length,
    };
  }
  return { resolve, callback, scheduled };
}
