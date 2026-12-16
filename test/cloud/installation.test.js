import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const environment = 'development';

async function forgeJson(...args) {
  const { stdout } = await run('forge', [...args, '--json'], { timeout: 60_000 });
  return JSON.parse(stdout);
}

test('appraise.ai cloud installation', async (t) => {
  const site = process.env.APPRAISE_SITE;
  assert.ok(site, 'Set APPRAISE_SITE to the intended Atlassian site hostname.');
  const installations = await forgeJson('install', 'list');
  const installation = installations.find(
    (row) => row.site === site && row.environment === environment,
  );
  assert.ok(installation, 'Expected a development installation on ' + site);

  await t.test('Jira and Confluence share an up-to-date installation', () => {
    assert.match(installation.product, /\bJira\b/);
    assert.match(installation.product, /\bConfluence\b/);
    assert.equal(installation.status, 'Up-to-date');
  });

  await t.test(
    'the installed release includes the workspace, case panel, Rovo agents and draft receiver',
    async () => {
      const major = String(parseInt(installation.appVersion, 10));
      const release = await forgeJson(
        'version',
        'details',
        '-e',
        environment,
        '--major-version',
        major,
        '--non-interactive',
      );
      const modules = new Map(
        release.modules.flatMap((group) => group.items.map((m) => [m.key, m])),
      );
      assert.equal(modules.get('valuation-workspace')?.properties.resolver.function, 'resolver');
      assert.equal(modules.get('valuation-case')?.properties.resolver.function, 'resolver');
      assert.equal(modules.get('mailbox-callback')?.properties.function, 'mailbox-callback-fn');
      assert.equal(modules.get('mailbox-callback')?.properties.response?.type, 'static');
      assert.equal(modules.get('mailbox-schedule')?.properties.function, 'mailbox-poll-fn');
      assert.equal(modules.get('mailbox-schedule')?.properties.interval, 'fiveMinute');
      assert.ok(
        modules.get('valuation-context-agent')?.properties.actions.includes('appraisal-context'),
      );
      assert.equal(modules.get('appraisal-context')?.properties.actionVerb, 'GET');
      assert.equal(modules.get('appraisal-context')?.properties.function, 'agent-context');
      const reportAgent=modules.get('appraisal-report-agent')?.properties;
      for(const key of ['read-accepted-inspection','read-appraisal-drafting-task','read-appraisal-knowledge']) assert.ok(reportAgent?.actions.includes(key),key);
      for(const key of ['field-case-skill','valuation-report-skill']){
        assert.ok(modules.has(key),key);
        assert.ok(reportAgent?.skills.includes(key),key);
      }
      assert.equal(modules.get('read-accepted-inspection')?.properties.actionVerb, 'GET');
      assert.deepEqual(modules.get('appraisal-automation')?.properties.actions, [
        'save-rovo-report', 'claim-mail-candidate', 'save-mail-decision',
      ]);
      const mailAgent = modules.get('mailbox-valuation-screener')?.properties;
      assert.equal(mailAgent?.name, 'Mailbox Valuation Screener');
      assert.equal(mailAgent?.actions?.length || 0, 0);
      assert.equal(mailAgent?.skills?.length || 0, 0);
      const claim = modules.get('claim-mail-candidate')?.properties;
      assert.equal(claim?.function, 'claim-mail-fn');
      assert.equal(claim?.actionVerb, 'CREATE');
      assert.deepEqual(claim?.outputContext, { entityName: 'candidate', outputType: 'OBJECT', outputDomain: 'appraisal' });
      assert.equal(claim?.outputs.available.type, 'boolean');
      assert.equal(claim?.outputs.reference.type, 'string');
      assert.equal(claim?.outputs.message.type, 'string');
      assert.equal(modules.get('save-mail-decision')?.properties.function, 'save-mail-fn');
      assert.equal(modules.get('save-rovo-report')?.properties.function, 'report-result');
      for (const handler of [
        'index.handler',
        'index.agentContext',
        'index.reportInput',
        'index.reportResult',
        'index.draftingTask',
        'index.knowledgeAction',
        'mail-runtime.mailCallback',
        'mail-runtime.pollMailboxes',
        'mail-screening-runtime.claimCandidate',
        'mail-screening-runtime.saveDecision',
      ]) {
        assert.ok(
          release.functions.some((fn) => fn.handler === handler && fn.runtimeName === 'nodejs24.x'),
          handler,
        );
      }
      for (const scope of [
        'read:page:confluence',
        'read:graph:user:atlassian',
        'read:graph:issue:jira',
      ]) {
        assert.ok(release.scopes.includes(scope), scope);
      }
    },
  );

  await t.test('Forge has activated the appraisal storage index', async () => {
    const indexes = await forgeJson('storage', 'entities', 'indexes', 'list', '-e', environment);
    assert.ok(
      indexes.some(
        (index) =>
          index.entityName === 'appraisal' &&
          index.range === 'key (data key)' &&
          index.indexStatus === 'ACTIVE',
      ),
    );
    assert.ok(
      indexes.some((index) =>
        index.entityName === 'mailbox-project' && index.indexName === 'by-connection' &&
        index.partition === 'state' && index.range === 'projectId' && index.indexStatus === 'ACTIVE',
      ),
      'The active mailbox connection index is required for scheduled intake.',
    );
  });
});
