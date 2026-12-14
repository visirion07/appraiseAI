import { safeReportLink, tableBlock, textBlock } from '../report-document.js';
import { exhibitTable, indicationTable, photographBlocks, referenceTable } from './document.js';

const keyOf = (value) =>
  String(value ?? '')
    .trim()
    .toLocaleLowerCase('en')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_|_$/g, '');
const plain = (node) => node.text ?? (node.content || []).map(plain).join('');
const cellText = (value) =>
  Array.isArray(value) ? value.map(plain).join('') : String(value ?? '');
const tokens = /\{\{([^{}]+)\}\}/g;
const rowKey = /^row\.([^.{}]+)\.(\d+)$/i;

function templateData(c, r, source) {
  const inspection = c.submissions.find((s) => s.version === r.submission);
  const values = new Map(),
    tables = new Map();
  const put = (key, value) => {
    if (value !== undefined && value !== null && value !== '' && typeof value !== 'object')
      values.set(keyOf(key), String(value));
  };
  for (const [key, value] of Object.entries(c.intake)) {
    put(key, value);
    put('case.' + key, value);
  }
  for (const [key, value] of Object.entries(inspection?.form || {})) {
    put(key, value);
    put('inspection.' + key, value);
  }
  const aliases = {
    case: c.key,
    'case.reference': c.intake.reference || c.key,
    requester: c.intake.bank,
    'case.requester': c.intake.bank,
    property: c.intake.address,
    'property address': c.intake.address,
    'property identifier': c.intake.propertyId,
    'property type': c.intake.type,
    'built-up area': [r.area, r.unit].filter(Boolean).join(' '),
    'measurement basis': r.basis,
    'report narrative': r.conclusions,
    'report version': r.version,
    'inspection version': r.submission,
    'case document version': r.submission,
  };
  for (const [key, value] of Object.entries(aliases)) put(key, value);
  const facts =
    source.facts ||
    Object.fromEntries(
      (source.sections || []).flatMap((s) => (s.items || []).map((i) => [i.key, i])),
    );
  for (const [key, field] of Object.entries(facts)) {
    if (field.columns) {
      const data = {
        key,
        columns: field.columns,
        rows: field.rows || [],
        reason: field.text || field.reason,
      };
      tables.set(keyOf(key), data);
      if (field.label) tables.set(keyOf(field.label), data);
    } else {
      put(key, field.text ?? field.value);
      if (field.label) put(field.label, field.text ?? field.value);
    }
  }
  const sourceFields = [...(c.caseFormat?.fields || []), ...(c.casePreparation?.questions || [])];
  const fieldAnswers = inspection?.form?.handoff?.formatAnswers || {};
  for (const [key, value] of Object.entries(fieldAnswers)) {
    put(key, value);
    const field = sourceFields.find((f) => f.key === key);
    if (field) put(field.label, value);
  }
  for (const o of source.observations || []) put(o.item, o.observed || o.documented || o.gap);
  const register = (key, data, aliases = []) => {
    const entry = { ...data, key };
    for (const name of [key, ...aliases]) tables.set(keyOf(name), entry);
  };
  if (source.exhibits)
    register('exhibits', exhibitTable(source.exhibits), ['exhibit register', 'attachments']);
  register('indications', indicationTable(source.indications || []), [
    'rate indications',
    'component rates',
  ]);
  const money = [
    'as_is',
    'market',
    'completed',
    'government',
    'realizable',
    'distress',
    'forced',
    'replacement',
    'insurance',
    'proposed',
  ];
  register(
    'working',
    {
      columns: ['Value or basis', 'Conclusion or decision', 'Source'],
      rows: money
        .filter((k) => facts[k])
        .map((k) => {
          const f = facts[k];
          return [f.label || k, f.text || f.reason, (f.sources || []).join(', ')];
        }),
    },
    ['valuation working', 'conclusions', 'values'],
  );
  register(
    'handoff',
    {
      columns: ['Item', 'Documented', 'Observed', 'Source', 'Gap'],
      rows: (source.observations || []).map((o) => [
        o.item,
        o.documented,
        o.observed,
        o.source,
        o.gap,
      ]),
    },
    ['field observations', 'requester questions'],
  );
  register('source_register', referenceTable(source), ['source references']);
  register(
    'decisions',
    {
      columns: ['Officer decision'],
      rows: [
        ...new Set([
          ...(source.holds || []).map((h) => h.reason),
          ...(source.handoffQuestions || []),
        ]),
      ].map((s) => [s]),
    },
    ['office handoff'],
  );
  // Reserve dates after ingesting arbitrary question and observation labels. A missing
  // official date must also erase any matching annotation from the scalar/table lookup.
  for (const [date, labels] of [
    [
      inspection?.form?.visitDate,
      ['visitDate', 'inspection.visitDate', 'Field visit date', 'Inspection date'],
    ],
    [
      c.intake.effectiveDate,
      ['effectiveDate', 'case.effectiveDate', 'Effective valuation date', 'Effective date'],
    ],
  ]) {
    for (const label of labels) {
      const key = keyOf(label);
      values.delete(key);
      tables.delete(key);
      put(label, date);
    }
  }
  return { values, tables, fieldAnswers, photos: photographBlocks(source.exhibits || []) };
}

