import { clean, requireThat } from './model.js';

// Column keys are also the portable case-document fields used by the valuation working.
export const handoffTables = {
  sources: {
    title: 'Evidence register',
    row: 'source',
    columns: {
      id: 'Source ID',
      title: 'File or document title',
      kind: 'Source kind',
      issuer: 'Issuer or observer',
      date: 'Source date',
      locator: 'Page, section or exhibit locator',
      availability: 'Evidence available',
      component: 'Parcel, unit or component',
      attachmentId: 'Jira attachment',
    },
  },
  boundaries: {
    title: 'Directional boundary comparison',
    row: 'boundary',
    columns: {
      direction: 'Direction',
      deed: 'Deed boundary and dimension',
      plan: 'Plan boundary and dimension',
      observed: 'Observed boundary and dimension',
      unit: 'Dimension unit',
      source: 'Source ID',
      difference: 'Difference or limitation',
    },
  },
  components: {
    title: 'Component measurements',
    row: 'component',
    columns: {
      component: 'Component, floor or unit',
      use: 'Use',
      basis: 'Area basis',
      documented: 'Document area',
      sanctioned: 'Sanctioned area',
      measured: 'Measured area',
      unit: 'Area unit',
      source: 'Source ID',
      limitation: 'Method or limitation',
    },
  },
  observations: {
    title: 'Requester-specific observations',
    row: 'observation',
    columns: {
      item: 'Requested item',
      documented: 'As instructed or documented',
      observed: 'Observed at the visit',
      source: 'Source ID',
      gap: 'Missing evidence or limitation',
    },
  },
  market: {
    title: 'Market and cost evidence',
    row: 'market observation',
    columns: {
      kind: 'Evidence type',
      component: 'Parcel, unit or component',
      description: 'Comparable, reference or enquiry',
      date: 'Evidence date',
      rate: 'Reported rate',
      currency: 'Currency',
      unit: 'Rate per area unit',
      areaBasis: 'Area basis',
      source: 'Source ID',
    },
  },
  gaps: {
    title: 'Office handoff',
    row: 'handoff item',
    columns: {
      item: 'Outstanding item',
      impact: 'Effect on the report',
      neededFrom: 'Evidence or person needed',
    },
  },
};
export const handoffOptions = {
  'sources.kind': [
    'instruction',
    'deed',
    'plan',
    'inspection',
    'sale-comparable',
    'broker-quote',
    'guideline',
    'construction-cost',
    'policy',
    'other',
  ],
  'sources.availability': ['original', 'copy', 'transcription', 'referenced-only'],
  'boundaries.direction': ['North', 'South', 'East', 'West'],
  'market.kind': ['comparable', 'guideline', 'construction-cost', 'broker'],
};

export function caseFieldPrompts(c) {
  const fields = new Map();
  for (const f of [...(c.caseFormat?.fields || []), ...(c.casePreparation?.questions || [])])
    if (f?.key && f?.label && !fields.has(f.key)) fields.set(f.key, f);
  return [...fields.values()];
}

export function formatAnswer(packet, key) {
  const values = packet?.formatAnswers;
  return values && Object.hasOwn(values, key) && typeof values[key] === 'string'
    ? values[key].trim()
    : '';
}

// Digest a deterministic field order, even when storage returns JSON object keys in another order.
export function handoffValues(handoff = {}) {
  const tables = Object.entries(handoffTables).map(([key, { columns }]) =>
    (handoff[key] || [])
      .map((row) => Object.keys(columns).map((col) => String(row[col] ?? '').trim()))
      .filter((row) => row.some(Boolean)),
  );
  const answers = Object.entries(handoff.formatAnswers || {})
    .map(([k, v]) => [k, String(v ?? '').trim()])
    .filter(([, v]) => v)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return [...tables, answers];
}

