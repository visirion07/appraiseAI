import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import {
  MAX_DOCUMENT_BYTES,
  MAX_PACKED_BYTES,
  MAX_PARTS,
  PART_CHARS,
  isReportEdit,
} from './report-limits.js';
import { requireThat } from './model.js';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const partOptions = { ttl: { value: 15, unit: 'MINUTES' } };
const validBase64 = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length % 4 === 0 &&
  /^[A-Za-z0-9+/]*={0,2}$/.test(value);

function uploadPrefix(ctx, p, uploadId, count) {
  const issueId = String(p.issueId || ctx.issueId || '');
  requireThat(
    ctx.accountId &&
      /^\d+$/.test(ctx.projectId) &&
      /^\d+$/.test(issueId) &&
      (!ctx.issueId || String(ctx.issueId) === issueId),
    'Open the selected Jira issue.',
  );
  requireThat(
    Number.isSafeInteger(p.revision) &&
      p.revision > 0 &&
      Number.isSafeInteger(p.version) &&
      p.version > 0,
    'Select the current draft version before uploading report parts.',
  );
  requireThat(
    typeof uploadId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uploadId) &&
      Number.isSafeInteger(count) &&
      count >= 1 &&
      count <= MAX_PARTS,
    'Invalid report transfer.',
  );
  const key = [ctx.accountId, ctx.projectId, issueId, p.revision, p.version, uploadId, count];
  return 'report-upload:' + digest(JSON.stringify(key)) + ':';
}

function checkPart(data, index, count) {
  requireThat(
    Number.isSafeInteger(index) &&
      index >= 0 &&
      index < count &&
      typeof data === 'string' &&
      data.length <= PART_CHARS &&
      (index === count - 1 || data.length === PART_CHARS) &&
      validBase64(data),
    'Invalid report part.',
  );
}

export async function stageReportPart(ctx, p, storage, authorize) {
  const prefix = uploadPrefix(ctx, p, p.uploadId, p.count);
  checkPart(p.data, p.index, p.count);
  await authorize(ctx, { issueId: p.issueId, revision: p.revision, version: p.version });
  await storage.set(prefix + p.index, p.data, partOptions);
  return true;
}

export async function restoreReportChange(ctx, p, storage) {
  const transfer = p.args?.documentTransfer;
  if (!transfer) return p;
  requireThat(
    isReportEdit(p.command) && !Object.hasOwn(p.args, 'document'),
    'Select one document transfer for a report edit.',
  );
  const { encoding, bytes, sha256 } = transfer;
  requireThat(
    (encoding === 'gzip' || encoding === 'utf8') &&
      Number.isSafeInteger(bytes) &&
      bytes > 0 &&
      bytes <= MAX_DOCUMENT_BYTES &&
      typeof sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(sha256),
    'Invalid report transfer. The working document limit is 1 MiB.',
  );
  let data = transfer.data;
  if (Object.hasOwn(transfer, 'uploadId') || Object.hasOwn(transfer, 'count')) {
    requireThat(data === undefined, 'Select one document transfer.');
    const prefix = uploadPrefix(
      ctx,
      { issueId: p.issueId, revision: p.revision, version: p.args.version },
      transfer.uploadId,
      transfer.count,
    );
    const parts = await Promise.all(
      Array.from({ length: transfer.count }, (_, index) => storage.get(prefix + index)),
    );
    requireThat(
      parts.every((part) => typeof part === 'string'),
      'A report part is missing or expired. Try saving again.',
    );
    parts.forEach((part, index) => checkPart(part, index, transfer.count));
    data = parts.join('');
  }
  requireThat(
    typeof data === 'string' &&
      data.length <= 4 * Math.ceil(MAX_PACKED_BYTES / 3) &&
      validBase64(data),
    'Invalid encoded report transfer.',
  );
  const packed = Buffer.from(data, 'base64');
  requireThat(
    packed.toString('base64') === data && digest(packed) === sha256,
    'The report failed its integrity check. Try saving again.',
  );
  let original = packed;
  if (encoding === 'gzip') {
    try {
      original = gunzipSync(packed, { maxOutputLength: bytes });
    } catch {
      throw Error('Invalid compressed report or length. The working document limit is 1 MiB.');
    }
  }
  requireThat(original.length === bytes, 'Report length changed during the transfer.');
  let document;
  try {
    document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(original));
  } catch {
    throw Error('The report is not a UTF-8 document. Try saving again.');
  }
  requireThat(
    document?.type === 'doc' && Array.isArray(document.content),
    'Invalid working document.',
  );
  const { documentTransfer, ...args } = p.args;
  return { ...p, args: { ...args, document } };
}
