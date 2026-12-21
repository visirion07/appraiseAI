import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { attachmentName, makeMailJira } from '../src/mail-jira.js';

const marker = 'appraise-mail-' + 'a'.repeat(64);
const projectId = '20';
const issueId = '30';
const key = 'VAL-30';
const issue = {
  id: issueId,
  key,
  fields: { project: { id: projectId }, labels: [marker], attachment: [] },
  properties: { 'appraise.mail-receipt': { reference: marker } },
};
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
const fixture = (handler) =>
  makeMailJira({ requestJira: (url, options = {}) => handler(url.value, options) });
const descriptor = {
  originalName: 'deed.pdf',
  providerId: 'provider-id',
  mime: 'application/pdf',
  size: 3,
  uploadBytes: 3,
  sha256: createHash('sha256').update('doc').digest('hex'),
};
const args = { projectId, issueId, marker, descriptor };

test('the Jira gateway creates an assigned office valuation with an atomic receipt property and plain-text message details', async () => {
  let body;
  const api = fixture((url, opts) => {
    assert.equal(url, '/rest/api/3/issue');
    body = JSON.parse(opts.body);
    return response({ id: issueId, key }, 201);
  });
  const ref = await api.createIssue({
    projectId,
    workType: '10',
    ownerId: 'office',
    marker,
    intake: {},
    message: {
      subject: 'Title',
      from: 'Demo',
      messageId: 'msg',
      receivedAt: 'today',
      bodyExcerpt: '<b>Original</b>',
      truncated: true,
    },
  });
  assert.deepEqual(ref, { id: issueId, key });
  assert.deepEqual(body.fields.assignee, { accountId: 'office' });
  assert.deepEqual(body.fields.labels, ['appraise-ai', marker]);
  assert.equal(
    body.fields.description.content.some((p) => p.content[0]?.text === '<b>Original</b>'),
    true,
  );
  assert.deepEqual(body.properties, [
    { key: 'appraise.mail-receipt', value: { reference: marker } },
  ]);
});

test('a shared-mailbox issue explicitly begins unassigned even when Jira has a project default', async () => {
  const api = fixture((_url, opts) => {
    const { fields, properties } = JSON.parse(opts.body);
    assert.equal(fields.assignee, null);
    assert.equal(properties[0].value.reference, marker);
    return response({ id: issueId, key }, 201);
  });
  await api.createIssue({ projectId, workType: '10', ownerId: null, marker, message: { subject: 'New request' }, intake: {} });
});

