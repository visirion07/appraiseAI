import { createHash } from 'node:crypto';
import { requireThat } from './model.js';

const digest = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const numeric = (id) => typeof id === 'string' && /^\d+$/.test(id);
const validOwner = (owner) => /^(?:issue:\d+|appraise-mail-[a-f0-9]{64})$/.test(owner);
const ownerKey = (project, owner) => 'request-owner:' + project + ':' + owner;
const coverageError = 'The duplicate check is incomplete. Retry before creating this valuation.';
const weakReason =
  'Confirm a requester reference or the applicant, property, purpose and engagement date or program before automatic enrollment.';
const participants = ['applicant', 'propertyId', 'address'];
const core = [...participants, 'purpose'];
const fields = ['bank', 'reference', ...core, 'effectiveDate', 'received', 'program'];
const pagesPerPass = 8;
export const casePageSize = 10;

// Only case heads contain an enrollment. Draft callbacks share the same prefix.
// Use the returned last key as a durable bookmark, even when a page is all callbacks.
export function caseIntakePage(projectId, after, items, hasMore) {
  const prefix = 'case:' + projectId + ':';
  requireThat(numeric(projectId) && Array.isArray(items), coverageError);
  const rows = [];
  let last = after || '';
  for (const { key, value } of items) {
    requireThat(typeof key === 'string' && key.startsWith(prefix) && key > last, coverageError);
    last = key;
    const issueId = key.slice(prefix.length);
    if (issueId.includes(':')) continue;
    const data = value?.data;
    requireThat(
      numeric(issueId) &&
        data?.intake &&
        typeof data.intake === 'object' &&
        !Array.isArray(data.intake) &&
        (data.intake.bank || data.intake.propertyId || data.intake.address) &&
        (!data.projectId || data.projectId === projectId) &&
        (!data.issueId || String(data.issueId) === issueId) &&
        typeof data.key === 'string' &&
        data.key,
      coverageError,
    );
    rows.push({ issueId, issueKey: data.key, intake: data.intake });
  }
  requireThat(!hasMore || (items.length > 0 && last !== after), coverageError);
  return { rows, after: hasMore ? last : '' };
}

