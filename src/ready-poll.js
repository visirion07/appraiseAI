import { randomUUID } from 'node:crypto';
import { requireThat } from './model.js';

const limit = (value, fallback, max) =>
  Number.isSafeInteger(value) ? Math.min(max, Math.max(1, value)) : fallback;
const validContinuation = (value) => typeof value === 'string' && value.length <= 16000;
const conflict = 'Another update arrived. Refresh before saving.';

export function makeReadyPoll({ store, now, processThread, generationKey, hash, save }) {
  return async function poll(options) {
    const { projectId, provider, mailboxId, ownerId, connectionId, source } = options;
    requireThat(
      /^\d+$/.test(projectId) &&
        mailboxId &&
        ['google', 'microsoft'].includes(provider) &&
        connectionId,
      'Invalid ready-mail route.',
    );
    requireThat(
      options.config?.locations?.length ? ownerId === null : options.config?.offices.includes(ownerId),
      'Check the configured office assignment for mailbox intake.',
    );
    requireThat(
      ['listReady', 'getReadyThread', 'getReadyAttachment', 'markProcessing'].every(
        (k) => typeof source?.[k] === 'function',
      ),
      'Reconnect a mailbox authorized for the Ready queue.',
    );
    if (!(await options.isActive())) return { status: 'inactive', processed: 0 };
    const key = 'mail-ready-poll:' + projectId + ':' + hash(provider, mailboxId);
    const connectionKey = generationKey(projectId, connectionId),
      connection = await store.read(connectionKey);
    // Old delivery filters belong to earlier polling contracts. A new authorization can safely start its Ready cursor.
    if (connection?.data.cursorKey !== key) {
      try {
        await save(store, connectionKey, connection, { cursorKey: key });
      } catch (error) {
        if ((await store.read(connectionKey))?.data.cursorKey !== key) throw error;
      }
    }
    const time = new Date(now()).getTime(),
      connectedAt = new Date(options.connectedAt).getTime();
    requireThat(
      Number.isFinite(time) && Number.isFinite(connectedAt),
      'Invalid mailbox connection time.',
    );
    let cursor = await store.read(key);
    const start = cursor?.data || {
      from: connectedAt - 300000,
      processed: 0,
      pending: [],
      checkpoint: '',
      index: 0,
    };
    if (start.lease?.until > time) return { status: 'busy', processed: 0 };
    const lease = randomUUID(),
      budget = {
        threads: limit(options.maxMessages, 12, 100),
        files: limit(options.maxFiles, 8, 50),
        until: Date.now() + limit(options.budgetMs, 12000, 100000),
      };
    try {
      cursor = await save(store, key, cursor, {
        ...start,
        lease: { id: lease, until: time + 180000 },
      });
    } catch (error) {
      if (error.message === conflict || (await store.read(key))?.data.lease?.until > time)
        return { status: 'busy', processed: 0 };
      throw error;
    }
    const advance = async (updates) => {
      cursor = await save(store, key, cursor, { ...cursor.data, ...updates });
    };
    let processed = 0;
    const pendingAtStart = [...(cursor.data.pending || [])];
    const retryKey = (digest) => 'mail-ready-retry:' + projectId + ':' + digest;
    async function handle(id, fromProviderPage, priorRetry) {
      if (!(await options.isActive()))
        throw Object.assign(Error('Mailbox authorization changed.'), { inactive: true });
      const threadDigest = hash(provider, mailboxId, id),
        retryRecordKey = retryKey(threadDigest);
      let outcome;
      try {
        outcome = await processThread(options, id, budget);
      } catch (error) {
        if (error.inactive || error.code === 'mail_tags_changed') throw error;
        // Keep the failing thread and its write receipts; independent Ready work remains available.
        outcome = {
          screening: {
            stage: 'retry',
            reason: 'A mailbox or Jira operation needs another attempt for this thread.',
          },
        };
      }
      const pending = (cursor.data.pending || []).filter((digest) => digest !== threadDigest);
      const waitingIds = (cursor.data.waitingIds || []).filter((digest) => digest !== threadDigest);
      const unfinished = outcome.more || outcome.waiting || outcome.screening;
      if (unfinished || priorRetry?.data.dirty) {
        const retry = priorRetry || (await store.read(retryRecordKey));
        await save(store, retryRecordKey, retry, {
          id,
          dirty: Boolean(unfinished && priorRetry?.data.dirty),
          ...(outcome.screening && { screening: outcome.screening }),
          ...(outcome.waiting && { waiting: outcome.waiting }),
        });
        pending.push(threadDigest);
        if (outcome.waiting) waitingIds.push(threadDigest);
      }
      const decision = outcome.decision,
        outcomes = { ...cursor.data.outcomes };
      if (decision) {
        outcomes[decision.state] = (outcomes[decision.state] || 0) + 1;
        processed++;
      }
      const firstWaiting = waitingIds[0];
      const waiting =
        firstWaiting === threadDigest
          ? outcome.waiting
          : firstWaiting === cursor.data.waitingIds?.[0]
            ? cursor.data.waiting
            : firstWaiting
              ? (await store.read(retryKey(firstWaiting)))?.data.waiting
              : null;
      let screeningRef = outcome.screening ? threadDigest : cursor.data.screeningRef;
      let screening = outcome.screening || cursor.data.screening;
      if (
        !outcome.screening &&
        (!pending.includes(screeningRef) || screeningRef === threadDigest)
      ) {
        screeningRef = pending.find((digest) => digest !== threadDigest);
        screening = screeningRef && (await store.read(retryKey(screeningRef)))?.data.screening;
      }
      await advance({
        pending,
        waitingIds,
        waiting: waiting || null,
        screening: screening || null,
        screeningRef: screening ? screeningRef : null,
        ...(fromProviderPage && { index: cursor.data.index + 1 }),
        ...(decision && { outcomes, lastDecision: decision, processed: cursor.data.processed + 1 }),
      });
      budget.threads--;
    }
    try {
      // Reserve at least half of a run for newly tagged threads while prior Jira/mail writes retry.
      const single = budget.threads === 1;
      // A single-slot caller alternates between the pending list and discovery.
      const retrySlots = single
        ? cursor.data.preferFresh
          ? 0
          : 1
        : Math.floor(budget.threads / 2);
      if (single && pendingAtStart.length) await advance({ preferFresh: !cursor.data.preferFresh });
      for (const threadDigest of pendingAtStart.slice(0, retrySlots)) {
        if (Date.now() >= budget.until) break;
        const retry = await store.read(retryKey(threadDigest));
        requireThat(retry?.data.id, 'The stored mailbox retry is unavailable.');
        await handle(retry.data.id, false, retry);
      }
      let complete = false;
      // Leave room in the Forge cursor for provider continuations, waiting receipts, and the current page.
      while (
        budget.threads > 0 &&
        Date.now() < budget.until &&
        (cursor.data.pending?.length || 0) < 256
      ) {
        if (!cursor.data.ids) {
          if (!(await options.isActive())) return { status: 'inactive', processed };
          const before = cursor.data.before || time;
          if (before <= cursor.data.from) {
            complete = true;
            break;
          }
          const args = {
            after: cursor.data.from,
            before,
            pageToken: cursor.data.pageToken || '',
            checkpoint: cursor.data.checkpoint || '',
          };
          let page;
          try {
            page = await source.listReady(args);
          } catch (error) {
            if (!args.pageToken || ![400, 410].includes(error.status)) throw error;
            await advance({ pageToken: '', ids: null, index: 0 });
            break;
          }
          requireThat(
            Array.isArray(page.ids) &&
              page.ids.length <= 100 &&
              Buffer.byteLength(JSON.stringify(page.ids)) <= 112000 &&
              page.ids.every((v) => typeof v === 'string' && v && v.length <= 8192),
            'Invalid provider ready-thread page.',
          );
          const next = page.nextPageToken || '',
            nextCheckpoint = page.checkpoint || '';
          requireThat(
            validContinuation(next) &&
              validContinuation(nextCheckpoint) &&
              (!next || next !== args.pageToken),
            'Invalid provider ready-thread continuation.',
          );
          await advance({
            before,
            ids: [...new Set(page.ids)],
            index: 0,
            nextPageToken: next,
            nextCheckpoint,
          });
        }
        if (cursor.data.index < cursor.data.ids.length) {
          const id = cursor.data.ids[cursor.data.index];
          // A durable retry already owns this thread, including its exact Processing snapshot.
          const pendingId = hash(provider, mailboxId, id);
          if (cursor.data.pending.includes(pendingId)) {
            const retry = await store.read(retryKey(pendingId));
            if (!retry.data.dirty)
              await save(store, retryKey(pendingId), retry, { ...retry.data, dirty: true });
            await advance({ index: cursor.data.index + 1 });
            continue;
          }
          await handle(id, true);
          continue;
        }
        if (cursor.data.nextPageToken) {
          await advance({
            ids: null,
            index: 0,
            pageToken: cursor.data.nextPageToken,
            nextPageToken: '',
          });
          continue;
        }
        // Every discovered ID is committed or durably queued. Label changes after this provider watermark survive.
        await advance({
          from: cursor.data.before,
          before: null,
          ids: null,
          index: 0,
          pageToken: '',
          nextPageToken: '',
          checkpoint: cursor.data.nextCheckpoint || cursor.data.checkpoint,
          nextCheckpoint: '',
        });
        complete = true;
        break;
      }
      if (cursor.data.waiting)
        return { status: 'waiting', processed, reason: cursor.data.waiting.reason };
      if (cursor.data.screening)
        return { status: 'screening', processed, reason: cursor.data.screening.reason };
      return {
        status: complete && !cursor.data.pending.length ? 'complete' : 'progress',
        processed,
      };
    } catch (error) {
      if (error.inactive) return { status: 'inactive', processed };
      throw error;
    } finally {
      const latest = await store.read(key);
      if (latest?.data.lease?.id === lease)
        await save(store, key, latest, { ...latest.data, lease: null });
    }
  };
}
