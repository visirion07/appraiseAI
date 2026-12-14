import { kvs, Filter, FilterConditions } from '@forge/kvs';
import { requireThat } from './model.js';

const AUDIT_PAGE = 20;
const conflict = 'Another update arrived. Refresh before saving.';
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
  async function read(key) {
    const record = await head(key);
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
    data.submissions = submissions.map((k) => parts.get(k));
    data.audit = pages.flatMap((k) => parts.get(k)).slice(0, archive.audit);
    return { revision: record.revision, data };
  }
  async function summary(key) {
    const record = await head(key);
    if (record?.data.archive) record.data.audit = [record.data.archive.lastEvent];
    return record;
  }
  async function write(key, expected, data, artifact) {
    requireThat(Number.isSafeInteger(expected) && expected >= 0, 'Refresh before saving.');
    const before = await head(key);
    requireThat((before?.revision || 0) === expected, conflict);
    const parts = [];
    let body = data;
    if (Array.isArray(data.submissions) && Array.isArray(data.audit)) {
      const { submissions, audit, ...fields } = data;
      const previous = before?.data.archive || { submissions: 0, audit: 0 };
      for (let i = previous.submissions; i < submissions.length; i++)
        parts.push([partKey(key, 'submission', i), sized(submissions[i])]);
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
    }
    const record = sized({ revision: expected + 1, data: body });
    const condition =
      expected === 0 ? FilterConditions.notExists() : FilterConditions.equalTo(expected);
    try {
      const tx = client
        .transact()
        .set(key, record, {
          entityName: 'appraisal',
          conditions: new Filter().and('revision', condition),
        });
      for (const [part, value] of parts) tx.set(part, value);
      if (artifact) tx.set(artifact.key, sized(artifact.base64));
      await tx.execute();
    } catch (error) {
      const current = await head(key);
      if ((current?.revision || 0) !== expected) throw new Error(conflict);
      throw error;
    }
  }
  return { read, summary, write, file: (key) => client.get(key) };
}
export const store = makeStore(kvs);