test('receipt reconciliation checks project and issue property, and rejects ambiguous positive matches', async () => {
  const copy = structuredClone(issue);
  delete copy.properties;
  let rows = [copy, issue];
  const api = fixture((url, opts) => {
    assert.equal(url, '/rest/api/3/search/jql');
    const jql = JSON.parse(opts.body).jql;
    assert.match(jql, /project = 20 AND labels = "appraise-mail-/);
    return response({ issues: rows });
  });
  assert.deepEqual(await api.findIssue(projectId, marker), { id: issueId, key });
  rows = [copy];
  assert.equal(await api.findIssue(projectId, marker), null);
  rows = [issue, { ...issue, id: '31' }];
  await assert.rejects(api.findIssue(projectId, marker), /duplicate/);
  await assert.rejects(api.findIssue('1 OR 1', marker), /Invalid/);
});

test('original file bytes use supported Forge multipart transport and preserve a stable locator for identical original names', async () => {
  const bytes = Buffer.from('doc');
  const api = fixture(async (url, opts) => {
    if (!opts.method) return response(issue);
    assert.equal(url, '/rest/api/3/issue/30/attachments');
    assert.equal(opts.headers['X-Atlassian-Token'], 'no-check');
    assert.ok(opts.body instanceof ArrayBuffer);
    const file = (await new Response(opts.body, { headers: opts.headers }).formData()).get('file');
    assert.equal(file.name, attachmentName(marker, descriptor));
    assert.equal(file.type, 'application/pdf');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
    return response([{ id: '100', filename: file.name, size: 3 }]);
  });
  assert.equal(await api.upload({ ...args, bytes }), '100');
  assert.notEqual(
    attachmentName(marker, descriptor),
    attachmentName(marker, { ...descriptor, providerId: 'second' }),
  );
  const unicode = attachmentName(marker, {
    ...descriptor,
    originalName: 'न'.repeat(300) + '/../.pdf',
  });
  assert.ok(Buffer.byteLength(unicode) <= 250);
  assert.ok(unicode.endsWith('.pdf'));
  assert.ok(!unicode.includes('/'));
});

test('after a lost response the gateway matches the original attachment bytes and rechecks project before any upload', async () => {
  const dest = structuredClone(issue);
  dest.fields.attachment = [
    { id: '70', filename: attachmentName(marker, descriptor), size: 3 },
    { id: '71', filename: attachmentName(marker, descriptor), size: 3 },
  ];
  const api = fixture((url, opts) => {
    if (url.includes('/attachment/content/'))
      return new Response(url.includes('/71?') ? 'doc' : 'bad');
    assert.equal(opts.method, undefined);
    return response(dest);
  });
  assert.equal(await api.findAttachment(args), '71');
  dest.fields.project.id = '21';
  await assert.rejects(api.upload({ ...args, bytes: Buffer.from('doc') }), /moved/);
});

test('a Jira denial and a server-side failure carry distinct retry semantics', async () => {
  for (const status of [400, 403, 429, 500, 503]) {
    const api = fixture(() => response({ private: 'not for UI' }, status));
    await assert.rejects(
      api.createIssue({
        projectId,
        workType: '1',
        ownerId: 'o',
        marker,
        intake: {},
        message: { from: '', subject: '', messageId: 'm' },
      }),
      (e) =>
        e.status === status &&
        e.definitiveRejection === status < 500 &&
        !e.message.includes('private'),
    );
  }
});

test('office triage uses the project-mapped status even when Jira creates new issues in a different status', async () => {
  const dest = structuredClone(issue);
  dest.fields.status = { id: '2' };
  const transitions = [];
  const api = fixture((url, opts) => {
    if (!url.endsWith('/transitions')) return response(dest);
    if (!opts.method) return response({ transitions: [{ id: '17', to: { id: '4' } }] });
    transitions.push(JSON.parse(opts.body));
    dest.fields.status.id = '4';
    return new Response(null, { status: 204 });
  });
  const route = { projectId, issueId, marker, statusId: '4', assertActive: async () => {} };
  await api.arrangeTriage(route);
  await api.arrangeTriage(route);
  assert.deepEqual(transitions, [{ transition: { id: '17' } }]);
});

test('a follow-up adds a native Jira comment with a stable property and locates the original comment across pages', async () => {
  const expected = structuredClone(issue);
  expected.fields.labels = ['appraise-ai'];
  const sourceReference = 'mail-followup-' + 'b'.repeat(64);
  let posted;
  const history = [];
  const api = fixture((url, opts) => {
    history.push({ url, method: opts.method || 'GET' });
    if (!url.includes('/comment')) return response(expected);
    if (opts.method) {
      posted = JSON.parse(opts.body);
      return response({ id: '106' }, 201);
    }
    if (url.includes('startAt=0'))
      return response({ startAt: 0, total: 2, comments: [{ id: '105', properties: [] }] });
    return response({
      startAt: 1,
      total: 2,
      comments: [{ id: '106', properties: posted.properties }],
    });
  });
  const args = {
    projectId,
    issueId,
    targetKey: key,
    sourceReference,
    assertActive: async () => {},
  };
  const message = {
    subject: 'Follow-up',
    from: 'Demo',
    receivedAt: '2026-12-16',
    messageIds: ['m2'],
    bodyExcerpt: 'New office instructions.',
  };
  assert.equal(await api.addFollowup({ ...args, message }), '106');
  assert.deepEqual(posted.properties, [
    { key: 'appraise.mail-followup', value: { reference: sourceReference } },
  ]);
  assert.ok(posted.body.content.some((p) => p.content[0].text === sourceReference));
  assert.equal(await api.findFollowup(args), '106');
  assert.deepEqual(
    history.filter((r) => r.method !== 'GET'),
    [{ url: '/rest/api/3/issue/30/comment', method: 'POST' }],
  );
  expected.fields.project.id = '99';
  await assert.rejects(api.addFollowup({ ...args, message }), /moved/);
  expected.fields.project.id = projectId;
  expected.fields.labels = [];
  await assert.rejects(api.findFollowup(args), /moved/);
  expected.fields.labels = ['appraise-ai'];
  await assert.rejects(api.findFollowup({ ...args, targetKey: 'VAL-999' }), /moved/);
  await assert.rejects(api.findFollowup({ ...args, sourceReference: 'arbitrary' }), /Invalid/);
});

test('an unavailable follow-up search cannot declare a comment absent on an unexamined page', async () => {
  const expected = structuredClone(issue);
  expected.fields.labels = ['appraise-ai'];
  const api = fixture((url) =>
    url.includes('/comment')
      ? response({ startAt: 0, total: 30, comments: [] })
      : response(expected),
  );
  await assert.rejects(
    api.findFollowup({
      projectId,
      issueId,
      targetKey: key,
      sourceReference: 'mail-followup-' + 'a'.repeat(64),
    }),
    /incomplete/,
  );
});
