import { readFile } from 'node:fs/promises';
import { STAGES } from '../src/model.js';
import { makeService } from '../src/service.js';
import { sampleIntake } from '../ui/example-request.js';
import { exampleInspection, exampleSetup, exampleLocations } from './example.js';
import formats from './fixtures/juniper/formats.json' with { type: 'json' };

const originals = new URL('./fixtures/juniper/', import.meta.url);
const photographs = [
  ['Front elevation', 'front-elevation', 'Two occupied floors behind the street gate.'],
  ['Approach road', 'approach-road', 'Residential approach from the south.'],
  ['Entrance', 'entrance', 'Entrance gate and passage into the dwelling.'],
  ['Living room', 'living-room', 'Ground-floor living room.'],
  ['Bedroom', 'bedroom', 'First-floor bedroom.'],
  ['Kitchen', 'kitchen', 'Kitchen counter and window.'],
  ['Bathroom', 'bathroom', 'Tiled bathroom and fittings.'],
  ['Rear elevation', 'rear-elevation', 'Rear service courtyard and upper floor.'],
  ['Terrace / roof', 'roof-terrace', 'Roof terrace and internal stair enclosure.'],
  ['Boundary / measurement', 'boundary', 'Tape at the plot boundary.'],
];

export async function seedFirmDemo(site) {
  for (const page of formats) site.pages.set(page.id, page);
  const account = (id) => ({ accountId: id, projectId: '20' });
  const admin = makeService(site.api('admin'), site.store);
  const office = makeService(site.api('office'), site.store);
  const fieldApi = site.api('field'),
    field = makeService(fieldApi, site.store);
  const branch = 'Format pipeline demo',
    bank = 'Meridian Bank';
  await admin.configure(account('admin'), {
    revision: 0,
    config: {
      ...exampleSetup,
      locations: exampleLocations,
      firm: 'Juniper Demo Valuations',
      bank,
      unit: 'sq ft',
      types: ['Independent house', 'Apartment', 'Vacant land'],
      workType: '10',
      correctionType: '11',
      mapping: Object.fromEntries(STAGES.map((s, i) => [s, String(i + 1)])),
      formats: [
        { kind: 'case', pageId: formats[0].id, requester: bank, branch },
        { kind: 'report', pageId: formats[1].id, requester: bank, branch },
      ],
    },
  });
  const intake = {
    ...sampleIntake,
    historyKey: 'VAL-19',
    bank,
    branch,
    reference: 'JUNIPER-DEMO-007',
    program: 'Home loan',
    reportType: 'Land and Building',
    received: '2026-12-10',
    effectiveDate: '2026-12-14',
    due: '2026-12-18',
    scope: 'Plot 42 and both floors of its independent dwelling.',
    notes: 'Verify the terrace and the first-floor extension.',
  };
  const issue = site.createIssue('Juniper · ' + intake.address, '7'),
    scope = { issueId: issue.id };
  async function command(actor, name, args = {}) {
    const svc = actor === 'office' ? office : field,
      ctx = account(actor);
    const { record } = await svc.detail(ctx, scope);
    return svc.change(ctx, { ...scope, revision: record.revision, command: name, args });
  }
  async function readSource(documentId) {
    const ctx = account('office');
    const first = await office.agentKnowledge(ctx, { ...scope, documentId, page: 1 });
    let text = first.text;
    for (let page = 2; page <= first.pages; page++)
      text += (await office.agentKnowledge(ctx, { ...scope, documentId, page })).text;
    return JSON.parse(text);
  }
  async function agentReply(task, body) {
    await office.receiveAgentReport(account('office'), {
      ...scope,
      response: task.draftReference + '\n' + JSON.stringify(body),
    });
  }
  await office.enroll(account('office'), { ...scope, intake });
  const first = await office.draftingTask(account('office'), scope);
  const fieldFormat = await readSource('case-format');
  await agentReply(first, {
    instructions:
      'Compare the filed plan with each occupied floor. Record the route to the terrace, any inspection limitation and an exhibit ID. Keep the comparable and measured area attributable.',
    questions: [
      {
        section: 'Measurements and source register',
        label: 'Which floor accounts for the area discrepancy?',
      },
    ],
  });
  await command('field', 'start');
  async function upload(path, mime) {
    const data = await readFile(new URL(path, originals));
    return fieldApi.upload(issue, {
      name: path.split('/').at(-1),
      mime,
      base64: data.toString('base64'),
    });
  }
  const evidence = [];
  for (const [category, file, caption] of photographs) {
    const photo = await upload('photos/' + file + '.jpg', 'image/jpeg');
    evidence.push({ ...photo, category, caption: 'Fictional photo. ' + caption });
  }
  const sheet = await upload('field-measurement.txt', 'text/plain'),
    comp = await upload('comparable-sale.txt', 'text/plain');
  const roof =
    'Reached via the internal stair. The south-east terrace outlet was visible (E1, Roof access; roof-terrace.jpg).';
  const answers = {
    'Roof access': roof,
    'Terrace drainage observation': 'Outlet visible at the south-east parapet.',
    'Floor or component reference': 'Ground and first floors of Plot 42.',
    'Measurement limitation': 'The filed plan does not show the 130 sq ft first-floor extension.',
  };
  const prepared = (await field.detail(account('field'), scope)).record.data;
  const extra = prepared.casePreparation.questions[0];
  const form = {
    ...exampleInspection({ intake }, true),
    visitDate: '2026-12-14',
    documents: 'Fictional measurement sheet E1 and comparable register entry E2 are attached.',
    handoff: {
      sources: [
        {
          id: 'E1',
          kind: 'inspection',
          title: 'Fictional field measurement sheet',
          issuer: 'Juniper demo field executive',
          date: '2026-12-14',
          availability: 'original',
          locator: 'Plot measurements, built-up floors and roof access',
          attachmentId: sheet.id,
        },
        {
          id: 'E2',
          kind: 'sale-comparable',
          title: 'Fictional adjacent plot sale',
          issuer: 'Juniper demo sale register',
          date: '2026-12-10',
          availability: 'copy',
          locator: 'Entry JD-10',
          component: 'Plot 42',
          attachmentId: comp.id,
        },
      ],
      components: [
        { component: 'Plot 42', basis: 'Land', measured: '1200', unit: 'sq ft', source: 'E1' },
        {
          component: 'Ground floor',
          use: 'Residential',
          basis: 'Built-up',
          documented: '800',
          measured: '800',
          unit: 'sq ft',
          source: 'E1',
        },
        {
          component: 'First floor',
          use: 'Residential',
          basis: 'Built-up',
          documented: '520',
          measured: '650',
          unit: 'sq ft',
          source: 'E1',
          limitation: 'Additional approval is outstanding for the 130 sq ft extension.',
        },
      ],
      market: [
        {
          kind: 'comparable',
          component: 'Plot 42',
          description: 'Adjoining residential plot — register JD-10',
          date: '2026-12-10',
          rate: '4800',
          currency: 'INR',
          unit: 'sq ft',
          areaBasis: 'Land',
          source: 'E2',
        },
      ],
      gaps: [
        {
          item: 'Approval for first-floor extension',
          impact: 'Officer to decide how the 130 sq ft extension affects the valuation.',
          neededFrom: 'Owner or approving authority',
        },
      ],
      formatAnswers: {
        ...Object.fromEntries(fieldFormat.fields.map((f) => [f.key, answers[f.label]])),
        [extra.key]: 'The first floor measures 650 sq ft against 520 sq ft on the filed plan (E1).',
      },
    },
  };
  await command('field', 'checkData', { form, evidence });
  await command('field', 'submit');
  const reportTask = await office.draftingTask(account('office'), scope);
  const snapshot = await readSource('accepted-inspection');
  const reportFormat = await readSource('report-format');
  const sectionNames = new Set(reportFormat.sections);
  const area = Number(snapshot.area).toLocaleString('en-IN') + ' ' + snapshot.unit;
  const sections = {
    'Site inspection and access':
      'The accepted site record identifies Plot 42 and the terrace access described above. The exhibit register includes street, interior and roof views. [E1]',
    'Valuation working and officer opinion':
      'The accepted floor schedule totals ' +
      area +
      '. The first-floor difference of 130 sq ft requires confirmation of approval. The recorded land sale gives a component indication only. The officer must consider comparability before adopting a rate. [E1, E2]',
  };
  await agentReply(reportTask, {
    summary:
      'Fictional Juniper working report based on the accepted inspection and two referenced originals.',
    sections: Object.fromEntries(
      Object.entries(sections).filter(([section]) => sectionNames.has(section)),
    ),
  });
  const report = (await field.detail(account('field'), scope)).record.data.reports.at(-1);
  await command('field', 'sendForReview', {
    version: report.version,
    document: report.document,
    checks: report.checks.map(() => true),
  });
  return issue.id;
}
