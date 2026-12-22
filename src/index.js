import { makeResolver } from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { restoreReportChange, stageReportPart } from './report-transport.js';
import { makeForgeAtlassian } from './atlassian.js';
import { makeService } from './service.js';
import { store } from './store.js';
import { readAgentContext } from './agent.js';
import { jiraKey, requireThat } from './model.js';
import { mailboxMethods, mailboxResolver } from './mail-runtime.js';

const methods = [
  ...mailboxMethods,
  'workspace',
  'catalog',
  'checkKnowledgeSources',
  'configure',
  'people',
  'list',
  'activity',
  'workload',
  'dispatchRecommendation',
  'detail',
  'enroll',
  'change',
  'stageReportPart',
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
    const service = makeService(makeForgeAtlassian(), store);
    try {
      let input = payload || {};
      if (mailboxMethods.includes(method)) {
        return { ok: true, data: await mailboxResolver(method, ctx, input) };
      }
      if (method === 'stageReportPart')
        return {
          ok: true,
          data: await stageReportPart(ctx, input, kvs, service.authorizeReportParts),
        };
      if (method === 'change' && input.args?.documentTransfer) {
        await service.authorizeReportParts(ctx, {
          issueId: input.issueId,
          revision: input.revision,
          version: input.args.version,
        });
        input = await restoreReportChange(ctx, input, kvs);
      }
      return { ok: true, data: await service[method](ctx, input) };
    } catch (error) {
      return { ok: false, message: error.message || 'The request failed. Refresh and try again.' };
    }
  };
export const handler = makeResolver(definitions);
export async function agentContext(payload, context) {
  const api = makeForgeAtlassian();
  return readAgentContext(payload, context, api, makeService(api, store));
}
async function automationCase(payload, context, method) {
  const api = makeForgeAtlassian();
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
export const draftingTask = (payload, context) => automationCase(payload, context, 'draftingTask');
export const knowledgeAction = (payload, context) =>
  automationCase(payload, context, 'agentKnowledge');
export async function reportResult(payload, context) {
  try {
    await automationCase(payload, context, 'receiveAgentReport');
    return {};
  } catch (error) {
    return { errors: [{ message: error.message }] };
  }
}
