import {
  clean,
  required,
  requireThat,
  territoryName,
  officeAssignee,
  UNITS,
  FIELD_GROUPS,
  FIELD_OPTIONS,
} from './model.js';
import { checkDraft, evaluate, recordChecks, readyForAcceptance } from './checks.js';

import { canEditReport, isFieldReport, requestReport, updateReport } from './report.js';
import { normalizeHandoff } from './field-handoff.js';
import { caseDocumentPlan } from './knowledge.js';
import { correctRoute, dispatchReady, overrideField } from './office-routing.js';

const textFields = Object.keys(Object.assign({}, ...Object.values(FIELD_GROUPS)));
const decisions = [
  'Request correction',
  'Request clarification',
  'Resolved',
  'Accepted exception',
  'Not applicable',
  'Rejected',
];
function allowed(condition) {
  requireThat(
    condition,
    'This action requires the responsible office role or the assigned field executive.',
  );
}
function at(c, ...stages) {
  requireThat(
    stages.includes(c.phase || c.status),
    'This action is unavailable at the current stage.',
  );
}
function stage(c, status, phase = '') {
  c.status = status;
  c.phase = phase;
}
function writableField(c, e) {
  allowed(e.roles.field && c.fieldOwner === e.actor);
  requireThat(!c.accepted, 'The accepted case document is locked.');
  requireThat(
    c.casePreparation?.state !== 'waiting',
    'Wait for the prepared case document before entering field data.',
  );
  requireThat(
    ['Inspection in progress', 'Corrections required'].includes(c.phase),
    'The field document is editable during data collection.',
  );
}
function saveField(c, p, e) {
  writableField(c, e);
  c.brief.caseDocument ??= caseDocumentPlan(c.intake, p.form);
  const form = {};
  for (const k of textFields)
    form[k] = k === 'verified' ? p.form?.verified === true : clean(p.form?.[k]);
  requireThat(UNITS.includes(form.unit), 'Select an area unit.');
  for (const [k, opts] of Object.entries(FIELD_OPTIONS))
    requireThat(!form[k] || opts.includes(form[k]), 'Select a valid ' + k + '.');
  requireThat(
    Array.isArray(p.evidence) && p.evidence.length <= 80,
    'Select up to 80 Jira attachments.',
  );
  const seen = new Set();
  c.evidence = p.evidence.map((ref) => {
    const file = e.attachments.find((a) => a.id === String(ref.id));
    requireThat(file, 'Choose an attachment on this Jira issue.');
    requireThat(!seen.has(file.id), 'Each attachment can be classified only once.');
    seen.add(file.id);
    const category = required(ref.category, 'an evidence category', 100);
    if (category !== 'Supporting document')
      requireThat(file.mime.startsWith('image/'), 'Photographic evidence requires an image.');
    return {
      id: file.id,
      name: file.name,
      mime: file.mime,
      category,
      caption: clean(ref.caption, 400),
    };
  });
  // Older clients can submit edits to the original inspection fields without replacing the handoff.
  const handoff = p.form?.handoff ?? c.form.handoff;
  if (handoff) {
    form.handoff = normalizeHandoff(handoff, c, e.attachments);
    for (const source of form.handoff.sources) {
      if (!source.attachmentId || seen.has(source.attachmentId)) continue;
      const original = e.attachments.find((a) => a.id === source.attachmentId);
      c.evidence.push({
        id: original.id,
        name: original.name,
        mime: original.mime,
        category: 'Supporting document',
        caption: '',
      });
      seen.add(original.id);
    }
    requireThat(
      c.evidence.length <= 80,
      'Select up to 80 Jira originals, including source-register files.',
    );
  }
  c.form = form;
}
function currentReview(c, e) {
  return evaluate(c, e.sources, e.attachments);
}
function reportGate(c, e) {
  const snapshot = c.submissions.at(-1);
  if (snapshot?.fieldCheck && c.accepted === snapshot.version) {
    requireThat(
      !e.sources.pages?.some((page) => page.unavailable) && !e.sources.history?.unavailable,
      'Read access to the configured case sources is required for report review.',
    );
    const available = new Set(e.attachments.map((file) => file.id));
    requireThat(
      snapshot.evidence.every((file) => available.has(file.id)),
      'An original exhibit from the accepted case document is unavailable in Jira.',
    );
    return;
  }
  requireThat(
    c.accepted &&
      c.accepted === c.submissions.at(-1)?.version &&
      readyForAcceptance(c, currentReview(c, e)),
    'Accept the current evidence and resolve all checks before proceeding.',
  );
}
function exactReport(c, p) {
  const report = c.reports.at(-1);
  requireThat(
    report && p.version === report.version,
    'Refresh and select the current report version.',
  );
  return report;
}
export function ownerOf(c) {
  return c.status === 'Assigned' ||
    isFieldReport(c) ||
    ['Inspection in progress', 'Corrections required'].includes(c.phase)
    ? c.fieldOwner
    : c.reviewOwner || c.officeOwner;
}
export function applyCommand(current, command, p, e) {
  requireThat(e.actor, 'Sign in to continue.');
  requireThat(current.status !== 'Closed', 'This case is closed.');
  const c = structuredClone(current);
  let event;
  switch (command) {
    case 'routeOffice':
      allowed(Object.values(e.roles).some(Boolean));
      event = correctRoute(c, p, e.config, e.pickIndex);
      break;
    case 'overrideField':
      allowed(Object.values(e.roles).some(Boolean));
      event = overrideField(c, p.accountId, e);
      break;
    case 'readyForProcessing':
    case 'assign': {
      allowed(e.roles.office);
      at(c, 'New request', 'Assignment rejected');
      c.brief.notes = clean(p.notes ?? c.brief.notes ?? c.intake.notes);
      if (p.territory !== undefined) c.intake.territory = territoryName(p.territory);
      if (command === 'readyForProcessing' || c.routing) {
        event = dispatchReady(c, e.config, e.pickIndex, { rankedCandidates: e.rankedCandidates });
        break;
      }
      requireThat(e.config.fieldTeam.includes(p.accountId), 'Choose a configured field executive.');
      c.fieldOwner = p.accountId;
      c.escalated = false;
      delete c.assignmentRejection;
      stage(c, 'Assigned');
      event = 'Inspection brief confirmed and assigned to ' + c.fieldOwner;
      if (p.dispatchMode === 'recommended') event += ' · Dispatch recommendation accepted';
      else if (p.dispatchMode === 'manual') event += ' · Manual office selection';
      if (c.intake.territory) event += ' · ' + c.intake.territory;
      break;
    }
    case 'decline':
      allowed(e.roles.field && c.fieldOwner === e.actor);
      at(c, 'Assigned');
      c.declines++;
      c.escalated = c.declines >= 3;
      c.assignmentRejection = {
        actor: e.actor,
        time: e.time,
        reason: required(p.reason, 'a reason'),
      };
      c.officeOwner = officeAssignee(c, e.config);
      c.fieldOwner = null;
      c.appointment = '';
      stage(c, 'New request', 'Assignment rejected');
      event =
        'Assignment rejected and returned to ' +
        c.officeOwner +
        ' · ' +
        c.assignmentRejection.reason;
      break;
    case 'appointment':
      allowed(e.roles.field && c.fieldOwner === e.actor);
      at(c, 'Assigned', 'Inspection in progress', 'Corrections required');
      c.appointment = required(p.appointment, 'a visit appointment', 80);
      event = 'Visit scheduled · ' + c.appointment;
      break;
    case 'start':
      allowed(e.roles.field && c.fieldOwner === e.actor);
      at(c, 'Assigned');
      stage(c, 'Data collection', 'Inspection in progress');
      event = 'Assignment accepted and inspection started';
      break;
    case 'exception':
      allowed(e.roles.office || e.roles.review || (e.roles.field && c.fieldOwner === e.actor));
      c.exception = {
        kind: required(p.kind, 'an exception type', 80),
        reason: required(p.reason, 'an exception reason'),
      };
      event = c.exception.kind + ' · ' + c.exception.reason;
      break;
    case 'saveField':
      saveField(c, p, e);
      if (c.fieldCheck && c.fieldCheck.stamp !== checkDraft(c, e.sources, e.attachments).stamp)
        delete c.fieldCheck;
      event = 'Inspection draft saved';
      break;
    case 'checkData': {
      saveField(c, p, e);
      const result = checkDraft(c, e.sources, e.attachments);
      if (c.fieldCheck?.actor === e.actor && c.fieldCheck.stamp === result.stamp) return current;
      c.fieldCheck = {
        stamp: result.stamp,
        passed: result.passed,
        open: result.findings.filter((f) => f.blocking).length,
        actor: e.actor,
        time: e.time,
      };
      event = result.passed ? 'Draft data checks passed' : 'Draft data checks found items to fix';
      break;
    }
    case 'submit': {
      writableField(c, e);
      requireThat(
        c.fieldCheck?.passed && c.fieldCheck.actor === e.actor,
        'Run Check data and fix any findings before submitting.',
      );
      if (p.form !== undefined || p.evidence !== undefined) saveField(c, p, e);
      const result = checkDraft(c, e.sources, e.attachments);
      requireThat(
        result.passed && result.stamp === c.fieldCheck.stamp,
        'The draft, evidence or sources changed. Run Check data again.',
      );
      const version = (c.submissions.at(-1)?.version || 0) + 1;
      c.submissions.push({
        version,
        time: e.time,
        actor: e.actor,
        ...(c.brief.caseDocument
          ? {
              caseDocument: {
                edition: c.brief.caseDocument.edition,
                formId: c.brief.caseDocument.formId,
                ...(c.caseFormat && { caseFormatVersion: c.caseFormat.version }),
                ...(c.casePreparation?.reference && {
                  preparationReference: c.casePreparation.reference,
                }),
              },
            }
          : {}),
        fieldCheck: c.fieldCheck,
        form: structuredClone(c.form),
        evidence: structuredClone(c.evidence),
      });
      delete c.fieldCheck;
      for (const t of c.corrections.filter((t) => t.status === 'Open')) {
        t.status = 'Resubmitted';
        t.response = c.form.response;
      }
      c.decisions = {};
      recordChecks(c, currentReview(c, e));
      if (c.corrections.some((t) => t.status !== 'Resolved')) {
        // An existing office correction still needs its Jira subtask resolved.
        stage(c, 'Data collection', 'Evidence review');
        event = 'Checked case document v' + version + ' returned to the office correction';
      } else {
        c.accepted = version;
        requestReport(c, e.time, true);
        event = 'Checked case document v' + version + ' locked for field report preparation';
      }
      break;
    }
    case 'recheck':
      allowed(e.roles.review);
      at(c, 'Evidence review');
      recordChecks(c, currentReview(c, e));
      event = 'Context checks rerun on submission v' + c.checks.version;
      break;
    case 'decide': {
      allowed(e.roles.review);
      at(c, 'Evidence review');
      const review = currentReview(c, e);
      requireThat(c.checks.stamp === review.stamp, 'The sources changed. Rerun the context check.');
      const flag = review.flags.find((f) => f.id === p.id);
      requireThat(flag && decisions.includes(p.choice), 'Select a current finding and a decision.');
      const reason = required(p.reason, 'a decision rationale');
      c.decisions[flag.id] = {
        choice: p.choice,
        reason,
        signature: flag.signature,
        actor: e.actor,
      };
      event = 'Submission v' + review.version + ' · ' + flag.id + ' · ' + p.choice + ' · ' + reason;
      break;
    }
    case 'requestChanges': {
      allowed(e.roles.review);
      at(c, 'Evidence review');
      const requested = Object.entries(c.decisions).filter(([, d]) =>
        d.choice.startsWith('Request '),
      );
      requireThat(requested.length, 'Record a correction or clarification with a rationale.');
      requireThat(
        c.checks.stamp === currentReview(c, e).stamp,
        'Rerun the context check before requesting corrections.',
      );
      requireThat(e.config.correctionType, 'Configure a Jira subtask type for corrections.');
      c.corrections.push({
        number: c.corrections.length + 1,
        version: c.checks.version,
        status: 'Open',
        key: null,
        requests: requested.map(([id, d]) => ({ id, reason: d.reason })),
      });
      stage(c, 'Data collection', 'Corrections required');
      event = 'Field corrections requested for submission v' + c.checks.version;
      break;
    }
    case 'resolveCorrection': {
      allowed(e.roles.review);
      at(c, 'Evidence review');
      const t = c.corrections.find((t) => t.number === p.number);
      requireThat(
        t?.status === 'Resubmitted',
        'A resubmission is required to resolve this correction.',
      );
      t.resolution = required(p.reason, 'a resolution rationale');
      t.status = 'Resolved';
      event = 'Correction ' + t.number + ' accepted · ' + t.resolution;
      break;
    }
    case 'accept':
      allowed(e.roles.review);
      at(c, 'Evidence review');
      requireThat(
        readyForAcceptance(c, currentReview(c, e)),
        'Required evidence, current checks and correction decisions must pass.',
      );
      c.accepted = c.checks.version;
      requestReport(c, e.time, e.config.fieldTeam.includes(c.fieldOwner));
      event = 'Case document v' + c.accepted + ' accepted';
      break;
    case 'retryDraft':
      allowed(canEditReport(c, e.roles, e.actor));
      at(c, 'Field report', 'Report review');
      requireThat(c.reportRequest?.state === 'waiting', 'There is no outstanding report request.');
      requireThat(
        Date.parse(e.time) - Date.parse(c.reportRequest.time) >= 120000,
        'Rovo is preparing the report. Give the current request two minutes.',
      );
      c.reportRequest.time = e.time;
      event = 'Retried the Rovo draft request';
      break;
    case 'saveReport':
    case 'sendForReview':
    case 'submitReport':
      if (command !== 'saveReport' && c.reports.length) reportGate(c, e);
      event = updateReport(c, p, e, command);
      break;
    case 'reopen':
      throw new Error('The accepted case document is locked.');
    case 'deliver': {
      allowed(e.roles.review || e.roles.office);
      at(c, 'Report approved', 'Submitted');
      requireThat(!c.delivery, 'Delivery is already recorded.');
      const r = exactReport(c, p);
      requireThat(c.approval?.version === r.version, 'Approval is required for this version.');
      requireThat(
        !r.attachmentId || e.attachments.some((a) => a.id === r.attachmentId),
        'The approved report attachment is unavailable.',
      );
      c.delivery = {
        version: r.version,
        recipient: required(p.recipient, 'the recipient'),
        channel: required(p.channel, 'the delivery channel'),
        reference: required(p.reference, 'a delivery reference'),
        time: e.time,
        actor: e.actor,
      };
      stage(c, 'Submitted');
      event = 'Delivery of report v' + r.version + ' recorded · ' + c.delivery.reference;
      break;
    }
    case 'close':
      allowed(e.roles.review || e.roles.office);
      at(c, 'Submitted');
      requireThat(p.confirm === true && c.delivery, 'Confirm the delivery and archive checklist.');
      stage(c, 'Closed');
      event = 'Delivery verified and case closed';
      break;
    default:
      throw new Error('Unknown case action.');
  }
  const entry = { event, actor: e.actor, time: e.time };
  if (command === 'checkData') entry.fieldCheck = { ...c.fieldCheck };
  if (command === 'submit' || command === 'recheck') entry.checks = structuredClone(c.checks);
  if (command === 'decide')
    entry.decision = { version: c.checks.version, finding: p.id, ...c.decisions[p.id] };
  c.audit.push(entry);
  return c;
}
