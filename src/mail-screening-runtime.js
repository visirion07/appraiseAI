import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { makeAtlassian } from './atlassian.js';
import { makeService } from './service.js';
import { store } from './store.js';
import { makeMailDirectory } from './mail-runtime.js';
import { makeMailScreening } from './mail-screening.js';

const idle = { available: false, reference: '', message: '' };
const failure = {
  errors: [
    {
      message:
        'Mail screening could not finish. Check the project, Jira connection, current mailbox owner and screening reference.',
    },
  ],
};

export function makeMailScreeningActions({
  currentAccountId,
  workspace,
  activeConnection,
  screening,
}) {
  async function run(action, event) {
    try {
      const p = event?.payload || event || {};
      if (typeof p.projectId !== 'string' || !/^\d{1,30}$/.test(p.projectId)) return failure;
      const projectId = p.projectId;
      // /myself on the action's authenticated asUser connection is authoritative. Rule
      // inputs and the identity of the person editing the rule cannot supply this ID.
      const accountId = await currentAccountId();
      if (!accountId) return failure;
      async function authorize() {
        const ws = await workspace({ projectId, accountId });
        if (ws.projectId !== projectId || (!ws.roles?.admin && !ws.roles?.office) || !ws.config)
          throw Error('Unavailable project connection.');
        const active = await activeConnection(projectId);
        return {
          config: ws.config,
          active:
            active?.connectionId && active.grant && ws.config.offices.includes(active.ownerId)
              ? active
              : null,
        };
      }
      const { config, active } = await authorize();
      if (!active) return action === 'claim' ? { ...idle } : failure;
      async function assertActive() {
        const { active: latest } = await authorize();
        if (
          !latest ||
          latest.connectionId !== active.connectionId ||
          latest.ownerId !== active.ownerId
        )
          throw Error('Mailbox connection changed.');
      }
      const scope = { projectId, connectionId: active.connectionId, config, assertActive };
      if (action === 'claim') return await screening.claim(scope);
      return await screening.save({ ...scope, reference: p.reference, response: p.response });
    } catch {
      // Automation includes this in its audit log. Never expose mail, credentials, or model output.
      return failure;
    }
  }
  return { claim: (p) => run('claim', p), save: (p) => run('save', p) };
}

function runtime() {
  const atlassian = makeAtlassian(api.asUser());
  const directory = makeMailDirectory(kvs);
  return makeMailScreeningActions({
    currentAccountId: atlassian.currentAccountId,
    workspace: makeService(atlassian, store).workspace,
    activeConnection: async (projectId) =>
      (await directory.read('mail-auth:' + projectId))?.data?.active,
    screening: makeMailScreening(store),
  });
}
export const claimCandidate = (payload) => runtime().claim(payload);
export const saveDecision = (payload) => runtime().save(payload);
