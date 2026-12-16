import { createHash } from 'node:crypto';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GRAPH = 'https://graph.microsoft.com/v1.0/me';
const GOOGLE_READ = 'https://www.googleapis.com/auth/gmail.readonly';
const GRAPH_SCOPES =
  'https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/User.Read offline_access';
const PAGE_SIZE = 10;
const MAX_FILES = 80;
const BODY_LIMIT = 64 * 1024;
const FILE_LIMIT = 10 * 1024 * 1024;
const JSON_LIMIT = Math.ceil(FILE_LIMIT / 3) * 4 + 1024 * 1024;
const SMALL_JSON = 512 * 1024;

function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}
function withinLimit(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 413 });
}
function checkedId(id) {
  requireValue(
    typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 2048 &&
      !/[\x00-\x1f\x7f]/.test(id) &&
      id !== '.' &&
      id !== '..',
    'Invalid mailbox resource ID.',
  );
  return id;
}
export function mailboxFolder(provider, value = '') {
  const folder = String(value || (provider === 'google' ? 'INBOX' : 'inbox')).trim();
  requireValue(folder.length <= 512, 'Enter a shorter mailbox folder or label ID.');
  if (/^to:/i.test(folder)) {
    const address = folder.slice(3).toLowerCase();
    requireValue(
      provider === 'google' &&
        address.length <= 254 &&
        !address.includes('..') &&
        /^[a-z0-9][a-z0-9._-]*\+[a-z0-9][a-z0-9._-]*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
          address,
        ),
      'Enter a tagged Google recipient such as firm+valuation@example.com.',
    );
    return 'to:' + address;
  }
  return provider === 'google' && folder.toLowerCase() === 'inbox' ? 'INBOX' : checkedId(folder);
}
export function mailRecipient(provider, folder) {
  const source = mailboxFolder(provider, folder);
  return source.startsWith('to:') ? source.slice(3) : '';
}
function query(base, params) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params))
    if (value != null && value !== '') url.searchParams.set(key, value);
  return url.href;
}
function graphPage(value, collection) {
  if (!value) return '';
  let url;
  try {
    url = new URL(value);
  } catch {
    /* The error below is safe for the admin to see. */
  }
  requireValue(
    typeof value === 'string' &&
      value.length <= 8192 &&
      url?.origin === 'https://graph.microsoft.com' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname.startsWith('/v1.0/') &&
      url.pathname.toLowerCase().endsWith('/' + collection),
    'Invalid Microsoft mail page continuation.',
  );
  return url.href;
}
function iso(value) {
  const date = new Date(value);
  requireValue(
    value != null && value !== '' && Number.isFinite(date.getTime()),
    'The mailbox supplied an invalid received date.',
  );
  return date.toISOString();
}
function attachment(id, name, mime, size, unsupportedReason = '') {
  requireValue(
    (Number.isSafeInteger(size) && size >= 0) || size == null,
    'The mailbox supplied an invalid attachment size.',
  );
  return {
    id: checkedId(id),
    name: String(name || 'attachment').slice(0, 512),
    mime: String(mime || 'application/octet-stream').slice(0, 200),
    size: size ?? null,
    ...(size > FILE_LIMIT
      ? { unsupportedReason: 'The original exceeds the 10 MiB mailbox attachment limit.' }
      : unsupportedReason
        ? { unsupportedReason }
        : {}),
  };
}
const overflow = () =>
  attachment(
    'excess:attachments',
    'Additional email attachments',
    '',
    null,
    'This email exceeds 80 attachments. Review the remaining originals in the mailbox.',
  );
function gmailParts(payload) {
  const entries = [];
  const queue = payload ? [payload] : [];
  while (queue.length) {
    const part = queue.pop();
    entries.push(part);
    withinLimit(entries.length <= 2000, 'This message has too many MIME parts to read.');
    if (Array.isArray(part.parts)) {
      withinLimit(part.parts.length <= 2000, 'This message has too many MIME parts to read.');
      for (let n = part.parts.length - 1; n >= 0; n--) queue.push(part.parts[n]);
    }
  }
  return entries;
}
const header = (part, name) =>
  part?.headers?.find((h) => h.name?.toLowerCase() === name)?.value || '';
