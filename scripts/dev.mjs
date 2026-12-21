import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { bundle } from './build.mjs';
import { fixture, team } from './fixture.js';
import { makeService } from '../src/service.js';
import { seedPreview } from './seed-preview.js';
import { seedFirmDemo } from './seed-firm-demo.js';
import { mailboxMethods } from '../src/mail-control.js';
import { makePreviewMailbox } from './preview-mail.js';

async function draftInPreview(site, issueId) {
  if (!site.issues.get(issueId)?.labels.includes('appraise-rovo-requested')) return;
  const officer = makeService(site.api('office'), site.store);
  const connection = { projectId: '20', accountId: 'office' };
  const input = await officer.draftingTask(connection, { issueId });
  const report = input.task === 'valuation-report';
  const summary = report
    ? 'Local preview draft. The accepted inspection records ' +
      input.inspection.area +
      ' ' +
      input.inspection.unit +
      ' by ' +
      input.inspection.basis +
      '. ' +
      input.inspection.deviations
    : '';
  const result = report
    ? { summary, sections: { [input.sectionHeadings[0]]: summary } }
    : {
        instructions: 'Check the intake, property identity, available originals and measured area.',
        questions: [],
      };
  await officer.receiveAgentReport(connection, {
    issueId,
    response: input.draftReference + '\n' + JSON.stringify(result),
  });
}

export async function startPreview(port = 0, seed = false, { legacyRoster = false } = {}) {
  const folder = await bundle(true),
    site = fixture();
  const issueId =
    seed === 'firm' ? await seedFirmDemo(site) : seed ? await seedPreview(site, legacyRoster) : null;
  const mailbox = makePreviewMailbox(site, seed === 'mail', draftInPreview, legacyRoster ? 'office' : '');
  const casePath =
    seed === 'mail'
      ? '/?workspace=1&as=admin'
      : issueId
        ? '/?issue=' + issueId + (seed === 'firm' ? '&as=office' : '')
        : '/';
  const mimes = {
    'index.html': 'text/html',
    'workspace.js': 'text/javascript',
    'workspace.css': 'text/css',
    'app-icon.svg': 'image/svg+xml',
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (seed === 'firm' && req.method === 'GET' && url.pathname === '/' && !url.search) {
        res.writeHead(302, { location: casePath }).end();
        return;
      }
      if (
        req.method === 'POST' &&
        req.headers.origin &&
        new URL(req.headers.origin).host !== req.headers.host
      )
        throw Error('Use the local preview origin.');
      if (req.method === 'POST' && /^\/preview-upload\/\d+$/.test(url.pathname)) {
        const actor = req.headers['x-preview-actor'],
          issueId = url.pathname.split('/').at(-1),
          mime = req.headers['content-type'];
        const api = site.api(actor),
          svc = makeService(api, site.store);
        await svc.authorizeUpload({ projectId: '20', accountId: actor }, { issueId, mime });
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 25 * 1024 * 1024) throw Error('The local preview supports files up to 25 MB.');
          chunks.push(chunk);
        }
        const data = await api.upload(
          { id: issueId },
          {
            name: decodeURIComponent(req.headers['x-file-name']),
            mime,
            base64: Buffer.concat(chunks).toString('base64'),
          },
        );
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, data }));
        return;
      }
      if (url.pathname.startsWith('/rpc/') && req.method === 'POST') {
        const actor = req.headers['x-preview-actor'];
        if (!team.some((u) => u.id === actor)) throw Error('Unknown preview identity.');
        let body = '';
        for await (const part of req) {
          body += part;
          if (body.length > 1600000) throw Error('Preview request is too large.');
        }
        const p = JSON.parse(body || '{}'),
          action = url.pathname.slice(5);
        const ctx = {
          projectId: '20',
          projectKey: 'VAL',
          accountId: actor,
          issueId: req.headers['x-preview-issue'] || '',
        };
        const svc = makeService(site.api(actor), site.store);
        let data;
        if (action === 'nativeCreate') {
          if (!['admin', 'office'].includes(actor)) throw Error('Office access required.');
          data = site.createIssue(p.summary).id;
        } else if (mailboxMethods.includes(action)) {
          data = await mailbox.resolve(action, ctx, p);
        } else if (action === 'sampleEvidence') {
          const d = await svc.detail(ctx, p);
          if (actor !== d.record.data.fieldOwner) throw Error('Assigned field user required.');
          data = site.sampleEvidence(p.issueId, p.full);
        } else {
          if (
            !Object.hasOwn(svc, action) ||
            [
              'enrollMail',
              'reportAgentInput',
              'draftingTask',
              'agentKnowledge',
              'receiveAgentReport',
            ].includes(action)
          )
            throw Error('Unknown preview action.');
          data = await svc[action](ctx, p);
          if (['change', 'enroll'].includes(action)) await draftInPreview(site, p.issueId);
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, data }));
        return;
      }
      if (url.pathname.startsWith('/rest/api/3/attachment/content/')) {
        const file = site.files.get('attachment:' + url.pathname.split('/').at(-1));
        if (!file) {
          res.writeHead(404).end();
          return;
        }
        res.setHeader('Content-Type', file.mime);
        res.end(Buffer.from(file.base64, 'base64'));
        return;
      }
      if (/^\/browse\/VAL-\d+$/.test(url.pathname)) {
        const id = url.pathname.split('-').at(-1);
        if (id !== '19') {
          res.writeHead(302, { location: '/?issue=' + id }).end();
          return;
        }
        res.setHeader('Content-Type', 'text/plain');
        res.end(
          site.issues
            .get(id)
            .description.content.map((p) => p.content[0].text)
            .join('\n'),
        );
        return;
      }
      if (url.pathname === '/wiki/pages/viewpage.action') {
        const page = await site.api('office').page(url.searchParams.get('pageId'));
        if (page.previewHtml) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(
            '<!doctype html><meta charset="utf-8"><title>' +
              page.title +
              '</title><main><h1>' +
              page.title +
              '</h1>' +
              page.previewHtml +
              '</main>',
          );
          return;
        }
        res.setHeader('Content-Type', 'text/plain');
        res.end(
          page.title +
            '\n\n' +
            JSON.parse(page.body.atlas_doc_format.value)
              .content.map((p) => p.content[0].text)
              .join('\n'),
        );
        return;
      }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!Object.hasOwn(mimes, name)) {
        res.writeHead(404).end('Use Jira for this action on a cloud installation.');
        return;
      }
      res.setHeader('Content-Type', mimes[name]);
      res.end(await readFile(path.join(folder, name)));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, message: e.message }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  return { server, url, caseUrl: url + casePath, site };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const seed = process.argv.includes('--mail-demo')
    ? 'mail'
    : process.argv.includes('--firm-demo')
      ? 'firm'
      : process.argv.includes('--demo');
  const { caseUrl } = await startPreview(Number(process.env.PORT || 4173), seed);
  console.log('Fictional appraisal workspace at ' + caseUrl);
  if (seed === 'mail')
    console.log(
      'Open Mailbox and select Poll now twice to import two fictional valuation requests.',
    );
}
