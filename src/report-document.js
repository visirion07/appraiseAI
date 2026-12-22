import { Schema } from 'prosemirror-model';
import { orderedList, bulletList, listItem } from 'prosemirror-schema-list';
import { tableNodes } from 'prosemirror-tables';
import { MAX_DOCUMENT_BYTES } from './report-limits.js';

export function safeReportLink(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\\x00-\x1f]/.test(value))
    return false;
  if (/^\/(?:browse\/|wiki\/|jira\/|rest\/api\/3\/attachment\/content\/)/.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

const headings = [1, 2, 3, 4, 5, 6];
export const reportSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'inline*',
      parseDOM: [{ tag: 'p' }],
      toDOM: () => ['p', 0],
    },
    heading: {
      group: 'block',
      content: 'inline*',
      defining: true,
      attrs: { level: { default: 2 } },
      parseDOM: headings.map((level) => ({ tag: 'h' + level, attrs: { level } })),
      toDOM: (n) => ['h' + n.attrs.level, 0],
    },
    bullet_list: { ...bulletList, group: 'block', content: 'list_item+' },
    ordered_list: { ...orderedList, group: 'block', content: 'list_item+' },
    list_item: { ...listItem, content: 'paragraph block*' },
    ...tableNodes({ tableGroup: 'block', cellContent: 'block+', cellAttributes: {} }),
    attachment_image: {
      group: 'block',
      atom: true,
      draggable: true,
      attrs: { id: {}, alt: { default: '' } },
      parseDOM: [], // Only the authenticated exhibit picker creates these references.
      toDOM: (n) => ['figure', ['figcaption', n.attrs.alt || 'Exhibit ' + n.attrs.id]],
    },
    text: { group: 'inline' },
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
    },
  },
  marks: {
    strong: {
      parseDOM: [
        { tag: 'strong' },
        { tag: 'b' },
        { style: 'font-weight', getAttrs: (v) => (/^(bold(er)?|[6-9]00)$/.test(v) ? null : false) },
      ],
      toDOM: () => ['strong', 0],
    },
    em: {
      parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }],
      toDOM: () => ['em', 0],
    },
    underline: {
      parseDOM: [
        { tag: 'u' },
        { style: 'text-decoration', getAttrs: (v) => (v.includes('underline') ? null : false) },
      ],
      toDOM: () => ['u', 0],
    },
    link: {
      attrs: { href: {} },
      inclusive: false,
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs: (n) =>
            safeReportLink(n.getAttribute('href')) ? { href: n.getAttribute('href') } : false,
        },
      ],
      toDOM: (mark) => ['a', { href: mark.attrs.href, rel: 'noopener noreferrer' }, 0],
    },
  },
});

export function textBlock(value, level = 0) {
  const lines = String(value ?? '').split(/\r\n?|\n/);
  const content = [];
  for (const [index, line] of lines.entries()) {
    if (index) content.push({ type: 'hard_break' });
    if (line) content.push({ type: 'text', text: line });
  }
  return {
    ...(level ? { type: 'heading', attrs: { level } } : { type: 'paragraph' }),
    ...(content.length ? { content } : {}),
  };
}

export function tableBlock(headers, rows) {
  function row(values, type) {
    return {
      type: 'table_row',
      content: values.map((value) => ({
        type,
        content: [Array.isArray(value) ? { type: 'paragraph', content: value } : textBlock(value)],
      })),
    };
  }
  return {
    type: 'table',
    content: [
      ...(headers.length ? [row(headers, 'table_header')] : []),
      ...rows.map((values) => row(values, 'table_cell')),
    ],
  };
}

const fail = (reason) => {
  throw new Error('Invalid report document. ' + reason);
};
const integerIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function checkTable(table) {
  // Check a bounded row at a time, before a malformed span can allocate a full grid.
  const occupiedUntil = new Array(24).fill(0);
  let width;
  table.forEach((row, _offset, rowIndex) => {
    let column = 0;
    row.forEach((cell) => {
      while (occupiedUntil[column] > rowIndex) column++;
      const { colspan, rowspan } = cell.attrs;
      if (column + colspan > occupiedUntil.length || rowIndex + rowspan > table.childCount)
        fail('A table span exceeds its bounds or the 24-column limit.');
      for (let i = column; i < column + colspan; i++) {
        if (occupiedUntil[i] > rowIndex) fail('Overlapping table cells.');
        occupiedUntil[i] = rowIndex + rowspan;
      }
      column += colspan;
    });
    const used = occupiedUntil.filter((end) => end > rowIndex).length;
    if (
      !used ||
      (width !== undefined && used !== width) ||
      occupiedUntil.slice(0, used).some((end) => end <= rowIndex)
    )
      fail('Use a rectangular table.');
    width = used;
  });
}

