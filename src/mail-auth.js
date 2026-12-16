import { createHash, randomBytes } from 'node:crypto';
import { READY_LABEL, TAGGED_WORKFLOW } from './mail-tags.js';

const CONSENT_MS = 10 * 60 * 1000;
const LEASE_MS = 90 * 1000;
const INVALID =
  'This mailbox authorization has expired, changed or already been used. Start a new connection in Jira.';
const unique = () => randomBytes(32).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const grantKey = (project) => 'mail-grant:' + project + ':' + unique();
function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}
function projectKey(projectId) {
  requireValue(
    typeof projectId === 'string' && /^\d{1,30}$/.test(projectId),
    'A Jira project is required to connect a mailbox.',
  );
  return 'mail-auth:' + projectId;
}

// Admin checks belong to the caller. Only finish() is called from the public web trigger.
// Ordinary records carry the current grant reference. Tokens and PKCE verifiers live in the secret store.
export function makeMailAuth({ provider, store, secrets, callbackUrl, now = Date.now }) {
  const time = () => new Date(now()).getTime();
  async function redirect() {
    const uri = typeof callbackUrl === 'function' ? await callbackUrl() : callbackUrl;
    let url;
    try {
      url = new URL(uri);
    } catch {
      /* Return a setup error without displaying the URL. */
    }
    requireValue(
      url?.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash,
      'Configure the HTTPS Forge mailbox callback before connecting.',
    );
    return url.href;
  }
  async function edit(projectId, update) {
    const key = projectKey(projectId);
    for (let attempt = 0; attempt < 5; attempt++) {
      const record = await store.read(key);
      const previous = record?.data || {};
      const next = update(previous);
      if (!next) return { previous, published: false };
      try {
        await store.write(key, record?.revision || 0, next);
        return { previous, published: true };
      } catch (error) {
        if (attempt === 4 || !/Another update arrived/i.test(error.message)) throw error;
      }
    }
  }
  const read = async (projectId) => (await store.read(projectKey(projectId)))?.data || {};
  async function cleanup(...keys) {
    for (const key of new Set(keys.filter(Boolean))) await secrets.deleteSecret(key);
  }
  async function connection(projectId) {
    const { active, pending, needsReconnect } = await read(projectId);
    const connected = !!active?.grant && active.workflow === TAGGED_WORKFLOW;
    const awaiting = pending?.workflow === TAGGED_WORKFLOW && pending.expiresAt > time();
    const route = connected ? active : awaiting ? pending : active;
    return {
      connected,
      pending: awaiting,
      needsReconnect: !!needsReconnect || (!!active?.grant && !connected),
      provider: route?.provider || '',
      folder: route?.workflow === TAGGED_WORKFLOW ? READY_LABEL : '',
      ownerId: route?.ownerId || '',
      mailboxId: active?.mailboxId || '',
      mailboxAddress: active?.mailboxAddress || '',
      connectionId: active?.connectionId || '',
      connectedAt: active?.connectedAt || '',
    };
  }
  async function status(projectId) {
    return {
      ...(await connection(projectId)),
      ready: { google: provider.ready('google'), microsoft: provider.ready('microsoft') },
      callbackUrl: await redirect(),
    };
  }
  async function start(projectId, config) {
    projectKey(projectId);
    const name = config.provider;
    requireValue(
      ['google', 'microsoft'].includes(name) && provider.ready(name),
      'Configure the chosen mailbox OAuth client in the Forge environment.',
    );
    const redirectUri = await redirect();
    const state = projectId + '.' + unique(),
      id = hash(state);
    const verifier = unique(),
      proof = 'mail-proof:' + projectId + ':' + id;
    const expiresAt = time() + CONSENT_MS;
    const url = provider.authorizationUrl({ provider: name, redirectUri, state, verifier });
    await secrets.setSecret(proof, verifier, { ttl: { unit: 'MINUTES', value: 10 } });
    let change;
    try {
      change = await edit(projectId, (current) => {
        if (config.exclusive)
          requireValue(
            !(current.active?.grant && current.active.workflow === TAGGED_WORKFLOW) &&
              !(
                current.pending?.workflow === TAGGED_WORKFLOW && current.pending.expiresAt > time()
              ),
            'Disconnect the current mailbox or cancel its pending authorization first.',
          );
        return {
          ...current,
          pending: {
            id,
            proof,
            provider: name,
            workflow: TAGGED_WORKFLOW,
            redirectUri,
            expiresAt,
            ownerId: config.ownerId || '',
          },
        };
      });
    } catch (error) {
      if ((await read(projectId)).pending?.id !== id) await cleanup(proof);
      throw error;
    }
    // A prior authorized mailbox remains active until a replacement finishes consent.
    await cleanup(change.previous.pending?.proof);
    return { url, expiresAt: new Date(expiresAt).toISOString(), callbackUrl: redirectUri };
  }
  async function finish({ state, code, error }, beforeActivate = async () => {}) {
    requireValue(typeof state === 'string' && /^\d{1,30}\.[A-Za-z0-9_-]{43}$/.test(state), INVALID);
    const projectId = state.split('.')[0],
      id = hash(state);
    // Claim before any provider request. Project and provider are obtained from the winning state.
    const claim = await edit(projectId, (current) => {
      const p = current.pending;
      requireValue(
        p?.id === id && p.workflow === TAGGED_WORKFLOW && !p.claimed && p.expiresAt > time(),
        INVALID,
      );
      return { ...current, pending: { ...p, claimed: true } };
    });
    const p = claim.previous.pending;
    const grant = grantKey(projectId);
    async function assertPending() {
      const { pending } = await read(projectId);
      requireValue(pending?.id === id && pending.claimed && pending.expiresAt > time(), INVALID);
      await beforeActivate(projectId, p.ownerId);
    }
    try {
      requireValue(
        !error && typeof code === 'string' && code.length && code.length <= 8192,
        'Mailbox consent was declined or incomplete. Start again in Jira.',
      );
      const verifier = await secrets.getSecret(p.proof);
      requireValue(typeof verifier === 'string' && verifier, INVALID);
      await assertPending();
      const result = await provider.exchange({
        provider: p.provider,
        redirectUri: p.redirectUri,
        code,
        verifier,
      });
      requireValue(
        result.refreshToken,
        'The mailbox provider did not grant offline access. Reconnect and grant mailbox consent.',
      );
      await assertPending();
      const identity = await provider.mailbox({
        provider: p.provider,
        accessToken: result.accessToken,
        workflow: TAGGED_WORKFLOW,
        assertActive: assertPending,
      });
      requireValue(
        identity.queue?.readyId &&
          identity.queue.processingId &&
          identity.queue.readyId !== identity.queue.processingId,
        'The mailbox tags could not be prepared. Reconnect the mailbox and try again.',
      );
      await assertPending();
      const connectedAt = new Date(time()).toISOString(),
        connectionId = unique();
      await secrets.setSecret(grant, { ...result, expiresAt: time() + result.expiresIn * 1000 });
      const change = await edit(projectId, (current) => {
        requireValue(
          current.pending?.id === id &&
            current.pending.claimed &&
            current.pending.expiresAt > time(),
          INVALID,
        );
        return {
          active: {
            connectionId,
            provider: p.provider,
            folder: READY_LABEL,
            workflow: TAGGED_WORKFLOW,
            queue: identity.queue,
            mailboxId: identity.id,
            mailboxAddress: identity.address,
            connectedAt,
            grant,
            ownerId: p.ownerId,
          },
          pending: null,
          needsReconnect: false,
        };
      });
      await cleanup(change.previous.active?.grant);
      return {
        projectId,
        connectionId,
        connectedAt,
        provider: p.provider,
        folder: READY_LABEL,
        mailboxId: identity.id,
        mailboxAddress: identity.address,
      };
    } catch (cause) {
      // A new consent or a disconnect wins even if the provider finishes a slow network request.
      if ((await read(projectId)).active?.grant !== grant) await cleanup(grant);
      await edit(projectId, (current) =>
        current.pending?.id === id ? { ...current, pending: null } : null,
      );
      throw cause;
    } finally {
      await cleanup(p.proof);
    }
  }
  async function disconnect(projectId) {
    const change = await edit(projectId, () => ({
      active: null,
      pending: null,
      needsReconnect: false,
    }));
    await cleanup(change.previous.active?.grant, change.previous.pending?.proof);
    return { connected: false, connectionId: change.previous.active?.connectionId || '' };
  }
  async function isActive(projectId, connectionId, ownerId) {
    const { active } = await read(projectId);
    return (
      !!active?.grant &&
      active.workflow === TAGGED_WORKFLOW &&
      active.connectionId === connectionId &&
      (ownerId === undefined || active.ownerId === ownerId)
    );
  }
  function accessView(active, token) {
    return {
      provider: active.provider,
      folder: READY_LABEL,
      queue: active.queue,
      mailboxId: active.mailboxId,
      mailboxAddress: active.mailboxAddress,
      connectedAt: active.connectedAt,
      connectionId: active.connectionId,
      accessToken: token,
      ownerId: active.ownerId || '',
    };
  }
  async function access(projectId, { forceRefresh = false } = {}) {
    const { active } = await read(projectId);
    if (!active?.grant || active.workflow !== TAGGED_WORKFLOW) return null;
    const saved = await secrets.getSecret(active.grant);
    if (!saved) {
      if (!(await isActive(projectId, active.connectionId))) return null;
      throw Error('The mailbox credentials are temporarily unavailable. Retry the poll.');
    }
    if (!forceRefresh && saved.expiresAt > time() + 60_000) {
      return (await isActive(projectId, active.connectionId))
        ? accessView(active, saved.accessToken)
        : null;
    }
    const id = unique();
    const claim = await edit(projectId, (current) => {
      const a = current.active;
      if (a?.connectionId !== active.connectionId || a.grant !== active.grant) return null;
      requireValue(
        !a.refresh || a.refresh.until < time(),
        'The mailbox connection is refreshing. Retry the poll.',
      );
      return { ...current, active: { ...a, refresh: { id, until: time() + LEASE_MS } } };
    });
    if (!claim.published) return null;
    const grant = grantKey(projectId);
    try {
      const result = await provider.refresh({
        provider: active.provider,
        refreshToken: saved.refreshToken,
      });
      await secrets.setSecret(grant, {
        ...result,
        refreshToken: result.refreshToken || saved.refreshToken,
        expiresAt: time() + result.expiresIn * 1000,
      });
      const change = await edit(projectId, (current) =>
        current.active?.refresh?.id === id
          ? { ...current, active: { ...current.active, grant, refresh: null } }
          : null,
      );
      if (!change.published) {
        await cleanup(grant);
        return null;
      }
      await cleanup(active.grant);
      return (await isActive(projectId, active.connectionId))
        ? accessView(active, result.accessToken)
        : null;
    } catch (error) {
      if ((await read(projectId)).active?.grant !== grant) await cleanup(grant);
      const revoked = error.code === 'invalid_grant';
      const change = await edit(projectId, (current) => {
        if (current.active?.refresh?.id !== id) return null;
        return {
          ...current,
          needsReconnect: revoked,
          active: { ...current.active, grant: revoked ? null : active.grant, refresh: null },
        };
      });
      if (revoked) {
        if (change.published) await cleanup(active.grant);
        return null;
      }
      throw error;
    }
  }
  return { start, status, connection, finish, access, disconnect, isActive };
}
