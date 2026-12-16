// A project registers its own Confluence pages. The matched page is copied at
// enrollment so a later change to a shared template cannot rewrite an open case.
import { normalizeReportDocument, safeReportLink } from './report-document.js';
const selectors = { requester: 'bank', branch: 'branch', program: 'program', propertyType: 'type' };
const folded = (value) =>
  String(value ?? '')
    .trim()
    .toLocaleLowerCase('en');
const plain = (node) => node.text ?? (node.content || []).map(plain).join('');
const paragraph = (value) => ({
  type: 'paragraph',
  content: value ? [{ type: 'text', text: value }] : [],
});
const identifier = (s) =>
  folded(s)
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_|_$/g, '');
const href = safeReportLink;

export function normalizeFormats(rows = []) {
  if (!Array.isArray(rows) || rows.length > 80)
    throw Error('Register up to 80 document formats per project.');
  const scopes = new Set();
  return rows.map((row) => {
    const kind = row?.kind,
      pageId = String(row?.pageId || '').trim();
    if (!['case', 'report'].includes(kind) || !/^\d{1,24}$/.test(pageId))
      throw Error('Choose a document type and enter a numeric Confluence page ID for each format.');
    const rule = { kind, pageId };
    for (const key of Object.keys(selectors)) {
      const value = String(row[key] || '').trim();
      if (value.length > 180) throw Error('A format selector is too long.');
      if (value) rule[key] = value;
    }
    const scope = JSON.stringify([kind, ...Object.keys(selectors).map((k) => folded(rule[k]))]);
    if (scopes.has(scope))
      throw Error('Two document formats have the same scope. Keep one page per scope.');
    scopes.add(scope);
    return rule;
  });
}
export function selectFormat(rules = [], kind, intake) {
  const matches = rules.filter(
    (rule) =>
      rule.kind === kind &&
      Object.entries(selectors).every(
        ([key, field]) => !rule[key] || folded(rule[key]) === folded(intake[field]),
      ),
  );
  const score = (rule) => Object.keys(selectors).filter((k) => rule[k]).length;
  matches.sort((a, b) => score(b) - score(a));
  if (
    matches[1] &&
    score(matches[0]) === score(matches[1]) &&
    matches[0].pageId !== matches[1].pageId
  )
    throw Error(
      'Ambiguous ' +
        kind +
        ' format. Add a more specific rule for this requester, property, branch or program in Configuration.',
    );
  return matches[0] || null;
}
const nodeTypes = {
  doc: 'doc',
  heading: 'heading',
  paragraph: 'paragraph',
  hardBreak: 'hard_break',
  bulletList: 'bullet_list',
  orderedList: 'ordered_list',
  listItem: 'list_item',
  table: 'table',
  tableRow: 'table_row',
  tableHeader: 'table_header',
  tableCell: 'table_cell',
};
function convert(node) {
  if (node.type === 'text') {
    if (!node.text) return [];
    const marks = (node.marks || []).flatMap((mark) => {
      if (['strong', 'em', 'underline'].includes(mark.type)) return [{ type: mark.type }];
      if (mark.type === 'link' && href(mark.attrs?.href))
        return [{ type: 'link', attrs: { href: mark.attrs.href } }];
      return [];
    });
    return [{ type: 'text', text: node.text, ...(marks.length ? { marks } : {}) }];
  }
  if (['inlineCard', 'blockCard'].includes(node.type) && href(node.attrs?.url)) {
    const link = {
      type: 'text',
      text: node.attrs.url,
      marks: [{ type: 'link', attrs: { href: node.attrs.url } }],
    };
    return node.type === 'inlineCard' ? [link] : [{ type: 'paragraph', content: [link] }];
  }
  if (node.type === 'status' || node.type === 'emoji')
    return [{ type: 'text', text: node.attrs?.text || node.attrs?.shortName || node.type }];
  const content = (node.content || []).flatMap(convert);
  if (
    ['panel', 'expand', 'nestedExpand', 'blockquote', 'layoutSection', 'layoutColumn'].includes(
      node.type,
    )
  )
    return content;
  if (node.type === 'rule') return [paragraph('')];
  const type = nodeTypes[node.type];
  if (!type)
    throw Error(
      'The format contains an unsupported Confluence element (' +
        node.type +
        '). Use text, headings, links, lists or tables on the format page.',
    );
  if (type === 'hard_break') return [{ type }];
  const out = { type, content };
  if (type === 'heading') out.attrs = { level: node.attrs?.level || 1 };
  if (type === 'ordered_list') out.attrs = { order: node.attrs?.order || 1 };
  if (type === 'table_header' || type === 'table_cell') {
    out.attrs = { colspan: node.attrs?.colspan || 1, rowspan: node.attrs?.rowspan || 1 };
    if (!content.length) out.content = [paragraph('')];
  }
  return [out];
}
function formatQuestions(doc, kind) {
  const fields = [],
    sections = [];
  let section = '';
  const collect = (label, required) => {
    label = label
      .trim()
      .replace(/\s*\*$/, '')
      .trim();
    const key = identifier([section, label].filter(Boolean).join(' '));
    if (!key || fields.some((f) => f.key === key)) return;
    if (key.length > 180 || label.length > 240)
      throw Error('Shorten a case question or its section heading on the format page.');
    fields.push({ key, label, section, required });
  };
  const visit = (n) => {
    const line = plain(n).trim();
    if (n.type === 'heading') {
      section = line;
      if (line && !sections.includes(line)) sections.push(line);
      return;
    }
    if (kind === 'case' && n.type === 'paragraph') {
      const m = line.match(/^(Required|Field|Optional)\s*:\s*(.+)$/i);
      if (m) collect(m[2], m[1].toLowerCase() === 'required');
    }
    if (kind === 'case' && n.type === 'table_row' && n.content.length >= 2) {
      const label = plain(n.content[0]).trim();
      if (label && n.content.slice(1).every((cell) => !plain(cell).trim()))
        collect(label, /\*$/.test(label));
    }
    for (const child of n.content || []) visit(child);
  };
  visit(doc);
  if (fields.length > 120) throw Error('Use up to 120 questions in one case format.');
  return { fields, sections };
}
export function readFormat(page, kind) {
  const value = page.body?.atlas_doc_format?.value;
  const raw = typeof value === 'string' ? JSON.parse(value) : value;
  if (raw?.type !== 'doc' || !raw.content?.length || !page.version?.number)
    throw Error('Publish a Confluence format page with a body first.');
  const document = normalizeReportDocument(convert(raw)[0]);
  if (!plain(document).trim()) throw Error('The Confluence format page is empty.');
  if (JSON.stringify(document).length > 170000)
    throw Error('The template exceeds the supported Confluence format size.');
  const pageId = String(page.id);
  return {
    kind,
    pageId,
    title: page.title,
    version: page.version.number,
    href: '/wiki/pages/viewpage.action?pageId=' + pageId,
    document,
    ...formatQuestions(document, kind),
  };
}
export async function pinFormats(api, rules, intake) {
  // Selection and document validation need office attention. A failed API read can be retried.
  function validated(read) {
    try {
      return read();
    } catch (error) {
      error.formatNeedsReview = true;
      throw error;
    }
  }
  const [caseFormat, reportFormat] = await Promise.all(
    ['case', 'report'].map(async (kind) => {
      const rule = validated(() => selectFormat(rules, kind, intake));
      if (!rule) return null;
      const page = await api.page(rule.pageId);
      return validated(() => readFormat(page, kind));
    }),
  );
  return { caseFormat, reportFormat };
}
export { fillFirmDocument } from './valuation/firm-template.js';
