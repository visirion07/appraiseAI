import { DRAFT_LABEL } from './report.js';
import api, { route } from '@forge/api';
import { requireThat } from './model.js';

async function json(response, operation) {
  if (!response.ok) {
    const error = new Error(
      operation +
        ' failed in Atlassian (' +
        response.status +
        '). Check access, project configuration and required fields.',
    );
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: text
    .split('\n')
    .map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
});
function issueRecord(r) {
  const f = r.fields;
  return {
    id: r.id,
    key: r.key,
    projectId: f.project.id,
    typeId: f.issuetype.id,
    statusId: f.status.id,
    statusName: f.status.name,
    done: f.status.statusCategory?.key === 'done',
    summary: f.summary,
    assignee: f.assignee?.accountId || null,
    assigneeName: f.assignee?.displayName || '',
    labels: f.labels || [],
    due: f.duedate || '',
    description: f.description,
    updated: f.updated,
    parentId: f.parent?.id || '',
    subtasks: f.subtasks || [],
    attachments: (f.attachment || []).map((a) => ({
      id: a.id,
      name: a.filename,
      mime: a.mimeType || 'application/octet-stream',
      size: a.size,
    })),
  };
}
function jsonBody(method, value) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}
export function makeAtlassian(client = api.asUser()) {
  const jira = (path, op, options) =>
    client.requestJira(path, options).then((res) => json(res, op));
  async function currentAccountId() {
    const user = await jira(route`/rest/api/3/myself`, 'Identify the signed-in Jira user');
    return user.accountId;
  }
  async function issue(id) {
    const r = await jira(
      route`/rest/api/3/issue/${id}?fields=project,issuetype,status,summary,assignee,labels,duedate,description,updated,parent,subtasks,attachment`,
      'Read Jira issue',
    );
    return issueRecord(r);
  }
  async function permissions(projectId, id) {
    const path = id
      ? route`/rest/api/3/mypermissions?issueId=${id}&permissions=ADMINISTER_PROJECTS,BROWSE_PROJECTS,EDIT_ISSUES`
      : route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=ADMINISTER_PROJECTS,BROWSE_PROJECTS,EDIT_ISSUES`;
    const r = (await jira(path, 'Read project permissions')).permissions;
    return {
      admin: !!r.ADMINISTER_PROJECTS?.havePermission,
      browse: !!r.BROWSE_PROJECTS?.havePermission,
      edit: !!r.EDIT_ISSUES?.havePermission,
    };
  }
  async function types(projectId) {
    return jira(route`/rest/api/3/project/${projectId}/statuses`, 'Read project workflows');
  }
  async function people(projectId, query) {
    const project = await jira(route`/rest/api/3/project/${projectId}`, 'Read Jira project');
    const users = await jira(
      route`/rest/api/3/user/assignable/search?project=${project.key}&query=${query}&maxResults=50`,
      'Find assignable people',
    );
    return users
      .filter((u) => u.active !== false && u.accountType !== 'app')
      .map((u) => ({ id: u.accountId, name: u.displayName }));
  }
  async function search(projectId, cursor) {
    requireThat(/^\d+$/.test(projectId), 'Invalid Jira project.');
    const body = {
      jql: 'project = ' + projectId + ' AND labels = "appraise-ai" ORDER BY updated DESC',
      fields: ['project', 'issuetype', 'status', 'summary', 'assignee'],
      maxResults: 30,
    };
    if (cursor) body.nextPageToken = cursor;
    const page = await jira(
      route`/rest/api/3/search/jql`,
      'Search project valuations',
      jsonBody('POST', body),
    );
    return { issues: page.issues.map(issueRecord), cursor: page.nextPageToken || '' };
  }
  async function page(id) {
    return json(
      await client.requestConfluence(route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format`),
      'Read Confluence page',
    );
  }
  async function workload(id) {
    const operation = 'appraise_assignedWork';
    const query = `query ${operation}($userId: ID!) {
        atlassianUserAssignedJiraWorkItems(userId: $userId, first: 25) {
          edges { node { ... on JiraWorkItem { id key summary } } }
          pageInfo { hasNextPage }
        }
      }`;
    const body = await json(
      await client.requestTeamworkGraph(
        query,
        { userId: 'ari:cloud:identity::user/' + id },
        operation,
      ),
      'Read Teamwork Graph',
    );
    const result = body.data?.atlassianUserAssignedJiraWorkItems;
    if (!result || body.errors?.length) {
      const reason = String(body.errors?.[0]?.message || '')
        .split('\n')[0]
        .replace(/ari:cloud:\S+|https?:\/\/\S+|\S{60,}/g, '[omitted]')
        .slice(0, 320);
      throw Error(
        'Teamwork Graph could not return this workload. ' +
          (reason || 'Check the connected app permissions.'),
      );
    }
    return {
      titles: result.edges
        .filter(({ node }) => node?.id)
        .map(({ node }) => node.summary || node.key || 'Untitled Jira work item'),
      more: result.pageInfo.hasNextPage,
    };
  }
  async function transition(id, choose, why) {
    const result = await jira(
      route`/rest/api/3/issue/${id}/transitions`,
      'Read available Jira transitions',
    );
    const found = result.transitions.find((t) => choose(t.to));
    requireThat(
      found,
      'No available Jira transition for ' +
        why +
        '. Check the workflow mapping and transition permissions.',
    );
    await jira(
      route`/rest/api/3/issue/${id}/transitions`,
      'Transition Jira issue',
      jsonBody('POST', { transition: { id: found.id } }),
    );
  }
  async function align(original, job, data) {
    const current = await issue(original.id);
    const fields = {};
    if (current.assignee !== job.owner)
      fields.assignee = job.owner ? { accountId: job.owner } : null;
    if (data.intake.due && current.due !== data.intake.due) fields.duedate = data.intake.due;
    const labels = [];
    if (!current.labels.includes('appraise-ai')) labels.push({ add: 'appraise-ai' });
    const waiting = data.reportRequest?.state === 'waiting';
    const labeled = current.labels.includes(DRAFT_LABEL);
    if (waiting && labeled && job.kind === 'retryDraft') {
      await jira(
        route`/rest/api/3/issue/${original.id}`,
        'Retry the Rovo draft request',
        jsonBody('PUT', { update: { labels: [{ remove: DRAFT_LABEL }] } }),
      );
    }
    if (waiting && (!labeled || job.kind === 'retryDraft')) labels.push({ add: DRAFT_LABEL });
    if (!waiting && labeled) labels.push({ remove: DRAFT_LABEL });
    const update = labels.length ? { labels } : {};
    if (Object.keys(fields).length || Object.keys(update).length)
      await jira(
        route`/rest/api/3/issue/${original.id}`,
        'Update Jira assignment and case fields',
        jsonBody('PUT', { fields, update }),
      );
    if (current.statusId !== job.statusId)
      await transition(original.id, (to) => to.id === job.statusId, data.status);
  }
  const marker = (parent, n) => 'appraise-' + parent.id + '-correction-' + n;
  async function clearDraftLabel(id) {
    if ((await issue(id)).labels.includes(DRAFT_LABEL))
      await jira(
        route`/rest/api/3/issue/${id}`,
        'Clear the completed Rovo request',
        jsonBody('PUT', { update: { labels: [{ remove: DRAFT_LABEL }] } }),
      );
  }
  async function findCorrection(parent, n) {
    const current = await issue(parent.id);
    const title = 'Appraisal correction ' + n + ' · ' + current.key;
    const ordered = [...current.subtasks].sort(
      (a, b) => Number(b.fields?.summary === title) - Number(a.fields?.summary === title),
    );
    for (const sub of ordered) {
      const child = await issue(sub.id);
      if (child.parentId === parent.id && child.labels.includes(marker(parent, n))) return child;
    }
    return null;
  }
  async function createCorrection(parent, t, accountId, type) {
    return jira(
      route`/rest/api/3/issue`,
      'Create Jira correction subtask',
      jsonBody('POST', {
        fields: {
          project: { id: parent.projectId },
          parent: { id: parent.id },
          issuetype: { id: type },
          assignee: { accountId },
          summary: 'Appraisal correction ' + t.number + ' · ' + parent.key,
          labels: [marker(parent, t.number)],
          description: adf(
            'Inspection submission v' +
              t.version +
              '\n' +
              t.requests.map((r) => r.id + ' — ' + r.reason).join('\n'),
          ),
        },
      }),
    );
  }
  async function finishCorrection(parent, t) {
    const child = await issue(t.key);
    requireThat(
      child.parentId === parent.id && child.labels.includes(marker(parent, t.number)),
      'Verify the linked correction subtask.',
    );
    if (!child.done)
      await transition(
        child.id,
        (to) => to.statusCategory?.key === 'done',
        'the correction to Done',
      );
  }
  return {
    currentAccountId,
    issue,
    permissions,
    types,
    people,
    search,
    page,
    workload,
    align,
    clearDraftLabel,
    findCorrection,
    createCorrection,
    finishCorrection,
  };
}
