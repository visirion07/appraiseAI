import { createHash } from 'node:crypto';
import { READY_LABEL, PROCESSING_LABEL } from './mail-tags.js';

const base = 'https://gmail.googleapis.com/gmail/v1/users/me';
const pageSize = 10;
const threadBatch = 6;
const fiveMinutes = 300_000;
const metadataFields = 'id,threadId,labelIds,internalDate';
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bad = (message) => {
  throw Error(message);
};
const check = (ok, message) => {
  if (!ok) bad(message);
};
function nativeId(id) {
  check(
    typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 2048 &&
      !/[\x00-\x1f\x7f]/.test(id) &&
      !['.', '..'].includes(id),
    'Invalid Gmail queue identifier.',
  );
  return id;
}
const encodedId = (id) => encodeURIComponent(nativeId(id));
function historyId(value) {
  check(
    typeof value === 'string' && /^\d{1,24}$/.test(value),
    'Gmail did not return a valid history checkpoint.',
  );
  return value;
}
function labels(queue) {
  nativeId(queue?.readyId);
  nativeId(queue?.processingId);
  check(queue.readyId !== queue.processingId, 'The two Gmail queue labels must be distinct.');
  return queue;
}
function isReady(message, queue) {
  return (
    Array.isArray(message?.labelIds) &&
    message.labelIds.includes(queue.readyId) &&
    !message.labelIds.includes(queue.processingId) &&
    !message.labelIds.includes('DRAFT')
  );
}
function url(path, params = {}) {
  const result = new URL(base + path);
  for (const [key, val] of Object.entries(params))
    if (val !== undefined && val !== null && val !== '') result.searchParams.set(key, String(val));
  return result.href;
}
function token(state) {
  return 'gm1.' + Buffer.from(JSON.stringify(state)).toString('base64url');
}
function readPage(value) {
  check(
    typeof value === 'string' && value.length <= 16_384 && /^gm1\.[A-Za-z\d_-]+$/.test(value),
    'Invalid Gmail queue continuation.',
  );
  let s;
  try {
    s = JSON.parse(Buffer.from(value.slice(4), 'base64url').toString());
  } catch {
    bad('Invalid Gmail queue continuation.');
  }
  check(
    s &&
      ['recent', 'history', 'backlog'].includes(s.kind) &&
      typeof s.page === 'string' &&
      s.page.length <= 4096,
    'Invalid Gmail queue continuation.',
  );
  historyId(s.anchor);
  if (s.kind === 'recent')
    check(Number.isSafeInteger(s.end) && s.end > 0, 'Invalid Gmail bootstrap window.');
  if (s.offset !== undefined)
    check(
      Number.isSafeInteger(s.offset) && s.offset >= 0 && /^[0-9a-f]{64}$/.test(s.digest || ''),
      'Invalid Gmail history offset.',
    );
  return s;
}
const providerPage = (page) => {
  check(
    page == null || (typeof page === 'string' && page.length <= 4096),
    'Invalid Gmail page token.',
  );
  return page || '';
};
const keyOfFile = (messageId, partId) =>
  'gmf.' + Buffer.from(JSON.stringify([messageId, partId])).toString('base64url');
function fileParts(value) {
  check(
    typeof value === 'string' && /^gmf\.[A-Za-z\d_-]+$/.test(value) && value.length <= 8192,
    'Invalid Gmail original reference.',
  );
  let parts;
  try {
    parts = JSON.parse(Buffer.from(value.slice(4), 'base64url').toString());
  } catch {
    bad('Invalid Gmail original reference.');
  }
  check(Array.isArray(parts) && parts.length === 2, 'Invalid Gmail original reference.');
  return parts.map(nativeId);
}
const unavailable = () =>
  Object.assign(Error('The requested original is outside the current Ready queue.'), {
    status: 404,
  });
const timeOf = (m) =>
  /^\d{1,16}$/.test(String(m?.internalDate ?? '')) ? Number(m.internalDate) : NaN;
const stamp = (value) => new Date(value).getTime();