function gmailFile(part) {
  return !!(part.filename || /(^|;)\s*attachment\b/i.test(header(part, 'content-disposition')));
}
function textOfHtml(value) {
  const source = String(value || '');
  let offset = 0,
    hidden = '',
    text = '';
  // Mail is untrusted. Consume each tag once, including malformed or unclosed markup.
  for (const match of source.matchAll(/<[^<>]*>/g)) {
    if (!hidden) text += source.slice(offset, match.index);
    const name = /^<\s*(\/?[a-z]+)/i.exec(match[0])?.[1].toLowerCase();
    if (name === '/' + hidden) hidden = '';
    else if (!hidden && (name === 'script' || name === 'style')) hidden = name;
    else if (!hidden && /^(?:br|\/p|\/div|\/tr|\/li)$/.test(name)) text += '\n';
    offset = match.index + match[0].length;
    if (text.length > BODY_LIMIT * 6) break;
  }
  if (!hidden && text.length <= BODY_LIMIT * 6) text += source.slice(offset);
  return text.replace(
    /&(amp|lt|gt|nbsp|quot|#39);/gi,
    (_, e) => ({ amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', '#39': "'" })[e.toLowerCase()],
  );
}
function decoded(value, limit) {
  if (typeof value !== 'string')
    throw Object.assign(new Error('The original attachment is unavailable.'), { status: 404 });
  withinLimit(
    value.length <= Math.ceil(limit / 3) * 4 + 4,
    'The original attachment exceeds the download size limit.',
  );
  if (!/^[A-Za-z0-9_+\/-]*={0,2}$/.test(value) || value.replace(/=+$/, '').length % 4 === 1)
    throw Object.assign(new Error('The original attachment is malformed.'), { status: 422 });
  const bytes = Buffer.from(value, 'base64url');
  withinLimit(bytes.length <= limit, 'The mailbox original exceeds the download size limit.');
  return bytes;
}
function gmailMessage(raw) {
  const parts = gmailParts(raw.payload),
    files = [],
    plain = [],
    html = [];
  for (const part of parts) {
    if (gmailFile(part)) {
      if (files.length > MAX_FILES) continue;
      if (files.length === MAX_FILES) {
        files.push(overflow());
        continue;
      }
      const inline = 'part:' + (part.partId || 'root');
      const available = part.body?.attachmentId || typeof part.body?.data === 'string';
      files.push(
        attachment(
          part.body?.attachmentId || inline,
          part.filename,
          part.mimeType,
          part.body?.size,
          available ? '' : 'The original is unavailable in this email.',
        ),
      );
    } else if (
      part.body?.data &&
      (part.mimeType === 'text/plain' || part.mimeType === 'text/html')
    ) {
      const value = Buffer.from(part.body.data, 'base64url').toString('utf8');
      (part.mimeType === 'text/plain' ? plain : html).push(value);
    }
  }
  const body = plain.length
    ? plain.join('\n')
    : html.length
      ? textOfHtml(html.join('\n'))
      : String(raw.snippet || '');
  const milliseconds = /^\d{1,16}$/.test(String(raw.internalDate)) ? Number(raw.internalDate) : NaN;
  const received = Number.isFinite(new Date(milliseconds).getTime()) ? iso(milliseconds) : '';
  return {
    id: checkedId(raw.id),
    subject: header(raw.payload, 'subject').slice(0, 4096),
    from: header(raw.payload, 'from').slice(0, 1024),
    received,
    receivedAt: received,
    body: body.slice(0, BODY_LIMIT),
    bodyTruncated: body.length > BODY_LIMIT || (!plain.length && !html.length && !!raw.snippet),
    attachments: files,
  };
}
function microsoftMailbox(env) {
  const tenant = env.APPRAISE_MICROSOFT_TENANT || 'common';
  requireValue(
    /^(common|organizations|consumers|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(tenant),
    'Check the Microsoft directory ID in the Forge environment.',
  );
  return 'https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0';
}

export function makeMailProvider({ fetch: fetcher = globalThis.fetch, env = process.env } = {}) {
  function settings(provider) {
    if (provider === 'google')
      return {
        id: env.APPRAISE_GOOGLE_CLIENT_ID,
        secret: env.APPRAISE_GOOGLE_CLIENT_SECRET,
        authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
        token: 'https://oauth2.googleapis.com/token',
        scope: GOOGLE_READ,
      };
    requireValue(provider === 'microsoft', 'Choose Google or Microsoft for mailbox intake.');
    const base = microsoftMailbox(env);
    return {
      id: env.APPRAISE_MICROSOFT_CLIENT_ID,
      secret: env.APPRAISE_MICROSOFT_CLIENT_SECRET,
      authorize: base + '/authorize',
      token: base + '/token',
      scope: GRAPH_SCOPES,
    };
  }
  const ready = (name) => {
    const cfg = settings(name);
    return !!(cfg.id && cfg.secret);
  };
  async function request(url, options, limit, asBytes = false) {
    let response;
    try {
      response = await fetcher(url, { ...options, redirect: 'error' });
    } catch {
      throw Error('The mailbox provider could not be reached. Retry the connection.');
    }
    if (!response.ok) {
      const error = new Error('The mailbox provider returned HTTP ' + response.status + '.');
      error.status = response.status;
      // The mailbox server can include private text in error descriptions. Keep only the machine code.
      if (options.method === 'POST' && response.status === 400) {
        const detail = await response.json().catch(() => ({}));
        if (detail.error === 'invalid_grant') error.code = 'invalid_grant';
      }
      throw error;
    }
    const length = Number(response.headers?.get('content-length'));
    withinLimit(
      !length || length <= limit,
      'The mailbox response exceeds the download size limit.',
    );
    const chunks = [];
    let total = 0;
    if (response.body?.[Symbol.asyncIterator]) {
      for await (const chunk of response.body) {
        total += chunk.length;
        withinLimit(total <= limit, 'The mailbox response exceeds the download size limit.');
        chunks.push(Buffer.from(chunk));
      }
    } else {
      const bytes = Buffer.from(await response.arrayBuffer());
      withinLimit(bytes.length <= limit, 'The mailbox response exceeds the download size limit.');
      chunks.push(bytes);
    }
    const bytes = Buffer.concat(chunks);
    if (asBytes) return bytes;
    try {
      return JSON.parse(bytes.toString('utf8'));
    } catch {
      throw Error('The mailbox provider returned unreadable data.');
    }
  }
  function authorizationUrl({ provider, redirectUri, state, verifier }) {
    const cfg = settings(provider);
    requireValue(
      ready(provider),
      'Configure the OAuth client for this mailbox provider in the Forge environment.',
    );
    return query(cfg.authorize, {
      client_id: cfg.id,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: cfg.scope,
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      ...(provider === 'google'
        ? { access_type: 'offline', prompt: 'consent select_account' }
        : { prompt: 'select_account', response_mode: 'query' }),
    });
  }
  async function tokens(provider, params) {
    const cfg = settings(provider);
    requireValue(
      ready(provider),
      'Configure the OAuth client for this mailbox provider in the Forge environment.',
    );
    const body = new URLSearchParams({ client_id: cfg.id, client_secret: cfg.secret, ...params });
    const raw = await request(
      cfg.token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      },
      SMALL_JSON,
    );
    requireValue(
      typeof raw.access_token === 'string' &&
        raw.access_token &&
        Number.isFinite(Number(raw.expires_in)) &&
        Number(raw.expires_in) > 0 &&
        (!raw.token_type || raw.token_type.toLowerCase() === 'bearer'),
      'The mailbox provider returned an incomplete authorization.',
    );
    if (typeof raw.scope === 'string') {
      const scopes = raw.scope.split(/\s+/);
      const readable =
        provider === 'google'
          ? scopes.includes(GOOGLE_READ)
          : scopes.some((s) => /^(?:https:\/\/graph\.microsoft\.com\/)?Mail\.Read$/i.test(s));
      if (!readable)
        throw Object.assign(
          new Error('The connected account has not granted read-only mailbox access.'),
          { code: 'invalid_grant' },
        );
    }
    return {
      accessToken: raw.access_token,
      refreshToken: raw.refresh_token || '',
      expiresIn: Number(raw.expires_in),
    };
  }
  const exchange = ({ provider, redirectUri, code, verifier }) =>
    tokens(provider, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
  const refresh = ({ provider, refreshToken }) =>
    tokens(provider, { grant_type: 'refresh_token', refresh_token: refreshToken });
  function mailGet(provider, accessToken, url, limit = SMALL_JSON, asBytes = false) {
    settings(provider);
    return request(
      url,
      {
        headers: {
          Authorization: 'Bearer ' + accessToken,
          ...(provider === 'microsoft'
            ? { Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
            : {}),
        },
      },
      limit,
      asBytes,
    );
  }
  async function mailbox({ provider, accessToken, folder }) {
    const read = (url) => mailGet(provider, accessToken, url);
    if (provider === 'google') {
      const profile = await read(GMAIL + '/profile');
      const address = String(profile.emailAddress || '')
        .trim()
        .toLowerCase();
      requireValue(
        address && address.length <= 320,
        'Google did not identify the connected mailbox.',
      );
      const source = mailboxFolder(provider, folder),
        recipient = mailRecipient(provider, source);
      if (recipient)
        requireValue(
          recipient.replace(/\+[^@]+@/, '@') === address,
          'Connect the Google account whose primary address matches this tagged recipient.',
        );
      else if (source !== 'INBOX') await read(GMAIL + '/labels/' + encodeURIComponent(source));
      return { id: address, address };
    }
    const profile = await read(query(GRAPH, { $select: 'id,mail,userPrincipalName' }));
    await read(
      query(GRAPH + '/mailFolders/' + encodeURIComponent(mailboxFolder(provider, folder)), {
        $select: 'id',
      }),
    );
    return {
      id: checkedId(profile.id),
      address: String(profile.mail || profile.userPrincipalName || '').slice(0, 320),
    };
  }
  async function listMessages({ provider, accessToken, folder, after, before, pageToken = '' }) {
    const start = iso(after),
      end = iso(before);
    requireValue(start < end, 'The mailbox polling window is invalid.');
    const folderId = mailboxFolder(provider, folder);
    if (provider === 'google') {
      requireValue(
        typeof pageToken === 'string' && pageToken.length <= 4096,
        'Invalid Gmail page continuation.',
      );
      // Gmail's date predicates use whole seconds. The intake worker tests the exact timestamp.
      const from = Math.floor(Date.parse(start) / 1000) - 1,
        to = Math.ceil(Date.parse(end) / 1000);
      const recipient = mailRecipient(provider, folderId);
      const url = query(GMAIL + '/messages', {
        labelIds: recipient ? '' : folderId,
        q: (recipient ? 'deliveredto:' + recipient + ' ' : '') + 'after:' + from + ' before:' + to,
        maxResults: PAGE_SIZE,
        pageToken,
      });
      const page = await mailGet(provider, accessToken, url);
      requireValue(
        (page.messages || []).length <= PAGE_SIZE &&
          (!page.nextPageToken || page.nextPageToken.length <= 4096),
        'Gmail returned an invalid result page.',
      );
      return {
        ids: (page.messages || []).map((m) => checkedId(m.id)),
        nextPageToken: page.nextPageToken || '',
      };
    }
    const endpoint = GRAPH + '/mailFolders/' + encodeURIComponent(folderId) + '/messages';
    const url =
      graphPage(pageToken, 'messages') ||
      query(endpoint, {
        $select: 'id',
        $top: PAGE_SIZE,
        $filter: 'receivedDateTime ge ' + start + ' and receivedDateTime lt ' + end,
        $orderby: 'receivedDateTime asc',
      });
    const page = await mailGet(provider, accessToken, url);
    requireValue(
      Array.isArray(page.value) && page.value.length <= PAGE_SIZE,
      'Microsoft returned an invalid result page.',
    );
    return {
      ids: page.value.map((m) => checkedId(m.id)),
      nextPageToken: graphPage(page['@odata.nextLink'], 'messages'),
    };
  }
  const gmailRaw = (token, id) =>
    mailGet(
      'google',
      token,
      query(GMAIL + '/messages/' + encodeURIComponent(checkedId(id)), { format: 'full' }),
      JSON_LIMIT,
    );
  async function getMessage({ provider, accessToken, id, folder }) {
    if (provider === 'google') {
      const target = mailRecipient(provider, folder),
        endpoint = GMAIL + '/messages/' + encodeURIComponent(checkedId(id));
      const matches = (raw) =>
        !target || header(raw.payload, 'delivered-to').trim().toLowerCase() === target;
      const excluded = { id, eligible: false };
      let verified = !target;
      try {
        if (target) {
          const meta = await mailGet(
            provider,
            accessToken,
            query(endpoint, {
              format: 'metadata',
              metadataHeaders: 'Delivered-To',
              fields: 'id,payload/headers',
            }),
          );
          if (meta.id !== id || !matches(meta)) return excluded;
          verified = true;
        }
        const raw = await gmailRaw(accessToken, id);
        requireValue(raw.id === id, 'Gmail returned a different message.');
        if (!matches(raw)) return excluded;
        return target ? { ...gmailMessage(raw), eligible: true } : gmailMessage(raw);
      } catch (error) {
        if (target && (error.status === 404 || (!verified && [413, 422].includes(error.status))))
          return excluded;
        if (error.status !== 413) throw error;
        // Keep a triage ticket even when the original MIME structure exceeds one bounded read.
        const raw = await mailGet(
          provider,
          accessToken,
          query(endpoint, {
            format: 'metadata',
            fields: 'id,internalDate,snippet,payload/headers',
          }),
        );
        requireValue(raw.id === id, 'Gmail returned a different message.');
        if (!matches(raw)) return excluded;
        return {
          ...gmailMessage(raw),
          ...(target ? { eligible: true } : {}),
          bodyTruncated: true,
          attachments: [
            attachment(
              'excess:message',
              'Original email and attachments',
              '',
              null,
              'Review the full MIME message and its originals in Gmail.',
            ),
          ],
        };
      }
    }
    const endpoint = GRAPH + '/messages/' + encodeURIComponent(checkedId(id));
    const read = (url, limit) => mailGet(provider, accessToken, url, limit);
    let m,
      truncated = false;
    try {
      m = await read(
        query(endpoint, { $select: 'id,subject,from,receivedDateTime,body' }),
        JSON_LIMIT,
      );
    } catch (error) {
      if (error.status !== 413) throw error;
      m = await read(query(endpoint, { $select: 'id,subject,from,receivedDateTime,bodyPreview' }));
      truncated = true;
    }
    requireValue(m.id === id, 'Microsoft returned a different message.');
    const files = [],
      visited = new Set();
    let url = query(endpoint + '/attachments', {
      $select: 'id,name,contentType,size,isInline',
      $top: MAX_FILES,
    });
    while (url) {
      requireValue(
        !visited.has(url) && visited.size < 20,
        'Microsoft returned repeated attachment pages.',
      );
      visited.add(url);
      const page = await read(url);
      requireValue(Array.isArray(page.value), 'Microsoft returned an invalid attachment page.');
      const overLimit = page.value.length > MAX_FILES - files.length;
      for (const file of page.value) {
        if (files.length >= MAX_FILES) break;
        const type = file['@odata.type'];
        const reason =
          type === '#microsoft.graph.referenceAttachment'
            ? 'This attachment is a cloud link. Obtain the original from the sender.'
            : type &&
                !['#microsoft.graph.fileAttachment', '#microsoft.graph.itemAttachment'].includes(
                  type,
                )
              ? 'This Outlook attachment type requires office review.'
              : '';
        files.push(attachment(file.id, file.name, file.contentType, file.size, reason));
      }
      url = graphPage(page['@odata.nextLink'], 'attachments');
      if (files.length === MAX_FILES && (url || overLimit)) {
        files.push(overflow());
        break;
      }
    }
    const received = Number.isFinite(Date.parse(m.receivedDateTime)) ? iso(m.receivedDateTime) : '';
    const body =
      m.body?.contentType?.toLowerCase() === 'html'
        ? textOfHtml(m.body.content)
        : String(m.body?.content || m.bodyPreview || '');
    return {
      id,
      subject: String(m.subject || '').slice(0, 4096),
      from: String(m.from?.emailAddress?.address || '').slice(0, 1024),
      received,
      receivedAt: received,
      body: body.slice(0, BODY_LIMIT),
      bodyTruncated: truncated || body.length > BODY_LIMIT,
      attachments: files,
    };
  }
  async function getAttachment({ provider, accessToken, messageId, id }) {
    const message = encodeURIComponent(checkedId(messageId)),
      part = encodeURIComponent(checkedId(id));
    if (provider === 'google') {
      if (id.startsWith('part:')) {
        const raw = await gmailRaw(accessToken, messageId);
        requireValue(raw.id === messageId, 'Gmail returned a different message.');
        const original = gmailParts(raw.payload).find(
          (p) => gmailFile(p) && 'part:' + (p.partId || 'root') === id,
        );
        if (!original || typeof original.body?.data !== 'string')
          throw Object.assign(new Error('The inline Gmail attachment is unavailable.'), {
            status: 404,
          });
        return decoded(original.body.data, FILE_LIMIT);
      }
      const original = await mailGet(
        provider,
        accessToken,
        GMAIL + '/messages/' + message + '/attachments/' + part,
        JSON_LIMIT,
      );
      const bytes = decoded(original.data, FILE_LIMIT);
      if (original.size != null && original.size !== bytes.length)
        throw Object.assign(new Error('The original Gmail attachment is incomplete.'), {
          status: 422,
        });
      return bytes;
    }
    return mailGet(
      provider,
      accessToken,
      GRAPH + '/messages/' + message + '/attachments/' + part + '/$value',
      FILE_LIMIT,
      true,
    );
  }
  return {
    ready,
    authorizationUrl,
    exchange,
    refresh,
    mailbox,
    listMessages,
    getMessage,
    getAttachment,
  };
}
