import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { skillKnowledge, caseDocumentPlan } from '../src/knowledge.js';
import { handoffIssues } from '../src/field-handoff.js';
import { applyCommand } from '../src/workflow.js';
import { openCase } from '../src/model.js';
import { config, intake, issue, form, photos, env } from './fixtures.js';

test('the runtime knowledge pages reproduce the checked-in skills, template and references', async () => {
  const library = skillKnowledge();
  for (const source of library.documents) {
    const chunks = [];
    for (let n = 1; n <= source.pages; n++) chunks.push(skillKnowledge(source.id, n).text);
    assert.equal(
      chunks.join(''),
      await readFile(new URL('../' + source.path, import.meta.url), 'utf8'),
    );
  }
  const template = skillKnowledge('case-template');
  assert.match(template.text, /Evidence register/);
  assert.ok(library.documents.some((d) => d.id === 'valuation-families'));
  assert.ok(library.documents.some((d) => d.id === 'requester-forms'));
  assert.ok(
    library.documents.some((d) => d.id === 'working-example' && /fictional/i.test(d.title)),
  );
  assert.throws(() => skillKnowledge('../.env'), /knowledge source/i);
  assert.throws(() => skillKnowledge('case-template', 0), /page/i);
});

test('both native Rovo skill packs declare the two authenticated tools and all local links resolve', async () => {
  for (const key of ['create-real-appraiser-field-case', 'prepare-real-appraiser-valuation']) {
    const root = new URL('../static/skills/' + key + '/', import.meta.url);
    const text = await readFile(new URL('SKILL.md', root), 'utf8');
    assert.ok(text.includes('name: ' + key));
    assert.match(text, /allowed-tools: read-appraisal-drafting-task read-appraisal-knowledge/);
    const queue = [new URL('SKILL.md', root)],
      seen = new Set();
    while (queue.length) {
      const current = queue.pop();
      if (seen.has(current.href)) continue;
      seen.add(current.href);
      const content = await readFile(current, 'utf8');
      for (const m of content.matchAll(/\]\(([^\s)]+)\)/g)) {
        const target = new URL(m[1], current);
        if (target.protocol !== 'file:') continue;
        assert.ok(target.href.startsWith(root.href), m[1]);
        queue.push(target);
      }
    }
  }
});

test('a field case pins its skill edition, family and requester observations at intake', () => {
  const c = openCase(
    {
      ...intake,
      bank: 'HDFC BANK LTD',
      branch: 'Vidhyadhar Nagar',
      requesterPropertyType: 'Row House',
      reportType: 'Land and Building',
    },
    config,
    issue,
    'office',
    env('office').time,
  );
  const plan = c.brief.caseDocument;
  assert.equal(plan.edition, skillKnowledge().edition);
  assert.equal(plan.formId, 'hdfc-standard');
  assert.ok(plan.sections.includes('Evidence register'));
  assert.ok(plan.requesterItems.some((f) => f.key === 'plan_ref'));
  assert.ok(!plan.requesterItems.some((f) => f.key === 'market'));
  assert.match(plan.familyGuidance, /floor/i);
  const land = caseDocumentPlan({ ...intake, type: 'Vacant land', bank: 'Unknown' });
  assert.match(land.familyGuidance, /setbacks/i);
  assert.equal(land.formId, 'working-record');
  const shop = caseDocumentPlan({ ...intake, requesterPropertyType: 'Shop' });
  assert.match(shop.familyGuidance, /saleable areas/i);
  const unresolved = caseDocumentPlan({ ...intake, type: 'Industrial property' });
  assert.match(unresolved.familyGuidance, /confirm the valuation family/i);
  const conflicting = caseDocumentPlan({ ...intake, type: 'Apartment', reportType: 'Land' });
  assert.match(conflicting.familyGuidance, /differs/i);
});

test('an existing active inspection gains the requester plan when next checked without inventing field evidence', () => {
  let c = openCase(
    {
      ...intake,
      bank: 'HDFC BANK LTD',
      branch: 'Vidhyadhar Nagar',
      requesterPropertyType: 'Row House',
    },
    config,
    issue,
    'office',
    env('office').time,
  );
  delete c.brief.caseDocument;
  c = applyCommand(c, 'assign', { accountId: 'field' }, env('office'));
  c = applyCommand(c, 'start', {}, env('field'));
  const checked = applyCommand(c, 'checkData', { form, evidence: photos }, env('field'));
  assert.equal(checked.fieldCheck.passed, true);
  assert.equal(checked.brief.caseDocument.formId, 'hdfc-standard');
  const accepted = applyCommand(checked, 'submit', {}, env('field'));
  assert.equal(accepted.submissions[0].caseDocument.formId, 'hdfc-standard');
  assert.deepEqual(accepted.submissions[0].form.handoff?.market || [], []);
});

