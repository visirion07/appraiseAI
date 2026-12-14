import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { FIELD_GROUPS } from './model.js';

export async function renderReport(firm, c, r) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(c.key + ' · Valuation report v' + r.version);
  pdf.setAuthor(firm);
  pdf.setCreationDate(new Date(r.time));
  pdf.setModificationDate(new Date(r.submittedAt || r.editedAt || r.time));
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.09, 0.16, 0.22),
    accent = rgb(0.04, 0.36, 0.34),
    muted = rgb(0.31, 0.37, 0.4);
  const snapshot = c.submissions.find((v) => v.version === r.submission);
  let page, y;
  function addPage() {
    page = pdf.addPage([595.28, 841.89]);
    y = 773;
    page.drawText('APPRAISE.AI   /   ' + c.key, {
      x: 48,
      y: 803,
      font: bold,
      size: 9,
      color: accent,
    });
    page.drawLine({
      start: { x: 48, y: 790 },
      end: { x: 547, y: 790 },
      thickness: 0.7,
      color: accent,
    });
  }
  function printable(value, font) {
    const text = String(value ?? '')
      .replace(/₹/g, 'INR ')
      .replace(/[\x00-\x09\x0b-\x1f]/g, ' ');
    try {
      font.encodeText(text.replace(/\n/g, ' '));
    } catch {
      throw new Error(
        'The built-in PDF font cannot render part of this text. Attach a prepared PDF that preserves the original script.',
      );
    }
    return text;
  }
  function paragraph(value, { font = regular, size = 10, color = ink, gap = 5 } = {}) {
    const lines = printable(value, font).split(/\r?\n/);
    const put = (text) => {
      if (y < 65) addPage();
      page.drawText(text, { x: 48, y, font, size, color });
      y -= size * 1.42;
    };
    for (const line of lines) {
      let current = '';
      for (const word of line.split(/\s+/)) {
        if (current && font.widthOfTextAtSize(current + ' ' + word, size) > 498) {
          put(current);
          current = '';
        }
        for (const letter of (current ? ' ' : '') + word) {
          if (font.widthOfTextAtSize(current + letter, size) > 498) {
            put(current);
            current = '';
          }
          current += letter;
        }
      }
      put(current);
    }
    y -= gap;
  }
  function section(title) {
    if (y < 115) addPage();
    y -= 6;
    paragraph(title, { font: bold, size: 14, color: accent, gap: 6 });
  }
  addPage();
  paragraph(firm, { font: bold, size: 12, color: accent });
  paragraph('Property valuation report', { font: bold, size: 24 });
  paragraph(
    (r.submittedAt ? 'Officer-submitted report' : 'Unsigned working report') +
      ' · Version ' +
      r.version +
      ' · Inspection v' +
      r.submission,
    {
      size: 10,
      color: muted,
    },
  );
  section('Engagement');
  for (const [label, value] of Object.entries({
    Requester: c.intake.bank,
    Branch: c.intake.branch,
    Reference: c.intake.reference,
    Applicant: c.intake.applicant,
    Property: c.intake.address,
    Identifier: c.intake.propertyId,
    Type: c.intake.type,
    Purpose: c.intake.purpose,
  })) {
    if (value) paragraph(label + ' — ' + value);
  }
  section('Inspection and findings');
  paragraph(c.brief.areaKind + ' — ' + r.area + ' ' + r.unit + ' · ' + r.basis, { font: bold });
  paragraph(r.conclusions);
  for (const [group, fields] of Object.entries(FIELD_GROUPS)) {
    const entries = Object.entries(fields).filter(
      ([k]) => snapshot.form[k] !== '' && snapshot.form[k] != null,
    );
    if (!entries.length) continue;
    section(group);
    for (const [k, label] of entries)
      paragraph(
        label +
          ' — ' +
          (typeof snapshot.form[k] === 'boolean'
            ? snapshot.form[k]
              ? 'Yes'
              : 'No'
            : snapshot.form[k]),
      );
  }
  section('Evidence register');
  for (const e of snapshot.evidence)
    paragraph(
      e.category +
        ' — ' +
        e.name +
        ' (Jira attachment ' +
        e.id +
        ')' +
        (e.caption ? ' · ' + e.caption : ''),
    );
  section('Preparation record');
  paragraph(
    'Prepared ' +
      r.time +
      ' by ' +
      r.actor +
      '. Inspection submitted ' +
      snapshot.time +
      ' by ' +
      snapshot.actor +
      '.' +
      (r.submittedBy
        ? ' Reviewed and submitted by ' + r.submittedBy + ' on ' + r.submittedAt + '.'
        : ''),
  );
  const pages = pdf.getPages();
  for (const [i, sheet] of pages.entries())
    sheet.drawText(
      c.key +
        '    /    Version ' +
        r.version +
        '                                         ' +
        (i + 1) +
        ' of ' +
        pages.length,
      { x: 48, y: 35, font: regular, size: 9, color: muted },
    );
  return pdf.save();
}
