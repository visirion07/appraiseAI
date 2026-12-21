import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildKnowledge } from './build-knowledge.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
export async function bundle(local = false) {
  await buildKnowledge();
  const outdir = path.join(root, local ? '.local/ui' : 'static/app');
  await mkdir(outdir, { recursive: true });
  await build({
    absWorkingDir: root,
    entryPoints: ['ui/app.jsx'],
    outfile: path.join(outdir, 'workspace.js'),
    bundle: true,
    minify: !local,
    format: 'iife',
    target: ['es2022'],
    alias: { 'appraise-host': path.join(root, local ? 'scripts/local-host.js' : 'ui/forge.js') },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
  });
  await copyFile(path.join(root, 'ui/app-icon.svg'), path.join(outdir, 'app-icon.svg'));
  await copyFile(path.join(root, 'ui/index.html'), path.join(outdir, 'index.html'));
  if (!local) {
    const dir = path.join(root, 'static/automation');
    await mkdir(dir, { recursive: true });
    await build({
      absWorkingDir: root,
      entryPoints: ['ui/automation.js'],
      outfile: path.join(dir, 'config.js'),
      bundle: true,
      minify: true,
      target: ['es2022'],
    });
    await copyFile(path.join(root, 'ui/automation.html'), path.join(dir, 'index.html'));
    await copyFile(path.join(outdir, 'app-icon.svg'), path.join(dir, 'app-icon.svg'));
  }
  return outdir;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await bundle();
