import { createHash } from 'node:crypto';
import { PROCESSING_LABEL, READY_LABEL } from './mail-tags.js';
import { currentHtmlBody, currentMailBody } from './mail-text.js';

const graph = 'https://graph.microsoft.com/v1.0/me';
const collection = graph + '/messages';
const readyFilter = "categories/any(c:c eq '" + READY_LABEL + "')";
const metadata = 'id,conversationId,categories,lastModifiedDateTime';
const maxFile = 10 * 1024 * 1024;
const maxBody = 64 * 1024;
const maxFiles = 80;
const maxMessages = 6;
const metadataLimit = 1024 * 1024;
const hash = (value) => createHash('sha256').update(value).digest('hex');
function need(condition, message) {
  if (!condition) throw Error(message);
}
function checked(id) {
  need(
    typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 2048 &&
      !/[\x00-\x1f\x7f]/.test(id) &&
      id !== '.' &&
      id !== '..',
    'Invalid Outlook mail identifier.',
  );
  return id;
}
function resource(id) {
  return collection + '/' + encodeURIComponent(checked(id));
}
function query(path, params) {
  const url = new URL(path);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}
function literal(value) {
  return "'" + checked(value).replace(/'/g, "''") + "'";
}
function categories(row) {
  need(
    Array.isArray(row.categories) && row.categories.every((x) => typeof x === 'string'),
    'Microsoft did not supply the message categories.',
  );
  return row.categories;
}
function eligible(row) {
  const tags = categories(row);
  return tags.includes(READY_LABEL) && !tags.includes(PROCESSING_LABEL);
}
function instant(value) {
  need(
    (typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/i.test(value)) ||
      value instanceof Date ||
      Number.isFinite(value),
    'Invalid Outlook modification time.',
  );
  const date = new Date(value);
  need(value != null && Number.isFinite(date.getTime()), 'Invalid Outlook modification time.');
  // Keep Exchange's complete precision. Millisecond rounding can lose an entire tie group.
  const fraction = typeof value === 'string' && /\.(\d{1,7})(?:Z|[+-]\d\d:\d\d)$/i.exec(value)?.[1];
  const iso = date.toISOString();
  return iso.slice(0, 19) + '.' + (fraction || iso.slice(20, 23)).padEnd(7, '0') + 'Z';
}
function continuation(link, path, mailboxId) {
  if (!link) return '';
  let url;
  try {
    url = new URL(link);
  } catch {}
  const expected = new URL(path).pathname;
  // Graph can resolve /me to its actual user object in the nextLink.
  const resolved =
    mailboxId && expected.replace('/me/', '/users/' + encodeURIComponent(checked(mailboxId)) + '/');
  need(
    typeof link === 'string' &&
      link.length <= 8192 &&
      url?.origin === 'https://graph.microsoft.com' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.pathname === expected || url.pathname === resolved),
    'Invalid Microsoft mail page continuation.',
  );
  return url.href;
}
function page(result, path, mailboxId) {
  need(Array.isArray(result?.value), 'Microsoft returned an incomplete mail listing.');
  const next = continuation(result['@odata.nextLink'], path, mailboxId);
  return { rows: result.value, next, count: result['@odata.count'] };
}
function packageToken(state) {
  const token = JSON.stringify(state);
  need(token.length <= 12000, 'The provider continuation exceeds the Outlook polling limit.');
  return token;
}
function descriptorId(thread, message, file) {
  const data = Buffer.from(JSON.stringify([checked(message), checked(file)])).toString('base64url');
  return 'outlook:' + hash(checked(thread)) + ':' + data;
}
function unpack(thread, token) {
  const prefix = 'outlook:' + hash(checked(thread)) + ':';
  need(
    typeof token === 'string' && token.length <= 8192 && token.startsWith(prefix),
    'The Outlook file belongs to a different conversation.',
  );
  let parts;
  try {
    parts = JSON.parse(Buffer.from(token.slice(prefix.length), 'base64url').toString());
  } catch {}
  need(
    Array.isArray(parts) && parts.length === 2 && descriptorId(thread, ...parts) === token,
    'Invalid Outlook original reference.',
  );
  return parts;
}