// Confluence can divide one placeholder into several differently marked text runs.
// Slice only the matched spans so the firm's surrounding links and emphasis survive.
function fillInline(content, lookup) {
  const result = [];
  let run = [];
  function flush() {
    if (!run.length) return;
    const text = run.map((node) => node.text).join('');
    const copy = (start, end) => {
      let at = 0;
      for (const node of run) {
        const left = Math.max(0, start - at),
          right = Math.min(node.text.length, end - at);
        if (right > left) result.push({ ...node, text: node.text.slice(left, right) });
        at += node.text.length;
      }
    };
    let last = 0;
    for (const match of text.matchAll(tokens)) {
      copy(last, match.index);
      let at = 0;
      const first = run.find((n) => {
        at += n.text.length;
        return at > match.index;
      });
      const replacement = lookup(match[1].trim());
      if (Array.isArray(replacement)) {
        for (const node of replacement) {
          const marks = [
            ...(first.marks || []).filter((m) => !node.marks?.some((n) => n.type === m.type)),
            ...(node.marks || []),
          ];
          result.push({ ...node, ...(marks.length && { marks }) });
        }
      } else if (replacement) result.push({ ...first, text: String(replacement) });
      last = match.index + match[0].length;
    }
    copy(last, text.length);
    run = [];
  }
  for (const n of content || []) {
    if (n.type === 'text') run.push(n);
    else {
      flush();
      result.push(n);
    }
  }
  flush();
  return result;
}