test('the field handoff preserves reported zero and local units, reserves attachment IDs, and distinguishes optional Rovo questions', () => {
  const c = {
    caseFormat: { fields: [{ key: 'constructor', label: 'Name of constructor', required: true }] },
    casePreparation: {
      questions: [{ key: 'rovo:1', label: 'Any limitation at the visit?', required: false }],
    },
  };
  const packet = {
    sources: [{ id: 'E1', title: 'Field survey', availability: 'copy', locator: 'Page 1' }],
    market: [
      {
        kind: 'guideline',
        component: 'Plot 1',
        description: 'Extract',
        date: '2026-12-01',
        unit: 'bigha',
        currency: 'INR',
        areaBasis: 'Cadastral',
        rate: '0',
        source: 'E1',
      },
    ],
    formatAnswers: {},
  };
  const issues = () => handoffIssues(c, { handoff: packet });
  assert.deepEqual(issues(), ['Complete Name of constructor.']);
  packet.formatAnswers.constructor = 'As recorded in the inspection';
  assert.deepEqual(issues(), []);
  packet.sources[0].id = 'Attachment/17';
  assert.ok(issues().some((line) => /attachment.*reserved|reserved.*attachment/i.test(line)));
});

test('the checked case preserves typed evidence, firm answers and the exact template handed to the officer', () => {
  const office = env('office'),
    field = env('field');
  let c = openCase(intake, config, issue, 'office', office.time);
  c.caseFormat = {
    title: 'Firm visit form',
    version: 3,
    fields: [{ key: 'drainage', label: 'Drainage observation', section: 'Site', required: true }],
  };
  c = applyCommand(c, 'assign', { accountId: 'field' }, office);
  c = applyCommand(c, 'start', {}, field);
  const handoff = {
    sources: [
      {
        id: 'D1',
        title: 'Survey record',
        kind: 'plan',
        availability: 'copy',
        date: '2026-12-10',
        issuer: 'Surveyor',
        locator: 'p. 2',
        attachmentId: photos[0].id,
      },
    ],
    boundaries: [{ direction: 'North', deed: 'Plot 43', observed: 'Plot 43', source: 'D1' }],
    components: [{ component: 'Ground floor', measured: '800', unit: 'sq ft', source: 'D1' }],
    market: [],
    observations: [],
    gaps: [],
    formatAnswers: {},
  };
  const runCheck = () =>
    applyCommand(c, 'checkData', { form: { ...form, handoff }, evidence: photos }, field);
  let result = runCheck();
  assert.equal(result.fieldCheck.passed, false);
  handoff.formatAnswers.drainage = 'Municipal connection observed at inspection.';
  const checked = runCheck();
  assert.equal(checked.fieldCheck.passed, true);
  const first = applyCommand(checked, 'submit', {}, field);
  assert.equal(first.submissions[0].form.handoff.sources[0].id, 'D1');
  assert.equal(first.submissions[0].form.handoff.boundaries[0].source, 'D1');
  assert.equal(
    first.submissions[0].form.handoff.formatAnswers.drainage,
    handoff.formatAnswers.drainage,
  );
  assert.equal(first.submissions[0].caseDocument.edition, skillKnowledge().edition);
  assert.equal(first.submissions[0].caseDocument.caseFormatVersion, 3);
  assert.throws(
    () => applyCommand(first, 'saveField', { form, evidence: photos }, field),
    /locked/i,
  );
  handoff.boundaries[0].observed = 'Changed after check';
  assert.throws(
    () => applyCommand(checked, 'submit', { form: { ...form, handoff }, evidence: photos }, field),
    /changed/i,
  );
  handoff.boundaries[0].source = 'unknown';
  assert.equal(runCheck().fieldCheck.passed, false);
  handoff.sources[0].attachmentId = 'other-issue-id';
  assert.throws(runCheck, /attachment/i);
});
