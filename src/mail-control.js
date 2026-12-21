import { clearHeldMail, makeMailIntake, readMailProgress } from './mail-intake.js';
import { TAGGED_WORKFLOW } from './mail-tags.js';
import { requireThat } from './model.js';

const methods = [
  'mailboxStatus',
  'mailboxConnect',
  'mailboxDisconnect',
  'mailboxPoll',
  'mailboxConfirmAbsent',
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
  screening: 'The next poll will resume the pending intake step.',
  idle: 'The mailbox cursor is current.',
  inactive: 'The mailbox connection or routing changed.',
  reconnect: 'Reconnect the account to restore mailbox access.',
  ownerRequired:
    'The assigned office user is no longer on the project roster. Disconnect and choose an active office user.',
  error: 'The poll stopped before completing. The next run resumes from its saved cursor.',
};
const errors = {
  tags: 'The mailbox tags changed. Restore ready-for-processing and processing, or reconnect to select their current IDs.',
  permission: 'Check the mailbox grant and the app’s Jira permissions, then poll again.',
  rate: 'The service rate limit was reached. The next scheduled poll will retry.',
  temporary: 'The mail provider or Jira is temporarily unavailable. The next poll will retry.',
};
const pollSteps = {
  access: 'Opening the mailbox connection',
  poll: 'Processing the polling window',
  listReady: 'Listing tagged conversations',
  getReadyThread: 'Reading a tagged conversation',
  getReadyAttachment: 'Reading a tagged attachment',
  markProcessing: 'Applying the processing tag',
};
const pollReasons = {
  empty_json: 'The provider returned an empty response where the app expected JSON.',
  invalid_json: 'The provider returned a response the app could not read.',
  network: 'The app could not complete its request to the mailbox provider.',
};
function failureDetail(step, error) {
  const reason = Object.hasOwn(pollReasons, error.mailReason) ? pollReasons[error.mailReason] : '';
  const status = error.status ?? error.responseDetails?.status;
  const http = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
  // Keep only source coordinates. An error message, URL or stack may contain mailbox data.
  const frames = String(error.stack || '')
    .split('\n')
    .slice(1)
    .flatMap(
      (line) =>
        line.match(
          /(?:gmail-queue|mail-provider|ready-poll|mail-auth|mail-control|store|index|__forge_wrapper__)\.(?:c?js|mjs):\d+:\d+(?=\)?$)/,
        ) || [],
    )
    .slice(0, 4);
  console.warn('Mailbox poll failed', JSON.stringify({ step, reason, http, frames }));
  return [
    pollSteps[step] + ' failed.',
    reason || (http ? 'HTTP ' + http + '.' : ''),
    'The next poll will retry.',
  ]
    .filter(Boolean)
    .join(' ');
}
function inactive() {
  return Object.assign(new Error(messages.inactive), { inactive: true });
}
const roster = (config, owner) =>
  config?.locations?.length ? config.offices.length > 0 : typeof owner === 'string' && !!owner && config?.offices?.includes(owner);
export function makeMailControl({
  store,
  auth,
  provider,
  directory,
  jira,
  enroll,
  identity,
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
      message:
        errors[outcome.errorCategory] ||
        outcome.failureDetail ||
        messages[outcome.status] ||
        messages.error,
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
    const [progress, last] = await Promise.all([
      result.connectionId && readMailProgress(store, id, result.connectionId),
      result.connectionId && store.read(lastRunKey(id, result.connectionId)),
    ]);
    return {
      ...result,
      progress: progress || null,
      lastRun: last?.data || null,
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
    let step = 'access';
    try {
      if (!(await isActive())) throw inactive();
      let grant = await auth.access(id);
      if (!grant || grant.connectionId !== route.connectionId) throw inactive();
      const assertActive = async () => {
        if (!(await isActive())) throw inactive();
      };
      async function useProvider(method, args) {
        await assertActive();
        try {
          return await provider[method]({ ...args, ...grant, assertActive });
        } catch (error) {
          if (error.status !== 401) throw error;
          if (!(await isActive())) throw inactive();
          grant = await auth.access(id, { forceRefresh: true });
          if (!grant || grant.connectionId !== route.connectionId || !(await isActive()))
            throw inactive();
          return provider[method]({ ...args, ...grant, assertActive });
        }
      }
      const operation = (method) => (args) =>
        useProvider(method, args).catch((error) => {
          error.mailStep = method;
          throw error;
        });
      const source = {
        listReady: operation('listReady'),
        getReadyThread: operation('getReadyThread'),
        getReadyAttachment: operation('getReadyAttachment'),
        markProcessing: operation('markProcessing'),
      };
      step = 'poll';
      const outcome = await worker.poll({
        projectId: id,
        provider: grant.provider,
        folder: grant.folder,
        mailboxId: grant.mailboxId,
        connectionId: grant.connectionId,
        connectedAt: grant.connectedAt,
        ownerId: record.data.locations ? null : owner,
        config: record.data,
        isActive,
        source,
        maxMessages: manual ? 12 : 100,
        maxFiles: manual ? 8 : 50,
        budgetMs: manual ? 12000 : 100000,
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
        (error.code === 'mail_tags_changed'
          ? 'tags'
          : [401, 403].includes(error.status)
            ? 'permission'
            : error.status === 429
              ? 'rate'
              : error.status >= 500
                ? 'temporary'
                : '');
      const detail =
        state === 'error' && !errorCategory
          ? failureDetail(Object.hasOwn(pollSteps, error.mailStep) ? error.mailStep : step, error)
          : '';
      return note(id, route.connectionId, {
        status: state,
        errorCategory,
        failureDetail: detail,
      });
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
    if (method === 'mailboxDisconnect') {
      const { connectionId } = await auth.disconnect(id);
      await clearHeldMail(store, id, connectionId);
      return status(id);
    }
    if (method === 'mailboxConnect') {
      requireThat(
        p.workflow === TAGGED_WORKFLOW,
        'Refresh Mailbox to connect using the office tags.',
      );
      requireThat(
        roster(ws.config, p.ownerId),
        'Select a registered office user for incoming valuation tickets.',
      );
      return auth.start(id, {
        provider: p.provider,
        ownerId: ws.config.locations ? '' : p.ownerId,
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
        'Confirm the identified Jira ticket, comment or attachment is absent before retrying.',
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