export function makeGmailQueue({ get, write, parseMessage, readAttachment, now = Date.now }) {
  const verified = new Map();
  const namesChanged = () =>
    Object.assign(
      Error(
        'Restore the exact Gmail labels ready-for-processing and processing, or reconnect the mailbox to select their current IDs.',
      ),
      { code: 'mail_tags_changed' },
    );
  async function checkNames(accessToken, queue) {
    labels(queue);
    // Label IDs survive renames. A cache entry is local to this worker, token and pair of IDs.
    // Read only the two pinned labels, including when a retry goes straight to an attachment or stamp.
    const key = fingerprint([accessToken, queue.readyId, queue.processingId]);
    const current = verified.get(key);
    if (current && current.until > now()) return current.result;
    const result = Promise.all(
      [
        [queue.readyId, READY_LABEL],
        [queue.processingId, PROCESSING_LABEL],
      ].map(async ([id, name]) => {
        let label;
        try {
          label = await get(
            accessToken,
            url('/labels/' + encodedId(id), { fields: 'id,name,type' }),
          );
        } catch (error) {
          if (error.status === 404) throw namesChanged();
          throw error;
        }
        if (label?.id !== id || label.name !== name || label.type !== 'user') throw namesChanged();
      }),
    );
    if (verified.size >= 32) verified.delete(verified.keys().next().value);
    verified.set(key, { until: now() + 30_000, result });
    try {
      await result;
    } catch (error) {
      if (verified.get(key)?.result === result) verified.delete(key);
      throw error;
    }
  }
  async function mailbox({ accessToken, assertActive }) {
    const profile = await get(accessToken, url('/profile', { fields: 'emailAddress,historyId' }));
    const address = String(profile.emailAddress || '')
      .trim()
      .toLowerCase();
    check(address && address.length <= 320, 'Google did not identify the connected mailbox.');
    const anchor = historyId(profile.historyId);
    const list = async () => {
      const response = await get(accessToken, url('/labels', { fields: 'labels(id,name,type)' }));
      check(Array.isArray(response.labels), 'Gmail did not return its label directory.');
      return response.labels;
    };
    let known = await list();
    const existing = (name) => known.find((l) => l.name === name && l.type !== 'system');
    async function ensure(name) {
      let label = existing(name);
      if (!label) {
        try {
          await assertActive?.();
          label = await write(accessToken, url('/labels'), 'POST', {
            name,
            labelListVisibility: 'labelShow',
            messageListVisibility: 'show',
          });
        } catch (error) {
          if (![400, 409].includes(error.status)) throw error;
          // Simultaneous consents may have created the same label.
          known = await list();
          label = existing(name);
          if (!label) throw error;
        }
      }
      check(
        label?.name === name && label.type !== 'system',
        'Gmail did not confirm the exact office label name.',
      );
      return nativeId(label.id);
    }
    const readyId = await ensure(READY_LABEL),
      processingId = await ensure(PROCESSING_LABEL);
    return {
      id: address,
      address,
      queue: { ...labels({ readyId, processingId }), historyId: anchor },
    };
  }
  async function metadata(accessToken, id) {
    try {
      const m = await get(
        accessToken,
        url('/messages/' + encodedId(id), { format: 'metadata', fields: metadataFields }),
      );
      return m?.id === id ? m : null;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }
  async function backlog(input, state) {
    const { accessToken, queue } = input;
    const recent = state.kind === 'recent',
      from = state.end - fiveMinutes;
    const listing = url('/messages', {
      labelIds: queue.readyId,
      includeSpamTrash: true,
      maxResults: pageSize,
      pageToken: state.page,
      // Keeping Processing items in the listing keeps its pagination stable as this app stamps them.
      q: recent
        ? 'after:' +
          (Math.floor(from / 1000) - 1) +
          ' before:' +
          (Math.floor(state.end / 1000) + 1)
        : undefined,
      fields: 'messages(id,threadId),nextPageToken',
    });
    let result;
    try {
      result = await get(accessToken, listing);
    } catch (error) {
      // Gmail returns 204 when neither selected list field is present. Continue into label history.
      if (error.status !== 204 || error.mailReason !== 'empty_json') throw error;
      result = {};
    }
    const candidates = result.messages || [];
    check(
      Array.isArray(candidates) && candidates.length <= pageSize,
      'Gmail returned an invalid Ready page.',
    );
    const matches = await Promise.all(
      candidates.map(async (item) => {
        const m = await metadata(accessToken, nativeId(item.id));
        if (!m || m.threadId !== item.threadId || !isReady(m, queue)) return '';
        if (recent && !(timeOf(m) >= from && timeOf(m) <= state.end)) return '';
        return nativeId(m.threadId);
      }),
    );
    const page = providerPage(result.nextPageToken);
    return {
      ids: [...new Set(matches.filter(Boolean))],
      nextPageToken: token(
        page ? { ...state, page } : { kind: 'history', page: '', anchor: state.anchor },
      ),
    };
  }
  async function history(input, state) {
    const { accessToken, queue } = input;
    const result = await get(
      accessToken,
      url('/history', {
        startHistoryId: state.anchor,
        labelId: queue.readyId,
        maxResults: pageSize,
        pageToken: state.page,
        fields:
          'nextPageToken,historyId,history(id,messagesAdded(message(id,threadId)),labelsAdded(message(id,threadId),labelIds),labelsRemoved(message(id,threadId),labelIds))',
      }),
      3 * 1024 * 1024,
    );
    const records = result.history || [];
    check(Array.isArray(records), 'Gmail returned invalid Ready history.');
    const ids = new Set();
    const add = (events) => {
      for (const event of events || []) ids.add(nativeId(event.message?.threadId));
    };
    for (const change of records) {
      add(change.messagesAdded);
      add((change.labelsAdded || []).filter((e) => e.labelIds?.includes(queue.readyId)));
      add((change.labelsRemoved || []).filter((e) => e.labelIds?.includes(queue.processingId)));
    }
    const all = [...ids],
      hash = fingerprint(all);
    // One history record can contain an entire bulk labelling operation. Re-fetch the
    // immutable page to drain it in slices without storing thousands of IDs in the cursor.
    const offset = state.digest === hash ? state.offset : 0;
    if (all.length > offset + pageSize)
      return {
        ids: all.slice(offset, offset + pageSize),
        nextPageToken: token({ ...state, offset: offset + pageSize, digest: hash }),
      };
    const page = providerPage(result.nextPageToken);
    return {
      ids: all.slice(offset),
      nextPageToken: page ? token({ kind: 'history', anchor: state.anchor, page }) : '',
      ...(!page && { checkpoint: historyId(result.historyId) }),
    };
  }
  async function listReady(input) {
    await checkNames(input.accessToken, input.queue);
    let state;
    if (input.pageToken) state = readPage(input.pageToken);
    else if (input.checkpoint)
      state = { kind: 'history', anchor: historyId(input.checkpoint), page: '' };
    else {
      const end = stamp(input.connectedAt ?? input.after);
      check(Number.isSafeInteger(end) && end > 0, 'Gmail activation time is unavailable.');
      state = { kind: 'recent', anchor: historyId(input.queue.historyId), end, page: '' };
    }
    try {
      return state.kind === 'history' ? await history(input, state) : await backlog(input, state);
    } catch (error) {
      if (state.kind === 'history' && [404, 413].includes(error.status)) {
        const p = await get(input.accessToken, url('/profile', { fields: 'historyId' }));
        return backlog(input, { kind: 'backlog', page: '', anchor: historyId(p.historyId) });
      }
      if (state.page && [400, 404].includes(error.status)) {
        const restart = { ...state, page: '', offset: undefined, digest: undefined };
        return { ids: [], nextPageToken: token(restart) };
      }
      throw error;
    }
  }
  async function getReadyThread({ accessToken, id, queue, excludeMessageIds = [], assertActive }) {
    check(
      Array.isArray(excludeMessageIds) && excludeMessageIds.length <= 100,
      'Invalid collected Gmail message IDs.',
    );
    const exclude = new Set(excludeMessageIds.map(nativeId));
    await checkNames(accessToken, queue);
    const excluded = { id, eligible: false };
    let thread;
    try {
      thread = await get(
        accessToken,
        url('/threads/' + encodedId(id), {
          format: 'metadata',
          fields: 'id,messages(id,threadId,labelIds,internalDate)',
        }),
        2 * 1024 * 1024,
      );
    } catch (e) {
      if (e.status === 404) return excluded;
      throw e;
    }
    check(thread.id === id && Array.isArray(thread.messages), 'Gmail returned a different thread.');
    const pending = thread.messages
      .filter((m) => m.threadId === id && !exclude.has(m.id) && isReady(m, queue))
      .sort(
        (a, b) => (timeOf(a) || 0) - (timeOf(b) || 0) || String(a.id).localeCompare(String(b.id)),
      );
    const captured = [];
    for (const item of pending.slice(0, threadBatch)) {
      const msgId = nativeId(item.id),
        endpoint = '/messages/' + encodedId(msgId);
      const proof = await metadata(accessToken, msgId);
      if (proof?.threadId !== id || !isReady(proof, queue)) continue;
      try {
        await assertActive?.();
        const raw = await get(accessToken, url(endpoint, { format: 'full' }), 15 * 1024 * 1024);
        if (raw.id !== msgId || raw.threadId !== id || !isReady(raw, queue)) continue;
        captured.push(parseMessage(raw));
      } catch (error) {
        if (error.status === 404) continue;
        if (error.status !== 413) throw error;
        let raw;
        try {
          raw = await get(
            accessToken,
            url(endpoint, { format: 'metadata', fields: metadataFields + ',payload/headers' }),
          );
        } catch (e) {
          if (e.status === 404) continue;
          throw e;
        }
        if (raw.id !== msgId || raw.threadId !== id || !isReady(raw, queue)) continue;
        const m = parseMessage(raw);
        captured.push({
          ...m,
          bodyTruncated: true,
          attachments: [
            {
              id: 'excess:message',
              name: 'Original email and attachments',
              mime: 'message/rfc822',
              size: null,
              unsupportedReason:
                'The full message exceeds the bounded Gmail read. Review the original in the mailbox.',
            },
          ],
        });
      }
    }
    if (!captured.length) {
      // If all six moved while being read there may still be another eligible message.
      if (pending.length > threadBatch)
        bad('The Ready thread changed during the read. Retry this thread.');
      return excluded;
    }
    await assertActive?.();
    const messages = captured.map(({ id, subject, from, receivedAt, body, bodyTruncated }) => ({
      id,
      subject,
      from,
      receivedAt,
      body,
      bodyTruncated,
    }));
    const text = messages
      .map((m) => m.body)
      .filter(Boolean)
      .join('\n\n');
    const bodyLimit = 64 * 1024;
    return {
      id,
      eligible: true,
      subject: messages[0].subject,
      from: messages[0].from,
      receivedAt: messages[0].receivedAt,
      body: text.slice(0, bodyLimit),
      bodyTruncated: messages.some((m) => m.bodyTruncated) || text.length > bodyLimit,
      messageIds: messages.map((m) => m.id),
      messages,
      more: pending.length > threadBatch,
      attachments: captured.flatMap((m) =>
        m.attachments.map((a) => ({ ...a, id: keyOfFile(m.id, a.id), sourceMessageId: m.id })),
      ),
    };
  }
  async function getReadyAttachment({ accessToken, queue, messageId: threadId, id, assertActive }) {
    await checkNames(accessToken, queue);
    nativeId(threadId);
    const [messageId, partId] = fileParts(id);
    async function verify() {
      const m = await metadata(accessToken, messageId);
      if (m?.threadId !== threadId || !isReady(m, queue)) throw unavailable();
    }
    await verify();
    await assertActive?.();
    const bytes = await readAttachment({ provider: 'google', accessToken, messageId, id: partId });
    await verify();
    await assertActive?.();
    return bytes;
  }
  async function markProcessing({ accessToken, id, queue, messageIds, assertActive }) {
    await checkNames(accessToken, queue);
    nativeId(id);
    check(
      Array.isArray(messageIds) && messageIds.length <= 100 && messageIds.length > 0,
      'Supply the captured Gmail message IDs.',
    );
    const captured = [...new Set(messageIds.map(nativeId))];
    let marked = 0;
    for (let n = 0; n < captured.length; n += threadBatch) {
      const verified = await Promise.all(
        captured.slice(n, n + threadBatch).map((msgId) => metadata(accessToken, msgId)),
      );
      const matches = verified
        .filter((m) => m?.threadId === id && isReady(m, queue))
        .map((m) => m.id);
      if (matches.length) {
        await assertActive?.();
        await write(accessToken, url('/messages/batchModify'), 'POST', {
          ids: matches,
          addLabelIds: [queue.processingId],
        });
        marked += matches.length;
      }
    }
    return { marked };
  }
  return { mailbox, listReady, getReadyThread, getReadyAttachment, markProcessing };
}
