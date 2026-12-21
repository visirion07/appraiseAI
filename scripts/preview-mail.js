import { createHash } from 'node:crypto';
import { makeMailControl } from '../src/mail-control.js';
import { attachmentName } from '../src/mail-jira.js';
import { READY_LABEL, PROCESSING_LABEL } from '../src/mail-tags.js';
import { makeRequestIdentity } from '../src/request-identity.js';
import { makeService } from '../src/service.js';
import { team } from './fixture.js';

const projectId = '20';
const sampleFile = Buffer.from(
  'Fictional bank instruction. Please inspect the property for a mortgage valuation.\n',
);

function demoMessages(start) {
  const ready = {
    from: 'Fictional loan desk <desk@example.org>',
    labels: [READY_LABEL],
    taggedAt: start - 1000,
    attachments: [],
  };
  const particulars = [
    'Property address: 18 Fictional Park Road, Jaipur',
    'Property ID: MAIL-DEMO-18',
    'Property type: Independent house',
    'Purpose: Mortgage',
  ].join('\n');
  const instruction = [
    'Please prepare a mortgage valuation for this property.',
    'Reference: INTAKE-DEMO-18',
    'Requester: Meridian Bank',
    'Applicant: Fictional borrower',
  ].join('\n');
  return [
    {
      ...ready,
      id: 'fictional-mail-1',
      threadId: 'fictional-thread-1',
      subject: 'Fictional mortgage valuation instruction',
      receivedAt: new Date(start - 7 * 86400000).toISOString(),
      body: instruction,
      attachments: [
        {
          id: 'sample-instruction',
          name: 'sample-instruction.txt',
          mime: 'text/plain',
          size: sampleFile.length,
        },
      ],
    },
    {
      ...ready,
      id: 'fictional-mail-1-reply',
      threadId: 'fictional-thread-1',
      subject: 'Re: Fictional mortgage valuation instruction',
      receivedAt: new Date(start - 2 * 86400000).toISOString(),
      body: particulars,
    },
    {
      ...ready,
      id: 'fictional-mail-2',
      threadId: 'fictional-thread-2',
      subject: 'Fictional request awaiting property details',
      receivedAt: new Date(start - 2000).toISOString(),
      body: 'Please arrange a valuation. The address will follow.\nRequester: Meridian Bank\nApplicant: Example applicant',
    },
    {
      ...ready,
      id: 'fictional-mail-3',
      threadId: 'fictional-thread-1',
      labels: [],
      taggedAt: 0,
      subject: 'Re: Lunch',
      receivedAt: new Date(start - 1500).toISOString(),
      body: 'Untagged private reply.',
    },
    {
      ...ready,
      id: 'fictional-mail-4',
      threadId: 'fictional-thread-4',
      subject: 'Copy of fictional mortgage instruction',
      receivedAt: new Date(start - 1800).toISOString(),
      body: instruction + '\n' + particulars,
    },
  ].map((message) => ({ ...message, labels: [...message.labels] }));
}

function previewJira(site) {
  const notes = new Map();
  function inspectTarget(project, id, key) {
    const issue = site.issues.get(String(id));
    if (issue?.projectId !== project || issue?.key !== key || !issue.labels.includes('appraise-ai'))
      throw Error('The linked fictional valuation could not be confirmed.');
    return issue;
  }
  function inspect(project, id, marker) {
    const issue = site.issues.get(String(id));
    if (!issue || issue.projectId !== project || !issue.labels.includes(marker))
      throw Error('The fictional Jira issue does not have this mail receipt.');
    return issue;
  }
  return {
    inspect,
    inspectTarget,
    async findFollowup({ projectId: project, issueId, targetKey, sourceReference }) {
      inspectTarget(project, issueId, targetKey);
      return notes.get(issueId + ':' + sourceReference)?.id || null;
    },
    async addFollowup({
      projectId: project,
      issueId,
      targetKey,
      sourceReference,
      message,
      assertActive,
    }) {
      await assertActive();
      inspectTarget(project, issueId, targetKey);
      const id = String(notes.size + 1);
      notes.set(issueId + ':' + sourceReference, { id, body: message.bodyExcerpt });
      return id;
    },
    async findIssue(project, marker) {
      return (
        [...site.issues.values()].find(
          (issue) => issue.projectId === project && issue.labels.includes(marker),
        ) || null
      );
    },
    async createIssue({ projectId: project, workType, ownerId, marker, message, intake }) {
      if (project !== projectId) throw Error('Choose the fictional project.');
      const issue = site.createIssue(intake.address || message.subject);
      Object.assign(issue, {
        typeId: workType,
        assignee: ownerId,
        assigneeName: team.find((p) => p.id === ownerId)?.name || ownerId,
        labels: ['appraise-ai', marker],
        description: {
          type: 'doc',
          version: 1,
          content: (message.bodyExcerpt || '')
            .split('\n')
            .filter(Boolean)
            .map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
        },
      });
      return { id: issue.id, key: issue.key };
    },
    async arrangeTriage({ projectId: project, issueId, marker, statusId, assertActive }) {
      await assertActive();
      const row = inspect(project, issueId, marker);
      row.statusId = statusId;
      row.statusName = 'New request';
    },
    async findAttachment({ projectId: project, issueId, marker, targetKey, descriptor }) {
      const issue = targetKey
        ? inspectTarget(project, issueId, targetKey)
        : inspect(project, issueId, marker);
      const name = attachmentName(marker, descriptor);
      for (const file of issue.attachments.filter((f) => f.name === name)) {
        const bytes = Buffer.from(site.files.get('attachment:' + file.id).base64, 'base64');
        if (createHash('sha256').update(bytes).digest('hex') === descriptor.sha256) return file.id;
      }
      return null;
    },
    async upload({
      projectId: project,
      issueId,
      marker,
      targetKey,
      descriptor,
      bytes,
      assertActive,
    }) {
      await assertActive();
      const issue = targetKey
        ? inspectTarget(project, issueId, targetKey)
        : inspect(project, issueId, marker);
      const file = await site.api('office').upload(issue, {
        name: attachmentName(marker, descriptor),
        mime: descriptor.mime,
        base64: bytes.toString('base64'),
      });
      file.size = bytes.length;
      return file.id;
    },
  };
}

