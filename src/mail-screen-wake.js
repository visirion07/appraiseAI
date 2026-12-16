import { createHash } from 'node:crypto';

const retryAfterMs = 5 * 60_000;
const base = 'https://api-private.atlassian.com/automation/webhooks/jira/a/';
const uuid = (id) =>
  typeof id === 'string' &&
  id.length === 36 &&
  /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(id);

function secretKey(projectId) {
  if (
    typeof projectId !== 'string' ||
    projectId !== projectId.trim() ||
    !/^\d{1,30}$/.test(projectId)
  )
    throw Error('Open webhook settings in a Jira project.');
  return 'mail-screen-wake-settings:' + projectId;
}
function validUrl(url, cloudId) {
  if (!uuid(cloudId) || typeof url !== 'string' || !url.startsWith(base)) return false;
  const [site, hook, ...extra] = url.slice(base.length).split('/');
  return uuid(site) && site.toLowerCase() === cloudId.toLowerCase() && uuid(hook) && !extra.length;
}
function validToken(token) {
  return (
    typeof token === 'string' &&
    token.length > 0 &&
    token.length <= 2048 &&
    token === token.trim() &&
    /^[\x20-\x7e]+$/.test(token)
  );
}

export function makeMailScreenWake({ store, secrets, fetch, now = Date.now }) {
  async function settings(projectId) {
    const saved = await secrets.getSecret(secretKey(projectId));
    return validUrl(saved?.url, saved?.cloudId) && validToken(saved.token) ? saved : null;
  }
  async function configured(projectId) {
    try {
      return Boolean(await settings(projectId));
    } catch {
      return false;
    }
  }
  async function configure(projectId, { url, token, cloudId } = {}) {
    const key = secretKey(projectId);
    if (!validUrl(url, cloudId))
      throw Error('Enter the Jira Automation webhook URL for this site.');
    if (!validToken(token)) throw Error('Enter a valid Automation webhook token.');
    try {
      await secrets.setSecret(key, { url, token, cloudId });
    } catch {
      throw Error('Webhook settings could not be saved. Try again.');
    }
    return true;
  }
  async function notify({ projectId, connectionId, marker, isActive }) {
    try {
      if (typeof isActive !== 'function' || (await isActive()) !== true)
        return { status: 'inactive' };
      if (
        typeof connectionId !== 'string' ||
        !connectionId.trim() ||
        connectionId.length > 240 ||
        typeof marker !== 'string' ||
        marker !== marker.trim() ||
        !/^appraise-mail-[a-f0-9]{64}$/.test(marker)
      )
        return { status: 'unavailable' };
      const saved = await settings(projectId);
      if (!saved) return { status: 'unconfigured' };
      const digest = createHash('sha256')
        .update(JSON.stringify([connectionId, marker]))
        .digest('hex');
      const key = 'mail-screen-wake-run:' + projectId + ':' + digest;
      const at = Number(now());
      if (!Number.isFinite(at)) return { status: 'unavailable' };
      const prior = await store.read(key);
      if (prior?.data.retryAt > at) return { status: 'throttled' };
      // Claim before POST. A process exit or an ambiguous HTTP result can retry after the interval.
      try {
        await store.write(key, prior?.revision || 0, { retryAt: at + retryAfterMs });
      } catch {
        return { status: (await store.read(key))?.data.retryAt > at ? 'throttled' : 'unavailable' };
      }
      if ((await isActive()) !== true) return { status: 'inactive' };
      const response = await fetch(saved.url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-Automation-Webhook-Token': saved.token },
        body: '{}',
      });
      return { status: response?.ok && !response.redirected ? 'sent' : 'unavailable' };
    } catch {
      // Fetch and secret-store errors may include the destination. Only expose a safe status.
      return { status: 'unavailable' };
    }
  }
  return { configured, configure, notify };
}
