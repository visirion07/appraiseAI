import { caseDocumentPlan } from './knowledge.js';

export const STAGES = [
  'New request',
  'Assigned',
  'Data collection',
  'Report review',
  'Report approved',
  'Report rejected',
  'Submitted',
  'Closed',
];
export const CURRENT_STAGES = STAGES.filter(
  (s) => !['Report approved', 'Report rejected'].includes(s),
);
export const PROPERTY_TYPES = [
  'Independent house',
  'Apartment',
  'Vacant land',
  'Commercial property',
  'Industrial property',
  'Agricultural land',
  'Under construction',
];
export const UNITS = ['sq ft', 'sq m', 'sq yd'];
export const PHOTOS = [
  'Front elevation',
  'Approach road',
  'Entrance',
  'Living room',
  'Bedroom',
  'Kitchen',
  'Bathroom',
  'Rear elevation',
  'Terrace / roof',
  'Boundary / measurement',
];
export const REPORT_CHECKS = [
  'Case and requester details match',
  'Evidence and measurements reconciled',
  'Guidelines and historical findings reviewed',
  'Conclusions and exhibits reviewed',
];
export const FIELD_REPORT_CHECKS = [
  'Required report sections completed',
  'Measurements reconciled with the case document',
  'Sources and limitations recorded',
  'Conclusions and exhibits completed',
];
export const FIELD_GROUPS = {
  'Visit verification': {
    visitDate: 'Field visit date',
    access: 'Site access',
    present: 'Person present / relationship',
    actualAddress: 'Address at site',
    verified: 'Property identity verified',
    occupancy: 'Occupancy',
    limitations: 'Access limitations',
  },
  'Property and site': {
    plotNo: 'Plot / survey number',
    use: 'Observed use',
    road: 'Approach road / access',
    utilities: 'Utilities',
    north: 'North boundary',
    south: 'South boundary',
    east: 'East boundary',
    west: 'West boundary',
    siteNotes: 'Site observations',
    approvedUse: 'Approved use and source',
    tenure: 'Tenure as stated and source',
    location: 'Landmark and coordinates',
    setbacks: 'Setbacks and demarcation',
  },
  Measurements: {
    unit: 'Area unit',
    plotLength: 'Plot length',
    plotWidth: 'Plot width',
    area: 'Observed area',
    basis: 'Measurement basis',
    structure: 'Structure',
    floors: 'Number of floors',
    year: 'Construction year',
    condition: 'Condition',
    carpet: 'Carpet area',
    approvedArea: 'Sanctioned area',
    saleable: 'Saleable area',
    commonRights: 'Common rights and loading source',
    floorSchedule: 'Floor-wise measurements',
    deviations: 'Measurement explanation',
  },
  'Documents and observations': {
    documents: 'Documents seen or missing',
    notes: 'Condition and observations',
    response: 'Explanation or correction response',
  },
};
export const FIELD_OPTIONS = {
  access: ['Full access', 'Partial access', 'Access denied', 'Owner unavailable'],
  occupancy: ['Owner occupied', 'Tenant occupied', 'Vacant', 'Mixed'],
  unit: UNITS,
  basis: [
    'Physical measurement',
    'Documented area',
    'Owner declared',
    'Estimated / limited access',
  ],
};
export const INTAKE = {
  bank: 'Requester / bank',
  branch: 'Branch / area office',
  program: 'Loan program',
  reference: 'Request reference',
  applicant: 'Applicant',
  owner: 'Property owner',
  contact: 'Contact',
  propertyId: 'Property identifier',
  address: 'Property address',
  territory: 'Inspection territory',
  postalCode: 'Property PIN / ZIP code',
  coordinates: 'Property coordinates (latitude, longitude)',
  type: 'Property type',
  requesterPropertyType: 'Property type on requester instruction',
  reportType: 'Valuation family',
  requestedForm: 'Requested form title, revision or issue date',
  scope: 'Asset scope and exclusions',
  instructionSource: 'Instruction source or locator',
  purpose: 'Valuation purpose',
  received: 'Received date',
  effectiveDate: 'Effective valuation date',
  due: 'Due date',
  source: 'Request source',
  priority: 'Priority',
  notes: 'Inspection instructions',
  historyKey: 'Historical Jira issue key',
};
export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
export function clean(value, max = 1400) {
  if (value == null) return '';
  requireThat(['string', 'number'].includes(typeof value), 'Enter a text or numeric value.');
  const result = String(value).trim();
  requireThat(result.length <= max, 'An entry exceeds ' + max + ' characters.');
  return result;
}
export function required(value, label, max) {
  const result = clean(value, max);
  requireThat(result, 'Enter ' + label + '.');
  return result;
}
function date(value) {
  if (!value) return '';
  const ms = Date.parse(value + 'T00:00:00Z');
  requireThat(
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(ms) &&
      new Date(ms).toISOString().slice(0, 10) === value,
    'Enter a valid calendar date.',
  );
  return value;
}
export function jiraKey(value) {
  const key = clean(value, 100).toUpperCase();
  requireThat(!key || /^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key), 'Enter a valid Jira issue key.');
  return key;
}
export function positive(value) {
  return (
    ['string', 'number'].includes(typeof value) &&
    Number.isFinite(Number(value)) &&
    Number(value) > 0
  );
}
function strings(input, max = 75) {
  requireThat(Array.isArray(input) && input.length <= max, 'Check the number of selected entries.');
  return [...new Set(input.map((x) => required(x, 'a selection', 160)))];
}
export function territoryName(value) {
  return clean(value, 80).normalize('NFC').replace(/\s+/g, ' ');
}
export function areaKey(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
export function dispatchTerritories(config) {
  const unique = new Map();
  if (config.locations) {
    for (const office of config.locations)
      for (const area of [
        office.name,
        ...office.areas,
        ...office.employees.flatMap((p) => p.areas),
      ])
        unique.set(area.toLowerCase(), area);
  }
  for (const profile of config.dispatch?.profiles || []) {
    for (const name of profile.territories) {
      const key = name.toLowerCase();
      if (!unique.has(key)) unique.set(key, name);
    }
  }
  return [...unique.values()].sort((a, b) => a.localeCompare(b));
}
export function coordinates(value) {
  const raw = clean(value, 64);
  if (!raw) return '';
  const parts = raw.split(',').map((s) => s.trim());
  requireThat(
    parts.length === 2 &&
      parts.every((s) => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) &&
      Math.abs(Number(parts[0])) <= 90 &&
      Math.abs(Number(parts[1])) <= 180,
    'Enter latitude and longitude as two decimal numbers separated by a comma.',
  );
  return parts.map(Number).join(', ');
}
function normalizeLocations(rows) {
  requireThat(
    Array.isArray(rows) && rows.length && rows.length <= 75,
    'Add at least one office location.',
  );
  const ids = new Set(),
    places = new Set(),
    staff = new Set(),
    positions = new Set();
  const areas = (values) => {
    const distinct = new Map();
    for (const value of strings(values || []).map(territoryName)) {
      const key = areaKey(value);
      requireThat(key, 'Enter a PIN/ZIP code or locality name.');
      distinct.set(key, value);
    }
    return [...distinct.values()];
  };
  return rows.map((row) => {
    requireThat(row && typeof row === 'object', 'Enter the office details.');
    const id = required(row.id, 'an office ID', 80);
    const name = territoryName(required(row.name, 'the office location', 80));
    const place = areaKey(name);
    requireThat(place, 'Enter the office location.');
    const position = coordinates(row.coordinates);
    requireThat(
      !ids.has(id) && !places.has(place) && (!position || !positions.has(position)),
      'Use one office per location.',
    );
    ids.add(id);
    places.add(place);
    if (position) positions.add(position);
    requireThat(
      Array.isArray(row.employees) && row.employees.length <= 150,
      'Check the office employee list.',
    );
    const employees = row.employees.map((person) => {
      requireThat(person && typeof person === 'object', 'Select an office employee.');
      const accountId = required(person.accountId, 'a Jira employee', 160);
      requireThat(
        !staff.has(accountId),
        'Assign each employee to one office and choose Both for a dual role.',
      );
      requireThat(['office', 'field', 'both'].includes(person.role), 'Select an employee role.');
      staff.add(accountId);
      const coverage = person.role === 'office' ? [] : areas(person.areas);
      requireThat(
        person.role === 'office' || coverage.length,
        'Enter PIN/ZIP codes or areas for every field executive.',
      );
      return { accountId, role: person.role, areas: coverage };
    });
    requireThat(
      employees.some((p) => p.role !== 'field'),
      'Add an in-office or dual-role employee at each location.',
    );
    return { id, name, coordinates: position, areas: areas(row.areas), employees };
  });
}
function normalizeDispatch(raw, fieldTeam) {
  const timeZone = required(raw.timeZone, 'the dispatch time zone', 80);
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    throw Error('Enter a valid IANA time zone, such as Asia/Kolkata.');
  }
  requireThat(/^[A-Za-z]/.test(timeZone), 'Enter a named IANA time zone.');
  requireThat(
    Array.isArray(raw.profiles) && raw.profiles.length <= fieldTeam.length,
    'Use at most one dispatch profile per configured field executive.',
  );
  const seen = new Set();
  const profiles = raw.profiles.map((profile) => {
    const accountId = profile?.accountId;
    requireThat(fieldTeam.includes(accountId), 'Select a configured field executive.');
    requireThat(!seen.has(accountId), 'Use one dispatch profile per field executive.');
    seen.add(accountId);
    requireThat(
      Array.isArray(profile.territories) && profile.territories.length <= 75,
      'Check the territory list for this executive.',
    );
    const names = profile.territories.map(territoryName).filter(Boolean);
    const territories = names.filter(
      (n, i) => names.findIndex((s) => s.toLowerCase() === n.toLowerCase()) === i,
    );
    requireThat(territories.length, 'Enter the territories this executive covers.');
    requireThat(
      Array.isArray(profile.days) &&
        profile.days.length > 0 &&
        profile.days.length <= 7 &&
        profile.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7),
      'Select the weekdays on which the shift starts.',
    );
    const days = [...new Set(profile.days)].sort((a, b) => a - b);
    const allDay = profile.allDay === true;
    const start = allDay ? '' : clean(profile.start, 5);
    const end = allDay ? '' : clean(profile.end, 5);
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    requireThat(
      allDay || (clock.test(start) && clock.test(end) && start !== end),
      'Enter separate shift start and end times or choose All day.',
    );
    return { accountId, territories, days, allDay, start, end };
  });
  return { timeZone, profiles };
}
export function guidancePageIds(raw) {
  const result = {};
  for (const name of ['sopPage', 'bankPage']) {
    result[name] = clean(raw[name], 32);
    requireThat(!result[name] || /^\d+$/.test(result[name]), 'Enter a numeric Confluence page ID.');
  }
  return result;
}
export function normalizeConfig(raw, meta) {
  const firm = required(raw.firm, 'a firm name', 120);
  const bank = required(raw.bank, 'a requester profile', 160);
  requireThat(UNITS.includes(raw.unit), 'Select an area unit.');
  const workType = String(raw.workType);
  requireThat(meta.workTypes.includes(workType), 'Select a Jira case work type.');
  const correctionType = String(raw.correctionType || '');
  requireThat(
    !correctionType || meta.subTypes.includes(correctionType),
    'Select a Jira subtask type.',
  );
  const mapping = Object.fromEntries(
    STAGES.map((stage) => {
      const compatible = { 'Report approved': 'Submitted', 'Report rejected': 'Report review' };
      const id = String(raw.mapping?.[stage] || raw.mapping?.[compatible[stage]] || '');
      requireThat(meta.statusIds.includes(id), 'Select an available status for ' + stage + '.');
      return [stage, id];
    }),
  );
  const types = strings(raw.types, PROPERTY_TYPES.length);
  requireThat(
    types.length && types.every((t) => PROPERTY_TYPES.includes(t)),
    'Select supported property types.',
  );
  const result = { firm, bank, types, unit: raw.unit, workType, correctionType, mapping };
  for (const name of ['reviewers', 'approvers'])
    result[name] = strings(raw[name] || []);
  if (raw.locations !== undefined) {
    result.locations = normalizeLocations(raw.locations);
    const employees = result.locations.flatMap((o) => o.employees);
    result.offices = employees.filter((p) => p.role !== 'field').map((p) => p.accountId);
    result.fieldTeam = employees.filter((p) => p.role !== 'office').map((p) => p.accountId);
  } else {
    result.offices = strings(raw.offices || []);
    result.fieldTeam = strings(raw.fieldTeam || []);
    if (raw.dispatch) result.dispatch = normalizeDispatch(raw.dispatch, result.fieldTeam);
  }
  requireThat(result.fieldTeam.length, 'Add at least one field executive.');
  return { ...result, ...guidancePageIds(raw) };
}
export function capabilities(config, id, permissions) {
  const admin = Boolean(id && permissions.admin);
  return {
    admin,
    office: admin || !!config?.offices.includes(id),
    field: !!config?.fieldTeam.includes(id),
    review: admin || !!config?.reviewers.includes(id),
    approve: admin || !!config?.approvers.includes(id),
  };
}
// Jira issue IDs give each case a stable starting place in its project's roster.
export function rosterMember(accounts, issueId) {
  return accounts[Number(BigInt(issueId) % BigInt(accounts.length))];
}
export function officeAssignee(c, config, review = false) {
  const office = config.locations?.find((item) => item.id === c.routing?.officeId);
  const desks = office?.employees.filter((p) => p.role !== 'field').map((p) => p.accountId);
  const independent = (ids) => ids.filter((id) => id !== c.fieldOwner);
  const reviewers = review ? independent(config.reviewers) : [];
  const pools = [
    ...(desks ? [reviewers.filter((id) => desks.includes(id)), independent(desks)] : []),
    reviewers,
    independent(config.offices),
  ];
  const pool = pools.find((ids) => ids.length);
  if (pool) return pool.includes(c.officeOwner) ? c.officeOwner : rosterMember(pool, c.issueId);
  return desks?.[0] || c.officeOwner || config.offices[0];
}
export function inspectionTemplate(type) {
  const land = ['Vacant land', 'Agricultural land'].includes(type);
  const fields = [
    'present',
    'actualAddress',
    'plotNo',
    'road',
    'north',
    'south',
    'east',
    'west',
    'notes',
    'documents',
    'basis',
  ];
  if (!land) fields.push('floorSchedule');
  const residential = ['Independent house', 'Apartment', 'Under construction'].includes(type);
  const photos = land
    ? ['Approach road', 'Boundary / measurement', 'Front elevation']
    : residential
      ? [...PHOTOS]
      : [
          'Front elevation',
          'Approach road',
          'Entrance',
          'Rear elevation',
          'Boundary / measurement',
        ];
  return { photos, fields, areaKind: land ? 'Plot area' : 'Built-up area' };
}
export function normalizeIntake(raw, config) {
  const intake = Object.fromEntries(Object.entries(INTAKE).map(([k]) => [k, clean(raw[k])]));
  intake.territory = territoryName(raw.territory);
  intake.postalCode = clean(raw.postalCode, 24);
  intake.coordinates = coordinates(raw.coordinates);
  for (const key of ['bank', 'applicant', 'address', 'propertyId', 'purpose'])
    required(intake[key], INTAKE[key].toLowerCase());
  requireThat(config.types.includes(intake.type), 'Select an enabled property type.');
  intake.historyKey = jiraKey(intake.historyKey);
  intake.due = date(intake.due);
  intake.received = date(intake.received);
  intake.effectiveDate = date(intake.effectiveDate);
  requireThat(
    !intake.due || !intake.received || intake.due >= intake.received,
    'Due date must follow receipt.',
  );
  return intake;
}
export function openCase(raw, config, issue, actor, time) {
  const intake = normalizeIntake(raw, config);
  requireThat(intake.historyKey !== issue.key, 'Select a different historical issue.');
  const template = inspectionTemplate(intake.type);
  return {
    issueId: issue.id,
    key: issue.key,
    projectId: issue.projectId,
    intake,
    officeOwner: config.locations ? null : actor,
    ...(config.locations && { routing: { officeId: '', officeName: '' } }),
    fieldOwner: null,
    status: STAGES[0],
    phase: '',
    brief: {
      ...template,
      caseDocument: caseDocumentPlan(intake),
      propertyType: intake.type,
      unit: config.unit,
      sopPage: config.sopPage,
      bankPage: intake.bank.toLowerCase() === config.bank.toLowerCase() ? config.bankPage : '',
      historyKey: intake.historyKey,
    },
    declines: 0,
    appointment: '',
    escalated: false,
    form: { unit: config.unit },
    evidence: [],
    submissions: [],
    checks: null,
    decisions: {},
    corrections: [],
    accepted: 0,
    reports: [],
    approval: null,
    delivery: null,
    audit: [{ actor, time, event: 'Valuation request opened' }],
  };
}
