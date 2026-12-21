import { kvs, Filter, FilterConditions, WhereConditions } from '@forge/kvs';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { requireThat } from './model.js';
import { caseIntakePage, casePageSize } from './request-identity.js';

const AUDIT_PAGE = 20;
const conflict = 'Another update arrived. Refresh before saving.';
const chunkSize = 180000;
const chunksPerDownload = 20; // 3.6 MB of base64 per bridge response.
const maxInboxBytes = 512 * 1024;
const maxInboxParts = 4; // The largest compressed/base64 representation of maxInboxBytes.
const blobType = 'appraisal-parts-v1';
const inboxUnavailable =
  'The saved Rovo response is temporarily unavailable. Refresh and try again.';
const isInboxKey = (key) => /^case:[^:]+:[^:]+:rovo:[^:]+$/.test(key);
const digestOf = (value) => createHash('sha256').update(value).digest('hex');
const blobKeys = (ref) =>
  Array.from({ length: ref.count }, (_, i) => ({ key: ref.prefix + ':' + i }));
function inboxChunkKeys(key, ref) {
  if (typeof ref === 'string') return [];
  requireThat(
    ref?.storage === blobType &&
      ref.encoding === 'gzip-json' &&
      Number.isSafeInteger(ref.count) &&
      ref.count >= 1 &&
      ref.count <= maxInboxParts &&
      typeof ref.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(ref.digest) &&
      ref.prefix === key + ':blob:' + ref.digest,
    inboxUnavailable,
  );
  return blobKeys(ref);
}
function conditionalHead(expected) {
  const condition =
    expected === 0 ? FilterConditions.notExists() : FilterConditions.equalTo(expected);
  return { entityName: 'appraisal', conditions: new Filter().and('revision', condition) };
}
function sized(value) {
  requireThat(
    Buffer.byteLength(JSON.stringify(value)) < 235000,
    'A single inspection or record exceeds the Forge storage limit. Put large evidence in Jira attachments.',
  );
  return value;
}
function partKey(key, kind, index) {
  return key + ':' + kind + ':' + index;
}
export function makeStore(client) {
  const head = (key) => client.entity('appraisal').get(key);
  async function readParts(keys) {
    const chunks = new Map();
    for (let i = 0; i < keys.length; i += 25) {
      const batch = await client.batchGet(keys.slice(i, i + 25));
      requireThat(
        !batch.failedKeys?.length,
        'A saved document or PDF is temporarily unavailable. Refresh and try again.',
      );
      for (const item of batch.successfulKeys) chunks.set(item.key, item.value);
    }
    requireThat(
      keys.every(({ key }) => typeof chunks.get(key) === 'string'),
      'A saved document or PDF is temporarily unavailable. Refresh and try again.',
    );
    return keys.map(({ key }) => chunks.get(key)).join('');
  }
  async function readValue(ref, inbox) {
    if (!inbox && ref?.storage !== blobType) return ref;
    const keys = inbox ? inboxChunkKeys(inbox, ref) : blobKeys(ref);
    const encoded = await readParts(keys);
    if (ref.encoding !== 'gzip-json') return encoded;
    const raw = gunzipSync(
      Buffer.from(encoded, 'base64'),
      inbox ? { maxOutputLength: maxInboxBytes } : undefined,
    );
    if (inbox) requireThat(digestOf(raw) === ref.digest, inboxUnavailable);
    return JSON.parse(raw.toString('utf8'));
  }
  async function read(key) {
    const record = await head(key);
    if (record && isInboxKey(key)) {
      if (record.data.consumed) return undefined;
      if (typeof record.data.response === 'string') return record;
      try {
        const response = await readValue(record.data.response, key);
        requireThat(typeof response === 'string', inboxUnavailable);
        return { ...record, data: { ...record.data, response } };
      } catch {
        // Another callback can adopt the case and remove these parts after the head read.
        if ((await head(key))?.data.consumed) return undefined;
        throw Error(inboxUnavailable);
      }
    }
    const archive = record?.data.archive;
    if (!archive) return record;
    const indexes = (length, kind) => Array.from({ length }, (_, i) => partKey(key, kind, i));
    const submissions = indexes(archive.submissions, 'submission');
    const pages = indexes(Math.ceil(archive.audit / AUDIT_PAGE), 'audit');
    const keys = [...submissions, ...pages],
      parts = new Map();
    for (let i = 0; i < keys.length; i += 25) {
      const result = await client.batchGet(keys.slice(i, i + 25).map((key) => ({ key })));
      requireThat(
        !result.failedKeys?.length,
        'Could not load the full case history. Refresh and try again.',
      );
      for (const row of result.successfulKeys) parts.set(row.key, row.value);
    }
    requireThat(
      keys.every((k) => parts.get(k) != null),
      'Part of the case history is unavailable.',
    );
    const { archive: ignored, ...data } = record.data;
    data.submissions = await Promise.all(submissions.map((k) => readValue(parts.get(k))));
    data.audit = pages.flatMap((k) => parts.get(k)).slice(0, archive.audit);
    await Promise.all(
      [...(data.reports || []), data.caseFormat, data.reportFormat]
        .filter((x) => x?.document)
        .map(async (item) => {
          item.document = await readValue(item.document);
        }),
    );
    if (data.form?.storage) data.form = await readValue(data.form);
    return { revision: record.revision, data };
  }
  async function summary(key) {
    const record = await head(key);
    if (record?.data.archive) record.data.audit = [record.data.archive.lastEvent];
    return record;
  }
  async function caseIntakes(projectId, after = '') {
    const prefix = 'case:' + projectId + ':';
    requireThat(
      /^\d+$/.test(projectId) && (!after || after.startsWith(prefix)),
      'Invalid valuation case range.',
    );
    // Case IDs start with a digit. Keeping the last physical key lets a long
    // historical check resume after a Forge invocation or an expired query cursor.
    const page = await client
      .entity('appraisal')
      .query()
      .index('by-key')
      .where(WhereConditions.between(after ? after + '#' : prefix, prefix + ':'))
      .sort('ASC')
      .limit(casePageSize)
      .getMany();
    return caseIntakePage(
      projectId,
      after,
      page.results,
      Boolean(page.nextCursor) || page.results?.length === casePageSize,
    );
  }
  function appendClaims(tx, writes) {
    for (const { key, expected, data, checkOnly } of writes) {
      if (checkOnly) tx.check(key, conditionalHead(expected));
      else tx.set(key, sized({ revision: expected + 1, data }), conditionalHead(expected));
    }
    return tx;
  }
  async function commitRequestClaims(writes, enrollment) {
    try {
      if (enrollment) await write(enrollment.key, 0, enrollment.data, undefined, undefined, writes);
      else await appendClaims(client.transact(), writes).execute();
      return true;
    } catch (error) {
      const heads = await Promise.all(writes.map((w) => head(w.key)));
      if (
        heads.some((row, i) => (row?.revision || 0) !== writes[i].expected) ||
        (enrollment && (await head(enrollment.key)))
      )
        return false;
      throw error;
    }
  }
  async function pdfDownload(key, part) {
    const saved = await client.get(key);
    if (saved == null) return undefined;
    let parts = 1,
      digest;
    if (typeof saved === 'string') digest = digestOf(saved);
    else {
      const owner = key.match(/^(case:[^:]+:[^:]+):pdf:[^:]+$/)?.[1];
      requireThat(
        owner &&
          saved.storage === blobType &&
          saved.encoding === 'base64' &&
          Number.isSafeInteger(saved.count) &&
          saved.count > 0 &&
          /^[a-f0-9]{64}$/.test(saved.digest) &&
          saved.prefix === owner + ':blob:' + saved.digest,
        'The saved report PDF is unavailable.',
      );
      parts = Math.ceil(saved.count / chunksPerDownload);
      digest = saved.digest;
    }
    const info = { parts, digest };
    if (part === undefined && parts > 1) return info;
    const index = part === undefined ? 0 : part;
    requireThat(
      Number.isSafeInteger(index) && index >= 0 && index < parts,
      'Choose an available PDF part.',
    );
    let base64 = saved;
    if (typeof saved !== 'string') {
      const start = index * chunksPerDownload;
      const length = Math.min(chunksPerDownload, saved.count - start);
      const keys = Array.from({ length }, (_, i) => ({ key: saved.prefix + ':' + (start + i) }));
      base64 = await readParts(keys);
      requireThat(base64.length <= chunkSize * length, 'The saved report PDF is unavailable.');
    }
    return { ...info, ...(part === undefined ? {} : { part: index }), base64 };
  }
  async function write(key, expected, data, artifact, consumedInboxKey, requestClaims = []) {
    requireThat(Number.isSafeInteger(expected) && expected >= 0, 'Refresh before saving.');
    const inbox = isInboxKey(key);
    if (inbox) requireThat(expected === 0, conflict);
    if (consumedInboxKey)
      requireThat(
        isInboxKey(consumedInboxKey) && consumedInboxKey.startsWith(key + ':rovo:'),
        'The Rovo response must belong to the case being saved.',
      );
    const before = await head(key);
    requireThat((before?.revision || 0) === expected, conflict);
    const consumed = consumedInboxKey && (await head(consumedInboxKey));
    if (consumedInboxKey) requireThat(consumed && !consumed.data.consumed, conflict);
    const inboxParts = consumed ? inboxChunkKeys(consumedInboxKey, consumed.data.response) : [];
    const parts = [];
    const blobs = new Map();
    function reference(value, previous, encoding = 'gzip-json') {
      const raw = encoding === 'gzip-json' ? JSON.stringify(value) : value;
      const digest = digestOf(raw);
      if (previous?.digest === digest) return previous;
      const encoded = encoding === 'gzip-json' ? gzipSync(raw).toString('base64') : raw;
      const prefix = key + ':blob:' + digest;
      const count = Math.ceil(encoded.length / chunkSize);
      for (let i = 0; i < count; i++)
        blobs.set(prefix + ':' + i, encoded.slice(i * chunkSize, (i + 1) * chunkSize));
      return { storage: blobType, prefix, count, encoding, digest };
    }
    function withDocument(item, prior) {
      return item?.document
        ? { ...item, document: reference(item.document, prior?.document) }
        : item;
    }
    let body = data;
    if (inbox) {
      requireThat(typeof data.response === 'string', 'A Rovo response is required.');
      const length = Buffer.byteLength(JSON.stringify(data.response));
      requireThat(length <= maxInboxBytes, 'The Rovo response exceeds the supported size.');
      if (length >= chunkSize) body = { ...data, response: reference(data.response) };
    } else if (Array.isArray(data.submissions) && Array.isArray(data.audit)) {
      const { submissions, audit, ...fields } = data;
      const previous = before?.data.archive || { submissions: 0, audit: 0 };
      for (let i = previous.submissions; i < submissions.length; i++)
        parts.push([
          partKey(key, 'submission', i),
          Buffer.byteLength(JSON.stringify(submissions[i])) >= 200000
            ? reference(submissions[i])
            : submissions[i],
        ]);
      if (audit.length > previous.audit) {
        for (
          let i = Math.floor(previous.audit / AUDIT_PAGE);
          i < Math.ceil(audit.length / AUDIT_PAGE);
          i++
        )
          parts.push([
            partKey(key, 'audit', i),
            sized(audit.slice(i * AUDIT_PAGE, (i + 1) * AUDIT_PAGE)),
          ]);
      }
      body = {
        ...fields,
        archive: { submissions: submissions.length, audit: audit.length, lastEvent: audit.at(-1) },
      };
      if (fields.reports)
        body.reports = fields.reports.map((r, i) => withDocument(r, before?.data.reports?.[i]));
      for (const kind of ['caseFormat', 'reportFormat'])
        if (fields[kind]) body[kind] = withDocument(fields[kind], before?.data[kind]);
      if (fields.form && Buffer.byteLength(JSON.stringify(fields.form)) > 42000)
        body.form = reference(fields.form, before?.data.form);
    }
    if (artifact)
      parts.push([
        artifact.key,
        artifact.base64.length >= chunkSize
          ? reference(artifact.base64, null, 'base64')
          : artifact.base64,
      ]);
    const record = sized({ revision: expected + 1, data: body });
    try {
      // Content-addressed parts are private until the CAS below publishes their descriptor.
      // Stage larger payloads in bounded transactions; retries reuse exactly the same keys.
      const publishedCount =
        1 + parts.length + requestClaims.length + (consumed ? 1 + inboxParts.length : 0);
      if (
        blobs.size + publishedCount > 25 ||
        Buffer.byteLength(JSON.stringify([...blobs])) +
          Buffer.byteLength(JSON.stringify(parts)) +
          Buffer.byteLength(JSON.stringify(requestClaims)) +
          Buffer.byteLength(JSON.stringify(record)) >
          3400000
      ) {
        const pending = [...blobs];
        for (let i = 0; i < pending.length; i += 14) {
          const batch = client.transact();
          for (const [k, v] of pending.slice(i, i + 14)) batch.set(k, v);
          await batch.execute();
        }
        blobs.clear();
      }
      const tx = client.transact().set(key, record, conditionalHead(expected));
      appendClaims(tx, requestClaims);
      if (consumed) {
        // Retain the first-writer tombstone so a stale delivery cannot create this job again.
        tx.set(
          consumedInboxKey,
          { revision: consumed.revision + 1, data: { consumed: true } },
          conditionalHead(consumed.revision),
        );
        for (const part of inboxParts) tx.delete(part.key);
      }
      for (const [part, value] of parts) tx.set(part, value);
      for (const [k, v] of blobs) tx.set(k, v);
      await tx.execute();
    } catch (error) {
      const current = await head(key);
      if ((current?.revision || 0) !== expected) throw new Error(conflict);
      for (const check of requestClaims.filter((claim) => claim.checkOnly)) {
        if (((await head(check.key))?.revision || 0) !== check.expected) throw new Error(conflict);
      }
      throw error;
    }
  }
  return {
    read,
    summary,
    caseIntakes,
    commitRequestClaims,
    write,
    file: async (key) => readValue(await client.get(key)),
    fileInfo: (key) => pdfDownload(key),
    filePart: (key, part = 0) => pdfDownload(key, part),
  };
}
export const store = makeStore(kvs);
