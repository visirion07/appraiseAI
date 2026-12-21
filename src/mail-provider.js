import { createHash } from 'node:crypto';
import { makeGmailQueue } from './gmail-queue.js';
import { makeOutlookQueue } from './outlook-queue.js';
import { currentMailBody, currentHtmlBody } from './mail-text.js';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GOOGLE_MODIFY = 'https://www.googleapis.com/auth/gmail.modify';
const GRAPH_SCOPES =
  'https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/User.Read offline_access';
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
function query(base, params) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params))
    if (value != null && value !== '') url.searchParams.set(key, value);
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
    if (
      !gmailFile(part) &&
      /^multipart\//i.test(part.mimeType || '') &&
      Array.isArray(part.parts)
    ) {
      withinLimit(part.parts.length <= 2000, 'This message has too many MIME parts to read.');
      for (let n = part.parts.length - 1; n >= 0; n--) queue.push(part.parts[n]);
    }
  }
  return entries;
}
const header = (part, name) =>
  part?.headers?.find((h) => h.name?.toLowerCase() === name)?.value || '';
function attachedMessage(part) {
  return /^(?:message\/|multipart\/digest\b)/i.test(part.mimeType || '');
}
function gmailFile(part) {
  return (
    attachedMessage(part) ||
    !!(part.filename || /(^|;)\s*attachment\b/i.test(header(part, 'content-disposition')))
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
      const available =
        part.body?.attachmentId ||
        (attachedMessage(part) ? !!part.body?.data : typeof part.body?.data === 'string');
      files.push(
        attachment(
          part.body?.attachmentId || inline,
          part.filename || (attachedMessage(part) ? 'attached-message.eml' : ''),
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
  // Plain-text alternatives can flatten a quoted HTML thread. An available HTML
  // alternative, even an empty one, retains the author's reply boundaries.
  const body = html.length ? currentHtmlBody(html.join('\n')) : currentMailBody(plain.join('\n'));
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
        scope: GOOGLE_MODIFY,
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
  async function request(url, options, limit, asBytes = false, allowEmpty = false) {
    let response;
    try {
      response = await fetcher(url, { ...options, redirect: 'error' });
    } catch {
      throw Object.assign(Error('The mailbox provider could not be reached. Retry the connection.'), {
        mailReason: 'network',
      });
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
    if (allowEmpty && !bytes.length) return null;
    try {
      return JSON.parse(bytes.toString('utf8'));
    } catch {
      throw Object.assign(Error('The mailbox provider returned unreadable data.'), {
        mailReason: bytes.length ? 'invalid_json' : 'empty_json',
        status: response.status,
      });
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
    // A new connection must prove that the user actually granted the tag-writing scope.
    // An OAuth refresh response may omit unchanged scopes after the initial grant was proven.
    if (typeof raw.scope === 'string' || params.grant_type === 'authorization_code') {
      const scopes = String(raw.scope || '').split(/\s+/);
      const approved =
        provider === 'google'
          ? scopes.includes(GOOGLE_MODIFY)
          : scopes.some((s) => /^(?:https:\/\/graph\.microsoft\.com\/)?Mail\.ReadWrite$/i.test(s));
      if (!approved)
        throw Object.assign(
          Error('Grant mailbox access to read Ready threads and apply the Processing tag.'),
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
    const expected =
      provider === 'google' ? 'https://gmail.googleapis.com' : 'https://graph.microsoft.com';
    requireValue(new URL(url).origin === expected, 'Invalid mailbox provider endpoint.');
    return request(
      url,
      {
        headers: {
          Authorization: 'Bearer ' + accessToken,
          ...(provider === 'microsoft'
            ? { Prefer: 'IdType="ImmutableId", outlook.body-content-type="html"' }
            : {}),
        },
      },
      limit,
      asBytes,
    );
  }
  function write(provider, token, target, method, body, extraHeaders = {}) {
    const origin =
      provider === 'google' ? 'https://gmail.googleapis.com' : 'https://graph.microsoft.com';
    requireValue(new URL(target).origin === origin, 'Invalid provider tag endpoint.');
    return request(
      target,
      {
        method,
        headers: {
          ...extraHeaders,
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          ...(provider === 'microsoft'
            ? { Prefer: 'IdType="ImmutableId", outlook.body-content-type="html"' }
            : {}),
        },
        body: JSON.stringify(body),
      },
      SMALL_JSON,
      false,
      true,
    );
  }
  const googleQueue = makeGmailQueue({
    get: (token, target, limit) => mailGet('google', token, target, limit),
    write: (token, target, method, body) => write('google', token, target, method, body),
    parseMessage: gmailMessage,
    readAttachment: getGmailOriginal,
  });
  const outlookQueue = makeOutlookQueue({
    get: (token, target, limit, asBytes) => mailGet('microsoft', token, target, limit, asBytes),
    write: (token, target, method, body, headers) =>
      write('microsoft', token, target, method, body, headers),
  });
  function queueFor(provider) {
    requireValue(
      ['google', 'microsoft'].includes(provider),
      'Choose a supported mailbox provider.',
    );
    return provider === 'google' ? googleQueue : outlookQueue;
  }
  const gmailRaw = (token, id) =>
    mailGet(
      'google',
      token,
      query(GMAIL + '/messages/' + encodeURIComponent(checkedId(id)), { format: 'full' }),
      JSON_LIMIT,
    );
  // This is private to the Ready adapter, which checks the owning message's queue labels
  // and thread before reading any bytes and again before returning them to the worker.
  async function getGmailOriginal({ accessToken, messageId, id }) {
    const message = encodeURIComponent(checkedId(messageId));
    if (id.startsWith('part:')) {
      const raw = await gmailRaw(accessToken, messageId);
      requireValue(raw.id === messageId, 'Gmail returned a different message.');
      const part = gmailParts(raw.payload).find(
        (p) => gmailFile(p) && 'part:' + (p.partId || 'root') === id,
      );
      if (!part || typeof part.body?.data !== 'string')
        throw Object.assign(Error('The inline Gmail attachment is unavailable.'), { status: 404 });
      return decoded(part.body.data, FILE_LIMIT);
    }
    const part = encodeURIComponent(checkedId(id));
    const original = await mailGet(
      'google',
      accessToken,
      GMAIL + '/messages/' + message + '/attachments/' + part,
      JSON_LIMIT,
    );
    const bytes = decoded(original.data, FILE_LIMIT);
    if (original.size != null && original.size !== bytes.length)
      throw Object.assign(Error('The original Gmail attachment is incomplete.'), { status: 422 });
    return bytes;
  }
  return {
    ready,
    authorizationUrl,
    exchange,
    refresh,
    mailbox: (input) => queueFor(input.provider).mailbox(input),
    listReady: (input) => queueFor(input.provider).listReady(input),
    getReadyThread: (input) => queueFor(input.provider).getReadyThread(input),
    getReadyAttachment: (input) => queueFor(input.provider).getReadyAttachment(input),
    markProcessing: (input) => queueFor(input.provider).markProcessing(input),
  };
}