export function makeOutlookQueue({ get, write }) {
  async function mailbox({ accessToken, assertActive }) {
    await assertActive?.();
    const profile = await get(
      accessToken,
      query(graph, { $select: 'id,mail,userPrincipalName' }),
      metadataLimit,
    );
    return {
      id: checked(profile.id),
      address: String(profile.mail || profile.userPrincipalName || '').slice(0, 320),
      queue: { readyId: READY_LABEL, processingId: PROCESSING_LABEL },
    };
  }
  async function listReady({
    accessToken,
    mailboxId,
    after,
    before,
    checkpoint,
    pageToken = '',
    assertActive,
  }) {
    const from = instant(checkpoint || after),
      end = instant(before),
      window = hash(from + '/' + end);
    need(from < end, 'The Outlook polling window is invalid.');
    let state = { window, kind: 'range', t: from, exclusive: false };
    if (pageToken) {
      need(
        typeof pageToken === 'string' && pageToken.length <= 12000,
        'Invalid Outlook polling continuation.',
      );
      try {
        state = JSON.parse(pageToken);
      } catch {
        throw Error('Invalid Outlook polling continuation.');
      }
      need(
        state?.window === window &&
          ['range', 'tie'].includes(state.kind) &&
          instant(state.t) === state.t &&
          state.t >= from &&
          state.t < end,
        'Invalid Outlook polling continuation.',
      );
    }
    const finish = (ids) => ({ ids, nextPageToken: '', checkpoint: end });
    const resume = (ids, next) => ({ ids, nextPageToken: packageToken({ window, ...next }) });
    const read = async (url) => {
      await assertActive?.();
      return page(await get(accessToken, url, metadataLimit), collection, mailboxId);
    };
    if (state.kind === 'range') {
      // Outlook's nextLink counts items skipped. Stamping moves a row out of this
      // modification window, so advancing that offset after Jira could skip its neighbor.
      const filter =
        'lastModifiedDateTime ' +
        (state.exclusive ? 'gt ' : 'ge ') +
        state.t +
        ' and lastModifiedDateTime lt ' +
        end +
        ' and ' +
        readyFilter;
      const { rows, next } = await read(
        query(collection, {
          $select: metadata,
          $filter: filter,
          $orderby: 'lastModifiedDateTime asc',
          $top: 10,
        }),
      );
      let last = state.t;
      const entries = rows.map((row) => {
        const t = instant(row.lastModifiedDateTime);
        need(
          t >= last && t < end && (!state.exclusive || t > state.t),
          'Microsoft returned a message outside the requested modification window.',
        );
        last = t;
        return { t, conversation: checked(row.conversationId), ready: eligible(row) };
      });
      const ids = (selected) => [
        ...new Set(selected.filter((r) => r.ready).map((r) => r.conversation)),
      ];
      if (!next) return finish(ids(entries));
      need(entries.length, 'Microsoft returned an incomplete modification page.');
      const earlier = entries.filter((e) => e.t < last);
      if (earlier.length) return resume(ids(earlier), { kind: 'range', t: last, exclusive: false });
      state = { kind: 'tie', t: last, floor: '', best: [], overflow: false, link: '' };
    }

    // For bulk category edits sharing an exact timestamp, order conversations locally.
    // Only metadata is enumerated and no deliveries are emitted mid-enumeration. A
    // bounded ordered shortlist and the server's current continuation survive slow pages.
    const { t, floor } = state;
    need(
      typeof floor === 'string' &&
        (floor === '' || /^[a-f0-9]{64}$/.test(floor)) &&
        Array.isArray(state.best) &&
        state.best.length <= 10 &&
        typeof state.overflow === 'boolean',
      'Invalid Outlook tied-page continuation.',
    );
    const best = new Set(state.best.map(checked));
    const tieFilter = 'lastModifiedDateTime eq ' + t + ' and ' + readyFilter;
    const tiePage = (size) =>
      query(collection, { $select: metadata, $filter: tieFilter, $count: true, $top: size });
    let overflow = state.overflow,
      expectedCount = state.count;
    let link = continuation(state.link, collection, mailboxId) || tiePage(100);
    if (state.link) {
      const params = new URL(link).searchParams;
      need(
        Number.isSafeInteger(expectedCount) &&
          expectedCount >= 0 &&
          params.get('$select') === metadata &&
          params.get('$filter') === tieFilter &&
          !params.has('$expand') &&
          !params.has('$search'),
        'Invalid Outlook tied-page continuation.',
      );
    }
    const visited = new Set();
    for (let n = 0; n < 4; n++) {
      need(!visited.has(link), 'Microsoft repeated an Outlook modification page.');
      visited.add(link);
      const result = await read(link);
      if (expectedCount === undefined) {
        expectedCount = result.count;
        need(
          Number.isSafeInteger(expectedCount) && expectedCount >= 0,
          'Microsoft did not confirm the size of this modification group.',
        );
      }
      for (const row of result.rows) {
        need(
          instant(row.lastModifiedDateTime) === t,
          'Microsoft returned a message outside its modification group.',
        );
        const id = checked(row.conversationId);
        if (eligible(row) && hash(id) > floor) best.add(id);
      }
      const sorted = [...best].sort((a, b) => hash(a).localeCompare(hash(b)));
      while (sorted.length > 10 || (sorted.length > 1 && JSON.stringify(sorted).length > 2400)) {
        best.delete(sorted.pop());
        overflow = true;
      }
      if (!result.next) {
        // The timestamp is in the past. A category change moves its message out of this
        // exact group. Refuse to advance a changing offset even when another client edits it.
        if (state.link || visited.size > 1) {
          const countNow = (await read(tiePage(1))).count;
          if (countNow !== expectedCount)
            throw Object.assign(
              Error('The Outlook modification group changed. Restart this polling window.'),
              { status: 410 },
            );
        }
        if (!overflow || !sorted.length)
          return resume(sorted, { kind: 'range', t, exclusive: true });
        return resume(sorted, {
          kind: 'tie',
          t,
          floor: hash(sorted.at(-1)),
          best: [],
          overflow: false,
          link: '',
        });
      }
      link = result.next;
    }
    return resume([], {
      kind: 'tie',
      t,
      floor,
      best: [...best],
      overflow,
      link,
      count: expectedCount,
    });
  }

  async function attachments(token, mailboxId, thread, messageId, assertActive) {
    const path = resource(messageId) + '/attachments',
      files = [],
      visited = new Set();
    let url = query(path, { $select: 'id,name,contentType,size,isInline', $top: maxFiles });
    while (url) {
      need(!visited.has(url), 'Microsoft repeated an attachment page.');
      visited.add(url);
      await assertActive?.();
      const { rows, next } = page(await get(token, url, metadataLimit), path, mailboxId);
      const available = maxFiles - files.length;
      for (const file of rows) {
        if (files.length === maxFiles) break;
        const kind = file['@odata.type'],
          size = file.size ?? null;
        need(
          size === null || (Number.isSafeInteger(size) && size >= 0),
          'Invalid Outlook original size.',
        );
        const reason =
          size > maxFile
            ? 'The original exceeds the 10 MiB mailbox attachment limit.'
            : kind === '#microsoft.graph.referenceAttachment'
              ? 'This attachment is a cloud link. Obtain the original from the sender.'
              : kind &&
                  !['#microsoft.graph.fileAttachment', '#microsoft.graph.itemAttachment'].includes(
                    kind,
                  )
                ? 'This Outlook attachment type requires office review.'
                : '';
        files.push({
          id: descriptorId(thread, messageId, file.id),
          sourceMessageId: messageId,
          name: String(file.name || 'attachment').slice(0, 512),
          mime: String(file.contentType || 'application/octet-stream').slice(0, 200),
          size,
          ...(reason && { unsupportedReason: reason }),
        });
      }
      if (files.length === maxFiles && (next || rows.length > available)) {
        files.push({
          id: 'outlook-overflow:' + hash(messageId),
          sourceMessageId: messageId,
          name: 'Additional Outlook originals',
          mime: 'application/octet-stream',
          size: null,
          unsupportedReason:
            'This message has more than 80 attachments. Review the remaining originals in Outlook.',
        });
        break;
      }
      url = next;
    }
    return files;
  }
  async function getReadyThread({
    accessToken,
    mailboxId,
    id,
    excludeMessageIds = [],
    assertActive,
  }) {
    checked(id);
    need(Array.isArray(excludeMessageIds), 'Invalid Outlook snapshot cursor.');
    const excluded = new Set(excludeMessageIds.map(checked)),
      candidates = [],
      visited = new Set();
    const approvedConversation = 'conversationId eq ' + literal(id) + ' and ' + readyFilter;
    const filter =
      'receivedDateTime ne null and ' +
      approvedConversation +
      " and not(categories/any(c:c eq '" +
      PROCESSING_LABEL +
      "'))";
    const projection = { $select: 'id,conversationId,categories,receivedDateTime', $top: 25 };
    const ordered = query(collection, {
      ...projection,
      $filter: filter,
      $orderby: 'receivedDateTime asc',
    });
    let url = ordered;
    while (url && candidates.length <= maxMessages) {
      await assertActive?.();
      need(!visited.has(url), 'Microsoft repeated an Outlook conversation page.');
      visited.add(url);
      let result;
      try {
        result = await get(accessToken, url, metadataLimit);
      } catch (error) {
        if (url !== ordered || ![400, 501].includes(error.status)) throw error;
        // Some Exchange stores decline the combined sort/negation query. A positive
        // category and this exact conversation still restrict discovery to approved mail.
        url = query(collection, { ...projection, $filter: approvedConversation });
        continue;
      }
      const p = page(result, collection, mailboxId);
      for (const row of p.rows) {
        need(row.conversationId === id, 'Microsoft returned a different conversation.');
        const native = checked(row.id);
        if (!excluded.has(native) && eligible(row)) {
          candidates.push(native);
          excluded.add(native);
        }
        if (candidates.length > maxMessages) break;
      }
      url = p.next;
    }
    const messages = [],
      files = [];
    let more = candidates.length > maxMessages;
    for (const native of candidates.slice(0, maxMessages)) {
      await assertActive?.();
      const fields = 'id,conversationId,categories,subject,from,receivedDateTime';
      const path = resource(native);
      let row,
        clipped = false;
      try {
        row = await get(
          accessToken,
          query(path, { $select: fields + ',uniqueBody' }),
          2 * metadataLimit,
        );
      } catch (error) {
        if (error.status === 404) continue;
        if (error.status !== 413) throw error;
        await assertActive?.();
        row = await get(accessToken, query(path, { $select: fields }), metadataLimit);
        clipped = true;
      }
      need(
        row.id === native && row.conversationId === id,
        'Microsoft returned a different conversation.',
      );
      if (!eligible(row)) continue;
      const originals = await attachments(accessToken, mailboxId, id, native, assertActive);
      if (messages.length && files.length + originals.length > maxFiles) {
        more = true;
        break;
      }
      files.push(...originals);
      const current = row.uniqueBody;
      const body =
        current?.contentType?.toLowerCase() === 'html'
          ? currentHtmlBody(current.content)
          : currentMailBody(current?.content);
      messages.push({
        id: native,
        subject: String(row.subject || '').slice(0, 500),
        from: String(row.from?.emailAddress?.address || '').slice(0, 600),
        receivedAt: new Date(instant(row.receivedDateTime)).toISOString(),
        body: body.slice(0, maxBody),
        bodyTruncated: clipped || !current || body.length > maxBody,
      });
    }
    need(
      messages.length || !more,
      'The Ready conversation changed during capture. Retry the remaining Outlook messages.',
    );
    await assertActive?.();
    const first = messages[0],
      body = messages.map((m) => m.body).join('\n\n');
    return {
      id,
      eligible: !!first,
      subject: first?.subject || '',
      from: first?.from || '',
      receivedAt: first?.receivedAt || '',
      body: body.slice(0, maxBody),
      bodyTruncated: messages.some((m) => m.bodyTruncated) || body.length > maxBody,
      messages,
      messageIds: messages.map((m) => m.id),
      attachments: files,
      more,
    };
  }
  const currentMessage = (token, id) =>
    get(
      token,
      query(resource(id), { $select: 'id,conversationId,categories,changeKey' }),
      metadataLimit,
    );
  async function getReadyAttachment({ accessToken, messageId, id, assertActive }) {
    const [source, file] = unpack(messageId, id);
    async function checkOwner() {
      await assertActive?.();
      const row = await currentMessage(accessToken, source);
      need(
        row.id === source && row.conversationId === messageId,
        'The original belongs to a different Outlook conversation.',
      );
      if (!eligible(row))
        throw Object.assign(Error('This original is no longer marked ready in Outlook.'), {
          status: 404,
        });
    }
    await checkOwner();
    await assertActive?.();
    const bytes = await get(
      accessToken,
      resource(source) + '/attachments/' + encodeURIComponent(file) + '/$value',
      maxFile,
      true,
    );
    await checkOwner();
    await assertActive?.();
    return bytes;
  }
  async function markProcessing({ accessToken, id, messageIds, assertActive }) {
    checked(id);
    need(
      Array.isArray(messageIds) && messageIds.length > 0 && messageIds.length <= 100,
      'Choose a valid Outlook message snapshot.',
    );
    const originals = [...new Set(messageIds.map(checked))];
    async function markOne(native) {
      for (let attempt = 0; attempt < 4; attempt++) {
        await assertActive?.();
        let row;
        try {
          row = await currentMessage(accessToken, native);
        } catch (error) {
          if (error.status !== 404) throw error;
          return 0;
        }
        need(
          row.id === native && row.conversationId === id,
          'The message belongs to a different Outlook conversation.',
        );
        if (!eligible(row)) return row.categories.includes(PROCESSING_LABEL) ? 1 : 0;
        const etag = row['@odata.etag'];
        need(
          typeof etag === 'string' && /^(?:W\/)?"[^"\r\n]{1,1024}"$/.test(etag),
          'Outlook did not return a message version for a safe category update.',
        );
        try {
          await assertActive?.();
          const changed = await write(
            accessToken,
            resource(native),
            'PATCH',
            { categories: [...row.categories, PROCESSING_LABEL] },
            { 'If-Match': etag },
          );
          const saved = Array.isArray(changed?.categories)
            ? changed
            : await currentMessage(accessToken, native);
          need(
            saved.id === native &&
              saved.conversationId === id &&
              categories(saved).includes(PROCESSING_LABEL),
            'Outlook did not confirm the processing category.',
          );
          return 1;
        } catch (error) {
          if (![409, 412].includes(error.status)) throw error;
        }
      }
      throw Error('Outlook categories changed concurrently. Retry the processing stamp.');
    }
    let marked = 0;
    // Exchange allows up to four concurrent requests per mailbox. Finish the current
    // group before returning an error; a retry observes each message's saved categories.
    for (let i = 0; i < originals.length; i += 4) {
      const results = await Promise.allSettled(originals.slice(i, i + 4).map(markOne));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        marked += result.value;
      }
    }
    return { marked };
  }
  return { mailbox, listReady, getReadyThread, getReadyAttachment, markProcessing };
}
