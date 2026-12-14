import Decimal from 'decimal.js';
import { familyProblem, planWorkingRecord, qualified, reportFields, validDate } from './plan.js';

// Match the arithmetic precision of the valuation skill's Decimal working record.
const Amount = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });
const squareMetres = { 'sq.m': '1', 'sq.ft': '0.09290304', 'sq.yd': '0.83612736' };
const roundingModes = {
  half_up: Amount.ROUND_HALF_UP,
  half_even: Amount.ROUND_HALF_EVEN,
  down: Amount.ROUND_DOWN,
};
const valueBases = {
  agreement_value: 'agreement',
  market: 'market_current',
  as_is: 'market_current',
  completed: 'market_completed',
  land_value: 'market_component',
  net_construction: 'market_current',
  construction: 'market_completed',
  government: 'guideline',
  replacement: 'replacement',
  insurance: 'insurance',
  realizable: 'realizable',
  forced: 'forced',
  distress: 'distress',
  proposed: 'proposed',
};
const monetary = new Set([...Object.keys(valueBases), 'depreciation']);
const directRoles = {
  agreement_value: ['agreement'],
  government: ['guideline', 'working'],
  construction: ['cost', 'working'],
  replacement: ['cost', 'working'],
  insurance: ['working'],
  depreciation: ['working'],
  realizable: ['working'],
  distress: ['working'],
  forced: ['working'],
  proposed: ['working', 'instruction'],
};
const states = {
  pending: 'Pending',
  conflict: 'Conflicting evidence',
  not_applicable: 'Not applicable',
  provisional: 'Provisional',
};
const unique = (values) => [...new Set(values)];
const moneyUnit = (unit) => /^[A-Z]{3}$/.test(unit);
const areaUnit = (unit) => Object.hasOwn(squareMetres, unit);
const definedText = (value) => typeof value === 'string' && value.trim().length > 0;
function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function decision(state, reason, sources = []) {
  return { state, reason, sources };
}
function supported(value, sources, attrs = {}) {
  return { state: 'supported', value, sources, ...attrs };
}
function numberText(value) {
  const [integer, fraction] = value.toFixed().split('.');
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '');
}
function display(r) {
  if (r.value == null) return (states[r.state] || r.state) + ' — ' + r.reason;
  if (Amount.isDecimal(r.value)) return numberText(r.value) + (r.unit ? ' ' + r.unit : '');
  return r.value;
}
function unitName(input) {
  const parts = String(input || '').split('/');
  const last = parts.length - 1,
    name = parts[last].trim();
  const canonical = {
    sqft: 'sq.ft',
    sqyd: 'sq.yd',
    sqm: 'sq.m',
    ft2: 'sq.ft',
    yd2: 'sq.yd',
    m2: 'sq.m',
  };
  parts[last] = canonical[name.toLowerCase().replace(/[.\s]/g, '').replace('²', '2')] || name;
  return parts.join('/');
}
function currencyWords(amount) {
  requireValue(
    !amount.isNegative() && amount.decimalPlaces() <= 2 && amount.lt('1e15'),
    'INR words require a nonnegative rupee and paise amount below 10^15',
  );
  const ones =
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
      ' ',
    );
  const tens = [
    '',
    '',
    'twenty',
    'thirty',
    'forty',
    'fifty',
    'sixty',
    'seventy',
    'eighty',
    'ninety',
  ];
  function spell(number) {
    for (const [scale, word] of [
      [10000000, 'crore'],
      [100000, 'lakh'],
      [1000, 'thousand'],
      [100, 'hundred'],
    ]) {
      if (number >= scale)
        return (
          spell(Math.floor(number / scale)) +
          ' ' +
          word +
          (number % scale ? ' ' + spell(number % scale) : '')
        );
    }
    return number < 20
      ? ones[number]
      : tens[Math.floor(number / 10)] + (number % 10 ? ' ' + ones[number % 10] : '');
  }
  const rupees = amount.floor().toNumber(),
    paise = amount.minus(rupees).times(100).toNumber();
  const words =
    spell(rupees) +
    (rupees === 1 ? ' rupee' : ' rupees') +
    (paise ? ' and ' + spell(paise) + (paise === 1 ? ' paisa' : ' paise') : '') +
    ' only';
  return words[0].toUpperCase() + words.slice(1);
}

