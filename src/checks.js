import { createHash } from 'node:crypto';
import { positive, UNITS } from './model.js';
import { handoffIssues, handoffValues } from './field-handoff.js';

const factors = { 'sq ft': 1, 'sq m': 1 / 0.09290304, 'sq yd': 9 };
export function asSquareFeet(area, unit) {
  return positive(area) && UNITS.includes(unit) ? Number(area) * factors[unit] : NaN;
}
export function sameArea(a, b, tolerance = 1) {
  return Math.abs(asSquareFeet(a.area, a.unit) - asSquareFeet(b.area, b.unit)) <= tolerance;
}
function digest(data) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
function normalizeId(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function evaluate(c, sources, attachments, submission = c.submissions.at(-1)) {
  if (!submission) return null;
  const { form, evidence, version } = submission;
  const flags = [];
  const add = (id, title, detail, source, mandatory = false, additionalSources = []) =>
    flags.push({
      id,
      title,
      detail,
      source,
      additionalSources,
      mandatory,
      signature: digest([version, id, detail, source, additionalSources]),
    });
  const brief = {
    kind: 'Case document',
    label: 'Confirmed inspection brief',
    href: '/browse/' + c.key,
  };
  const missing = c.brief.fields.filter((k) => !String(form[k] || '').trim());
  if (missing.length)
    add('fields', 'Complete required field information', missing.join(', '), brief, true);
  const handoff = handoffIssues(c, form);
  if (handoff.length)
    add('handoff', 'Complete the case-document handoff', handoff.join(' '), brief, true);
  if (!form.verified || form.access !== 'Full access')
    add(
      'access',
      'Verify property identity and full access',
      form.access || 'Access is unrecorded',
      brief,
      true,
    );
  if (![form.area, form.plotLength, form.plotWidth].every(positive))
    add(
      'dimensions',
      'Complete positive area and dimensions',
      'Check observed area, length and width.',
      brief,
      true,
    );
  const files = new Set(attachments.map((a) => a.id));
  const present = evidence.filter((e) => files.has(e.id));
  const categories = new Set(present.map((e) => e.category));
  const pages = sources.pages || [];
  const policy = pages.find((p) => p.role === 'bank' && !p.unavailable);
  const required = [...new Set([...c.brief.photos, ...(policy?.photos || [])])];
  const missingPhotos = required.filter((x) => !categories.has(x));
  if (missingPhotos.length) {
    const fromPolicy = missingPhotos.filter((cat) => policy?.photos?.includes(cat));
    const policyOnly = fromPolicy.length === missingPhotos.length;
    add(
      'photos',
      'Required photographs missing',
      missingPhotos.join(', '),
      policyOnly ? policy.source : brief,
      true,
      fromPolicy.length && !policyOnly ? [policy.source] : [],
    );
  }
  if (present.length !== evidence.length)
    add(
      'attachments',
      'Submitted attachment unavailable',
      'Replace the missing Jira attachment and resubmit.',
      brief,
      true,
    );
  for (const page of pages) {
    if (page.unavailable)
      add(
        'unavailable-' + page.role,
        'Configured guidance unavailable',
        'A reviewer with access must rerun the check.',
        { kind: 'Confluence', label: 'Configured ' + page.role + ' page' },
        true,
      );
  }
  const h = sources.history;
  if (h) {
    const ref = {
      kind: 'Historical Jira issue',
      label: h.unavailable ? 'Configured historical record' : h.key,
      href: h.unavailable ? '' : '/browse/' + h.key,
      version: h.version,
    };
    if (h.unavailable)
      add(
        'history-access',
        'Historical record unavailable',
        'Verify the issue and source access, then rerun the check.',
        ref,
        true,
      );
    else if (normalizeId(h.propertyId) !== normalizeId(c.intake.propertyId))
      add(
        'identity',
        'Confirm the historical property',
        'The property identifiers differ. Review the source before using this comparison.',
        ref,
      );
    else if (
      !positive(h.area) ||
      !UNITS.includes(h.unit) ||
      h.areaKind !== c.brief.areaKind ||
      normalizeId(h.basis) !== normalizeId(form.basis)
    )
      add(
        'basis',
        'Measurements need a comparable basis',
        'Check area type, measurement method and units against the historical record.',
        ref,
      );
    else if (!sameArea(form, h)) {
      const percent = (asSquareFeet(form.area, form.unit) / asSquareFeet(h.area, h.unit) - 1) * 100;
      add(
        'area',
        'Historical area discrepancy',
        Number(form.area).toLocaleString('en-US') +
          ' ' +
          form.unit +
          ' observed versus ' +
          Number(h.area).toLocaleString('en-US') +
          ' ' +
          h.unit +
          ' historical (' +
          percent.toFixed(2) +
          '%). Confirm site changes and measurement basis.',
        ref,
      );
    }
  }
  const stamp = digest([
    version,
    flags.map((f) => f.signature),
    pages.map((p) => [p.role, p.source?.version, p.unavailable || false]),
    h?.version || null,
  ]);
  return { version, stamp, flags };
}

// A check covers the draft, its selected originals and the source revisions read by the caller.
// Explicit field order keeps the stamp stable across Forge JSON storage round trips.
export function checkDraft(c, sources, attachments) {
  const version = (c.submissions.at(-1)?.version || 0) + 1;
  const review = evaluate(c, sources, attachments, { version, form: c.form, evidence: c.evidence });
  const explainedComparison = Boolean(c.form.deviations?.trim());
  const findings = review.flags.map((flag) => ({
    ...flag,
    blocking: flag.mandatory || !explainedComparison,
  }));
  if (c.corrections.some((item) => item.status === 'Open') && !c.form.response) {
    findings.push({
      id: 'correction-response',
      title: 'Describe the correction',
      detail: 'Enter what changed in the correction response below.',
      source: { kind: 'Jira', label: c.key, href: '/browse/' + c.key },
      additionalSources: [],
      blocking: true,
    });
  }
  const originals = new Map(attachments.map((file) => [file.id, file]));
  const stamp = digest([
    c.fieldOwner,
    Object.keys(c.form)
      .sort()
      .map((key) => [key, key === 'handoff' ? handoffValues(c.form.handoff) : c.form[key]]),
    c.evidence.map((file) => {
      const original = originals.get(file.id);
      return [file.id, file.category, file.caption, original?.name, original?.mime, original?.size];
    }),
    c.brief.areaKind,
    c.brief.fields,
    c.brief.photos,
    c.brief.caseDocument?.edition,
    c.brief.caseDocument?.formId,
    c.caseFormat && [c.caseFormat.pageId, c.caseFormat.version],
    c.casePreparation?.reference,
    (sources.pages || []).map((p) => [p.role, p.source?.href, p.source?.version, p.photos]),
    review.stamp,
    findings.map((flag) => [flag.id, flag.blocking]),
  ]);
  return { stamp, passed: findings.every((flag) => !flag.blocking), findings };
}
export function recordChecks(c, review) {
  c.checks = {
    version: review.version,
    stamp: review.stamp,
    flags: review.flags.map(({ id, signature, mandatory, source }) => ({
      id,
      signature,
      mandatory,
      source: { kind: source.kind, href: source.href || '', version: source.version || '' },
    })),
  };
  c.decisions = Object.fromEntries(
    Object.entries(c.decisions).filter(([id, d]) =>
      review.flags.some((f) => f.id === id && f.signature === d.signature),
    ),
  );
}
export function acceptanceCriteria(c, review) {
  const passes = (...ids) => !!review && !review.flags.some((f) => ids.includes(f.id));
  const decided =
    !!review &&
    c.checks?.stamp === review.stamp &&
    review.flags.every(
      (f) =>
        !f.mandatory &&
        ['Resolved', 'Accepted exception', 'Not applicable', 'Rejected'].includes(
          c.decisions[f.id]?.choice,
        ),
    );
  return [
    ['Versioned case document submitted', !!review],
    ['Property identity and full access verified', passes('access')],
    ['Required field information recorded', passes('fields')],
    ['Positive area and plot dimensions recorded', passes('dimensions')],
    ['Required photos and original attachments present', passes('photos', 'attachments')],
    ['Current context findings resolved with a rationale', decided],
    ['Correction tasks resolved', c.corrections.every((t) => t.status === 'Resolved')],
  ].map(([name, ok]) => ({ name, ok }));
}
export function readyForAcceptance(c, review) {
  return acceptanceCriteria(c, review).every((check) => check.ok);
}