// Validate the actual request before fromJSON drops unknown attributes or fills defaults.
export function normalizeReportDocument(input) {
  if (input?.type !== 'doc') fail('A working document is required.');
  let count = 0;
  const visit = (node, depth, mark = false) => {
    if (!node || typeof node !== 'object' || Array.isArray(node) || ++count > 16000 || depth > 24)
      fail('Unsupported or oversized content.');
    const schemaType = (mark ? reportSchema.marks : reportSchema.nodes)[node.type];
    if (!schemaType) fail('Unsupported element.');
    const allowed = mark
      ? ['type', 'attrs']
      : ['type', 'attrs', 'marks', 'content', ...(node.type === 'text' ? ['text'] : [])];
    if (Object.keys(node).some((key) => !allowed.includes(key))) fail('Unknown element property.');
    const attrs = node.attrs || {};
    if (
      typeof attrs !== 'object' ||
      Array.isArray(attrs) ||
      Object.keys(attrs).some((key) => !Object.hasOwn(schemaType.attrs, key))
    )
      fail('Unknown formatting property.');
    switch (node.type) {
      case 'heading':
        if (attrs.level != null && !headings.includes(attrs.level))
          fail('Choose a heading level from 1 to 6.');
        break;
      case 'ordered_list':
        if (attrs.order != null && !integerIn(attrs.order, 1, 999999))
          fail('Invalid list numbering.');
        break;
      case 'table_cell':
      case 'table_header':
        if (
          (attrs.colspan != null && !integerIn(attrs.colspan, 1, 24)) ||
          (attrs.rowspan != null && !integerIn(attrs.rowspan, 1, 512)) ||
          (attrs.colwidth != null &&
            (!Array.isArray(attrs.colwidth) ||
              attrs.colwidth.length !== (attrs.colspan || 1) ||
              attrs.colwidth.some((width) => !integerIn(width, 0, 4096))))
        )
          fail('Invalid table dimensions.');
        break;
      case 'link':
        if (!safeReportLink(attrs.href)) fail('Use a secure web or Jira source link.');
        break;
      case 'attachment_image':
        if (
          typeof attrs.id !== 'string' ||
          !/^\d{1,32}$/.test(attrs.id) ||
          (attrs.alt != null && (typeof attrs.alt !== 'string' || attrs.alt.length > 3000))
        )
          fail('Select a photograph from the inspection.');
        break;
      case 'text':
        if (
          typeof node.text !== 'string' ||
          !node.text ||
          /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(node.text)
        )
          fail('Invalid text.');
        break;
    }
    if (node.marks !== undefined) {
      if (!Array.isArray(node.marks) || node.marks.length > 4) fail('Invalid text formatting.');
      node.marks.forEach((item) => visit(item, depth + 1, true));
    }
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) fail('Invalid content.');
      node.content.forEach((item) => visit(item, depth + 1));
    }
  };
  visit(input, 0);
  if (new TextEncoder().encode(JSON.stringify(input)).length > MAX_DOCUMENT_BYTES)
    fail('The document exceeds 1 MiB.');
  const doc = reportSchema.nodeFromJSON(input);
  doc.check();
  doc.descendants((node) => {
    if (node.type.name === 'table') checkTable(node);
  });
  const canonical = JSON.stringify(doc.toJSON());
  if (new TextEncoder().encode(canonical).length > MAX_DOCUMENT_BYTES)
    fail('The document exceeds 1 MiB.');
  return JSON.parse(canonical);
}

export function reportDocumentText(doc) {
  const node = reportSchema.nodeFromJSON(doc);
  return node.textBetween(0, node.content.size, '\n', (child) =>
    child.type.name === 'attachment_image' ? child.attrs.alt || 'Exhibit ' + child.attrs.id : '\n',
  );
}

// A parent heading can introduce subsections. Each leaf section needs text, a schedule or an exhibit.
export function fieldReportGap(doc) {
  let section;
  let hasBodyText = false;
  for (const block of doc?.content || []) {
    if (block.type === 'heading') {
      const level = block.attrs?.level || 2;
      if (section?.empty && level <= section.level) break;
      section = { title: reportDocumentText(block).trim(), level, empty: true };
    } else {
      const text = block.type !== 'attachment_image' && reportDocumentText(block).trim();
      if (text) hasBodyText = true;
      if (section && (text || block.type === 'attachment_image')) section.empty = false;
    }
  }
  if (section?.empty) return 'Complete the report section “' + (section.title || 'Untitled') + '”.';
  return hasBodyText ? '' : 'Enter the report findings before sending the case for office review.';
}
