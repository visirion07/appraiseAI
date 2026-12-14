import { engagementCase, validDate } from './plan.js';
import { evaluateWorkingRecord } from './working.js';

const join = (values, separator = ' · ') =>
  values.filter((v) => v !== undefined && v !== null && v !== '').join(separator);
const norm = (value) =>
  String(value || '')
    .trim()
    .toLowerCase();
const sourceRoles = {
  instruction: 'instruction',
  deed: 'agreement',
  plan: 'plan',
  inspection: 'inspection',
  'sale-comparable': 'market',
  'broker-quote': 'broker',
  guideline: 'guideline',
  'construction-cost': 'cost',
  policy: 'instruction',
  other: 'other',
};
const rateRoles = {
  comparable: ['sale-comparable', 'market_component'],
  guideline: ['guideline', 'guideline'],
  'construction-cost': ['construction-cost', 'replacement'],
};
const officeDecision = 'Pending officer adoption';
const emptyValue = 'Not supplied';
const datePart = (value) => String(value || '').slice(0, 10);
function caseRecord(c, snapshot) {
  if (!snapshot?.form) throw new Error('The accepted inspection for this report is unavailable.');
  const intake = c.intake,
    form = snapshot.form,
    handoff = form.handoff || {},
    fields = Object.create(null),
    evidence = Object.create(null),
    evidenceDetails = Object.create(null);
  const intakeId = 'Jira/' + c.key,
    visitId = 'Inspection/v' + snapshot.version;
  evidence[intakeId] = c.key + ' · engagement request';
  evidence[visitId] = 'Case document v' + snapshot.version + ' · accepted ' + snapshot.time;
  evidenceDetails[intakeId] = { kind: 'case', as_of: intake.received || '' };
  evidenceDetails[visitId] = {
    kind: 'inspection',
    as_of: form.visitDate || datePart(snapshot.time),
  };
  const sources = new Map();
  for (const source of handoff.sources || []) {
    if (!source.id || sources.has(source.id) || Object.hasOwn(evidence, source.id)) continue;
    sources.set(source.id, source);
    evidence[source.id] = join([
      source.title,
      source.locator,
      source.issuer,
      source.date,
      source.availability,
    ]);
    evidenceDetails[source.id] = {
      kind: sourceRoles[source.kind] || 'other',
      as_of: source.date || '',
      availability: source.availability,
      ...(source.attachmentId && { attachmentId: source.attachmentId }),
    };
  }
  const exhibits = (snapshot.evidence || []).map((file) => {
    const id = 'Attachment/' + file.id;
    evidence[id] = join([file.name, file.category, 'Jira ' + file.id]);
    evidenceDetails[id] = { kind: 'exhibit', attachmentId: file.id };
    return { ...file, source: id };
  });
  const record = {
    case: {
      ...engagementCase(intake, form),
      reference: intake.reference || c.key,
      source: intakeId,
      report_date: datePart(c.reportRequest?.time || snapshot.time),
    },
    fields,
    evidence,
    evidence_details: evidenceDetails,
    attachments: exhibits.map((f) => ({
      file: f.name,
      caption: f.caption || f.category,
      source: f.source,
    })),
    review_questions: [],
  };
  const cite = (id) => (id && sources.has(id) ? [visitId, id] : [visitId]);
  const fact = (key, text, refs = [visitId]) => {
    if (text !== undefined && text !== null && String(text).trim())
      fields[key] = { text: String(text), sources: refs };
  };
  const rows = (key, values) => {
    if (values.length) fields[key] = { rows: values };
  };
  const row = (cells, refs) => ({ cells: cells.map((c) => String(c ?? '')), sources: refs });
  const pending = (key, reason) => {
    fields[key] = { state: 'pending', reason };
  };

  for (const [key, value] of Object.entries({
    applicant: intake.applicant,
    owner: intake.owner,
    address_request: intake.address,
    asset: join([intake.type, intake.address, intake.propertyId]),
    case_type: intake.purpose,
    contact: intake.contact,
  }))
    fact(key, value, [intakeId]);
  for (const [key, value] of Object.entries({
    address_site: form.actualAddress,
    contact_identity: form.present,
    actual_use: form.use,
    access: join([form.access, form.road]),
    locality: form.siteNotes,
    utilities: form.utilities,
    occupancy: form.occupancy,
    permitted_use: form.approvedUse,
    ownership: form.tenure,
    tenure_status: form.tenure,
    landmark: form.location,
    structure: form.structure,
    condition: form.condition,
    age_life: form.year && 'Construction year ' + form.year,
    composition: form.floorSchedule,
    limitations: form.limitations,
    field_remarks: join([form.notes, form.response], '\n'),
    area_reason: join([form.basis && 'Inspection basis: ' + form.basis, form.deviations], '\n'),
  }))
    fact(key, value);
  if (form.verified === true)
    fact(
      'identification',
      join(['Field agent verified property identity', form.actualAddress, intake.propertyId]),
    );
  else
    pending(
      'identification',
      'Confirm property identity against the inspection and source documents.',
    );
  const sourceRows = (handoff.sources || []).map((s) =>
    row(
      [
        join([s.title, s.date]),
        join([s.availability, s.locator]),
        join([s.id, s.issuer, s.component]),
      ],
      cite(s.id),
    ),
  );
  if (form.documents)
    sourceRows.push(
      row(
        ['Field record of documents seen', form.documents, 'Recorded by the inspecting officer'],
        [visitId],
      ),
    );
  rows('sources', sourceRows);
  const bounds = (handoff.boundaries || []).map((b) =>
    row([b.direction, b.deed, b.plan, b.observed], cite(b.source)),
  );
  for (const direction of ['North', 'South', 'East', 'West'])
    if (form[direction.toLowerCase()] && !bounds.some((r) => norm(r.cells[0]) === norm(direction)))
      bounds.push(
        row([direction, emptyValue, emptyValue, form[direction.toLowerCase()]], [visitId]),
      );
  rows('boundaries', bounds);
  const linear = { 'sq ft': 'ft', 'sq m': 'm', 'sq yd': 'yd' }[form.unit];
  const dimensions = [
    ['Length', form.plotLength],
    ['Width', form.plotWidth],
  ]
    .filter(([, v]) => v)
    .map(([name, value]) => row([name, emptyValue, value, linear, emptyValue], [visitId]));
  if (form.setbacks)
    dimensions.push(
      row(
        ['Setbacks and demarcation', emptyValue, form.setbacks, 'As recorded', emptyValue],
        [visitId],
      ),
    );
  for (const b of handoff.boundaries || [])
    if (b.unit || b.difference)
      dimensions.push(
        row(
          [b.direction, join([b.deed, b.plan]), b.observed, b.unit, b.difference],
          cite(b.source),
        ),
      );
  rows('dimensions', dimensions);
  const areaRows = (handoff.components || []).map((q) =>
    row(
      [
        join([q.component, q.basis]),
        q.documented,
        q.sanctioned,
        q.measured,
        officeDecision,
        q.unit,
      ],
      cite(q.source),
    ),
  );
  if (form.area)
    areaRows.push(
      row(
        [
          c.brief.areaKind,
          emptyValue,
          form.approvedArea || emptyValue,
          form.area,
          officeDecision,
          form.unit,
        ],
        [visitId],
      ),
    );
  if (form.carpet)
    areaRows.push(
      row(
        ['Carpet area', emptyValue, emptyValue, form.carpet, officeDecision, form.unit],
        [visitId],
      ),
    );
  if (form.saleable)
    areaRows.push(
      row(
        ['Saleable area', emptyValue, emptyValue, form.saleable, officeDecision, form.unit],
        [visitId],
      ),
    );
  rows('areas', areaRows);
  const floorRows = (handoff.components || []).map((q) =>
    row([q.component, q.sanctioned, q.measured, q.unit, q.use, q.limitation], cite(q.source)),
  );
  if (form.floorSchedule)
    floorRows.push(
      row(
        [
          'Inspected floors',
          emptyValue,
          form.floorSchedule,
          form.unit,
          join([form.use, form.occupancy]),
          form.year && 'Construction year ' + form.year,
        ],
        [visitId],
      ),
    );
  rows('floors', floorRows);
  if (form.commonRights)
    rows('unit_work', [
      row(
        [
          'Common rights and loading',
          emptyValue,
          form.commonRights,
          officeDecision,
          officeDecision,
        ],
        [visitId],
      ),
    ]);
  if (form.deviations)
    rows('deviations', [
      row(
        [
          'Field measurement explanation',
          emptyValue,
          form.deviations,
          'See measured schedule',
          officeDecision,
        ],
        [visitId],
      ),
    ]);
  rows(
    'comparables',
    (handoff.market || []).map((m) =>
      row(
        [
          join([m.description, m.date]),
          m.component,
          join([m.areaBasis, m.rate && join([m.rate, m.currency]) + '/' + m.unit]),
          'Adoption and adjustments pending',
          m.source,
        ],
        cite(m.source),
      ),
    ),
  );
  if (!fields.method)
    pending('method', 'Officer to confirm the valuation method and scope against the engagement.');
  if (!fields.rate_reason)
    pending(
      'rate_reason',
      'Officer to identify the matching evidence, date, area basis and adoption rationale.',
    );
  for (const key of [
    'as_is',
    'completed',
    'market',
    'government',
    'realizable',
    'distress',
    'forced',
    'replacement',
    'insurance',
    'proposed',
  ]) {
    const reason =
      {
        government: 'Confirm applicable dated statutory rate and assessed area.',
        replacement: 'Confirm cost evidence, works covered and applicable replacement basis.',
        insurance: 'Confirm the insurable interest, replacement basis and applicable instruction.',
        realizable:
          'Confirm a supported market base and the applicable realizable-value instruction.',
        distress: 'Confirm a supported base and the dated distress-value instruction.',
        forced: 'Confirm a supported base and the dated forced-sale instruction.',
        proposed: 'Record the proposed amount, source and reconciliation.',
        completed: 'Confirm completed-scenario scope, stage, rates and depreciation treatment.',
      }[key] || 'Officer to confirm adopted areas, rates, component treatment and reconciliation.';
    pending(key, reason);
  }
  const requests = [...(c.caseFormat?.fields || []), ...(c.casePreparation?.questions || [])];
  const observations = (handoff.observations || []).map((o) => ({
    item: o.item,
    documented: o.documented,
    observed: o.observed,
    source: o.source,
    gap: o.gap,
  }));
  // Preserve input even when the selected requester does not print a matching field.
  for (const [label, value] of [
    ['Approved use', form.approvedUse],
    ['Tenure as stated', form.tenure],
    ['Landmark and coordinates', form.location],
    ['Setbacks and demarcation', form.setbacks],
    ['Common rights and loading', form.commonRights],
  ]) {
    if (value) observations.push({ item: label, observed: value, source: visitId });
  }
  for (const b of handoff.boundaries || [])
    if (b.difference)
      observations.push({
        item: b.direction + ' boundary difference',
        observed: join([b.difference, b.unit]),
        source: b.source,
        gap: b.limitation,
      });
  for (const q of handoff.components || [])
    if (q.use || q.limitation)
      observations.push({
        item: q.component + ' use and limitations',
        observed: q.use,
        source: q.source,
        gap: q.limitation,
      });
  for (const [key, value] of Object.entries(handoff.formatAnswers || {})) {
    if (!value) continue;
    const prompt = requests.find((f) => f.key === key);
    observations.push({ item: prompt?.label || key, observed: value, source: visitId });
  }
  for (const o of observations) {
    const known = (c.brief.caseDocument?.requesterItems || []).find(
      (f) => f.key === o.item || f.label === o.item,
    );
    if (known && !fields[known.key] && o.observed) fact(known.key, o.observed, cite(o.source));
  }
  const extraRows = (handoff.gaps || []).map((g) =>
    join([g.item, g.impact, g.neededFrom && 'Needed from ' + g.neededFrom]),
  );
  record.review_questions.push(...extraRows);
  return { record, sources, exhibits, observations, handoff, visitId, intakeId };
}

