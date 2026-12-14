import { required, requireThat } from './model.js';
import { caseKnowledge } from './knowledge.js';
import { valuationDraft } from './valuation/draft.js';
import { buildWorkingDocument } from './valuation/document.js';
import { normalizeReportDocument } from './report-document.js';
import { fillFirmDocument } from './formats.js';

export function envelope(response) {
  const lines = required(response, 'a Rovo draft', 105000)
    .trim()
    .replace(/\r\n/g, '\n')
    .split('\n');
  const reference = lines
    .shift()
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/^draft reference\s*[:-]\s*/i, '')
    .replace(/^(\*\*|__|\x60)(.+)\1$/, '$2')
    .trim();
  const body = lines
    .join('\n')
    .trim()
    .replace(/^\x60\x60\x60(?:json)?\n([\s\S]*?)\n\x60\x60\x60$/i, '$1')
    .trim();
  let json = null;
  if (body.startsWith('{')) {
    try {
      json = JSON.parse(body);
    } catch {
      throw Error('Rovo returned incomplete JSON. Retry drafting.');
    }
  }
  return { reference, body, json };
}
export function caseTask(c) {
  return {
    task: 'case-document',
    draftReference: c.casePreparation.reference,
    intake: c.intake,
    skill: 'create-real-appraiser-field-case',
    plan: c.brief.caseDocument || caseKnowledge(c.intake).caseDocument,
    format: c.caseFormat
      ? {
          title: c.caseFormat.title,
          version: c.caseFormat.version,
          sections: c.caseFormat.sections,
          fields: c.caseFormat.fields,
        }
      : null,
    returnFormat: {
      instructions: 'Case-specific field instructions',
      questions: [
        { section: 'Field visit', label: 'An evidence question for the field executive' },
      ],
    },
  };
}
export function receiveCaseBrief(c, response, time) {
  const { reference, json } = envelope(response);
  requireThat(
    reference === c.casePreparation?.reference,
    'Rovo returned a brief for a different case.',
  );
  requireThat(
    c.status === 'New request' && c.casePreparation.state === 'waiting',
    'There is no pending case document.',
  );
  requireThat(
    json && Array.isArray(json.questions) && json.questions.length <= 24,
    'A case brief must contain instructions and up to 24 questions.',
  );
  const instructions = required(json.instructions, 'case instructions', 5000);
  const seen = new Set();
  const questions = json.questions.map((q, i) => {
    const label = required(q.label, 'a question', 240),
      section = required(q.section, 'a section', 160);
    requireThat(!seen.has(section + '|' + label), 'The case brief contains a duplicate question.');
    seen.add(section + '|' + label);
    return { key: 'rovo:' + (i + 1), section, label, required: false };
  });
  Object.assign(c.casePreparation, { state: 'ready', instructions, questions, preparedAt: time });
  c.audit.push({
    event: 'Rovo prepared the field case document',
    actor: 'Appraisal Report Agent',
    time,
  });
}
export function routeReport(
  c,
  r,
  sections = {},
  working = valuationDraft(
    c,
    c.submissions.find((v) => v.version === r.submission),
  ),
) {
  const document = c.reportFormat
    ? fillFirmDocument(c.reportFormat, c, r, sections, working)
    : buildWorkingDocument(c, r, sections, working);
  return normalizeReportDocument(document);
}
export function reportOutline(c, working) {
  return c.reportFormat?.sections?.length
    ? c.reportFormat.sections
    : working.sections.map((s) => s.heading);
}
export function receiveReportSections(c, r, reply) {
  const working = valuationDraft(
    c,
    c.submissions.find((v) => v.version === r.submission),
  );
  const sections = {};
  if (reply.json) {
    const allowed = new Set(reportOutline(c, working));
    const incoming = reply.json.sections;
    requireThat(
      incoming &&
        typeof incoming === 'object' &&
        !Array.isArray(incoming) &&
        Object.keys(incoming).length > 0,
      'Return a draft for the named report sections.',
    );
    for (const [heading, body] of Object.entries(incoming)) {
      requireThat(allowed.has(heading), 'Rovo returned an unknown report section: ' + heading);
      sections[heading] = required(body, 'section text', 12000);
    }
  } else {
    requireThat(
      !c.casePreparation,
      'Rovo must return the requested report sections for this case.',
    );
  }
  return routeReport(c, r, sections, working);
}
