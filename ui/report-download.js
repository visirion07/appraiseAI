import { sha256Hex } from './report-digest.js';

export async function readReportFile(call, issueId, version) {
  const scope = { issueId, version };
  const first = await call('reportFile', scope);
  const chunks = [first.base64];
  for (let part = 1; part < (first.parts || 1); part++) {
    const next = await call('reportFile', {
      ...scope,
      part,
      digest: first.digest,
      revision: first.revision,
    });
    if (next.part !== part || next.parts !== first.parts || next.digest !== first.digest)
      throw new Error('The report changed while downloading. Get the PDF again.');
    chunks.push(next.base64);
  }
  const base64 = chunks.join('');
  if (chunks.length > 1 && (await sha256Hex(new TextEncoder().encode(base64))) !== first.digest)
    throw new Error('The PDF failed its integrity check. Get the PDF again.');
  return { name: first.name, base64 };
}