// A dated raw rate and a measured area support an indication. Adoption and material
// conclusions remain separate officer decisions, including when there is only one comparable.
function addIndications({ record, sources, handoff }) {
  return (handoff.market || []).map((quote, index) => {
    const id = 'indication_' + (index + 1),
      type = rateRoles[quote.kind],
      fields = record.fields;
    const title = join([quote.component, quote.description || quote.kind]);
    const rateSource = sources.get(quote.source);
    const matches = (handoff.components || []).filter(
      (q) => norm(q.component) === norm(quote.component) && norm(q.basis) === norm(quote.areaBasis),
    );
    const quantity = matches.length === 1 ? matches[0] : null,
      quantitySource = sources.get(quantity?.source);
    const trusted = (s) => s && ['original', 'copy'].includes(s.availability);
    const sourceIds = [
      ...new Set([quote.source, quantity?.source].filter((id) => sources.has(id))),
    ];
    let missing = '';
    if (!type)
      missing =
        'The source is an enquiry or broker quote. Confirm comparable evidence and rate adoption.';
    else if (!quantity?.measured)
      missing = 'Match one measured component and area basis to the rate.';
    else if (!trusted(quantitySource) || !trusted(rateSource) || rateSource.kind !== type[0])
      missing =
        'Provide the applicable original or copy, with a locator for the measured area and rate.';
    else if (
      [quantitySource, rateSource].some(
        (s) => s.component && norm(s.component) !== norm(quote.component),
      )
    )
      missing = 'Reconcile the source and the component being valued.';
    else if (
      !validDate(record.case.effective_date) ||
      [quote.date, quantitySource.date, rateSource.date].some(
        (d) => !validDate(d) || d > record.case.effective_date,
      )
    )
      missing =
        'Confirm that the quantity and rate evidence are dated and applicable to the effective valuation date.';
    if (missing) fields[id] = { state: 'pending', reason: missing, sources: sourceIds };
    else {
      const areaId = id + '_area',
        rateId = id + '_rate';
      fields[areaId] = {
        number: quantity.measured,
        unit: quantity.unit,
        basis: quantity.basis,
        sources: [quantity.source],
      };
      fields[rateId] = {
        number: quote.rate,
        unit: quote.currency + '/' + quote.unit,
        basis: quote.areaBasis,
        sources: [quote.source],
      };
      fields[id] = {
        calc: { op: 'area_rate', args: [areaId, rateId] },
        valuation_basis: type[1],
        component: quantity.component,
        sources: sourceIds,
      };
    }
    return { id, title, kind: quote.kind };
  });
}

export function valuationDraft(c, snapshot) {
  const input = caseRecord(c, snapshot);
  const schedule = addIndications(input);
  const working = evaluateWorkingRecord(input.record);
  const facts = Object.fromEntries(working.working.map((f) => [f.key, f]));
  for (const section of working.sections)
    for (const field of section.items) facts[field.key] = field;
  const indications = schedule.map((item) => ({ ...item, ...facts[item.id] }));
  return {
    ...working,
    facts,
    indications,
    exhibits: input.exhibits,
    evidenceAttachments: Object.fromEntries(
      [...input.sources]
        .filter(([, s]) => s.attachmentId)
        .map(([id, s]) => [id, String(s.attachmentId)]),
    ),
    observations: input.observations,
    handoffQuestions: input.record.review_questions,
    inspectionReference: input.visitId,
    intakeReference: input.intakeId,
  };
}
