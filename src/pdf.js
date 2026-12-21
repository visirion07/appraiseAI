import { readFileSync } from 'node:fs';
import { create as readFont } from 'fontkit';
import pdfMake from 'pdfmake/build/pdfmake.min.js';
import roboto from 'pdfmake/build/vfs_fonts.js';
import { normalizeReportDocument } from './report-document.js';

// These static, redistributable fonts are the only files used by the converter.
// Document fields can never nominate a filesystem path or a remote font/image URL.
pdfMake.addVirtualFileSystem(roboto);
const faces = { Roboto: readFont(Buffer.from(roboto['Roboto-Regular.ttf'], 'base64')) };
function devanagari() {
  if (!faces.Devanagari) {
    const root =
      './node_modules/@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-';
    const normal = readFileSync(root + '400-normal.woff');
    const bold = readFileSync(root + '700-normal.woff');
    pdfMake.addVirtualFileSystem({
      'dev-regular.woff': normal.toString('base64'),
      'dev-bold.woff': bold.toString('base64'),
    });
    pdfMake.addFonts({
      Devanagari: {
        normal: 'dev-regular.woff',
        bold: 'dev-bold.woff',
        italics: 'dev-regular.woff',
        bolditalics: 'dev-bold.woff',
      },
    });
    faces.Devanagari = readFont(normal);
  }
  return faces.Devanagari;
}
function fontFor(value) {
  const devanagariText = /[\u0900-\u097f\ua8e0-\ua8ff]/u.test(value);
  const font = devanagariText ? devanagari() : faces.Roboto;
  for (const char of value) {
    if (
      !/[\n\t\r\u200c\u200d\ufe0e\ufe0f]/u.test(char) &&
      !font.hasGlyphForCodePoint(char.codePointAt(0))
    )
      throw new Error(
        'The PDF fonts do not include “' + char + '”. The working document can still be saved.',
      );
  }
  return devanagariText ? 'Devanagari' : 'Roboto';
}
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function formattedText(node, meta) {
  if (node.type === 'hard_break') return [{ text: '\n' }];
  const style = {};
  for (const mark of node.marks || []) {
    if (mark.type === 'strong') style.bold = true;
    if (mark.type === 'em') style.italics = true;
    if (mark.type === 'underline') style.decoration = 'underline';
    if (mark.type === 'link') {
      const href = mark.attrs.href;
      if (!href.startsWith('/')) style.link = href;
      else if (meta.siteUrl) style.link = new URL(href, meta.siteUrl).href;
      style.color = '#0f766e';
      style.decoration = 'underline';
    }
  }
  const runs = [];
  for (const { segment } of graphemes.segment(node.text)) {
    const font = fontFor(segment);
    const previous = runs.at(-1);
    if (previous?.font === font) previous.text += segment;
    else runs.push({ text: segment, font, ...style });
  }
  return runs;
}

function drawTable(node, block) {
  // PDFMake represents span continuations as empty cells. ProseMirror omits them.
  const body = node.content.map(() => []);
  for (const [rowIndex, row] of node.content.entries()) {
    let col = 0;
    for (const cell of row.content) {
      while (body[rowIndex][col] !== undefined) col++;
      const { colspan, rowspan } = cell.attrs;
      for (let y = 0; y < rowspan; y++)
        for (let x = 0; x < colspan; x++) body[rowIndex + y][col + x] = {};
      const header = cell.type === 'table_header';
      body[rowIndex][col] = {
        stack: cell.content.map(block),
        colSpan: colspan,
        rowSpan: rowspan,
        ...(header ? { bold: true, fillColor: '#f0fdfa' } : {}),
      };
      col += colspan;
    }
  }
  return {
    table: {
      headerRows: node.content[0].content.every((cell) => cell.type === 'table_header') ? 1 : 0,
      widths: body[0].map(() => '*'),
      body,
    },
    layout: {
      hLineWidth: () => 0.4,
      vLineWidth: () => 0.4,
      hLineColor: () => '#c5cbd0',
      vLineColor: () => '#c5cbd0',
    },
    margin: [0, 4, 0, 7],
    fontSize: 9,
    wordBreak: 'break-all',
  };
}

export function reportDefinition(document, meta, images = {}) {
  const doc = normalizeReportDocument(document);
  function block(node) {
    switch (node.type) {
      case 'heading':
      case 'paragraph': {
        const content = (node.content || []).flatMap((child) => formattedText(child, meta));
        const formatted = { text: content.length ? content : ' ', margin: [0, 0, 0, 4] };
        if (node.type === 'heading') {
          const level = node.attrs.level;
          Object.assign(formatted, {
            headlineLevel: level,
            fontSize: [22, 17, 14, 12, 11, 10][level - 1],
            color: '#134e4a',
            bold: true,
            margin: [0, 9, 0, 5],
          });
        }
        return formatted;
      }
      case 'table':
        return drawTable(node, block);
      case 'bullet_list':
      case 'ordered_list': {
        const items = node.content.map((item) => ({ stack: item.content.map(block) }));
        return node.type === 'bullet_list'
          ? { ul: items, margin: [0, 2, 0, 5] }
          : { ol: items, start: node.attrs.order, margin: [0, 2, 0, 5] };
      }
      case 'attachment_image': {
        const { id, alt } = node.attrs;
        const uri = images[id];
        if (typeof uri !== 'string' || !/^data:image\/(png|jpeg);base64,/.test(uri))
          throw new Error(
            'The photograph for Jira attachment ' +
              id +
              ' could not be included in the PDF. Open the original or remove it from the working document.',
          );
        const caption = alt
          ? [
              {
                text: formattedText({ type: 'text', text: alt }, meta),
                fontSize: 9,
                color: '#4d626a',
              },
            ]
          : [];
        return { stack: [{ image: uri, fit: [476, 280] }, ...caption], margin: [0, 5, 0, 8] };
      }
      default:
        throw new Error('Unsupported report block: ' + node.type);
    }
  }
  return {
    info: {
      title: meta.key + ' · Valuation report v' + meta.version,
      author: meta.firm,
      ...(meta.createdAt ? { creationDate: new Date(meta.createdAt) } : {}),
      ...(meta.updatedAt ? { modDate: new Date(meta.updatedAt) } : {}),
    },
    pageSize: 'A4',
    pageMargins: [48, 56, 48, 48],
    defaultStyle: { font: 'Roboto', fontSize: 10, lineHeight: 1.2, color: '#20252b' },
    footer: (page, pages) => ({
      columns: [
        meta.key + ' · v' + meta.version,
        { text: page + ' / ' + pages, alignment: 'right' },
      ],
      margin: [48, 12],
      fontSize: 8,
      color: '#536770',
    }),
    pageBreakBefore: (node, context) =>
      Boolean(
        node.headlineLevel &&
        !context.getFollowingNodesOnPage().length &&
        context.getNodesOnNextPage().length,
      ),
    content: doc.content.map(block),
  };
}

export async function renderReport(document, metadata, images) {
  return Uint8Array.from(
    await pdfMake.createPdf(reportDefinition(document, metadata, images)).getBuffer(),
  );
}
