import api, { webTrigger } from '@forge/api';
import { kvs, Filter, FilterConditions, WhereConditions } from '@forge/kvs';
import { makeAtlassian } from './atlassian.js';
import { makeService } from './service.js';
import { store } from './store.js';
import { makeMailProvider } from './mail-provider.js';
import { makeMailAuth } from './mail-auth.js';
import { makeMailJira } from './mail-jira.js';
import { makeMailControl } from './mail-control.js';
import { makeMailScreening } from './mail-screening.js';
import { makeRequestIdentity } from './request-identity.js';
import { makeMailScreenWake } from './mail-screen-wake.js';
export { mailboxMethods } from './mail-control.js';

const entity = 'mailbox-project';
// One conditional write publishes both the authenticated grant and its membership in the
// scheduled index. A disconnected or incomplete consent cannot be discovered as active.
export function makeMailDirectory(client) {
  const projects = client.entity(entity);
  function project(key) {
    const match = /^mail-auth:(\d+)$/.exec(key);
    if (!match) throw Error('Invalid mail connection key.');
    return match[1];
  }
  const read = (key) => projects.get(project(key));
  async function write(key, expected, data) {
    const projectId = project(key);
    const condition = expected ? FilterConditions.equalTo(expected) : FilterConditions.notExists();
    const row = {
      projectId,
      state: data.active?.grant ? 'active' : 'inactive',
      revision: expected + 1,
      data,
    };
    try {
      await client
        .transact()
        .set(projectId, row, {
          entityName: entity,
          conditions: new Filter().and('revision', condition),
        })
        .execute();
    } catch (error) {
      if (((await read(key))?.revision || 0) !== expected)
        throw Error('Another update arrived. Refresh before saving.');
      throw error;
    }
  }
  async function list(after, limit) {
    let q = projects
      .query()
      .index('by-connection', { partition: ['active'] })
      .sort('ASC');
    if (after) q = q.where(WhereConditions.greaterThan(after));
    const result = await q.limit(limit).getMany();
    return result.results.map((item) => item.key);
  }
  return { read, write, list };
}
function runtime() {
  const directory = makeMailDirectory(kvs);
  const provider = makeMailProvider({ fetch: api.fetch });
  const auth = makeMailAuth({
    provider,
    store: directory,
    secrets: kvs,
    callbackUrl: () => webTrigger.getUrl('mailbox-callback'),
  });
  const jira = makeMailJira(api.asApp());
  return makeMailControl({
    provider,
    auth,
    store,
    jira,
    screen: makeMailScreening(store).screen,
    identity: makeRequestIdentity(store),
    wake: makeMailScreenWake({ store, secrets: kvs, fetch: api.fetch }),
    directory: directory.list,
    adminWorkspace: (ctx) => makeService(makeAtlassian(api.asUser()), store).workspace(ctx),
    enroll: (fields) => makeService(makeAtlassian(api.asApp()), store).enrollMail(fields),
  });
}
export const mailboxResolver = (method, ctx, p) => runtime().resolve(method, ctx, p);
export const mailCallback = (event) => runtime().callback(event);
export const pollMailboxes = () => runtime().scheduled();
