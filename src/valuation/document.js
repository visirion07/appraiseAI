import { textBlock, tableBlock } from '../report-document.js';
import { valuationDraft } from './draft.js';

const cite = (ids) => (ids || []).join(', ');
export function attachmentLink(file) {
  if (!/^\d{1,32}$/.test(String(file.id))) return file.name;
  return [
    {
      type: 'text',
      text: file.name,
      marks: [{ type: 'link', attrs: { href: '/rest/api/3/attachment/content/' + file.id } }],
    },
  ];
}
export function exhibitTable(exhibits) {
  return {
    columns: ['Exhibit', 'Description', 'File, page or image reference'],
    rows: exhibits.map((file, i) => [
      String(i + 1),
      [file.category, file.caption].filter(Boolean).join(' · '),
      attachmentLink(file),
    ]),
  };
}
export function referenceTable(source, includeExhibits = true) {
  const rows = Object.entries(source.evidence || {})
    .filter(([id]) => includeExhibits || !id.startsWith('Attachment/'))
    .map(([id, description]) => {
      const name = description || id;
      const issue = id === source.intakeReference && id.match(/^Jira\/([A-Z][A-Z0-9_]*-\d+)$/);
      if (issue)
        return [
          id,
          [
            {
              type: 'text',
              text: name,
              marks: [{ type: 'link', attrs: { href: '/browse/' + issue[1] } }],
            },
          ],
        ];
      const attachments = source.evidenceAttachments || {};
      const attachment = Object.hasOwn(attachments, id)
        ? attachments[id]
        : id.match(/^Attachment\/(\d+)$/)?.[1];
      return [id, attachment ? attachmentLink({ id: attachment, name }) : name];
    });
  return { columns: ['Reference', 'Source and location'], rows };
}
export function photographBlocks(exhibits) {
  return exhibits
    .filter((e) => /^image\/(?:png|jpeg)$/i.test(e.mime || '') && /^\d{1,32}$/.test(String(e.id)))
    .map((e) => ({
      type: 'attachment_image',
      attrs: { id: String(e.id), alt: e.caption || e.category || e.name },
    }));
}
export function indicationTable(indications) {
  return {
    columns: ['Component and evidence', 'Working', 'Indicated amount', 'Sources'],
    rows: indications.map((i) => [
      i.title,
      i.calculation || i.reason,
      i.number === undefined ? i.state : i.text,
      cite(i.sources),
    ]),
  };
}
function sectionBlocks(section, agentText, source) {
  const output = [textBlock(section.heading, 2)];
  if (agentText) output.push(textBlock(agentText));
  if (section.status !== 'applicable') {
    output.push(textBlock(section.status));
    return output;
  }
  let scalar = [];
  const flush = () => {
    if (scalar.length) output.push(tableBlock(['Particular', 'Report entry', 'Evidence'], scalar));
    scalar = [];
  };
  for (const item of section.items) {
    if (!item.columns) {
      scalar.push([item.label, item.text || 'Pending officer input', cite(item.sources)]);
      continue;
    }
    flush();
    output.push(textBlock(item.label, 3));
    let rows = item.rows;
    if (item.key === 'exhibits' && source.exhibits.length) {
      rows = exhibitTable(source.exhibits).rows;
    }
    if (!rows?.length)
      rows = [item.columns.map((_, i) => (i === 0 ? item.text || 'Pending officer input' : ''))];
    output.push(tableBlock(item.columns, rows));
    if (item.sources.length && item.key !== 'exhibits')
      output.push(textBlock('Evidence · ' + cite(item.sources)));
    if (item.minimumRows && rows.length < item.minimumRows)
      output.push(textBlock('Requested minimum · ' + item.minimumRows + ' rows'));
  }
  flush();
  return output;
}

// Create the initial editable document once. Saved officer edits, previews and exports
// use the stored document. Historic v1 narratives can be seeded against their own inspection.
export function buildWorkingDocument(c, report, agentSections = {}, source) {
  const inspection = c.submissions.find((s) => s.version === report.submission);
  if (!inspection?.form)
    throw new Error('The inspection referenced by this report is unavailable.');
  source ??= valuationDraft(c, inspection);
  const { plan, exhibits } = source;
  const content = [
    textBlock(plan.title, 1),
    textBlock(
      [c.key, 'Report v' + report.version, 'Case document v' + inspection.version].join(' · '),
    ),
    textBlock('Form selection · ' + plan.status + ' · ' + plan.edition),
  ];
  if (plan.notes.length) content.push(textBlock(plan.notes.join(' ')));
  if (plan.instructions.length) content.push(textBlock(plan.instructions.join('\n')));
  for (const [index, section] of source.sections.entries()) {
    content.push(...sectionBlocks(section, agentSections[section.heading], source));
    if (
      index === 0 &&
      report.conclusions &&
      !Object.values(agentSections).includes(report.conclusions)
    )
      content.push(textBlock('Inspection findings', 2), textBlock(report.conclusions));
  }
  if (source.observations.length) {
    content.push(
      textBlock('Field observations and requester questions', 2),
      tableBlock(
        ['Item', 'Documented', 'Observed', 'Source', 'Gap'],
        source.observations.map((row) => [
          row.item,
          row.documented,
          row.observed,
          row.source,
          row.gap,
        ]),
      ),
    );
  }
  if (source.indications.length) {
    const t = indicationTable(source.indications);
    content.push(
      textBlock('Component rate indications for officer review', 2),
      tableBlock(t.columns, t.rows),
    );
  }
  const decisions = [
    ...new Set([
      ...source.holds.map((h) => h.reason),
      ...source.handoffQuestions,
      ...source.indications
        .filter((i) => i.state !== 'supported')
        .map((i) => i.title + ' — ' + i.reason),
    ]),
  ];
  if (decisions.length) {
    content.push(textBlock('Decisions for the officer', 2), {
      type: 'bullet_list',
      content: decisions.map((text) => ({ type: 'list_item', content: [textBlock(text)] })),
    });
  }
  const hasRegister = source.sections.some((s) => s.items.some((i) => i.key === 'exhibits'));
  if (!hasRegister && exhibits.length) {
    content.push(
      textBlock('Exhibit register', 2),
      tableBlock(
        ['Category', 'File', 'Caption'],
        exhibits.map((e) => [e.category, attachmentLink(e), e.caption]),
      ),
    );
  }
  const pictures = photographBlocks(exhibits);
  if (pictures.length) {
    content.push(textBlock('Inspection photographs', 2));
    content.push(...pictures);
  }
  // The register holds the original locators, so a citation in any row can be resolved
  // without looking up an attachment by its display name.
  const references = referenceTable(source, false);
  if (references.rows.length)
    content.push(
      textBlock('Source references', 2),
      tableBlock(references.columns, references.rows),
    );
  return { type: 'doc', content };
}
