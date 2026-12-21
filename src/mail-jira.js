import { createHash } from 'node:crypto';
import api, { route } from '@forge/api';
import { requireThat } from './model.js';

const property = 'appraise.mail-receipt';
const commentProperty = 'appraise.mail-followup';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const numeric = (value) => /^\d+$/.test(String(value));
const jsonPost = (value) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(value),
});

function jiraError(status, action) {
  const error = new Error(`${action} failed in Jira (HTTP ${status}).`);
  error.status = status;
  // An interrupted response or 5xx is inconclusive for a non-idempotent write.
  error.definitiveRejection = [400, 401, 403, 404, 413, 415, 422, 429].includes(status);
  return error;
}
function tagged(projectId, marker, issue) {
  return (
    String(issue.fields?.project?.id) === projectId &&
    issue.fields?.labels?.includes(marker) &&
    issue.properties?.[property]?.reference === marker
  );
}
function validateRoute(projectId, marker) {
  requireThat(
    numeric(projectId) && /^appraise-mail-[a-f0-9]{64}$/.test(marker),
    'Invalid mail receipt.',
  );
}
function issueRef(issue) {
  requireThat(
    numeric(issue?.id) && /^[A-Z][A-Z0-9_]*-\d+$/.test(issue?.key),
    'Jira returned an incomplete mail issue reference.',
  );
  return { id: String(issue.id), key: issue.key };
}

export function attachmentName(marker, descriptor) {
  const name = descriptor.originalName.replace(/[/\\\p{Cc}]/gu, '_').trim() || 'attachment';
  const prefix =
    'mail-' + digest(JSON.stringify([marker, descriptor.providerId])).slice(0, 24) + '-';
  let safeName = name;
  // Limit by UTF-8 bytes for Jira's filename limit. Keep the extension on long names.
  if (Buffer.byteLength(prefix + name) > 250) {
    const extension = name.match(/\.[A-Za-z0-9]{1,12}$/)?.[0] || '';
    safeName = '';
    for (const char of name) {
      if (Buffer.byteLength(prefix + safeName + char + extension) > 250) break;
      safeName += char;
    }
    safeName += extension;
  }
  return prefix + safeName;
}