function normal(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value)
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/[\u2010-\u2014]/g, '-')
    .replace(/\s*([-/#])\s*/g, '$1')
    .replace(/\s+/g, ' ');
  return /^(?:n\/?a|none|unknown|not (?:available|applicable|provided|known)|tbd|[-?.]+)$/.test(
    text,
  )
    ? ''
    : text;
}
function validDay(value) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return '';
  const d = new Date(value + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : '';
}
function fingerprint(intake) {
  const result = {};
  for (const key of fields) {
    let value = normal(intake?.[key]);
    if (key === 'effectiveDate' || key === 'received') value = validDay(value);
    if (value) result[key] = digest(key, value);
  }
  return result;
}
function anchors(projectId, id) {
  if (!id.bank) return [];
  const groups = [];
  if (id.reference) groups.push(['reference', id.reference]);
  if (id.propertyId) groups.push(['property', id.propertyId]);
  if (id.applicant && id.address) groups.push(['applicant-address', id.applicant, id.address]);
  return groups.map((group) => 'request-index:' + projectId + ':' + digest(id.bank, ...group));
}
function strength(id) {
  return Boolean(
    id.bank &&
    (id.reference || (core.every((k) => id[k]) && (id.effectiveDate || id.received || id.program))),
  );
}
function compare(a, b) {
  const equal = (k) => a[k] && a[k] === b[k];
  const conflicts = (k) => a[k] && b[k] && a[k] !== b[k];
  if (!equal('bank')) return '';
  if (equal('reference'))
    return [...core, 'effectiveDate', 'program'].some(conflicts) ? 'review' : 'duplicate';
  if (conflicts('reference') || conflicts('effectiveDate') || conflicts('program')) return '';
  if (core.some(conflicts)) return '';
  if (participants.filter(equal).length < 2) return equal('propertyId') ? 'review' : '';
  // A common loan product can span years. Without a shared date, the office
  // distinguishes a follow-up from a genuine repeat for the same program.
  if (
    core.every(equal) &&
    (equal('effectiveDate') ||
      (equal('program') && equal('received') && !a.effectiveDate && !b.effectiveDate))
  )
    return 'duplicate';
  return 'review';
}
function addCandidate(matches, state, candidate) {
  if (!state) return;
  const key = candidate.issueId ? 'issue:' + candidate.issueId : candidate.owner;
  const existing = matches.find((m) => m.key === key);
  if (existing) {
    if (state === 'review') existing.state = state;
  } else if (matches.length < 2) {
    matches.push({
      key,
      state,
      issueId: candidate.issueId || '',
      issueKey: candidate.issueKey || '',
    });
  }
}
function outcome(matches) {
  if (!matches.length) return null;
  if (matches.length > 1 || matches[0].state === 'review')
    return {
      state: 'review',
      reason:
        'An earlier request may match. An officer must compare the engagement details before creating a valuation.',
    };
  const { issueId, issueKey } = matches[0];
  if (!issueId)
    return {
      state: 'pending',
      reason:
        'Another intake is processing the same engagement. Retry after Jira confirms its ticket.',
    };
  return {
    state: 'duplicate',
    issueId,
    issueKey,
    reason: 'The engagement matches an existing valuation request.',
  };
}
async function active(check) {
  if (check && !(await check()))
    throw Object.assign(Error('Mailbox connection or routing changed.'), { inactive: true });
}
function validate(projectId, owner, issueId, issueKey) {
  requireThat(
    numeric(projectId) && typeof owner === 'string' && validOwner(owner),
    'Invalid valuation request identity.',
  );
  if (issueId || issueKey) {
    requireThat(
      numeric(issueId) && /^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey),
      'Invalid valuation work item.',
    );
    if (owner.startsWith('issue:'))
      requireThat(owner === 'issue:' + issueId, 'Invalid valuation request owner.');
  }
}

export function makeRequestIdentity(store) {
  async function history(projectId, owner, id, issueId, check) {
    const key = 'request-scan:' + projectId + ':' + digest(owner, id, issueId);
    const checkpoint = await store.read(key);
    let after = checkpoint?.data.after || '';
    let revision = checkpoint?.revision || 0;
    const deadline = Date.now() + 6000;
    const matches = checkpoint?.data.matches || [];
    for (let page = 0; page < pagesPerPass; page++) {
      await active(check);
      const next = await store.caseIntakes(projectId, after);
      requireThat(
        Array.isArray(next?.rows) &&
          typeof next.after === 'string' &&
          (!next.after || (next.after.startsWith('case:' + projectId + ':') && next.after > after)),
        coverageError,
      );
      for (const row of next.rows) {
        requireThat(numeric(row.issueId) && row.intake && row.issueKey, coverageError);
        if (row.issueId !== issueId)
          addCandidate(matches, compare(id, fingerprint(row.intake)), row);
      }
      after = next.after;
      if (!after) {
        if (revision && (checkpoint?.data.after || page > 0))
          await store.write(key, revision, { after: '', matches: [] });
        return { matches };
      }
      // Persist each scanned page: a throttled read or a 25-second resolver
      // timeout must not force the next invocation to reread earlier pages.
      await active(check);
      await store.write(key, revision, { after, matches });
      revision++;
      if (Date.now() >= deadline) break;
    }
    return {
      pending: {
        state: 'pending',
        reason: 'Checking the remaining earlier valuations in this project. Retry to continue.',
      },
    };
  }

  async function gate(
    mode,
    {
      projectId,
      owner,
      intake,
      issueId = '',
      issueKey = '',
      isActive,
      data,
      reservation,
      automatic,
      receiptGuard,
      rosterRevision,
    },
  ) {
    validate(projectId, owner, issueId, issueKey);
    if (receiptGuard) {
      requireThat(
        (mode === 'enroll' || mode === 'release') &&
          owner.startsWith('appraise-mail-') &&
          receiptGuard.key ===
            'mail-receipt:' + projectId + ':' + owner.slice('appraise-mail-'.length) &&
          Number.isSafeInteger(receiptGuard.expected) &&
          receiptGuard.expected >= (mode === 'release' ? 0 : 1),
        'Invalid mail enrollment receipt.',
      );
    }
    if (mode === 'bind' || mode === 'enroll')
      requireThat(issueId && issueKey, 'A confirmed Jira issue is required.');
    if (mode === 'enroll')
      requireThat(
        data?.projectId === projectId && data.issueId === issueId && data.key === issueKey,
        'Invalid valuation case registration.',
      );
    const identity = fingerprint(intake),
      key = ownerKey(projectId, owner);
    let historical = [];
    if (mode === 'screen' || mode === 'enroll') {
      const prior = await store.read(key);
      const historyResult = await history(
        projectId,
        owner,
        identity,
        issueId || prior?.data.issueId || '',
        isActive,
      );
      if (historyResult.pending) return historyResult.pending;
      historical = historyResult.matches;
    }
    for (let tries = 0; tries < 5; tries++) {
      await active(isActive);
      const own = await store.read(key);
      if (
        mode === 'release' &&
        (!own || own.data.issueId || own.data.released || own.revision !== reservation)
      )
        return false;
      if (mode === 'release' && receiptGuard) {
        const receipt = await store.read(receiptGuard.key);
        if (
          (receipt?.revision || 0) !== receiptGuard.expected ||
          receipt?.data.issueId ||
          receipt?.data.createAttempt
        )
          return false;
      }
      if (own?.data.issueId && issueId && own.data.issueId !== issueId)
        throw Error('The request identity is already bound to a different Jira work item.');
      const current = own?.data;
      const sameIdentity = current && fields.every((k) => identity[k] === current.identity[k]);
      if (mode === 'screen' && current && !current.released && !current.issueId && !sameIdentity)
        return {
          state: 'review',
          reason:
            'The identifying details changed after this email reserved an engagement. Confirm its original Jira outcome before continuing.',
        };
      const nextKeys = mode === 'release' ? [] : anchors(projectId, identity);
      const keys = [
        ...new Set([...(current ? anchors(projectId, current.identity) : []), ...nextKeys]),
      ];
      const buckets = await Promise.all(keys.map((k) => store.read(k)));
      const matches = structuredClone(historical);
      if (mode === 'screen' || mode === 'enroll') {
        const others = new Set();
        for (const [i, k] of keys.entries()) {
          if (!nextKeys.includes(k)) continue;
          for (const candidate of buckets[i]?.data.owners || [])
            if (candidate !== owner) others.add(candidate);
        }
        const list = [...others];
        for (let i = 0; i < list.length; i += 10) {
          const records = await Promise.all(
            list.slice(i, i + 10).map((o) => store.read(ownerKey(projectId, o))),
          );
          for (const record of records) {
            requireThat(record?.data?.identity, coverageError);
            const candidate = record.data;
            const ownIssue = issueId || current?.issueId;
            if (!candidate.released && !(ownIssue && candidate.issueId === ownIssue))
              addCandidate(matches, compare(identity, candidate.identity), candidate);
          }
        }
        const decision = outcome(matches);
        if (decision) return decision;
        if (automatic && !strength(identity)) return { state: 'review', reason: weakReason };
      }
      const target = mode === 'bind' || mode === 'enroll';
      const next = {
        owner,
        identity: mode === 'release' ? {} : identity,
        issueId: target ? issueId : current?.issueId || '',
        issueKey: target ? issueKey : current?.issueKey || '',
        ...(mode === 'release' ? { released: true } : {}),
      };
      const changed =
        !sameIdentity ||
        current.released !== next.released ||
        current.issueId !== next.issueId ||
        current.issueKey !== next.issueKey;
      // A case head and its indexes publish in the same conditional transaction. New
      // claims take every matching index fence, including cases racing historical scans.
      if (changed || mode === 'enroll') {
        const writes = keys.map((k, i) => {
          const owners = new Set(buckets[i]?.data.owners || []);
          if (nextKeys.includes(k)) owners.add(owner);
          else owners.delete(owner);
          return { key: k, expected: buckets[i]?.revision || 0, data: { owners: [...owners] } };
        });
        writes.push({ key, expected: own?.revision || 0, data: next });
        if (mode === 'enroll' && rosterRevision !== undefined)
          writes.push({ key: 'config:' + projectId, expected: rosterRevision, checkOnly: true });
        if (receiptGuard)
          writes.push({ key: receiptGuard.key, expected: receiptGuard.expected, checkOnly: true });
        await active(isActive);
        const enrolled = mode === 'enroll' && { key: 'case:' + projectId + ':' + issueId, data };
        if (!(await store.commitRequestClaims(writes, enrolled || undefined))) {
          if (enrolled && (await (store.summary || store.read)(enrolled.key)))
            return { state: 'enrolled', existing: true };
          if (
            mode === 'enroll' &&
            receiptGuard &&
            (await store.read(receiptGuard.key))?.revision !== receiptGuard.expected
          )
            throw Error(
              'The email screening decision changed. Refresh the ticket before opening a valuation.',
            );
          if (mode === 'enroll' && rosterRevision !== undefined &&
              (await store.read('config:' + projectId))?.revision !== rosterRevision)
            throw Error('The office roster changed. Refresh before assigning this case.');
          continue;
        }
      }
      if (mode === 'release') return true;
      if (mode === 'bind' || mode === 'enroll')
        return { state: mode === 'bind' ? 'bound' : 'enrolled', issueId, issueKey };
      return {
        state: 'new',
        reservation: (own?.revision || 0) + Number(changed),
        ...(next.issueId && { issueId: next.issueId, issueKey: next.issueKey }),
        ...(!strength(identity) && { weak: true, reason: weakReason }),
      };
    }
    throw Error('Another intake updated this engagement. Retry the duplicate check.');
  }
  return {
    async reservation({ projectId, owner }) {
      validate(projectId, owner);
      const row = await store.read(ownerKey(projectId, owner));
      return row && !row.data.released && !row.data.issueId ? row.revision : null;
    },
    screen: (args) => gate('screen', args),
    bind: (args) => gate('bind', args),
    release: (args) => gate('release', args),
    enroll: (args) => gate('enroll', args),
  };
}
