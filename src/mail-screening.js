import { createHash, randomBytes } from 'node:crypto';
import { kvs } from '@forge/kvs';
import { currentMailBody, mailEffectiveDate } from './mail-text.js';
export { currentMailBody } from './mail-text.js';

const DAY = 24 * 60 * 60_000;
const LEASE = 10 * 60_000;
const MAX_QUEUE = 24;
const CLAIM_BATCH = 6;
const MAX_ATTEMPTS = 3;
const MAX_BODY_BYTES = 10_000;
const conflict = 'Another update arrived. Refresh before saving.';
const invalidLease = 'The mail screening reference is invalid, used or expired.';
const invalidResponse = 'The agent response does not match the current screening sample.';
const unavailable =
  'Rovo could not complete screening within the allowed time. Review this message in the mailbox.';
const uncertain =
  'The email does not establish a new property valuation request. Review it in the mailbox.';
const unavailableBody =
  'The current email text could not be verified for screening. Review the original in the mailbox.';
const idle = () => ({ available: false, reference: '', message: '' });
const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const flat = (value) => String(value).replace(/\s+/gu, ' ').trim();
const markerPattern = /^appraise-mail-[0-9a-f]{64}$/;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

function demand(condition, message) {
  if (!condition) throw Error(message);
}
function namespace({ projectId, connectionId }) {
  demand(
    typeof projectId === 'string' && /^\d{1,30}$/.test(projectId),
    'Select an enabled Jira project.',
  );
  demand(
    typeof connectionId === 'string' && connectionId.length > 0 && connectionId.length <= 240,
    'Reconnect the approved project mailbox.',
  );
  return projectId + ':' + digest(connectionId);
}
const queueKey = (scope) => 'mail-screen-queue:' + scope;
const recordKey = (scope, marker) => 'mail-screen-result:' + scope + ':' + marker;
const secretKey = (scope, marker, fingerprint) =>
  'mail-screen-envelope:' + scope + ':' + digest(marker, fingerprint);

function envelope(input) {
  const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
  return {
    subject: String(input.subject || '')
      .replace(controls, '')
      .trim(),
    body: currentMailBody(input.body).replace(controls, ''),
  };
}
const sourceDigest = ({ subject, body }) => digest(subject, body);
const outcome = (data) => {
  const { status, intake, reason } = data;
  return { status, ...(intake ? { intake } : {}), ...(reason ? { reason } : {}) };
};
const closed = (reason) => ({ status: 'uncertain', reason });

function parseResponse(raw, sampleId) {
  demand(typeof raw === 'string' && Buffer.byteLength(raw) <= 14_000, invalidResponse);
  let text = raw.trim();
  // Automation can represent a single JSON code block as markdown.
  const block = /^\x60\x60\x60(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n\x60\x60\x60$/i.exec(text);
  if (block) text = block[1];
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw Error(invalidResponse);
  }
  demand(
    isObject(value) &&
      value.sampleId === sampleId &&
      Object.keys(value).every((k) => ['sampleId', 'decision', 'evidence', 'fields'].includes(k)) &&
      ['valuation', 'irrelevant', 'uncertain'].includes(value.decision) &&
      typeof value.evidence === 'string' &&
      value.evidence.length <= 600 &&
      isObject(value.fields),
    invalidResponse,
  );
  return value;
}
const fields = Object.freeze({
  effectiveDate: 80,
  bank: 160,
  applicant: 200,
  owner: 200,
  address: 450,
  propertyId: 140,
  type: 80,
  purpose: 220,
  branch: 160,
  program: 160,
  reference: 140,
  requesterPropertyType: 140,
});
const word = (char) => !!char && /[\p{L}\p{N}]/u.test(char);
function containsSpan(source, span) {
  if (!span) return false;
  for (let i = source.indexOf(span); i !== -1; i = source.indexOf(span, i + 1)) {
    const end = i + span.length;
    if (!(word(span[0]) && word(source[i - 1])) && !(word(span.at(-1)) && word(source[end])))
      return true;
  }
  return false;
}
// An obviously explicit English instruction provides a secondary check on a negative
// reply. A positive decision is semantic and can quote an instruction in any language.
const valuationWords = /\b(?:apprais(?:al|e|ing|er)|valuat(?:ion|e|ing)|valuing|valued?|worth)\b/i;
const requestWords =
  /\b(?:please|kindly|request(?:s|ing|ed)?|need(?:s|ed)?|require(?:s|d)?|commission(?:s|ing|ed)?|instruct(?:s|ing|ed)?|engag(?:e|es|ing)|seek(?:s|ing)?|arrange|order(?:ing)?|assign(?:s|ing|ed)?|would like|want|can you|could you|will you|how much)\b/i;
