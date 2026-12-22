import {
  required,
  requireThat,
  REPORT_CHECKS,
  FIELD_REPORT_CHECKS,
  officeAssignee,
} from './model.js';
import { envelope, receiveReportSections, routeReport } from './drafting.js';
import { fieldReportGap, normalizeReportDocument, reportDocumentText } from './report-document.js';

export const DRAFT_LABEL = 'appraise-rovo-requested';
export const DRAFT_AGENT = 'Appraisal Report Agent';

export function canReviewReport(c, roles, actor) {
  return roles.review || (roles.office && (c.officeOwner === actor || c.reviewOwner === actor));
}
export function isFieldReport(c) {
  return c.status === 'Data collection' && c.phase === 'Field report';
}
export function canEditReport(c, roles, actor) {
  if (isFieldReport(c)) return roles.field && actor === c.fieldOwner;
  return (
    c.status === 'Report review' &&
    canReviewReport(c, roles, actor) &&
    (!c.reviewOwner || c.reviewOwner === actor)
  );
}
export function needsReportRequest(c) {
  return (
    c.accepted &&
    !c.reportRequest &&
    !c.approval &&
    ((c.status === 'Data collection' && c.phase === 'Ready for report' && !c.reports.length) ||
      c.status === 'Report rejected')
  );
}
export function requestReport(c, time, forField = false) {
  c.status = forField ? 'Data collection' : 'Report review';
  c.phase = forField ? 'Field report' : '';
  c.reportRequest = { submission: c.accepted, state: 'waiting', time };
}
export function draftingContext(c) {
  const snapshot = c.submissions.find((item) => item.version === c.accepted);
  requireThat(
    snapshot &&
      (isFieldReport(c) || c.status === 'Report review') &&
      c.reportRequest?.state === 'waiting' &&
      c.reportRequest.submission === c.accepted,
    'This case has no outstanding Rovo draft request.',
  );
  return {
    draftReference: c.key + '/v' + snapshot.version,
    requester: c.intake.bank,
    property: c.intake.address,
    propertyIdentifier: c.intake.propertyId,
    propertyType: c.intake.type,
    purpose: c.intake.purpose,
    areaKind: c.brief.areaKind,
    inspection: snapshot.form,
    exhibits: snapshot.evidence.map(({ id, name, category, caption }) => ({
      id,
      name,
      category,
      caption,
    })),
  };
}
export function receiveDraft(c, response, time) {
  const source = draftingContext(c);
  const reply = envelope(response);
  requireThat(
    reply.reference === source.draftReference,
    'Rovo returned a draft for a different case or inspection.',
  );
  const conclusions = required(
    reply.json ? reply.json.summary || Object.values(reply.json.sections || {})[0] : reply.body,
    'the report narrative',
    16000,
  );
  const { area, unit, basis } = source.inspection;
  const r = {
    version: (c.reports.at(-1)?.version || 0) + 1,
    submission: c.accepted,
    area,
    unit,
    basis,
    conclusions,
    originalConclusions: conclusions,
    checks: (isFieldReport(c) ? FIELD_REPORT_CHECKS : REPORT_CHECKS).map(() => false),
    actor: DRAFT_AGENT,
    origin: 'rovo',
    time,
    editable: true,
    attachmentId: '',
  };
  r.document = receiveReportSections(c, r, reply);
  c.reports.push(r);
  c.reportRequest.state = 'ready';
  c.audit.push({
    event: 'Rovo drafted report v' + r.version + ' from accepted inspection v' + c.accepted,
    actor: DRAFT_AGENT,
    time,
  });
}
export function updateReport(c, p, e, command) {
  const field = isFieldReport(c);
  requireThat(
    field || c.status === 'Report review',
    'Report editing is unavailable at this stage.',
  );
  requireThat(
    canEditReport(c, e.roles, e.actor),
    field
      ? 'Only the assigned field executive can complete this report.'
      : 'The assigned office reviewer is required.',
  );
  const handoff = command === 'sendForReview';
  const submit = command === 'submitReport';
  requireThat(!handoff || field, 'Only a field report can be sent for office review.');
  requireThat(
    !submit || !field,
    'Send the completed report to the office for review before filing.',
  );
  const latest = c.reports.at(-1);
  requireThat(
    c.reportRequest?.state !== 'waiting' &&
      latest &&
      !latest.rejection &&
      latest.version === p.version &&
      latest.submission === c.accepted,
    'Refresh and select the current report draft version.',
  );
  const document = p.document ? normalizeReportDocument(p.document) : null;
  requireThat(!field || document, 'Open the Report tab to complete the full working document.');
  requireThat(
    document || !latest.documentEdited,
    'Open the current Report tab to edit the full working document.',
  );
  const conclusions = document
    ? reportDocumentText(document).slice(0, 16000)
    : required(p.conclusions, 'the report narrative', 16000);
  requireThat(conclusions.trim(), 'The report working document is empty.');
  requireThat(
    Array.isArray(p.checks) &&
      p.checks.length === (field ? FIELD_REPORT_CHECKS : REPORT_CHECKS).length &&
      p.checks.every((v) => typeof v === 'boolean'),
    'Review all checklist items.',
  );
  if (submit || handoff)
    requireThat(p.checks.every(Boolean), 'Complete the report checklist before submitting.');
  if (handoff) {
    const gap = fieldReportGap(document);
    requireThat(!gap, gap);
  }
  // Existing PDF versions retain their original bytes when an officer revises a legacy draft.
  let r = latest;
  if (!r.editable) {
    const snapshot = c.submissions.find((v) => v.version === c.accepted);
    r = {
      ...structuredClone(latest),
      version: latest.version + 1,
      area: snapshot.form.area,
      unit: snapshot.form.unit,
      basis: snapshot.form.basis,
      attachmentId: '',
      filename: '',
      editable: true,
      origin: 'officer',
      actor: e.actor,
      time: e.time,
    };
    c.reports.push(r);
  }
  if (document) {
    r.document = document;
    r.documentEdited = true;
  } else if (!r.document || r.conclusions !== conclusions) {
    // Upgrade a saved narrative from an older client without discarding structured section text.
    if (!r.document) r.document = routeReport(c, { ...r, conclusions });
    else {
      let replaced = false;
      const replace = (node) => {
        if (node.type === 'text' && node.text === r.conclusions) {
          node.text = conclusions;
          replaced = true;
        } else for (const child of node.content || []) replace(child);
      };
      replace(r.document);
      requireThat(replaced, 'Refresh the Report tab to edit the full working document.');
    }
  }
  Object.assign(r, { conclusions, checks: [...p.checks], editedBy: e.actor, editedAt: e.time });
  if (handoff) {
    r.fieldCompletion = { actor: e.actor, time: e.time, checks: r.checks };
    r.checks = REPORT_CHECKS.map(() => false);
    c.reviewOwner = officeAssignee(c, e.config, true);
    c.status = 'Report review';
    c.phase = '';
    return (
      'Completed case document v' +
      c.accepted +
      ' and report v' +
      r.version +
      ' sent to ' +
      c.reviewOwner +
      ' for office review'
    );
  }
  if (!submit)
    return (field ? 'Field executive' : 'Officer') + ' saved edits to report v' + r.version;
  r.editable = false;
  r.submittedBy = e.actor;
  r.submittedAt = e.time;
  c.approval = { version: r.version, submission: c.accepted, actor: e.actor, time: e.time };
  c.status = 'Submitted';
  c.phase = '';
  return 'Officer reviewed and submitted report v' + r.version;
}