export function makePreviewMailbox(site, demo, draftCase, ownerId = '') {
  const start = Date.now();
  const messages = demo ? demoMessages(start) : [];
  let connected = demo;
  const route = () => ({
    connected,
    pending: false,
    needsReconnect: false,
    provider: connected ? 'google' : '',
    folder: connected ? READY_LABEL : '',
    queue: { readyId: READY_LABEL, processingId: PROCESSING_LABEL },
    mailboxAddress: connected ? 'demo@example.org' : '',
    mailboxId: connected ? 'demo@example.org' : '',
    ownerId: connected ? ownerId : '',
    connectionId: connected ? 'fictional-connection' : '',
    connectedAt: connected ? new Date(start - 3000).toISOString() : '',
  });
  const auth = {
    connection: route,
    status: () => ({
      ...route(),
      ready: { google: false, microsoft: false },
      callbackUrl: '',
      previewMessage: !demo
        ? 'Start npm run dev -- --mail-demo to try the office tags with fictional conversations.'
        : connected
          ? 'Fictional mailbox. Select Poll now to import the tagged threads. Messages carrying processing: ' +
            messages.filter((m) => m.labels.includes(PROCESSING_LABEL)).length +
            '.'
          : 'Fictional mailbox disconnected. Restart npm run dev -- --mail-demo to reset it.',
    }),
    isActive: (project, generation, owner) =>
      connected &&
      project === projectId &&
      generation === 'fictional-connection' &&
      owner === ownerId,
    access: () => (connected ? route() : null),
    disconnect: () => {
      connected = false;
      return { connected: false, connectionId: 'fictional-connection' };
    },
    start: () => {
      throw Error('Use the installed Forge app to connect a real mailbox.');
    },
  };
  const eligible = (m) => m.labels.includes(READY_LABEL) && !m.labels.includes(PROCESSING_LABEL);
  const provider = {
    listReady: async ({ after, before }) => ({
      ids: [
        ...new Set(
          messages
            .filter((m) => eligible(m) && m.taggedAt >= after && m.taggedAt < before)
            .map((m) => m.threadId),
        ),
      ],
      nextPageToken: '',
    }),
    async getReadyThread({ id, excludeMessageIds = [] }) {
      const parts = messages.filter(
        (m) => m.threadId === id && eligible(m) && !excludeMessageIds.includes(m.id),
      );
      if (!parts.length) return { id, eligible: false };
      return {
        id,
        eligible: true,
        subject: parts[0].subject,
        from: parts[0].from,
        receivedAt: parts[0].receivedAt,
        messageIds: parts.map((m) => m.id),
        messages: parts.map(({ id, subject, from, receivedAt, body }) => ({
          id,
          subject,
          from,
          receivedAt,
          body,
        })),
        body: parts.map((m) => m.body).join('\n\n'),
        attachments: parts.flatMap((m) =>
          m.attachments.map((f) => ({ ...f, sourceMessageId: m.id })),
        ),
        more: false,
      };
    },
    async getReadyAttachment({ messageId, id }) {
      const message = messages.find(
        (m) => m.threadId === messageId && eligible(m) && m.attachments.some((f) => f.id === id),
      );
      if (!message || id !== 'sample-instruction') throw Error('Unknown fictional attachment.');
      return sampleFile;
    },
    async markProcessing({ id, messageIds }) {
      const selected = messages.filter(
        (m) => m.threadId === id && messageIds.includes(m.id) && eligible(m),
      );
      for (const m of selected) {
        m.labels.push(PROCESSING_LABEL);
      }
      return { marked: selected.length };
    },
  };
  return makeMailControl({
    provider,
    auth,
    identity: makeRequestIdentity(site.store),
    jira: previewJira(site),
    store: site.store,
    directory: async (after) => (connected && !after ? [projectId] : []),
    adminWorkspace: (ctx) => makeService(site.api(ctx.accountId), site.store).workspace(ctx),
    enroll: async (fields) => {
      const result = await makeService(site.api('office'), site.store).enrollMail(fields);
      if (result.id) await draftCase(site, result.id);
      return result;
    },
  });
}
