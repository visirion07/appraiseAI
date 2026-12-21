import { STAGES } from '../src/model.js';
import { makeService } from '../src/service.js';
import { sampleIntake } from '../ui/example-request.js';
import { exampleInspection, exampleSetup, exampleLocations } from './example.js';

export async function seedPreview(site, legacyRoster = false) {
  const scope = (id) => ({ accountId: id, projectId: '20' });
  const service = (id) => makeService(site.api(id), site.store);
  const config = {
    ...exampleSetup,
    unit: 'sq ft',
    types: ['Independent house', 'Apartment', 'Vacant land'],
    workType: '10',
    correctionType: '11',
    mapping: Object.fromEntries(STAGES.map((s, i) => [s, String(i + 1)])),
  };
  if (legacyRoster) await site.store.write('config:20', 0, config);
  else await service('admin').configure(scope('admin'), {
    revision: 0, config: { ...config, locations: exampleLocations },
  });
  const issueId = site.createIssue(sampleIntake.address).id;
  await service('office').enroll(scope('office'), { issueId, intake: { ...sampleIntake, historyKey: 'VAL-19' } });
  await service('office').receiveAgentReport(scope('office'),{issueId,response:'VAL-'+issueId+'/case-v1\n'+JSON.stringify({instructions:'Reconcile the measured area and document evidence.',questions:[]})});
  async function command(actor, action, args) {
    const svc = service(actor),
      ctx = scope(actor),
      record = (await svc.detail(ctx, { issueId })).record;
    await svc.change(ctx, { issueId, revision: record.revision, command: action, args });
  }
  await command('office', 'assign', legacyRoster ? { accountId: 'field' } : { confirm: true });
  await command('field', 'start', {});
  await command('field', 'checkData', {
    form: exampleInspection({ intake: sampleIntake }, false),
    evidence: site.sampleEvidence(issueId, false),
  });
  return issueId;
}
