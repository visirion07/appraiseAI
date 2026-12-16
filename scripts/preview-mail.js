import { createHash } from 'node:crypto';
import { makeMailControl } from '../src/mail-control.js';
import { attachmentName } from '../src/mail-jira.js';
import { makeMailScreening } from '../src/mail-screening.js';
import { makeRequestIdentity } from '../src/request-identity.js';
import { makeService } from '../src/service.js';
import { team } from './fixture.js';

const projectId = '20';
const recipient = 'demo+valuations@example.org';
const sampleFile = Buffer.from(
  'Fictional bank instruction. Please inspect the property for a mortgage valuation.\n',
);

function demoMessages(start) {
  const header = { from: 'Fictional loan desk <desk@example.org>', eligible: true };
  const instruction = 'Please prepare a mortgage valuation for this property.';
  const complete = {
    ...header,
    id: 'fictional-mail-1',
    subject: 'Fictional mortgage valuation instruction',
    receivedAt: new Date(start - 2500).toISOString(),
    reply: { decision: 'valuation', evidence: instruction },
    body: [
      instruction,
      'Reference: INTAKE-DEMO-18',
      'Requester: Meridian Bank',
      'Applicant: Fictional borrower',
      'Property address: 18 Fictional Park Road, Jaipur',
      'Property ID: MAIL-DEMO-18',
      'Property type: Independent house',
      'Purpose: Mortgage',
      'Inspection territory: Jaipur West',
    ].join('\n'),
    attachments: [
      {
        id: 'sample-instruction',
        name: 'sample-instruction.txt',
        mime: 'text/plain',
        size: sampleFile.length,
      },
    ],
  };
  const incomplete =
    'Please arrange a property valuation. The address and visit details will follow.';
  const lunch = 'Please choose your lunch for Friday.';
  return [
    complete,
    {
      ...header,
      id: 'fictional-mail-2',
      subject: 'Fictional request awaiting property details',
      receivedAt: new Date(start - 2000).toISOString(),
      body: incomplete + '\nRequester: Meridian Bank\nApplicant: Example applicant',
      reply: { decision: 'valuation', evidence: incomplete },
      attachments: [],
    },
    {
      ...header,
      id: 'fictional-mail-3',
      subject: 'Staff lunch',
      receivedAt: new Date(start - 1500).toISOString(),
      body: lunch,
      reply: { decision: 'irrelevant', evidence: lunch },
      attachments: [],
    },
    {
      ...complete,
      id: 'fictional-mail-4',
      subject: 'Copy of fictional mortgage instruction',
      receivedAt: new Date(start - 1000).toISOString(),
      attachments: [],
    },
  ];
}

// The preview substitutes fixed agent replies only for these fictional messages.
// Claims, evidence validation, deduplication and Jira routing run the installed app's code.
function previewScreening(store, messages) {
  const payloads = new Map();
  const screening = makeMailScreening(store, {
    payloads: {
      getSecret: async (key) => payloads.get(key),
      setSecret: async (key, value) => payloads.set(key, structuredClone(value)),
      deleteSecret: async (key) => payloads.delete(key),
    },
  });
  return async function screen(input) {
    const current = await screening.screen(input);
    if (current.status !== 'pending') return current;
    const candidate = await screening.claim(input);
    if (!candidate.available) return current;
    const sample = JSON.parse(candidate.message);
    const message = messages.find((m) => m.subject === sample.subject);
    if (!message) throw Error('The mail preview expected a fictional message.');
    await screening.save({
      ...input,
      reference: candidate.reference,
      response: JSON.stringify({ ...message.reply, sampleId: sample.sampleId, fields: {} }),
    });
    return screening.screen(input);
  };
}

function previewJira(site) {
  function inspect(project, id, marker) {
    const issue = site.issues.get(String(id));
    if (!issue || issue.projectId !== project || !issue.labels.includes(marker))
      throw Error('The fictional Jira issue does not have this mail receipt.');
    return issue;
  }
  return {
    inspect,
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
    async findAttachment({ projectId: project, issueId, marker, descriptor }) {
      const issue = inspect(project, issueId, marker);
      const name = attachmentName(marker, descriptor);
      for (const file of issue.attachments.filter((f) => f.name === name)) {
        const bytes = Buffer.from(site.files.get('attachment:' + file.id).base64, 'base64');
        if (createHash('sha256').update(bytes).digest('hex') === descriptor.sha256) return file.id;
      }
      return null;
    },
    async upload({ projectId: project, issueId, marker, descriptor, bytes, assertActive }) {
      await assertActive();
      const issue = inspect(project, issueId, marker);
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

export function makePreviewMailbox(site, demo, draftCase) {
  const start = Date.now();
  const messages = demo ? demoMessages(start) : [];
  let connected = demo;
  const route = () => ({
    connected,
    pending: false,
    needsReconnect: false,
    provider: connected ? 'google' : '',
    folder: connected ? 'to:' + recipient : '',
    mailboxAddress: connected ? 'demo@example.org' : '',
    mailboxId: connected ? 'demo@example.org' : '',
    ownerId: connected ? 'office' : '',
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
        ? 'Start npm run dev -- --mail-demo to screen four fictional emails locally.'
        : connected
          ? 'Fictional mailbox. Select Poll now four times to screen a complete request, an incomplete request, a lunch invitation and a duplicate. This preview uses simulated Rovo replies.'
          : 'Fictional mailbox disconnected. Restart npm run dev -- --mail-demo to reset it.',
    }),
    isActive: (project, generation, owner) =>
      connected &&
      project === projectId &&
      generation === 'fictional-connection' &&
      owner === 'office',
    access: () => (connected ? route() : null),
    disconnect: () => {
      connected = false;
      return { connected: false, connectionId: 'fictional-connection' };
    },
    start: () => {
      throw Error('Use the installed Forge app to connect a real mailbox.');
    },
  };
  const provider = {
    listMessages: async ({ after, before, folder }) => ({
      ids:
        folder === 'to:' + recipient
          ? messages
              .filter((m) => {
                const date = Date.parse(m.receivedAt);
                return date >= after && date < before;
              })
              .map((m) => m.id)
          : [],
      nextPageToken: '',
    }),
    async getMessage({ id, folder }) {
      const msg = messages.find((m) => m.id === id);
      if (!msg || folder !== 'to:' + recipient) throw Error('Unknown fictional email.');
      return structuredClone(msg);
    },
    async getAttachment({ messageId, id }) {
      if (messageId !== 'fictional-mail-1' || id !== 'sample-instruction')
        throw Error('Unknown fictional attachment.');
      return sampleFile;
    },
  };
  return makeMailControl({
    provider,
    auth,
    screen: previewScreening(site.store, messages),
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
