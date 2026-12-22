import { DRAFT_LABEL } from './report.js';
import api, { getAppContext, route } from '@forge/api';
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
// The installation can be absent in older runtimes. An unknown state must not
// prevent page checks, which always run with the caller's Confluence permissions.
export function confluenceConnection(installation) {
  if (!installation?.contexts?.length) return null;
  const owners = installation.contexts.map((context) =>
    context?.resourceOwner?.toLowerCase() || /^ari:cloud:([^:]+):/.exec(String(context))?.[1],
  );
  if (owners.includes('confluence')) return true;
  return owners.every((owner) => owner === 'jira') ? false : null;
}

// Jira issues and Automation rules are shared by installations on the same site.
// Pick the trigger from Forge's trusted invocation context, never the UI payload.
export function makeForgeAtlassian(client) {
  const { environmentType, installation } = getAppContext();
  return {
    ...makeAtlassian(client, environmentType),
    confluenceConnected: confluenceConnection(installation),
  };
}

export function makeAtlassian(client = api.asUser(), environment = 'DEVELOPMENT') {
  const draftLabel =
    environment === 'PRODUCTION' ? 'appraise-rovo-production' :
    environment === 'STAGING' ? 'appraise-rovo-staging' : DRAFT_LABEL;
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
  async function savedPeople(accountIds) {
    const ids = [...new Set(accountIds)],
      resolved = new Map();
    const batchSize = 25;
    for (let i = 0; i < ids.length; i += batchSize) {
      const batch = ids.slice(i, i + batchSize);
      const params = new URLSearchParams({ maxResults: String(batch.length) });
      for (const id of batch) params.append('accountId', id);
      let startAt = 0;
      while (startAt < batch.length) {
        params.set('startAt', String(startAt));
        let page;
        try {
          page = await jira(route`/rest/api/3/user/bulk?${params}`, 'Read saved team member names');
        } catch (error) {
          // A missing name must not prevent the office from opening its saved roster.
          if ([401, 403, 429].includes(error.status)) return [...resolved.values()];
          break;
        }
        const rows = page?.values || [];
        for (const user of rows) {
          if (batch.includes(user.accountId) && user.accountType !== 'app') {
            resolved.set(user.accountId, {
              id: user.accountId,
              name: user.displayName?.trim() || '',
              active: user.active !== false,
            });
          }
        }
        startAt += rows.length;
        if (!rows.length || page.isLast || (page.isLast !== false && !(startAt < page.total)))
          break;
      }
    }
    return [...resolved.values()];
  }
  async function search(projectId, cursor) {
    requireThat(/^\d+$/.test(projectId), 'Invalid Jira project.');
    const body = {
      jql: 'project = ' + projectId + ' AND labels = "appraise-ai" ORDER BY updated DESC',
      fields: ['project', 'issuetype', 'status', 'summary', 'assignee', 'labels'],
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
  async function reportImage(id) {
    requireThat(/^\d+$/.test(id), 'Invalid inspection exhibit.');
    const result = await client.requestJira(
      route`/rest/api/3/attachment/thumbnail/${id}?redirect=false&width=900&height=700`,
    );
    requireThat(result.ok, 'The Jira thumbnail for an embedded photograph is unavailable.');
    const data = Buffer.from(await result.arrayBuffer());
    requireThat(
      data.length && data.length <= 1500000,
      'This photograph is too large to embed in the PDF.',
    );
    const mime = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? 'image/png'
      : data[0] === 255 && data[1] === 216 && data[2] === 255
        ? 'image/jpeg'
        : null;
    requireThat(mime, 'Use a JPEG or PNG photograph for the PDF.');
    return 'data:' + mime + ';base64,' + data.toString('base64');
  }
  async function siteUrl() {
    return (await jira(route`/rest/api/3/serverInfo`, 'Read Jira site address')).baseUrl;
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
    const waiting =
      data.reportRequest?.state === 'waiting' || data.casePreparation?.state === 'waiting';
    const labeled = current.labels.includes(draftLabel);
    const transitioning = current.statusId !== job.statusId;
    const retrigger =
      waiting &&
      labeled &&
      (['retryDraft', 'retryCasePreparation'].includes(job.kind) || transitioning);
    if (labeled && (!waiting || retrigger)) labels.push({ remove: draftLabel });
    const update = labels.length ? { labels } : {};
    if (Object.keys(fields).length || Object.keys(update).length)
      await jira(
        route`/rest/api/3/issue/${original.id}`,
        'Update Jira assignment and case fields',
        jsonBody('PUT', { fields, update }),
      );
    if (transitioning) await transition(original.id, (to) => to.id === job.statusId, data.status);
    // Adding this label starts Jira Automation. The preceding transition must succeed first.
    if (waiting && (!labeled || retrigger))
      await jira(
        route`/rest/api/3/issue/${original.id}`,
        'Request the Rovo report draft',
        jsonBody('PUT', { update: { labels: [{ add: draftLabel }] } }),
      );
  }
  const marker = (parent, n) => 'appraise-' + parent.id + '-correction-' + n;
  async function clearDraftLabel(id) {
    if ((await issue(id)).labels.includes(draftLabel))
      await jira(
        route`/rest/api/3/issue/${id}`,
        'Clear the completed Rovo request',
        jsonBody('PUT', { update: { labels: [{ remove: draftLabel }] } }),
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
    savedPeople,
    search,
    page,
    reportImage,
    siteUrl,
    workload,
    align,
    clearDraftLabel,
    findCorrection,
    createCorrection,
    finishCorrection,
  };
}
