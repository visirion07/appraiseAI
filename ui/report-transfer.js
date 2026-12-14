import {
  INLINE_BYTES,
  MAX_DOCUMENT_BYTES,
  PART_CHARS,
  isReportEdit,
} from '../src/report-limits.js';
import { sha256Hex } from './report-digest.js';

const utf8 = new TextEncoder();
const wireBytes = (value) => utf8.encode(JSON.stringify(value)).length;

function asBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 16384)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(binary);
}

// A normal save is one invocation. Stage parts only if even the compressed document exceeds it.
export async function sendReportChange(invoke, name, payload) {
  if (
    name !== 'change' ||
    !isReportEdit(payload.command) ||
    !payload.args?.document ||
    wireBytes(payload) <= INLINE_BYTES
  )
    return invoke(name, payload);
  const { document, ...args } = payload.args;
  const original = utf8.encode(JSON.stringify(document));
  if (original.length > MAX_DOCUMENT_BYTES)
    throw Error('The report working document exceeds 1 MiB.');
  const encoding = typeof CompressionStream === 'function' ? 'gzip' : 'utf8';
  const packed =
    encoding === 'gzip'
      ? new Uint8Array(
          await new Response(
            new Blob([original]).stream().pipeThrough(new CompressionStream('gzip')),
          ).arrayBuffer(),
        )
      : original;
  const sha256 = await sha256Hex(packed);
  const contents = { encoding, bytes: original.length, sha256 };
  const envelope = (documentTransfer) => ({ ...payload, args: { ...args, documentTransfer } });
  const data = asBase64(packed);
  const inline = envelope({ ...contents, data });
  if (wireBytes(inline) <= INLINE_BYTES) return invoke(name, inline);

  const uploadId = crypto.randomUUID();
  const count = Math.ceil(data.length / PART_CHARS);
  const final = envelope({ ...contents, uploadId, count });
  if (wireBytes(final) > INLINE_BYTES)
    throw Error('Report change details exceed the Forge request limit.');
  const scope = {
    issueId: payload.issueId,
    revision: payload.revision,
    version: args.version,
    uploadId,
    count,
  };
  for (let start = 0; start < count; start += 3) {
    const requests = Array.from({ length: Math.min(3, count - start) }, (_, n) => {
      const index = start + n;
      return invoke('stageReportPart', {
        ...scope,
        index,
        data: data.slice(index * PART_CHARS, (index + 1) * PART_CHARS),
      });
    });
    const results = await Promise.all(requests);
    const failure = results.findIndex((result) => !result?.ok);
    if (failure >= 0) return results[failure];
  }
  return invoke(name, final);
}