class Working {
  constructor(record, holds) {
    this.record = record;
    this.facts = { ...record.fields };
    const c = record.case;
    if (c.source && record.evidence?.[c.source]) {
      const cover = {
        request: c.reference,
        purpose: c.purpose,
        asset: c.property_type,
        branch: [c.requester, c.branch, c.program].filter(Boolean).join(', '),
        dates: ['inspection_date', 'effective_date', 'report_date']
          .filter((k) => c[k])
          .map((k) => k.replaceAll('_', ' ') + ' ' + c[k])
          .join(', '),
      };
      for (const [key, text] of Object.entries(cover))
        if (text && !Object.hasOwn(this.facts, key))
          this.facts[key] = { text, sources: [c.source] };
    }
    if (!this.facts.exhibits && record.attachments?.length)
      this.facts.exhibits = {
        rows: record.attachments.map((file, i) => ({
          cells: [String(i + 1), file.caption || '', file.file || ''],
          sources: file.source ? [file.source] : [],
        })),
      };
    this.holds = new Map();
    for (const hold of holds) {
      requireValue(
        definedText(hold.reason) && Array.isArray(hold.fields) && hold.fields.length,
        'Each valuation hold needs field IDs and a reason.',
      );
      const affected = hold.fields.includes('*values')
        ? [...hold.fields, ...monetary]
        : hold.fields;
      for (const key of affected)
        this.holds.set(key, [...(this.holds.get(key) || []), hold.reason]);
    }
    this.cache = new Map();
    this.visiting = new Set();
  }
  refs(item, required = true) {
    const refs = item.sources ?? [];
    requireValue(
      Array.isArray(refs) &&
        refs.every(
          (id) =>
            typeof id === 'string' &&
            Object.hasOwn(this.record.evidence || {}, id) &&
            definedText(this.record.evidence[id]),
        ),
      'Supply valid evidence IDs with a file or locator.',
    );
    requireValue(!required || refs.length, 'Evidence or policy location is missing');
    return unique(refs);
  }
  get(key) {
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.visiting.has(key)) return decision('pending', 'Circular calculation involving ' + key);
    this.visiting.add(key);
    let result;
    try {
      result = this.resolve(key);
    } catch (error) {
      result = decision('pending', error.message);
    } finally {
      this.visiting.delete(key);
    }
    this.cache.set(key, result);
    return result;
  }
  valueBasis(key) {
    const explicit = this.facts[key]?.valuation_basis;
    const defined = valueBases[key];
    requireValue(
      !defined || !explicit || defined === explicit,
      'Valuation basis conflicts with the definition of ' + key,
    );
    return defined || explicit || '';
  }
  resolve(key) {
    const item = Object.hasOwn(this.facts, key) ? this.facts[key] : undefined;
    if (key === 'certification')
      return decision('pending', 'Reserved for the authorized valuer after review');
    if (this.holds.has(key)) return decision('pending', this.holds.get(key).join(' / '));
    if (['market_words', 'realizable_words', 'forced_words'].includes(key)) {
      const name = key.slice(0, -6),
        base = this.get(name);
      if (base.state !== 'supported' || base.unit !== 'INR' || !Amount.isDecimal(base.value))
        return decision('pending', 'A supported INR figure is needed for the words line');
      const words = currencyWords(base.value);
      if (
        item &&
        String(item.text || '')
          .trim()
          .toLowerCase() !== words.toLowerCase()
      )
        return decision(
          'conflict',
          'Supplied words disagree with the supported figure. Computed words: ' + words,
          base.sources,
        );
      return supported(words, base.sources, { calculation: 'Indian currency words from ' + name });
    }
    if (!item) return decision('pending', 'Missing from the supplied working record');
    const state = item.state || 'supported';
    requireValue(state === 'supported' || Object.hasOwn(states, state), 'Unknown field status');
    const refs = this.refs(item, state === 'supported' && !Object.hasOwn(item, 'rows'));
    if (state !== 'supported') {
      requireValue(definedText(item.reason), 'State the reason and affected input');
      return decision(state, item.reason, refs);
    }
    requireValue(
      ['text', 'number', 'rows', 'calc'].filter((type) => Object.hasOwn(item, type)).length === 1,
      'Supply exactly one of text, number, rows or calc',
    );
    requireValue(
      !reportFields[key]?.columns || Array.isArray(item.rows),
      'The form requires an evidence table with its declared columns',
    );
    requireValue(
      !monetary.has(key) || item.calc || item.number != null,
      'A value conclusion needs a numeric currency amount or supported calculation',
    );
    if (item.calc) {
      const result = this.calculate(key, item.calc, refs);
      if (result.state === 'supported' && monetary.has(key))
        requireValue(
          moneyUnit(result.unit) && result.value.gte(0),
          'A value conclusion needs a nonnegative currency amount',
        );
      return result;
    }
    if (Array.isArray(item.rows)) return this.table(key, item, refs);
    if (item.number != null) {
      // Decimal accepts hexadecimal strings. The skill's financial input is a base-ten decimal.
      requireValue(
        /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(String(item.number)),
        'Invalid decimal amount',
      );
      const value = new Amount(item.number);
      requireValue(
        value.isFinite() && Math.abs(value.e) <= 100,
        'Expected a finite decimal of practical size',
      );
      const unit = unitName(item.unit),
        basis = String(item.basis || '')
          .trim()
          .toLowerCase();
      requireValue(unit, 'Numeric input is missing its unit or currency');
      requireValue(
        !(areaUnit(unit) || unit.includes('/')) || value.gte(0),
        'Area and rate must be nonnegative',
      );
      if (monetary.has(key)) {
        requireValue(
          moneyUnit(unit) && value.gte(0),
          'A value conclusion needs a nonnegative currency amount',
        );
        const scoped = refs.filter((id) =>
          this.record.evidence_details?.[id]?.outputs?.includes(key),
        );
        requireValue(
          definedText(item.adoption) &&
            qualified(this.record, scoped, directRoles[key] || ['market', 'working']),
          'Cite a dated, reconciled schedule for a directly adopted value',
        );
      }
      if (unit.includes('/'))
        requireValue(
          qualified(this.record, refs, ['market', 'cost', 'guideline', 'working']),
          'Adopted rate needs dated, applicable market, cost, guideline or verified working evidence',
        );
      return supported(value, refs, { unit, basis });
    }
    requireValue(definedText(item.text), 'Text field is empty');
    return supported(item.text, refs);
  }
  table(key, item, refs) {
    const columns = reportFields[key]?.columns;
    requireValue(columns && item.rows.length, 'Supply evidence rows for the declared table');
    const collected = [...refs],
      issues = [],
      rowSources = [];
    const rows = item.rows.map((row, i) => {
      requireValue(
        Array.isArray(row.cells) && row.cells.length === columns.length,
        'Row ' + (i + 1) + ' needs ' + columns.length + ' cells',
      );
      const list = [...refs, ...this.refs(row, !refs.length)];
      const cells = row.cells.map((cell, j) => {
        if (typeof cell?.ref === 'string') {
          const part = this.get(cell.ref);
          list.push(...part.sources);
          if (!['supported', 'not_applicable'].includes(part.state))
            issues.push('row ' + (i + 1) + ', ' + cell.ref);
          return String(display(part));
        }
        if (definedText(cell)) return cell;
        issues.push('row ' + (i + 1) + ', column ' + (j + 1));
        return 'Pending';
      });
      collected.push(...list);
      rowSources.push(unique(list));
      return cells;
    });
    return {
      state: issues.length ? 'provisional' : 'supported',
      value: rows,
      sources: unique(collected),
      reason: issues.join(', '),
      rowSources,
    };
  }
  calculate(key, calc, refs) {
    const { args, op } = calc;
    requireValue(
      Array.isArray(args) && args.length && args.every(definedText),
      'Supply calculation input field IDs',
    );
    requireValue(new Set(args).size === args.length, 'Duplicate input in a calculation');
    const parts = args.map((name) => this.get(name)),
      sources = unique([...refs, ...parts.flatMap((p) => p.sources)]);
    const blocked = args.filter((_, i) => parts[i].state !== 'supported');
    if (blocked.length)
      return decision(
        'pending',
        'Depends on ' +
          blocked.map((k) => k + ' (' + (this.get(k).reason || this.get(k).state) + ')').join(', '),
        sources,
      );
    requireValue(
      parts.every((p) => Amount.isDecimal(p.value)),
      'Calculations require numeric inputs',
    );
    requireValue(
      !['area_rate', 'percent', 'subtract'].includes(op) || parts.length === 2,
      op + ' requires two inputs',
    );
    const [a, b] = parts;
    let unit = a.unit,
      basis = a.basis,
      value;
    let calculation = op + '(' + args.map((k, i) => k + '=' + display(parts[i])).join(', ') + ')';
    if (op === 'area_rate') {
      const [currency, denominator, ...rest] = b.unit.split('/');
      requireValue(
        areaUnit(a.unit) && areaUnit(denominator) && moneyUnit(currency) && !rest.length,
        'Area and a currency-per-area rate are required',
      );
      requireValue(a.basis && a.basis === b.basis, 'Area and rate bases differ or are missing');
      requireValue(a.value.gte(0) && b.value.gte(0), 'Area and rate must be nonnegative');
      const valuation = this.valueBasis(key);
      if (valuation) {
        const roles =
          valuation === 'guideline'
            ? ['guideline', 'working']
            : ['construction', 'replacement', 'insurance'].includes(key) ||
                valuation === 'replacement'
              ? ['cost', 'working']
              : ['market', 'working'];
        requireValue(
          qualified(this.record, b.sources, roles),
          'Rate evidence belongs to a different valuation schedule or date',
        );
      }
      const converted = a.value.times(squareMetres[a.unit]).div(squareMetres[denominator]);
      value = converted.times(b.value);
      unit = currency;
      calculation +=
        ', ' + a.basis + ' area ' + numberText(converted) + ' ' + denominator + ' × ' + display(b);
    } else if (op === 'percent') {
      requireValue(
        b.unit === '%' && b.value.gte(0) && b.value.lte(100),
        'Percentage must be from 0 to 100',
      );
      requireValue(
        this.facts[args[1]].applies_to?.some((p) => p.output === key && p.base === args[0]),
        'Percentage evidence does not name this output and input base',
      );
      const roles = ['realizable', 'distress', 'forced', 'insurance'].includes(key)
        ? ['instruction', 'working']
        : ['inspection', 'cost', 'instruction', 'working'];
      requireValue(
        qualified(this.record, b.sources, roles),
        'Document the applicable percentage authority and date for this output',
      );
      value = a.value.times(b.value).div(100);
    } else if (op === 'sum' || op === 'subtract') {
      requireValue(
        parts.every((p) => p.unit === unit),
        'Inputs must have the same unit or currency',
      );
      if (areaUnit(unit) || unit.includes('/'))
        requireValue(
          basis && parts.every((p) => p.basis === basis),
          'Quantities use different or unspecified area bases',
        );
      if (moneyUnit(unit)) {
        const bases = args.map((k) => this.valueBasis(k)),
          target = this.valueBasis(key);
        requireValue(
          target && bases.every(Boolean),
          'Identify the valuation_basis of each monetary subtotal and its total',
        );
        const distinct = new Set(bases.filter((x) => x !== 'market_component'));
        requireValue(
          distinct.size <= 1 &&
            (!distinct.size || distinct.has(target)) &&
            (!bases.includes('market_component') ||
              ['market_component', 'market_current', 'market_completed'].includes(target)),
          'Monetary schedules have incompatible valuation bases',
        );
        basis = target;
      }
      if (op === 'sum') {
        const counted = new Set();
        for (const arg of args) {
          const components = this.components(arg);
          requireValue(
            !components.some((id) => counted.has(id)),
            'Overlapping parcel, floor or component in the total',
          );
          for (const id of components) counted.add(id);
        }
        value = parts.reduce((v, p) => v.plus(p.value), new Amount(0));
      } else value = a.value.minus(b.value);
    } else throw new Error('Unsupported calculation ' + op);
    if (calc.places != null || calc.rounding != null) {
      requireValue(
        Number.isInteger(calc.places) &&
          calc.places >= -6 &&
          calc.places <= 8 &&
          Object.hasOwn(roundingModes, calc.rounding),
        'Supply rounding mode and decimal places together',
      );
      const source = calc.rounding_source;
      requireValue(
        refs.includes(source) &&
          qualified(this.record, [source], ['instruction', 'working']) &&
          this.record.evidence_details[source].rounding?.some(
            (rule) =>
              rule.output === key && rule.mode === calc.rounding && rule.places === calc.places,
          ),
        'Rounding needs a dated instruction naming this output, mode and decimal places',
      );
      const quantum = new Amount(10).pow(-calc.places);
      value = value.div(quantum).toDecimalPlaces(0, roundingModes[calc.rounding]).times(quantum);
      calculation += ', ' + calc.rounding + ' to ' + calc.places + ' decimal places';
    }
    return supported(value, sources, { unit, basis, calculation });
  }
  components(key) {
    const item = this.facts[key],
      { args = [], op } = item.calc || {};
    const result = ['field:' + key];
    if (item.component) result.push('component:' + item.component);
    if (op === 'sum') for (const arg of args) result.push(...this.components(arg));
    else if (['subtract', 'percent'].includes(op)) result.push(...this.components(args[0]));
    else if (op === 'area_rate') {
      result.push('area and rate:' + JSON.stringify(args));
      result.push(
        'source area and rate:' +
          JSON.stringify(
            args.map((arg) => {
              const r = this.get(arg);
              return [r.value.toFixed(), r.unit, r.basis, [...r.sources].sort()];
            }),
          ),
      );
    } else if (item.number != null) {
      const r = this.get(key);
      result.push(
        'source amount:' + JSON.stringify([r.value.toFixed(), r.unit, [...r.sources].sort()]),
      );
    }
    return result;
  }
}

