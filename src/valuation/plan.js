import catalogue from '../../skills/prepare-real-appraiser-valuation/assets/requester-forms.json' with { type: 'json' };
import fields from '../../skills/prepare-real-appraiser-valuation/assets/report-fields.json' with { type: 'json' };

export const reportFields = fields;
const normalize = (value) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
const families = new Map(
  Object.entries({
    land: 'Land',
    'vacant land': 'Land',
    'agricultural land': 'Land',
    'residential flat': 'Flat',
    apartment: 'Flat',
    shop: 'Flat',
    'row house': 'Land and Building',
    'independent house': 'Land and Building',
    house: 'Land and Building',
    building: 'Land and Building',
    institution: 'Land and Building',
  }),
);
const neutral = {
  id: 'working-record',
  title: 'Property valuation working record',
  guidance: [],
  sections: [
    ['Engagement', ['request', 'branch', 'purpose', 'dates', 'applicant', 'owner', 'asset']],
    [
      'Documents and physical verification',
      [
        'address_doc',
        'address_site',
        'sources',
        'approvals',
        'boundaries',
        'areas',
        'floors',
        'deviations',
        'field_remarks',
      ],
    ],
    [
      'Valuation working',
      [
        'method',
        'area_reason',
        'comparables',
        'rate_reason',
        'land_work',
        'building_work',
        'unit_work',
        'govt_work',
      ],
    ],
    [
      'Value conclusions for review',
      [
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
        'limitations',
      ],
    ],
    ['Exhibits', ['exhibits']],
  ],
};

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function qualified(record, refs, kinds, cutoff = record.case.effective_date) {
  if (!validDate(cutoff)) return false;
  return refs.some((ref) => {
    const detail = record.evidence_details?.[ref];
    return Boolean(
      record.evidence?.[ref] &&
      kinds.includes(detail?.kind) &&
      validDate(detail.as_of) &&
      detail.as_of <= cutoff &&
      (!detail.valid_until || (validDate(detail.valid_until) && cutoff <= detail.valid_until)),
    );
  });
}
function confirmed(record, decision, scope) {
  const reference = decision?.source;
  const details = record.evidence_details?.[reference];
  return Boolean(
    typeof reference === 'string' &&
    decision.reason?.trim() &&
    qualified(
      record,
      [reference],
      ['instruction', 'working', 'approved_form'],
      record.case.report_date,
    ) &&
    details.confirms?.some(
      (entry) =>
        Object.keys(entry).length === Object.keys(scope).length &&
        Object.entries(scope).every(([key, value]) => entry[key] === value),
    ),
  );
}
export function familyProblem(record) {
  const { report_type: family, property_type: property } = record.case;
  if (!['land', 'land and building', 'flat'].includes(normalize(family)))
    return 'Confirm the valuation family and applicable component schedules.';
  const expected = families.get(normalize(property));
  const same = normalize(record.family_confirmation?.report_type) === normalize(family);
  if (
    expected &&
    normalize(expected) !== normalize(family) &&
    !(
      same &&
      confirmed(record, record.family_confirmation, {
        report_type: family,
        property_type: property,
      })
    )
  ) {
    return 'The recorded family differs from the observed property pairing. Confirm the asset, components and valuation basis.';
  }
  return '';
}

function choose(record) {
  const c = record.case;
  const requester = normalize(c.requester),
    program = normalize(c.program),
    branch = normalize(c.branch),
    property = normalize(c.property_type);
  const candidates = new Map(),
    suitable = new Set(),
    confirmable = new Set(),
    reasons = new Set();
  for (const form of catalogue.forms) {
    for (const route of form.routes) {
      const exact = Boolean(requester) && requester === normalize(route.requester);
      const parent = Boolean(requester) && requester === normalize(route.parent);
      const programs = route.programs.map(normalize);
      if (!(exact || parent) || (parent && program && !programs.includes(program))) continue;
      candidates.set(form.id, form);
      const problems = [];
      if (parent && !program) problems.push('program is missing');
      if (program && !programs.includes(program))
        problems.push('the supplied program is outside the observed route');
      if (programs.length && !program && exact && !programs.some((p) => requester.includes(p)))
        problems.push('confirm the program printed in the specimen');
      if (branch && branch !== normalize(route.branch))
        problems.push('branch differs from the observed assignment branch');
      if (!property || !route.properties.map(normalize).includes(property))
        problems.push('property type is missing or outside the observed combination');
      if (form.confirmation) problems.push(form.confirmation);
      if (!program || !programs.length || programs.includes(program)) confirmable.add(form.id);
      if (problems.length) for (const problem of problems) reasons.add(problem);
      else suitable.add(form);
    }
  }
  const candidateNames = 'Candidate forms: ' + [...candidates.keys()].join(', ');
  const problem = familyProblem(record);
  if (candidates.size && problem)
    return [neutral, 'family confirmation pending', [problem, candidateNames]];
  const decision = record.template_confirmation;
  if (decision) {
    const scope = {
      form: decision.form,
      requester: c.requester,
      branch: c.branch,
      program: c.program || '',
      property_type: c.property_type,
    };
    if (confirmable.has(decision.form) && confirmed(record, decision, scope))
      return [candidates.get(decision.form), 'case-confirmed working form', [decision.reason]];
    reasons.add('template confirmation needs a matching requester, cited evidence and a reason');
  }
  if (suitable.size === 1) {
    const notes = [
      'Observed report structure. Check the applicable issue or revision before release.',
    ];
    if (!branch) notes.push('The assignment branch was omitted. Confirm branch applicability.');
    return [[...suitable][0], 'observed working form', notes];
  }
  if (!candidates.size)
    return [neutral, 'unmapped requester', ['No matching requester form in this edition.']];
  return [
    neutral,
    'form confirmation pending',
    [[...reasons].join(', ') || 'multiple matching forms', candidateNames],
  ];
}

export function planWorkingRecord(record) {
  const [form, status, notes] = choose(record);
  const family = normalize(record.case.report_type);
  return {
    form: form.id,
    title: form.title,
    status,
    edition: catalogue.edition,
    notes,
    instructions: form.guidance,
    sections: form.sections.map(([heading, keys]) => {
      const allowed = form.conditional?.[heading];
      let status = 'applicable';
      if (allowed && !['land', 'land and building', 'flat'].includes(family))
        status = 'Pending confirmation of the applicable valuation family';
      else if (allowed && !allowed.map(normalize).includes(family))
        status = 'Inapplicable to the recorded report family';
      const items =
        status === 'applicable'
          ? keys.map((key) => {
              const field = fields[key];
              return {
                key,
                label: form.labels?.[key] || field.label || field,
                ...(field.columns && { columns: field.columns }),
                ...(form.minimum_rows?.[key] && { minimumRows: form.minimum_rows[key] }),
              };
            })
          : [];
      return { heading, status, fields: items };
    }),
  };
}

export function engagementCase(intake, form = {}) {
  const property = intake.requesterPropertyType || intake.type || '';
  return {
    reference: intake.reference || '',
    requester: intake.bank || '',
    branch: intake.branch || '',
    program: intake.program || '',
    property_type: property,
    report_type: intake.reportType || families.get(normalize(property)) || '',
    inspection_date: form.visitDate || '',
    effective_date: intake.effectiveDate || '',
    report_date: '',
    purpose: intake.purpose || '',
  };
}
export function planRequesterForm(intake, form = {}) {
  return planWorkingRecord({ case: engagementCase(intake, form) });
}
