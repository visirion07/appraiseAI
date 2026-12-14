import { jiraKey, requireThat } from './model.js';

export async function readAgentContext(payload, context, api, service) {
  const accountId = context?.accountId || (await api.currentAccountId());
  requireThat(accountId, 'Sign in to read a case.');
  const jira = payload.context?.jira;
  const reference = payload.issueKey
    ? jiraKey(payload.issueKey)
    : /^\d+$/.test(String(jira?.issueId || ''))
      ? String(jira.issueId)
      : jiraKey(jira?.issueKey);
  requireThat(reference, 'Open a Jira issue or supply its key.');
  const issue = await api.issue(reference);
  const detail = await service.detail(
    { projectId: issue.projectId, issueId: issue.id, accountId },
    {},
  );
  requireThat(detail.record, 'This issue has no appraisal case.');
  const c = detail.record.data;
  return {
    caseKey: issue.key,
    caseUrl: '/browse/' + issue.key,
    stage: c.phase || c.status,
    submission: c.submissions.at(-1)?.version || 0,
    requirements: c.brief.photos,
    dataCheck: detail.draftCheck
      ? {
          current: detail.draftCheck.current,
          passed: detail.draftCheck.current && detail.draftCheck.passed,
        }
      : null,
    findings: detail.draftCheck?.findings || detail.review?.flags || [],
    measurementExplanation: c.form.deviations || '',
    decisions: c.decisions,
    sources: detail.sources,
    approvedVersion: c.approval?.version || null,
  };
}