function reported(key, r) {
  const row = { key, state: r.state, sources: r.sources };
  if (Array.isArray(r.value))
    Object.assign(row, {
      columns: reportFields[key]?.columns,
      rows: r.value,
      rowSources: r.rowSources,
    });
  else row.text = display(r);
  if (r.reason) row.reason = r.reason;
  if (r.calculation) row.calculation = r.calculation;
  if (Amount.isDecimal(r.value))
    Object.assign(row, { number: r.value.toFixed(), unit: r.unit, basis: r.basis });
  return row;
}
export function evaluateWorkingRecord(record) {
  const plan = planWorkingRecord(record),
    holds = [...(record.holds || [])];
  const holdValues = (reason) => holds.push({ fields: ['*values'], reason });
  const family = familyProblem(record);
  if (family) holdValues(family);
  if (!validDate(record.case.effective_date))
    holdValues('Supply the effective valuation date and match the adopted evidence to that date.');
  const defined = record.fields || {};
  if (
    !['identity', 'identification'].some((k) => {
      const f = defined[k];
      return (
        (!f?.state || f.state === 'supported') &&
        definedText(f?.text) &&
        f.sources?.length &&
        f.sources.every((s) => definedText(record.evidence?.[s]))
      );
    })
  )
    holdValues('Confirm the inspected asset against the documents with a cited identity finding.');
  for (const key of ['identity', 'identification', 'address_doc', 'address_site', 'asset']) {
    const f = defined[key];
    if (
      f?.state === 'conflict' ||
      (['identity', 'identification', 'asset'].includes(key) && f?.state && f.state !== 'supported')
    )
      holdValues(
        'Resolve the asset identity in ' +
          key +
          ' before adopting conclusions. ' +
          (f.reason || ''),
      );
  }
  const engine = new Working(record, holds);
  const reviewQuestions = holds.map((h) => h.reason);
  if (!record.case.branch)
    reviewQuestions.push('Confirm the assignment branch and form applicability.');
  if (plan.form === 'working-record') reviewQuestions.push(...plan.notes);
  const sections = plan.sections.map((section) => ({
    heading: section.heading,
    status: section.status,
    items: section.fields.map((slot) => {
      const r = engine.get(slot.key);
      if (slot.minimumRows && (!Array.isArray(r.value) || r.value.length < slot.minimumRows))
        reviewQuestions.push(
          slot.label + ' requires ' + slot.minimumRows + ' entries in the observed form.',
        );
      if (!['supported', 'not_applicable'].includes(r.state))
        reviewQuestions.push(slot.label + ' — ' + r.reason);
      return { ...slot, ...reported(slot.key, r) };
    }),
  }));
  const working = Object.keys(engine.facts)
    .filter((k) => k !== 'certification')
    .sort()
    .map((k) => reported(k, engine.get(k)));
  return {
    plan,
    case: record.case,
    sections,
    working,
    evidence: record.evidence || {},
    holds,
    reviewQuestions: unique([...reviewQuestions, ...(record.review_questions || [])]),
  };
}
