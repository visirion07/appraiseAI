import { invoke, router, requestJira, rovo, view } from '@forge/bridge';
import { postOriginal } from './jira-file.js';
import { sendReportChange } from './report-transfer.js';
import { CreateIssueModal } from '@forge/jira-bridge';
// Standalone hosts fall back to the device's color scheme.
view.theme.enable().catch(() => {});

export const preview = null;
export const exampleSetup = null;
export const exampleLocations = [];
export const refreshIssueView = () => view.refresh();
export async function call(name, payload = {}) {
  const result = await sendReportChange(invoke, name, payload);
  if (!result?.ok) throw Error(result?.message || 'Forge could not complete the request.');
  return result.data;
}
export function openPath(path) {
  return router.open(path);
}
export async function thumbnail(id) {
  if (!/^\d+$/.test(id)) throw Error('Invalid attachment.');
  const r = await requestJira(
    '/rest/api/3/attachment/thumbnail/' + id + '?redirect=false&width=480&height=320',
  );
  if (!r.ok) throw Error('Thumbnail unavailable. Open the original attachment.');
  return r.blob();
}
export async function uploadFile(issueId, file) {
  await call('authorizeUpload', { issueId, mime: file.type });
  return postOriginal(requestJira, issueId, file);
}
export async function askAgent(key) {
  if (!(await rovo.isEnabled())) throw Error('Rovo is unavailable on this site.');
  await rovo.open({
    type: 'forge',
    agentName: 'Valuation Context Agent',
    agentKey: 'valuation-context-agent',
    prompt: 'Explain the evidence still needing human review on ' + key + ' and cite its sources.',
  });
}
export async function createIssue(ws, intake) {
  return new Promise((resolve, reject) => {
    const description = {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text:
                intake.purpose +
                ' requested by ' +
                intake.bank +
                ' for ' +
                intake.applicant +
                '. Property ID: ' +
                intake.propertyId,
            },
          ],
        },
      ],
    };
    const context = {
      projectId: ws.projectId,
      issueTypeId: ws.config.workType,
      summary: intake.address,
      description,
      labels: ['appraise-ai'],
    };
    if (intake.due) context.duedate = intake.due;
    new CreateIssueModal({
      context,
      onClose: (result) => resolve((result?.payload || result || [])[0]?.issueId || null),
    })
      .open()
      .catch(reject);
  });
}