export function normalizeHandoff(raw, caseRecord, attachments) {
  requireThat(
    raw && typeof raw === 'object' && !Array.isArray(raw),
    'Enter a valid field handoff.',
  );
  const data = {};
  for (const [group, { columns }] of Object.entries(handoffTables)) {
    const rows = raw[group] ?? [];
    requireThat(
      Array.isArray(rows) && rows.length <= 80,
      'Use up to 80 rows in each field schedule.',
    );
    data[group] = rows
      .map((row) => {
        requireThat(
          row && typeof row === 'object' && !Array.isArray(row),
          'Enter a valid schedule row.',
        );
        const output = {};
        for (const key of Object.keys(columns)) {
          const value = clean(row[key], 1400),
            options = handoffOptions[group + '.' + key];
          requireThat(
            !value || !options || options.includes(value),
            'Choose a valid ' + columns[key] + '.',
          );
          if (value) output[key] = value;
        }
        if (group === 'sources' && output.attachmentId)
          requireThat(
            attachments.some((a) => a.id === output.attachmentId),
            'Choose a Jira attachment on this case.',
          );
        return output;
      })
      .filter((row) => Object.keys(row).length);
  }
  const values = raw.formatAnswers ?? {};
  requireThat(
    values && typeof values === 'object' && !Array.isArray(values),
    'Enter the case-format answers.',
  );
  data.formatAnswers = Object.fromEntries(
    caseFieldPrompts(caseRecord)
      .filter((f) => Object.hasOwn(values, f.key))
      .map((f) => [f.key, clean(values[f.key], 2400)])
      .filter(([, v]) => v),
  );
  return data;
}

export function handoffIssues(c, form) {
  const packet = form.handoff || {},
    issues = [];
  for (const f of caseFieldPrompts(c))
    if (f.required && !formatAnswer(packet, f.key)) issues.push('Complete ' + f.label + '.');
  const ids = new Set();
  for (const source of packet.sources || []) {
    if (!source.id || !source.title || !source.availability || !source.locator)
      issues.push('Give each evidence source an ID, title, availability and locator.');
    if (source.id && ids.has(source.id))
      issues.push('Use a unique evidence ID for ' + source.id + '.');
    if (/^(?:Attachment|Jira|Inspection)\//i.test(source.id || ''))
      issues.push(
        'Choose another source ID. Attachment/, Jira/ and Inspection/ are reserved for automatic references.',
      );
    ids.add(source.id);
  }
  for (const [key, { row: label }] of Object.entries(handoffTables)) {
    for (const row of packet[key] || []) {
      if (key === 'gaps' && (!row.item || !row.impact || !row.neededFrom))
        issues.push('Identify the outstanding item, its effect and the evidence or person needed.');
      if (
        key === 'market' &&
        (!row.kind ||
          !row.component ||
          !row.date ||
          !row.unit ||
          !row.currency ||
          !row.areaBasis ||
          !row.source ||
          !row.description ||
          !decimal(row.rate))
      )
        issues.push(
          'Record the reported rate with its type, component, description, date, currency, area unit, basis and source ID.',
        );
      if (key === 'observations' && (!row.item || !(row.observed || row.documented || row.gap)))
        issues.push('Identify each requested item and its observation or evidence gap.');
      if (key === 'boundaries' && (!row.direction || !(row.deed || row.plan || row.observed)))
        issues.push(
          'Record the direction and a boundary description for each boundary comparison.',
        );
      if (
        key === 'components' &&
        (!row.component ||
          !row.unit ||
          ![row.documented, row.sanctioned, row.measured].some(Boolean))
      )
        issues.push('Identify the component and record at least one area and its original unit.');
      if (
        key === 'components' &&
        [row.documented, row.sanctioned, row.measured].some(
          (v) => v && (!decimal(v) || Number(v) <= 0),
        )
      )
        issues.push('Use a positive decimal for each supplied component area.');
      if (
        row.date &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
          Number.isNaN(Date.parse(row.date)) ||
          new Date(row.date).toISOString().slice(0, 10) !== row.date)
      )
        issues.push('Enter a valid date for each dated ' + label + '.');
      if (row.source && !ids.has(row.source))
        issues.push('Link the ' + label + ' to an existing evidence ID: ' + row.source + '.');
      if (!row.source && (row.documented || row.sanctioned || row.deed || row.plan))
        issues.push('Identify the evidence source for the documented ' + label + '.');
    }
  }
  return [...new Set(issues)];
}
function decimal(value) {
  return /^\d+(\.\d+)?$/.test(value || '') && Number.isFinite(Number(value));
}