export function fillFirmDocument(format, c, r, agentSections = {}, source = {}) {
  const { values, tables, fieldAnswers, photos } = templateData(c, r, source);
  const formatLink =
    safeReportLink(format.href) && format.title && format.version
      ? {
          type: 'text',
          text: format.title + ' (version ' + format.version + ')',
          marks: [{ type: 'link', attrs: { href: format.href } }],
        }
      : null;
  const usedTables = new Set(),
    usedProse = new Set();
  let section = '',
    imagesPlaced = false,
    formatSourcePlaced = false;
  const blocks = [];
  const photoToken = (key) =>
    ['photos', 'photographs', 'inspection_photographs'].includes(keyOf(key));
  const table = (raw) => tables.get(keyOf(raw.replace(/^table\./i, '')));
  const pending = (raw) => 'Pending officer input (' + raw + ')';
  const tableRows = (t) =>
    t.rows.length
      ? t.rows
      : [t.columns.map((_, i) => (i === 0 ? t.reason || 'Pending supporting evidence' : ''))];
  function expandScalar(raw, dataRow) {
    const firmAnswer = raw.match(/^formatAnswers\.(.+)$/i);
    if (firmAnswer) {
      const key = firmAnswer[1];
      return Object.hasOwn(fieldAnswers, key) && fieldAnswers[key]
        ? fieldAnswers[key]
        : pending(raw);
    }
    if (['format_source', 'template_source'].includes(keyOf(raw)) && formatLink) {
      formatSourcePlaced = true;
      return [formatLink];
    }
    if (keyOf(raw) === 'section') {
      usedProse.add(section);
      return agentSections[section] || pending(section || 'section');
    }
    const prototype = raw.match(rowKey);
    if (prototype) {
      const index = Number(prototype[2]) - 1;
      return dataRow &&
        table(prototype[1])?.key === dataRow.key &&
        index >= 0 &&
        index < dataRow.cells.length
        ? dataRow.cells[index] || ''
        : pending(raw);
    }
    const scalar = values.get(keyOf(raw));
    if (scalar !== undefined) return scalar;
    const named = table(raw);
    if (named)
      return tableRows(named)
        .map((row) => row.map(cellText).join(' · '))
        .join('\n');
    return pending(raw);
  }
  function fillNode(node, dataRow = null) {
    if (['paragraph', 'heading'].includes(node.type))
      return { ...node, content: fillInline(node.content, (key) => expandScalar(key, dataRow)) };
    if (node.type === 'table') {
      const rows = node.content.flatMap((templateRow) => {
        const names = [
          ...new Set(
            [...plain(templateRow).matchAll(tokens)]
              .map((m) => m[1].trim().match(rowKey)?.[1])
              .filter(Boolean),
          ),
        ];
        if (names.length === 1) {
          const set = table(names[0]);
          if (set) {
            usedTables.add(set.key);
            return tableRows(set).map((cells) => fillNode(templateRow, { key: set.key, cells }));
          }
        }
        return [fillNode(templateRow)];
      });
      return { ...node, content: rows };
    }
    const copy = {
      ...node,
      ...(node.content && { content: node.content.map((n) => fillNode(n, dataRow)) }),
    };
    if (
      !dataRow &&
      node.type === 'table_row' &&
      node.content.length === 2 &&
      node.content[1].type === 'table_cell' &&
      !plain(node.content[1]).trim()
    ) {
      const label = plain(node.content[0]).trim();
      if (label) {
        const value = expandScalar(label);
        copy.content[1] = {
          ...copy.content[1],
          content: [
            Array.isArray(value) ? { type: 'paragraph', content: value } : textBlock(value),
          ],
        };
      }
    }
    return copy;
  }
  function prose(heading) {
    if (Object.hasOwn(agentSections, heading) && !usedProse.has(heading)) {
      usedProse.add(heading);
      blocks.push(textBlock(agentSections[heading]));
    }
  }
  for (const node of format.document.content) {
    if (node.type === 'heading') {
      prose(section);
      section = plain(node);
    }
    const slot =
      node.type === 'paragraph' &&
      plain(node)
        .trim()
        .match(/^\{\{([^{}]+)\}\}$/);
    if (slot) {
      const name = slot[1].trim(),
        t = table(name);
      if (t) {
        usedTables.add(t.key);
        blocks.push(tableBlock(t.columns, tableRows(t)));
        continue;
      }
      if (photoToken(name)) {
        blocks.push(...(photos.length ? photos : [textBlock('Pending inspection photographs')]));
        imagesPlaced = true;
        continue;
      }
    }
    blocks.push(fillNode(node));
  }
  prose(section);
  // A firm page may use an unheaded letter or omit an exhibit layout. Keep the
  // accepted exhibits and actual rate working in the same editable document.
  if (!format.sections?.length)
    for (const heading of Object.keys(agentSections))
      if (!usedProse.has(heading)) {
        blocks.push(textBlock(heading, 2));
        prose(heading);
      }
  for (const [key, title] of [
    ['indications', 'Component rate indications for officer review'],
    ['exhibits', 'Exhibit register'],
  ]) {
    const t = tables.get(key);
    if (t?.rows.length && !usedTables.has(key))
      blocks.push(textBlock(title, 2), tableBlock(t.columns, t.rows));
  }
  if (
    !usedTables.has('source_register') &&
    Object.keys(source.evidence || {}).some((id) => !/^(?:Jira|Attachment|Inspection)\//.test(id))
  ) {
    const refs = referenceTable(source, false);
    blocks.push(textBlock('Source references', 2), tableBlock(refs.columns, refs.rows));
  }
  if (photos.length && !imagesPlaced)
    blocks.push(textBlock('Inspection photographs', 2), ...photos);
  if (formatLink && !formatSourcePlaced)
    blocks.push({
      type: 'paragraph',
      content: [{ type: 'text', text: 'Report format · ' }, formatLink],
    });
  return { ...format.document, content: blocks };
}
