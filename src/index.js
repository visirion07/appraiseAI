import { makeResolver } from '@forge/resolver';
import { makeAtlassian } from './atlassian.js';
import { makeService } from './service.js';
import { store } from './store.js';
import { readAgentContext } from './agent.js';
import { jiraKey, requireThat } from './model.js';

const methods = [
  'workspace',
  'catalog',
  'configure',
  'people',
  'list',
  'activity',
  'workload',
  'detail',
  'enroll',
  'change',
  'authorizeUpload',
  'reportFile',
  'knowledge',
];
const definitions = {};
for (const method of methods)
  definitions[method] = async ({ context, payload }) => {
    const ext = context.extension || {};
    const ctx = {
      accountId: context.accountId,
      projectId: String(ext.project?.id || ''),
      projectKey: ext.project?.key,
      issueId: ext.issue?.id ? String(ext.issue.id) : '',
    };
    const service = makeService(makeAtlassian(), store);
    try {
      return { ok: true, data: await service[method](ctx, payload || {}) };
    } catch (error) {
      return { ok: false, message: error.message || 'The request failed. Refresh and try again.' };
    }
  };
export const handler = makeResolver(definitions);
export async function agentContext(payload, context) {
  const api = makeAtlassian();
  return readAgentContext(payload, context, api, makeService(api, store));
}
async function automationCase(payload, context, method) {
  const api = makeAtlassian();
  const p = payload.payload || payload;
  const accountId = context?.accountId || (await api.currentAccountId());
  const key = jiraKey(p.issueKey);
  requireThat(key && accountId, 'Supply a Jira case key and an authenticated connection.');
  const issue = await api.issue(key);
  return makeService(api, store)[method](
    { projectId: issue.projectId, issueId: issue.id, accountId },
    p,
  );
}
export const reportInput = (payload, context) =>
  automationCase(payload, context, 'reportAgentInput');
export async function reportResult(payload, context) {
  try {
    await automationCase(payload, context, 'receiveAgentReport');
    return {};
  } catch (error) {
    return { errors: [{ message: error.message }] };
  }
}
