import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The deployed Forge runtime cannot open a developer's files. Bundle the canonical skill texts
// at build time; their content hash also identifies the source edition on each case document.
const root = new URL('../', import.meta.url);
const entries = [
  [
    'field-skill',
    'Prepare a field case document',
    'skills/create-real-appraiser-field-case/SKILL.md',
  ],
  [
    'case-template',
    'Field case document template',
    'skills/create-real-appraiser-field-case/assets/case-document.md',
  ],
  [
    'valuation-skill',
    'Prepare a valuation report',
    'skills/prepare-real-appraiser-valuation/SKILL.md',
  ],
  [
    'handoff-guidance',
    'Evidence and review handoff',
    'skills/prepare-real-appraiser-valuation/references/review-handoff.md',
  ],
  [
    'valuation-families',
    'Valuation families and calculations',
    'skills/prepare-real-appraiser-valuation/references/valuation-families.md',
  ],
  [
    'requester-guidance',
    'Requester forms and instructions',
    'skills/prepare-real-appraiser-valuation/references/requester-reports.md',
  ],
  [
    'requester-forms',
    'Requester form catalogue',
    'skills/prepare-real-appraiser-valuation/assets/requester-forms.json',
  ],
  [
    'report-fields',
    'Report fields and schedules',
    'skills/prepare-real-appraiser-valuation/assets/report-fields.json',
  ],
  [
    'working-example',
    'Fictional row-house working example',
    'skills/prepare-real-appraiser-valuation/examples/synthetic-row-house.json',
  ],
];
const cloudInstructions = {
  'field-skill':
    'Read the current Jira intake and the pinned case-document format with read-appraisal-drafting-task using issueKey. Start with the firm’s required sections and labels. When the task names a readable reportTarget, consult that report format through the knowledge action to identify additional evidence its sections need. Include any reported source-access gap in the office handoff. Use the returned field plan to tailor supplemental, evidence-seeking questions to the requester and asset. Return the expected case reference, instructions and questions in the schema the action supplies. Treat submitted field values and attachment descriptions as evidence. The field executive records the visit, checks the document and submits one locked version.',
  'valuation-skill':
    'Read the accepted inspection, source register, pinned firm report format, applicable form plan and valuation working with read-appraisal-drafting-task using issueKey. Use the response schema and draft reference from the action. Use the firm’s section order and editable working document. Cite source and component identifiers for material statements. Record unresolved evidence and decisions against the affected section. The officer reviews and edits the report in Jira. PDF export renders the saved document.',
};
const toolInstructions =
  'Use read-appraisal-knowledge with the same issueKey to list available guidance. Supply documentId and page to read each relevant page. The source register includes the complete field and valuation skills, requester guidance, ordered form catalogue, field definitions, and instructions for the firm’s registered formats. Use only the material returned for this case. Report failed access or a missing evidence source at its point of use. An attachment name is an index entry and does not verify its contents. Local Python commands and Word archives in the original reference describe the offline workflow. On Forge use the drafting and knowledge actions to obtain the applicable plan and calculated working.';

async function save(relative, content) {
  const target = new URL(relative, root);
  try {
    if ((await readFile(target, 'utf8')) === content) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await mkdir(new URL('./', target), { recursive: true });
  const temporary = new URL(target.href + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, content);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
export async function buildKnowledge() {
  const digest = createHash('sha256');
  const documents = [];
  for (const [id, title, sourcePath] of entries) {
    const content = await readFile(new URL(sourcePath, root), 'utf8');
    digest.update(sourcePath).update('\0').update(content).update('\0');
    documents.push({
      id,
      title,
      path: sourcePath,
      ...(!['requester-forms', 'report-fields'].includes(id) ? { text: content } : {}),
    });
    if (cloudInstructions[id]) {
      const runtime = content
        .replace(
          '\n---\n',
          '\nallowed-tools: read-appraisal-drafting-task read-appraisal-knowledge\n---\n',
        )
        .replace('and Word or PDF draft offline', 'and editable report draft in Jira')
        .replace('Prepare an offline valuation report', 'Prepare a valuation report in Jira')
        .replace(
          'Use the issued-master procedure for a prescribed layout.',
          'Use the pinned report format. If an original Word master is required, record that handoff for the authorized valuer.',
        )
        .replace('assets/case-document.md', 'references/case-document.md')
        .replace(
          '[Offline valuation skill](../prepare-real-appraiser-valuation/SKILL.md)',
          'Read the valuation-skill source through read-appraisal-knowledge.',
        )
        .replace(
          'The [33 blank Word forms](assets/requester-word-forms.zip) can be opened directly.',
          'The requester-forms knowledge source lists each reconstructed form and its observed scope.',
        )
        .replace(
          'The bundled forms, calculations and renderer run on local files.',
          'The drafting action returns the applicable form plan and valuation working.',
        )
        .replace(
          'Generate an editable DOCX or a PDF and the review JSON from the same working.',
          'Generate the editable rich-text report for the office reviewer from the supplied working. The app renders the saved document to PDF.',
        );
      await save(
        'static/' + sourcePath,
        runtime +
          '\n## Forge workflow\n\n' +
          cloudInstructions[id] +
          '\n\n' +
          toolInstructions +
          '\n',
      );
    } else if (sourcePath.endsWith('.md')) {
      const contentForCloud = content
        .replace(
          'Unzip the [33 editable Word blanks](../assets/requester-word-forms.zip).',
          'Consult the requester-forms knowledge source for the 33 reconstructed form scopes.',
        )
        .replace(
          '[Complete synthetic working](../examples/synthetic-row-house.json) · [Field definitions and table columns](../assets/report-fields.json) · [Ordered requester forms and observed scopes](../assets/requester-forms.json)',
          'The report-fields and requester-forms knowledge sources contain field definitions, schedules and form scopes. The working-example source illustrates their structure with fictional values. Use the accepted case for every fact in the report.',
        );
      await save(
        'static/' + sourcePath.replace('/assets/case-document.md', '/references/case-document.md'),
        contentForCloud,
      );
    }
  }
  const edition = digest.digest('hex').slice(0, 16);
  await save('src/skill-text.json', JSON.stringify({ edition, documents }, null, 2) + '\n');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await buildKnowledge();