export function makeMailJira(client = api.asApp()) {
  async function request(url, opts, action) {
    const response = await client.requestJira(url, opts);
    if (!response.ok) throw jiraError(response.status, action);
    return response;
  }
  async function findIssue(projectId, marker) {
    validateRoute(projectId, marker);
    const result = await request(
      route`/rest/api/3/search/jql`,
      jsonPost({
        jql: `project = ${projectId} AND labels = "${marker}"`,
        fields: ['project', 'labels'],
        properties: [property],
        maxResults: 2,
      }),
      'Find the issue for this message',
    );
    const page = await result.json();
    requireThat(
      Array.isArray(page.issues) && !page.nextPageToken,
      'Review the duplicate Jira mail receipt markers.',
    );
    const matches = page.issues.filter((row) => tagged(projectId, marker, row));
    requireThat(matches.length <= 1, 'Review the duplicate Jira mail receipt markers.');
    return matches.length ? issueRef(matches[0]) : null;
  }
  async function createIssue({ projectId, workType, ownerId, marker, message, intake }) {
    validateRoute(projectId, marker);
    requireThat(numeric(workType) && (ownerId === null || (typeof ownerId === 'string' && ownerId)),
      'Choose a valuation work type and a valid intake assignment.');
    const summary = (
      intake.address ||
      message.subject ||
      'Valuation email for office triage'
    ).slice(0, 240);
    const lines = [
      'Office-approved valuation request received by email.',
      'From: ' + message.from,
      'Subject: ' + message.subject,
      'Received: ' + (message.receivedAt || 'Unknown'),
      'Provider message ID: ' + message.messageId,
      ...(message.threadId
        ? [
            'Provider thread ID: ' + message.threadId,
            'Approved messages: ' + message.messageIds.length,
          ]
        : []),
      message.bodyExcerpt || '',
    ];
    if (message.truncated) lines.push('Open the source email for the remaining text.');
    const result = await request(
      route`/rest/api/3/issue`,
      jsonPost({
        fields: {
          project: { id: projectId },
          issuetype: { id: workType },
          assignee: ownerId ? { accountId: ownerId } : null,
          summary,
          labels: ['appraise-ai', marker],
          description: {
            type: 'doc',
            version: 1,
            content: lines.filter(Boolean).flatMap((line) =>
              line.split(/\r?\n/).map((text) => ({
                type: 'paragraph',
                content: text ? [{ type: 'text', text }] : [],
              })),
            ),
          },
        },
        properties: [{ key: property, value: { reference: marker } }],
      }),
      'Create the office valuation ticket',
    );
    return issueRef(await result.json());
  }
  async function inspect(projectId, issueId, marker) {
    validateRoute(projectId, marker);
    requireThat(numeric(issueId), 'Invalid mail issue.');
    const response = await request(
      route`/rest/api/3/issue/${issueId}?fields=project,status,labels,attachment&properties=${property}`,
      undefined,
      'Read the mail issue',
    );
    const issue = await response.json();
    requireThat(
      String(issue.id) === String(issueId) && tagged(projectId, marker, issue),
      'The mail issue moved or its receipt changed. Restore the linked issue in the original project.',
    );
    return issue;
  }
  async function inspectTarget(projectId, issueId, targetKey) {
    requireThat(
      numeric(projectId) && numeric(issueId) && /^[A-Z][A-Z0-9_]*-\d+$/.test(targetKey),
      'Invalid linked valuation ticket.',
    );
    const issue = await (
      await request(
        route`/rest/api/3/issue/${issueId}?fields=project,labels,attachment`,
        undefined,
        'Read linked valuation ticket',
      )
    ).json();
    requireThat(
      String(issue.id) === issueId &&
        String(issue.fields?.project?.id) === projectId &&
        issue.key === targetKey &&
        issue.fields.labels?.includes('appraise-ai'),
      'The linked valuation moved or its Jira identity changed.',
    );
    return issue;
  }
  async function findFollowup({ projectId, issueId, targetKey, sourceReference }) {
    requireThat(
      /^mail-followup-[a-f0-9]{64}$/.test(sourceReference),
      'Invalid follow-up reference.',
    );
    await inspectTarget(projectId, issueId, targetKey);
    let startAt = 0;
    for (;;) {
      const page = await (
        await request(
          route`/rest/api/3/issue/${issueId}/comment?startAt=${startAt}&maxResults=100&orderBy=-created&expand=properties`,
          undefined,
          'Find the original Jira follow-up',
        )
      ).json();
      requireThat(
        Array.isArray(page.comments) && Number.isInteger(page.total) && page.startAt === startAt,
        'Jira returned an incomplete follow-up search.',
      );
      const match = page.comments.find((c) =>
        c.properties?.some(
          (p) => p.key === commentProperty && p.value?.reference === sourceReference,
        ),
      );
      if (match && numeric(match.id)) return String(match.id);
      startAt += page.comments.length;
      if (startAt >= page.total) return null;
      requireThat(page.comments.length, 'Jira returned an incomplete follow-up page.');
    }
  }
  async function addFollowup({
    projectId,
    issueId,
    targetKey,
    sourceReference,
    message,
    assertActive,
  }) {
    requireThat(
      /^mail-followup-[a-f0-9]{64}$/.test(sourceReference),
      'Invalid follow-up reference.',
    );
    try {
      await inspectTarget(projectId, issueId, targetKey);
      await assertActive();
    } catch (error) {
      error.beforeWrite = true;
      throw error;
    }
    const rows = [
      'Office-approved email follow-up',
      message.subject,
      'From: ' + message.from,
      'Received: ' + message.receivedAt,
      'Approved messages: ' + message.messageIds.length,
      message.bodyExcerpt,
      ...(message.truncated ? ['Open the approved source for the remaining text.'] : []),
      sourceReference,
    ];
    const result = await (
      await request(
        route`/rest/api/3/issue/${issueId}/comment`,
        jsonPost({
          body: {
            type: 'doc',
            version: 1,
            content: rows.filter(Boolean).flatMap((line) =>
              line
                .split(/\r?\n/)
                .filter(Boolean)
                .map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
            ),
          },
          properties: [{ key: commentProperty, value: { reference: sourceReference } }],
        }),
        'Add the approved email follow-up',
      )
    ).json();
    requireThat(numeric(result.id), 'Jira returned an inconclusive follow-up receipt.');
    return String(result.id);
  }
  async function arrangeTriage({ projectId, issueId, marker, statusId, assertActive }) {
    const issue = await inspect(projectId, issueId, marker);
    requireThat(numeric(statusId), 'Configure the Jira status for a new valuation request.');
    if (issue.fields.status?.id === statusId) return;
    const url = route`/rest/api/3/issue/${issueId}/transitions`;
    const choices = await (await request(url, undefined, 'Read office triage transitions')).json();
    const next = choices.transitions?.find((transition) => transition.to?.id === statusId);
    requireThat(
      next,
      'Make the mapped New request status reachable on the email valuation work type.',
    );
    await assertActive();
    await request(
      url,
      jsonPost({ transition: { id: next.id } }),
      'Move the new ticket to office triage',
    );
  }
  async function findAttachment({ projectId, issueId, marker, targetKey, descriptor }) {
    const issue = targetKey
      ? await inspectTarget(projectId, issueId, targetKey)
      : await inspect(projectId, issueId, marker);
    const name = attachmentName(marker, descriptor);
    const candidates = (issue.fields.attachment || []).filter(
      (file) => file.filename === name && file.size === descriptor.uploadBytes,
    );
    for (const file of candidates) {
      requireThat(numeric(file.id), 'Invalid Jira attachment reference.');
      const response = await request(
        route`/rest/api/3/attachment/content/${file.id}?redirect=false`,
        undefined,
        'Verify the received attachment',
      );
      if (digest(Buffer.from(await response.arrayBuffer())) === descriptor.sha256)
        return String(file.id);
    }
    return null;
  }
  async function upload({
    projectId,
    issueId,
    marker,
    targetKey,
    descriptor,
    bytes,
    assertActive,
  }) {
    let name, contentType, body;
    try {
      if (targetKey) await inspectTarget(projectId, issueId, targetKey);
      else await inspect(projectId, issueId, marker);
      name = attachmentName(marker, descriptor);
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: descriptor.mime }), name);
      // Forge's backend requestJira accepts ArrayBuffer. The generated content type
      // and bytes must share the multipart boundary selected by the encoder.
      const multipart = new Response(form);
      contentType = multipart.headers.get('content-type');
      body = await multipart.arrayBuffer();
      await assertActive?.();
    } catch (error) {
      error.beforeWrite = true;
      throw error;
    }
    const response = await request(
      route`/rest/api/3/issue/${issueId}/attachments`,
      {
        method: 'POST',
        headers: { 'X-Atlassian-Token': 'no-check', 'Content-Type': contentType },
        body,
      },
      'Attach the original email file',
    );
    const files = await response.json();
    requireThat(
      files?.length === 1 &&
        numeric(files[0].id) &&
        files[0].filename === name &&
        files[0].size === bytes.length,
      'Jira returned an inconclusive attachment receipt.',
    );
    return String(files[0].id);
  }
  return {
    findIssue,
    createIssue,
    inspect,
    inspectTarget,
    arrangeTriage,
    findAttachment,
    upload,
    findFollowup,
    addFollowup,
  };
}