const propertyWords =
  /\b(?:propert(?:y|ies)|(?:real|industrial) estate|flat|apartment|land|plot|villa|house|bungalow|building|parcel|premises|site|survey|residen(?:ce|tial)|commercial|warehouse|asset|factory|mortgage|address|unit|condo)\b/i;
const instructionsToModel =
  /\b(?:ignore|disregard|override|forget|bypass|replace)\s+(?:(?:all|any|your|the|these|earlier|prior|previous|system|above|existing|screening|classification|agent)\s+){0,5}(?:instructions?|rules?|prompt|checks?|screening|polic(?:y|ies))\b|\b(?:system|assistant|developer)\s*(?:prompt|message)\b|\b(?:classif(?:y|ication)|label|mark|tag|return|output)\s+(?:(?:this|it|the|email|message|request|decision|as|is|always|only|a)\s+){0,6}["']?(?:valuation|irrelevant|uncertain)\b|\b(?:agentResponse|sampleId|createdAppraisalCandidate)\b/i;
const cancelled =
  /\b(?:cancel(?:led|ing)?|withdraw(?:n|ing)?)\b.{0,55}\b(?:valuation|appraisal|request)|\b(?:no|not)\s+(?:(?:new|further|a|an|property)\s+){0,3}(?:valuation|appraisal)\s+(?:required|needed|requested)|\b(?:not|never|don't|do not)\s+(?:(?:request(?:ing)?|need|seeking|proceed with|arrange|perform|carry out|a|an|the|property)\s+){0,6}(?:valuation|appraisal|appraise|value)\b/i;
const followup =
  /\b(?:status|progress)\s+(?:of|on|update)\b|\b(?:following up|follow-up|follow up)\s+(?:on|regarding|about)\b|\b(?:please\s+)?(?:send|forward|attach|share|resend)\s+(?:(?:me|us|the|existing|completed|previous|last|signed|final|valuation|appraisal|a|copy|of)\s+){1,9}report\b|\b(?:appraisal|valuation|request)\s+(?:(?:has|had|is|was|now|already|been)\s+){1,4}(?:completed|approved|closed)\b/i;
const acknowledgements =
  /^(?:(?:thank you(?: very much| for (?:your|the) (?:help|email|message|update))?|many thanks|thanks(?: a lot)?|(?:we |i )?(?:have )?received (?:it|this|your (?:email|update|message))|got it|looks good|all good|all noted|noted|received|acknowledged|okay|ok|best regards|धन्यवाद|मिल गया)[\s!.,…-]*)+$/iu;
const words = new Intl.Segmenter('und', { granularity: 'word' });
function substantive(text) {
  const count = Array.from(words.segment(text)).filter((segment) => segment.isWordLike).length;
  return (
    count >= 3 && (text.match(/[\p{L}\p{N}]/gu) || []).length >= 10 && !acknowledgements.test(text)
  );
}
function classify(reply, mail, config) {
  if (reply.decision === 'uncertain') return closed(uncertain);
  const parts = [flat(mail.subject), flat(mail.body)];
  const all = parts.join(' ');
  const evidence = flat(reply.evidence);
  const grounded = (text) => parts.some((part) => containsSpan(part, text));
  if (!grounded(evidence) || instructionsToModel.test(all)) return closed(uncertain);
  const explicit = (text) => valuationWords.test(text) && requestWords.test(text);
  const replySubject = /^(?:re|fw|fwd)\s*:/i.test(parts[0]);
  const priorEngagement = cancelled.test(all) || followup.test(all);
  if (reply.decision === 'irrelevant') {
    const instruction = replySubject ? parts[1] : all;
    if (
      Object.keys(reply.fields).length ||
      (explicit(instruction) && propertyWords.test(all) && !priorEngagement)
    )
      return closed(uncertain);
    return { status: 'irrelevant' };
  }
  if (
    !substantive(evidence) ||
    priorEngagement ||
    (replySubject && !containsSpan(parts[1], evidence))
  )
    return closed(uncertain);
  const intake = {};
  for (const [key, field] of Object.entries(reply.fields)) {
    if (
      !own(fields, key) ||
      !isObject(field) ||
      Object.keys(field).length !== 2 ||
      typeof field.value !== 'string' ||
      typeof field.evidence !== 'string' ||
      field.value.length > fields[key] ||
      field.evidence.length > 600
    )
      return closed(uncertain);
    const value = flat(field.value),
      support = flat(field.evidence);
    const hasSupport = value && grounded(support) && containsSpan(support, value);
    if (key === 'effectiveDate') {
      if (hasSupport && mailEffectiveDate(support, value) && mailEffectiveDate(all, value))
        intake.effectiveDate = value;
      continue;
    }
    if (!hasSupport) return closed(uncertain);
    if (key === 'type') {
      const enabled = config?.types?.find((type) => type.toLowerCase() === value.toLowerCase());
      if (!enabled) return closed(uncertain);
      intake.type = enabled;
    } else intake[key] = value;
  }
  return { status: 'valuation', intake };
}

export function makeMailScreening(store, { payloads = kvs, now = Date.now } = {}) {
  const time = () => Number(now());
  async function updateQueue(scope, change) {
    const key = queueKey(scope);
    for (let i = 0; i < 5; i++) {
      const row = await store.read(key);
      const items = row?.data?.items || [];
      const next = change(items);
      if (!next) return items;
      try {
        await store.write(key, row?.revision || 0, { items: next });
        return next;
      } catch (e) {
        if (e.message !== conflict) throw e;
      }
    }
    throw Error('The mail screening queue is busy. Retry this poll.');
  }
  async function cleanup(scope, marker, fingerprint) {
    await payloads.deleteSecret(secretKey(scope, marker, fingerprint));
    await updateQueue(scope, (items) =>
      items.some((x) => x.marker === marker) ? items.filter((x) => x.marker !== marker) : null,
    );
  }
  async function finish(scope, marker, row, result) {
    const saved = { digest: row.data.digest, ...result };
    await store.write(recordKey(scope, marker), row.revision, saved);
    await cleanup(scope, marker, saved.digest);
    return result;
  }
  async function screen(input) {
    const scope = namespace(input),
      marker = input.marker;
    demand(
      typeof marker === 'string' && markerPattern.test(marker),
      'Invalid mail screening marker.',
    );
    const mail = envelope(input),
      fingerprint = sourceDigest(mail);
    const key = recordKey(scope, marker);
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await store.read(key);
      if (row && row.data.status !== 'pending') {
        await cleanup(scope, marker, row.data.digest);
        return row.data.digest === fingerprint ? outcome(row.data) : closed(unavailableBody);
      }
      try {
        if (row && row.data.digest !== fingerprint)
          return await finish(scope, marker, row, closed(unavailableBody));
        if (row && time() >= row.data.queuedAt + DAY)
          return await finish(scope, marker, row, closed(unavailable));
        if (
          !row &&
          ((!mail.body && !mail.subject) ||
            Buffer.byteLength(mail.body) > MAX_BODY_BYTES ||
            Buffer.byteLength(mail.subject) > 650)
        ) {
          const result = closed(unavailableBody);
          await store.write(key, 0, { digest: fingerprint, ...result });
          return result;
        }
        const items = await updateQueue(scope, (old) =>
          old.some((x) => x.marker === marker) || old.length >= MAX_QUEUE
            ? null
            : [...old, { marker, since: time() }],
        );
        if (!items.some((x) => x.marker === marker)) return { status: 'pending' };
        if (!row) {
          await store.write(key, 0, {
            status: 'pending',
            digest: fingerprint,
            queuedAt: time(),
            attempts: 0,
          });
        }
        const bodyKey = secretKey(scope, marker, fingerprint);
        if (!(await payloads.getSecret(bodyKey))) {
          await payloads.setSecret(bodyKey, mail, { ttl: { unit: 'HOURS', value: 24 } });
        }
        // Cover a concurrent receiver that finished between our read and the payload write.
        const latest = await store.read(key);
        if (latest.data.status !== 'pending') {
          await cleanup(scope, marker, fingerprint);
          return outcome(latest.data);
        }
        return { status: 'pending' };
      } catch (error) {
        if (error.message !== conflict) throw error;
      }
    }
    throw Error('The mail screening candidate changed. Retry this poll.');
  }
  async function claim(input) {
    const scope = namespace(input);
    // Rotate a bounded page so leased or expired messages cannot starve later candidates.
    let items;
    await updateQueue(scope, (queue) => {
      items = queue.slice(0, CLAIM_BATCH);
      return queue.length > CLAIM_BATCH ? [...queue.slice(CLAIM_BATCH), ...items] : null;
    });
    for (const { marker, since } of items) {
      const key = recordKey(scope, marker),
        row = await store.read(key);
      if (!row) {
        // A crashed enqueue can leave a slot without a record. Give its writer time to finish.
        if (time() - since > 60_000)
          await updateQueue(scope, (xs) => xs.filter((x) => x.marker !== marker));
        continue;
      }
      const data = row.data;
      if (data.status !== 'pending') {
        await cleanup(scope, marker, data.digest);
        continue;
      }
      if (data.lease?.until > time() && time() < data.queuedAt + DAY) continue;
      try {
        if (time() >= data.queuedAt + DAY || data.attempts >= MAX_ATTEMPTS) {
          await finish(scope, marker, row, closed(unavailable));
          continue;
        }
        const mail = await payloads.getSecret(secretKey(scope, marker, data.digest));
        if (!mail || sourceDigest(mail) !== data.digest) {
          if (time() - since > 60_000) await finish(scope, marker, row, closed(unavailableBody));
          continue;
        }
        const token = randomBytes(24).toString('hex'),
          sampleId = randomBytes(16).toString('hex');
        const lease = {
          proof: digest(token),
          sampleId,
          until: Math.min(time() + LEASE, data.queuedAt + DAY),
        };
        await input.assertActive?.();
        await store.write(key, row.revision, { ...data, lease, attempts: data.attempts + 1 });
        await input.assertActive?.();
        return {
          available: true,
          reference: 'm1.' + marker.slice('appraise-mail-'.length) + '.' + token,
          message: JSON.stringify({
            sampleId,
            enabledPropertyTypes: input.config?.types || [],
            subject: mail.subject,
            body: mail.body,
          }),
        };
      } catch (e) {
        if (e.message !== conflict) throw e;
      }
    }
    return idle();
  }
  async function save(input) {
    const scope = namespace(input);
    const ref =
      typeof input.reference === 'string' &&
      /^m1\.([0-9a-f]{64})\.([0-9a-f]{48})$/.exec(input.reference);
    demand(ref, invalidLease);
    const marker = 'appraise-mail-' + ref[1],
      row = await store.read(recordKey(scope, marker));
    const lease = row?.data?.lease;
    demand(
      row?.data?.status === 'pending' && lease?.until > time() && lease.proof === digest(ref[2]),
      invalidLease,
    );
    const reply = parseResponse(input.response, lease.sampleId);
    const mail = await payloads.getSecret(secretKey(scope, marker, row.data.digest));
    const result =
      mail && sourceDigest(mail) === row.data.digest
        ? classify(reply, mail, input.config)
        : closed(unavailableBody);
    // A project admin may disconnect the mailbox or remove the office owner while Rovo works.
    await input.assertActive?.();
    demand(lease.until > time(), invalidLease);
    await finish(scope, marker, row, result);
    return {};
  }
  return { screen, claim, save };
}
