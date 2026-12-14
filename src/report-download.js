import { createHash } from 'node:crypto';
import { kvs } from '@forge/kvs';
import { requireThat } from './model.js';

const pieceSize = 180000;
const piecesPerResponse = 20;
const responseSize = pieceSize * piecesPerResponse;
const lifetime = { ttl: { value: 15, unit: 'MINUTES' } };
const maxParts = 32;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const prefix = (scope, digest) => 'report-preview:' + hash(JSON.stringify([...scope, digest]));

// Keep exactly the generated preview bytes across calls, even if a Jira thumbnail changes.
export function previewDownloads(client = kvs) {
  return {
    async start(scope, base64) {
      if (base64.length <= responseSize) return { base64 };
      const parts = Math.ceil(base64.length / responseSize);
      requireThat(
        parts <= maxParts,
        'The PDF is too large to download. Use exhibit links for additional photographs.',
      );
      const digest = hash(base64);
      const key = prefix(scope, digest);
      for (let offset = responseSize; offset < base64.length; offset += pieceSize * 8) {
        const writes = [];
        for (let i = offset; i < Math.min(offset + pieceSize * 8, base64.length); i += pieceSize)
          writes.push(
            client.set(key + ':' + i / pieceSize, base64.slice(i, i + pieceSize), lifetime),
          );
        await Promise.all(writes);
      }
      await client.set(key, { parts, length: base64.length }, lifetime);
      return { base64: base64.slice(0, responseSize), digest, parts, part: 0 };
    },
    async part(scope, digest, part) {
      requireThat(
        typeof digest === 'string' &&
          /^[a-f0-9]{64}$/.test(digest) &&
          Number.isSafeInteger(part) &&
          part > 0 &&
          part < maxParts,
        'Select a valid PDF part.',
      );
      const key = prefix(scope, digest);
      const info = await client.get(key);
      requireThat(
        info && part < info.parts,
        'The draft changed or the download expired. Get the draft PDF again.',
      );
      const start = part * piecesPerResponse,
        end = Math.min(start + piecesPerResponse, Math.ceil(info.length / pieceSize));
      const chunks = await Promise.all(
        Array.from({ length: end - start }, (_, i) => client.get(key + ':' + (start + i))),
      );
      requireThat(
        chunks.every((c) => typeof c === 'string'),
        'The download expired. Get the draft PDF again.',
      );
      return { base64: chunks.join(''), part, parts: info.parts, digest };
    },
  };
}
