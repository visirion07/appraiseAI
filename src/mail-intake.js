import { createHash, randomUUID } from 'node:crypto';
import { INTAKE, normalizeIntake, requireThat } from './model.js';
import { attachmentName } from './mail-jira.js';
import { mailRecipient } from './mail-provider.js';
import { currentMailBody, mailEffectiveDate } from './mail-text.js';

const hash = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const issuePointer = (project, issue) => 'mail-issue:' + project + ':' + issue;
const generationKey = (project, generation) =>
  'mail-connection:' + project + ':' + hash(generation);
const receiptKey = (project, digest) => 'mail-receipt:' + project + ':' + digest;
const maxFileBytes = 10 * 1024 * 1024;
const batchSize = (value, maximum) =>
  Number.isSafeInteger(value) ? Math.max(1, Math.min(value, maximum)) : maximum;
const withoutControls = (value) =>
  String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
const line = (value, max) =>
  withoutControls(value)
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, max);
const required = ['bank', 'applicant', 'address', 'propertyId', 'type', 'purpose'];
const labels = new Map();
for (const key of [
  ...required,
  'branch',
  'program',
  'reference',
  'owner',
  'contact',
  'requesterPropertyType',
  'reportType',
  'requestedForm',
  'scope',
  'due',
  'effectiveDate',
  'notes',
  'territory',
]) {
  labels.set(INTAKE[key].toLowerCase(), key);
  labels.set(key.toLowerCase(), key);
}
for (const [name, key] of Object.entries({
  requester: 'bank',
  'requester name': 'bank',
  'applicant name': 'applicant',
  'property id': 'propertyId',
  address: 'address',
  'loan purpose': 'purpose',
}))
  labels.set(name, key);

const extractable = new Set([
  ...required,
  'owner',
  'branch',
  'program',
  'reference',
  'requesterPropertyType',
  'effectiveDate',
]);
const comparable = (value) => value.toLowerCase().replace(/\s+/g, ' ').trim();
function quotedValue(text, value) {
  const escaped = comparable(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:^|[^\\p{L}\\p{N}])' + escaped + '(?:$|[^\\p{L}\\p{N}])', 'u').test(text);
}
export function parseMailIntake(message, config, extracted = {}) {
  const intake = { source: 'Email' };
  const reasons = [];
  const time = Date.parse(message.receivedAt);
  if (Number.isFinite(time)) intake.received = new Date(time).toISOString().slice(0, 10);
  else reasons.push('Confirm the date the request was received.');
  const seen = new Map(),
    body = currentMailBody(withoutControls(message.body));
  function conflict(key) {
    const reason = 'Confirm ' + INTAKE[key] + ' from the email.';
    if (!reasons.includes(reason)) reasons.push(reason);
    seen.set(key, null);
    delete intake[key];
  }
  for (const raw of body.split('\n')) {
    const match = /^\s*([^:\n]{1,70})\s*:\s*(.+?)\s*$/.exec(raw);
    if (!match) continue;
    const key = labels.get(match[1].trim().toLowerCase());
    if (!key) continue;
    const value = withoutControls(match[2]).trim();
    if (!value) continue;
    if (value.length > 1400 || (seen.has(key) && seen.get(key) !== value)) {
      conflict(key);
    } else if (seen.get(key) !== null) {
      intake[key] = value;
      seen.set(key, value);
    }
  }
  const source = withoutControls(message.subject) + '\n' + body;
  const evidence = comparable(source);
  for (const [key, raw] of Object.entries(extracted || {})) {
    if (!extractable.has(key) || typeof raw !== 'string' || !raw.trim() || raw.length > 1400)
      continue;
    const value = raw.trim();
    if (seen.get(key) === null) continue;
    if (seen.has(key) && comparable(seen.get(key)) !== comparable(value)) conflict(key);
    else if (
      !seen.has(key) &&
      quotedValue(evidence, value) &&
      (key !== 'effectiveDate' || mailEffectiveDate(source, value))
    )
      intake[key] = value;
  }
  if (intake.type) {
    const type = config.types.find((t) => t.toLowerCase() === intake.type.toLowerCase());
    if (type) intake.type = type;
    else {
      reasons.push('Select an enabled property type for ' + line(intake.type, 120) + '.');
      delete intake.type;
    }
  }
  const missing = required.filter((key) => !intake[key]);
  if (missing.length) reasons.push('Complete ' + missing.map((k) => INTAKE[k]).join(', ') + '.');
  if (message.bodyTruncated)
    reasons.push('Review the full original email before opening the valuation.');
  if (!reasons.length) {
    try {
      return { intake: normalizeIntake(intake, config), reasons };
    } catch (error) {
      reasons.push(error.message);
    }
  }
  return { intake, reasons };
}

function originalFile(item) {
  requireThat(
    typeof item.id === 'string' && item.id.length && item.id.length <= 8192,
    'The mailbox returned an invalid attachment reference.',
  );
  const size = Number.isSafeInteger(item.size) && item.size >= 0 ? item.size : null;
  const reason = line(
    item.unsupportedReason ||
      (size > maxFileBytes && 'Original exceeds the 10 MiB mail import limit.') ||
      '',
    240,
  );
  return {
    providerId: item.id,
    originalName: line(item.name, 512) || 'attachment',
    mime: line(item.mime, 120) || 'application/octet-stream',
    size,
    status: reason ? 'unavailable' : 'pending',
    ...(reason ? { reason } : {}),
  };
}
async function save(store, key, record, data) {
  const expected = record?.revision || 0;
  await store.write(key, expected, data);
  return { revision: expected + 1, data };
}
async function writeFilePages(store, key, files) {
  const keys = [];
  // Keep even long provider IDs and UTF-8 filenames below Forge's per-value limit.
  for (let start = 0; start < files.length; start += 10) {
    const rows = files.slice(start, start + 10);
    const group = key + ':files:' + hash(rows).slice(0, 32);
    if (!(await store.read(group))) await save(store, group, null, { rows });
    keys.push(group);
  }
  return keys;
}
async function getReceipt(store, projectId, issueId) {
  if (!/^\d+$/.test(projectId) || !/^\d+$/.test(issueId)) return null;
  const ref = (await store.read(issuePointer(projectId, issueId)))?.data.ref;
  if (!ref || !ref.startsWith('mail-receipt:' + projectId + ':')) return null;
  const record = await store.read(ref);
  if (record?.data.projectId !== projectId || record?.data.issueId !== issueId) return null;
  return { ...record, storageKey: ref };
}
export async function readMailSummary(store, projectId, issueId) {
  const record = await getReceipt(store, String(projectId), String(issueId));
  if (!record) return null;
  const {
    state,
    screeningDecision,
    intake,
    from,
    subject,
    receivedAt,
    officeOwner,
    marker,
    issueKey,
  } = record.data;
  return {
    state,
    intake,
    from,
    subject,
    receivedAt,
    officeOwner,
    marker,
    issueKey,
    ...(screeningDecision && { screeningDecision }),
    guard: { key: record.storageKey, expected: record.revision },
  };
}

export async function readMailProvenance(store, projectId, issueId) {
  const record = await getReceipt(store, String(projectId), String(issueId));
  if (!record) return null;
  const {
    provider,
    mailboxId,
    folder,
    messageId,
    subject,
    from,
    receivedAt,
    officeOwner,
    issueKey,
    state,
    screeningDecision,
    intake,
    reasons,
    filePages,
  } = record.data;
  const parts = await Promise.all(filePages.map((key) => store.read(key)));
  const attachments = parts.flatMap((part) =>
    part.data.rows.map((file) => ({
      providerId: file.providerId,
      originalName: file.originalName,
      mime: file.mime,
      size: file.size,
      status: file.status === 'uploading' ? 'pending' : file.status,
      ...(file.jiraAttachmentId ? { jiraAttachmentId: file.jiraAttachmentId } : {}),
      ...(file.reason ? { reason: file.reason } : {}),
    })),
  );
  const manualCase =
    ['triage', 'held'].includes(state) &&
    (await (store.summary || store.read)('case:' + projectId + ':' + issueId));
  return {
    provider,
    mailboxId,
    folder,
    messageId,
    subject,
    from,
    receivedAt,
    officeOwner,
    issueId: String(issueId),
    issueKey,
    state: manualCase ? 'enrolled' : state,
    ...(screeningDecision && { screeningDecision }),
    intake,
    reasons,
    attachments,
  };
}
export async function readMailProgress(store, projectId, connectionId) {
  const scope = await store.read(generationKey(projectId, connectionId));
  const record = scope && (await store.read(scope.data.cursorKey));
  if (!record) return null;
  const { from, before, processed, waiting } = record.data;
  return {
    cursor: new Date(from).toISOString(),
    windowEnd: before ? new Date(before).toISOString() : null,
    processed,
    screening: record.data.screening || null,
    outcomes: record.data.outcomes || {},
    lastDecision: record.data.lastDecision || null,
    held: scope.data.held || [],
    waiting: waiting
      ? {
          reason: waiting.reason,
          marker: waiting.marker,
          confirmationId: waiting.confirmationId,
          originalName: waiting.originalName || '',
          jiraFilename: waiting.jiraFilename || '',
          issueId: waiting.issueId || '',
        }
      : null,
  };
}

// The polling cursor can survive reauthorization. Personal subjects belong to one grant only.
async function updateHeldMail(store, projectId, connectionId, update) {
  const key = generationKey(projectId, connectionId);
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await store.read(key);
    if (!row || row.data.heldClosed) return;
    const changes = await update(row.data.held || []);
    try {
      await save(store, key, row, { ...row.data, ...changes });
      return;
    } catch (error) {
      if ((await store.read(key))?.revision === row.revision || attempt === 3) throw error;
    }
  }
}
export async function clearHeldMail(store, projectId, connectionId) {
  if (connectionId)
    await updateHeldMail(store, projectId, connectionId, () => ({ held: [], heldClosed: true }));
}

export function makeMailIntake({ store, jira, enroll, screen, identity, now = () => new Date() }) {
  async function assertActive(options) {
    if (!(await options.isActive())) {
      const error = new Error('Mailbox connection or routing changed.');
      error.inactive = true;
      throw error;
    }
  }
  async function eligibleMessage(options, messageId, window, rechecking = false) {
    await assertActive(options);
    const recipientFiltered = Boolean(mailRecipient(options.provider, options.folder));
    let message;
    try {
      message = await options.source.getMessage({ id: messageId, folder: options.folder });
    } catch (error) {
      if (![404, 413, 422].includes(error.status)) throw error;
      if (recipientFiltered || rechecking) return null;
      // There is no content to classify. Keep only the outcome for an unfiltered folder.
      message = {
        id: messageId,
        subject: '',
        body: '',
        attachments: [],
        sourceGap:
          error.status === 404
            ? 'The listed email is no longer available from the mailbox.'
            : 'The full original email requires office review in the mailbox.',
      };
    }
    requireThat(message.id === messageId, 'Mailbox returned a different message.');
    // Only the authenticated adapter can confirm the exact delivery recipient.
    // A search hit (or a failed detail lookup) alone cannot grant admission to a filtered inbox.
    if (message.eligible === false || (recipientFiltered && message.eligible !== true)) return null;
    const received = Date.parse(message.receivedAt || message.received);
    // Gmail search times have second precision; filter rounded boundary hits locally.
    if (Number.isFinite(received) && (received < window.from || received >= window.before))
      return null;
    await assertActive(options);
    return message;
  }
  async function importingReceipt(
    options,
    key,
    marker,
    message,
    parsed,
    proof,
    reservation,
    record,
  ) {
    const received = Date.parse(message.receivedAt || message.received);
    if (record?.data.issueId) {
      // Originals already acknowledged by Jira retain their transfer receipts across a reconnect.
      return save(store, key, record, {
        ...record.data,
        ...parsed,
        screenedWith: proof,
        recheckOriginal: false,
        verifiedFolder: options.folder || '',
      });
    }
    const body = withoutControls(message.body);
    const files = (message.attachments || []).map(originalFile);
    requireThat(
      files.length <= 81 && new Set(files.map((file) => file.providerId)).size === files.length,
      'The mailbox returned an incomplete attachment register.',
    );
    const filePages = await writeFilePages(store, key, files);
    return save(store, key, record, {
      projectId: options.projectId,
      provider: options.provider,
      mailboxId: options.mailboxId,
      folder: options.folder || '',
      verifiedFolder: options.folder || '',
      messageId: message.id,
      marker,
      screenedWith: proof,
      ...(reservation ? { reservation } : {}),
      subject: line(message.subject, 500),
      from: line(message.from, 600),
      receivedAt: Number.isFinite(received) ? new Date(received).toISOString() : '',
      officeOwner: options.ownerId,
      workType: options.config.workType,
      bodyExcerpt: body.slice(0, 12000),
      truncated: Boolean(message.bodyTruncated || body.length > 12000),
      ...parsed,
      filePages,
      state: 'importing',
    });
  }
  const waitingFor = (stage, reason) => ({ screening: { stage, reason } });
  const waitingForIdentity = () =>
    waitingFor('duplicates', 'Waiting for the duplicate request check.');
  async function releasePreflight(options, key, marker, record) {
    if (!record || record.data.issueId || record.data.createAttempt || !identity?.release) return;
    const claim = { projectId: options.projectId, owner: marker, isActive: options.isActive };
    const reservation = identity.reservation
      ? await identity.reservation(claim)
      : record.data.reservation;
    if (reservation)
      await identity.release({
        ...claim,
        reservation,
        receiptGuard: { key, expected: record.revision },
      });
  }
  async function bindExisting(options, receipt) {
    if (typeof identity?.bind !== 'function') return false;
    await assertActive(options);
    try {
      const result = await identity.bind({
        projectId: options.projectId,
        owner: receipt.marker,
        intake: receipt.intake,
        issueId: receipt.issueId,
        issueKey: receipt.issueKey,
        isActive: options.isActive,
      });
      return (
        result?.state === 'bound' &&
        result.issueId === receipt.issueId &&
        result.issueKey === receipt.issueKey
      );
    } catch (error) {
      if (error.inactive) throw error;
      return false;
    }
  }
  async function classify(options, marker, message) {
    if (
      message.sourceGap ||
      message.bodyTruncated ||
      (!message.subject?.trim() && !message.body?.trim())
    )
      return { status: 'uncertain' };
    if (typeof screen !== 'function') return null;
    let result;
    try {
      result = await screen({
        projectId: options.projectId,
        connectionId: options.connectionId,
        marker,
        subject: withoutControls(message.subject).trim(),
        body: currentMailBody(withoutControls(message.body)),
        config: options.config,
      });
    } catch (error) {
      if (error.inactive) throw error;
      return null;
    }
    await assertActive(options);
    if (!['irrelevant', 'uncertain', 'valuation'].includes(result?.status)) return null;
    if (
      result.intake !== undefined &&
      (!result.intake ||
        typeof result.intake !== 'object' ||
        Array.isArray(result.intake) ||
        !Object.values(result.intake).every((v) => typeof v === 'string'))
    )
      return null;
    return result;
  }
  async function stopBeforeJira(options, key, marker, record, state, reason, match) {
    await assertActive(options);
    if (record?.data.issueId) {
      if (record.data.reservation && !(await bindExisting(options, record.data)))
        return waitingForIdentity();
      // An older app may already have opened this ticket. Keep it and preserve any manual case.
      const existing = await (store.summary || store.read)(
        'case:' + options.projectId + ':' + record.data.issueId,
      );
      await save(store, key, record, {
        ...record.data,
        bodyExcerpt: '',
        ...(!existing && ['irrelevant', 'uncertain'].includes(state) && { subject: '', from: '' }),
        reasons: [...new Set([...record.data.reasons, reason])],
        screeningDecision: state,
        state: existing ? 'enrolled' : 'held',
      });
    } else {
      await releasePreflight(options, key, marker, record);
      // Off-topic correspondence and other held decisions do not need a sender, subject, body or files.
      await save(store, key, record, {
        projectId: options.projectId,
        marker,
        state,
        reason,
        ...(match ? { existingIssueId: match.issueId, existingIssueKey: match.issueKey } : {}),
      });
    }
    return { decision: { state, reason, ...(match ? { issueKey: match.issueKey } : {}) } };
  }
  async function ensureIssue(options, key, record) {
    let receipt = record.data;
    if (!receipt.issueId) {
      let issue;
      const recovering = Boolean(receipt.createAttempt);
      if (recovering) {
        issue = await jira.findIssue(options.projectId, receipt.marker);
        if (!issue)
          return {
            waiting: {
              kind: 'issue',
              ref: key,
              marker: receipt.marker,
              confirmationId: receipt.createAttempt,
              reason:
                'Waiting for Jira to confirm the ticket creation. Search Jira for the receipt label.',
            },
          };
      } else {
        await assertActive(options);
        record = await save(store, key, record, {
          ...receipt,
          createAttempt: randomUUID(),
          officeOwner: options.ownerId,
          workType: options.config.workType,
        });
        receipt = record.data;
        if (receipt.reservation && identity?.reservation) {
          // Release checks the receipt revision. With this POST intent recorded, confirm the
          // same claim survived before issuing Jira's non-idempotent request.
          let held;
          try {
            held = await identity.reservation({
              projectId: options.projectId,
              owner: receipt.marker,
            });
          } catch {
            /* retry without sending to Jira */
          }
          if (held !== receipt.reservation) {
            await save(store, key, record, { ...receipt, createAttempt: false });
            return waitingForIdentity();
          }
        }
        try {
          // No network call on a stale connection; the safe preflight failure can be retried.
          await assertActive(options);
          issue = await jira.createIssue({
            projectId: options.projectId,
            workType: receipt.workType,
            ownerId: receipt.officeOwner,
            marker: receipt.marker,
            message: receipt,
            intake: receipt.intake,
          });
        } catch (error) {
          if (error.definitiveRejection || error.inactive) {
            const reset = await save(store, key, record, { ...receipt, createAttempt: false });
            if (error.definitiveRejection)
              await releasePreflight(options, key, receipt.marker, reset);
          }
          throw error;
        }
      }
      record = await save(store, key, record, {
        ...receipt,
        issueId: issue.id,
        issueKey: issue.key,
        bodyExcerpt: '',
        ...(recovering && { recheckOriginal: true }),
      });
      receipt = record.data;
    }
    const link = issuePointer(options.projectId, receipt.issueId);
    const pointer = await store.read(link);
    if (!pointer) await save(store, link, null, { ref: key });
    else
      requireThat(pointer.data.ref === key, 'The Jira issue is already linked to another email.');
    return { record };
  }
  async function transfer(options, key, record, budget) {
    const receipt = record.data;
    let incomplete = false;
    for (const pageKey of receipt.filePages) {
      let page = await store.read(pageKey);
      for (let i = 0; i < page.data.rows.length; i++) {
        let file = page.data.rows[i];
        if (file.status === 'unavailable') {
          incomplete = true;
          continue;
        }
        if (file.status === 'imported') continue;
        if (!budget.files) return { more: true };
        budget.files--;
        const writeFile = async (changes) => {
          const rows = [...page.data.rows];
          file = { ...file, ...changes };
          rows[i] = file;
          page = await save(store, pageKey, page, { rows });
        };
        const dest = {
          projectId: options.projectId,
          issueId: receipt.issueId,
          marker: receipt.marker,
        };
        await assertActive(options);
        let attachmentId;
        if (file.status === 'uploading') {
          attachmentId = await jira.findAttachment({ ...dest, descriptor: file });
          if (!attachmentId)
            return {
              waiting: {
                kind: 'attachment',
                ref: key,
                pageKey,
                index: i,
                marker: receipt.marker,
                issueId: receipt.issueId,
                confirmationId: file.uploadAttempt,
                originalName: file.originalName,
                jiraFilename: attachmentName(receipt.marker, file),
                reason: 'Waiting for Jira to confirm the attachment upload.',
              },
            };
        } else {
          let bytes;
          try {
            bytes = Buffer.from(
              await options.source.getAttachment({
                messageId: receipt.messageId,
                id: file.providerId,
              }),
            );
          } catch (error) {
            if (![404, 413, 422].includes(error.status)) throw error;
            await writeFile({
              status: 'unavailable',
              reason:
                error.status === 413
                  ? 'Original exceeds the mail import limit.'
                  : 'Original is unavailable or requires verification in the mailbox.',
            });
            incomplete = true;
            continue;
          }
          if (bytes.length > maxFileBytes || (file.size !== null && file.size !== bytes.length)) {
            await writeFile({
              status: 'unavailable',
              reason: 'The original size needs office verification.',
            });
            incomplete = true;
            continue;
          }
          await writeFile({
            status: 'uploading',
            uploadAttempt: randomUUID(),
            uploadBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          });
          try {
            await assertActive(options);
            attachmentId = await jira.upload({
              ...dest,
              descriptor: file,
              bytes,
              assertActive: () => assertActive(options),
            });
          } catch (error) {
            if (error.status === 413 || error.status === 415) {
              await writeFile({
                status: 'unavailable',
                reason: 'Jira rejected the original file size or format.',
              });
              incomplete = true;
              continue;
            }
            if (error.inactive || error.beforeWrite || error.definitiveRejection)
              await writeFile({ status: 'pending' });
            throw error;
          }
        }
        await writeFile({ status: 'imported', jiraAttachmentId: attachmentId });
      }
    }
    return { incomplete };
  }
  async function processMessage(options, id, window, budget) {
    const digest = hash(options.projectId, options.provider, options.mailboxId, id);
    const key = receiptKey(options.projectId, digest);
    const marker = 'appraise-mail-' + digest;
    let record = await store.read(key);
    if (record && record.data.state !== 'importing') return {};
    const proof = hash(options.connectionId, options.folder || '', options.config);
    if (record?.data.createAttempt && !record.data.issueId) {
      // A lost write may already be in Jira even when its email has moved or disappeared.
      await assertActive(options);
      const reconciliation = await ensureIssue(options, key, record);
      if (!reconciliation.record) return reconciliation;
      record = reconciliation.record;
    }
    if (
      !record?.data.issueId ||
      record.data.recheckOriginal ||
      record.data.screenedWith !== proof
    ) {
      const changedScope =
        record &&
        (record.data.verifiedFolder !== (options.folder || '') ||
          (record.data.screenedWith && record.data.screenedWith !== proof));
      const message = await eligibleMessage(options, id, window, changedScope);
      if (!message) {
        if (record?.data.recheckOriginal)
          return stopBeforeJira(
            options,
            key,
            marker,
            record,
            'uncertain',
            'The existing Jira ticket was recovered, but its original email could not be verified in this mailbox.',
          );
        await releasePreflight(options, key, marker, record);
        return {};
      }
      const decision = await classify(options, marker, message);
      if (!decision) return waitingFor('rovo', 'Waiting for Rovo to screen the email.');
      if (decision.status !== 'valuation') {
        const reason =
          decision.status === 'irrelevant'
            ? 'Rovo found no new property valuation request.'
            : 'A new property valuation request could not be confirmed.';
        return stopBeforeJira(options, key, marker, record, decision.status, reason);
      }
      const parsed = parseMailIntake(
        { ...message, receivedAt: message.receivedAt || message.received },
        options.config,
        decision.intake,
      );
      if (typeof identity?.screen !== 'function' || typeof identity.bind !== 'function')
        return waitingForIdentity();
      // Persist the no-POST receipt before claiming an identity. A crash after reservation
      // can then release only this marker if the provider loses the original.
      if (!record)
        record = await save(store, key, null, {
          projectId: options.projectId,
          marker,
          state: 'importing',
          verifiedFolder: options.folder || '',
          screenedWith: proof,
        });
      let match;
      await assertActive(options);
      try {
        match = await identity.screen({
          projectId: options.projectId,
          intake: parsed.intake,
          owner: marker,
          ...(record?.data.issueId
            ? { issueId: record.data.issueId, issueKey: record.data.issueKey }
            : {}),
          isActive: options.isActive,
        });
      } catch (error) {
        if (error.inactive) throw error;
        return waitingForIdentity();
      }
      await assertActive(options);
      const knownTicket =
        match?.state === 'duplicate' ||
        (match?.state === 'new' && !record?.data.issueId && match.issueId);
      if (
        knownTicket &&
        /^\d+$/.test(match.issueId) &&
        /^[A-Z][A-Z0-9_]*-\d+$/.test(match.issueKey)
      )
        return stopBeforeJira(
          options,
          key,
          marker,
          record,
          'duplicate',
          'This valuation request already has a Jira ticket.',
          match,
        );
      if (match?.state === 'review') {
        const reason = line(match.reason, 300) || 'Review a possible duplicate valuation request.';
        const time = Date.parse(message.receivedAt || message.received);
        const held = {
          marker,
          subject: line(message.subject, 250),
          reason,
          receivedAt: Number.isFinite(time) ? new Date(time).toISOString() : '',
          ...(/^[A-Z][A-Z0-9_]*-\d+$/.test(match.issueKey || '') && { issueKey: match.issueKey }),
        };
        await updateHeldMail(store, options.projectId, options.connectionId, async (previous) => {
          await assertActive(options);
          return {
            held: [held, ...previous.filter((p) => p.marker !== marker)]
              .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
              .slice(0, 20),
          };
        });
        return stopBeforeJira(options, key, marker, record, 'review', reason);
      }
      if (
        match?.state !== 'new' ||
        knownTicket ||
        (match.weak !== undefined && typeof match.weak !== 'boolean')
      )
        return waitingForIdentity();
      if (match.weak)
        parsed.reasons.push(
          line(match.reason, 300) || 'Confirm the request identity before opening the valuation.',
        );
      record = await importingReceipt(
        options,
        key,
        marker,
        message,
        parsed,
        proof,
        match.reservation,
        record,
      );
    }
    const issue = await ensureIssue(options, key, record);
    if (!issue.record) return issue;
    record = issue.record;
    if (!(await bindExisting(options, record.data))) return waitingForIdentity();
    const receipt = record.data;
    const files = await transfer(options, key, record, budget);
    if (files.more || files.waiting) return files;
    const reasons = [...receipt.reasons];
    if (files.incomplete) reasons.push('Review the email attachments marked unavailable.');
    if (!options.config.offices.includes(receipt.officeOwner))
      reasons.push('Choose an active office owner for this valuation.');
    if (!reasons.length) {
      await assertActive(options);
      await jira.inspect(options.projectId, receipt.issueId, receipt.marker);
      await assertActive(options);
      const result = await enroll({
        projectId: options.projectId,
        issueId: receipt.issueId,
        ownerId: receipt.officeOwner,
        intake: receipt.intake,
      });
      if (result?.triageReason) reasons.push(line(result.triageReason, 400));
    }
    let state = 'enrolled';
    const existingCase =
      reasons.length &&
      (await (store.summary || store.read)('case:' + options.projectId + ':' + receipt.issueId));
    if (reasons.length && !existingCase) {
      await assertActive(options);
      await jira.arrangeTriage({
        projectId: options.projectId,
        issueId: receipt.issueId,
        marker: receipt.marker,
        statusId: options.config.mapping['New request'],
        assertActive: () => assertActive(options),
      });
      state = 'triage';
    }
    await save(store, key, record, {
      ...receipt,
      reasons,
      state,
    });
    return {
      decision: {
        state,
        issueKey: receipt.issueKey,
        ...(reasons.length ? { reason: reasons[0] } : {}),
      },
    };
  }

  async function poll(options) {
    requireThat(
      /^\d+$/.test(options.projectId) &&
        options.connectionId &&
        options.mailboxId &&
        ['google', 'microsoft'].includes(options.provider),
      'Invalid mailbox route.',
    );
    requireThat(
      options.config?.offices.includes(options.ownerId),
      'Choose a configured office user for mailbox intake.',
    );
    const key =
      'mail-poll:' +
      options.projectId +
      ':' +
      hash(options.provider, options.mailboxId, options.folder || '');
    if (!(await options.isActive())) return { status: 'inactive', processed: 0 };
    // A distinct OAuth grant for the same mailbox and folder resumes the last cursor.
    // Different mailboxes and folders keep independent eligibility windows.
    const generation = generationKey(options.projectId, options.connectionId);
    const scope = await store.read(generation);
    if (scope)
      requireThat(scope.data.cursorKey === key, 'Mailbox scope changed. Reconnect the mailbox.');
    else {
      try {
        await save(store, generation, null, { cursorKey: key });
      } catch (error) {
        if ((await store.read(generation))?.data.cursorKey !== key) throw error;
      }
    }
    let cursor = await store.read(key);
    const timestamp = new Date(now()).getTime();
    const lease = randomUUID();
    let data = cursor?.data || { from: new Date(options.connectedAt).getTime(), processed: 0 };
    requireThat(Number.isFinite(data.from), 'Invalid mailbox connection time.');
    if (!(await options.isActive())) return { status: 'inactive', processed: 0 };
    if (data.lease?.until > timestamp) return { status: 'busy', processed: 0 };
    if (!data.before && data.from >= timestamp) return { status: 'idle', processed: 0 };
    try {
      cursor = await save(store, key, cursor, {
        ...data,
        before: data.before || timestamp,
        lease: { id: lease, until: timestamp + 180000 },
      });
    } catch (error) {
      if ((await store.read(key))?.data.lease?.until > timestamp)
        return { status: 'busy', processed: 0 };
      throw error;
    }
    let processed = 0;
    async function advance(changes) {
      cursor = await save(store, key, cursor, { ...cursor.data, ...changes });
    }
    try {
      data = cursor.data;
      if (!data.ids) {
        await assertActive(options);
        let page;
        try {
          page = await options.source.listMessages({
            after: data.from,
            before: data.before,
            pageToken: data.pageToken || '',
          });
        } catch (error) {
          if (!data.pageToken || (error.status !== 400 && error.status !== 410)) throw error;
          // Restart an expired provider page within the same fixed window. Receipts deduplicate it.
          await advance({ pageToken: '', ids: null, nextPageToken: '', index: 0 });
          return { status: 'progress', processed: 0 };
        }
        requireThat(
          Array.isArray(page.ids) &&
            page.ids.length <= 100 &&
            page.ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 8192),
          'Invalid mailbox message page.',
        );
        const next = page.nextPageToken || '';
        requireThat(
          typeof next === 'string' && next.length <= 12000 && (!next || next !== data.pageToken),
          'Invalid mailbox continuation.',
        );
        await advance({ ids: page.ids, nextPageToken: next, index: 0 });
      }
      const budget = { files: batchSize(options.maxFiles, 4) };
      const messages = batchSize(options.maxMessages, 5);
      // A slow screening job can wait while other messages on this provider page proceed.
      // Retry each deferred message at most once per poll, rotating ones still outstanding.
      const retry = [...(cursor.data.deferred || [])];
      for (let attempts = 0; attempts < messages; attempts++) {
        const fresh = cursor.data.index < cursor.data.ids.length;
        const index = fresh ? cursor.data.index : retry.shift();
        if (index === undefined) break;
        await assertActive(options);
        const result = await processMessage(options, cursor.data.ids[index], cursor.data, budget);
        if (result.waiting) {
          await advance({ waiting: result.waiting, screening: null });
          return { status: 'waiting', processed, reason: result.waiting.reason };
        }
        if (result.more) {
          if (cursor.data.waiting) await advance({ waiting: null });
          return { status: 'progress', processed };
        }
        const position = fresh ? { index: index + 1 } : {};
        const other = (cursor.data.deferred || []).filter((i) => i !== index);
        if (result.screening) {
          await advance({
            ...position,
            deferred: [...other, index],
            screening: result.screening,
            waiting: null,
          });
          continue;
        }
        const decision = result.decision;
        const outcomes = { ...cursor.data.outcomes };
        if (decision) outcomes[decision.state] = (outcomes[decision.state] || 0) + 1;
        processed++;
        await advance({
          ...position,
          processed: cursor.data.processed + 1,
          deferred: other,
          waiting: null,
          screening: other.length ? cursor.data.screening : null,
          ...(decision ? { outcomes, lastDecision: decision } : {}),
        });
      }
      if (cursor.data.deferred?.length)
        return {
          status: 'screening',
          processed,
          reason: cursor.data.screening?.reason || 'Waiting for mailbox screening.',
        };
      if (cursor.data.index < cursor.data.ids.length) return { status: 'progress', processed };
      await assertActive(options);
      if (cursor.data.nextPageToken) {
        await advance({
          pageToken: cursor.data.nextPageToken,
          ids: null,
          nextPageToken: '',
          index: 0,
        });
        return { status: 'progress', processed };
      }
      await advance({
        from: cursor.data.before,
        before: null,
        ids: null,
        pageToken: '',
        nextPageToken: '',
        index: 0,
      });
      return { status: 'complete', processed };
    } catch (error) {
      if (error.inactive) return { status: 'inactive', processed };
      throw error;
    } finally {
      const latest = await store.read(key);
      if (latest?.data.lease?.id === lease)
        await save(store, key, latest, { ...latest.data, lease: null });
    }
  }

  // The caller verifies project-administrator permission and explicit confirmation. Only reset
  // the stalled operation if the current receipt still matches what the admin just inspected.
  async function confirmAbsent({ projectId, connectionId, marker, confirmationId, isActive }) {
    requireThat(await isActive(), 'Reconnect the mailbox first.');
    const scope = await store.read(generationKey(projectId, connectionId));
    requireThat(scope, 'Refresh the mailbox reconciliation status.');
    const key = scope.data.cursorKey;
    const cursor = await store.read(key);
    const wait = cursor?.data.waiting;
    requireThat(
      wait &&
        wait.marker === marker &&
        confirmationId &&
        wait.confirmationId === confirmationId &&
        !cursor.data.lease,
      'Refresh the mailbox reconciliation status.',
    );
    const record = await store.read(wait.ref);
    requireThat(
      record?.data.projectId === projectId &&
        record.data.marker === marker &&
        record.data.state === 'importing',
      'Invalid mail reconciliation.',
    );
    if (wait.kind === 'issue') {
      requireThat(
        record.data.createAttempt === confirmationId && !record.data.issueId,
        'Refresh the ticket receipt.',
      );
      if (!(await jira.findIssue(projectId, marker))) {
        const reset = await save(store, wait.ref, record, { ...record.data, createAttempt: false });
        await releasePreflight({ projectId, isActive }, wait.ref, marker, reset);
      }
    } else {
      requireThat(
        record.data.issueId === wait.issueId && record.data.filePages.includes(wait.pageKey),
        'Invalid attachment receipt.',
      );
      const page = await store.read(wait.pageKey);
      const file = page.data.rows[wait.index];
      requireThat(
        file?.status === 'uploading' && file.uploadAttempt === confirmationId,
        'Refresh the attachment receipt.',
      );
      if (
        !(await jira.findAttachment({ projectId, issueId: wait.issueId, marker, descriptor: file }))
      ) {
        const rows = [...page.data.rows];
        rows[wait.index] = { ...file, status: 'pending' };
        await save(store, wait.pageKey, page, { rows });
      }
    }
    await save(store, key, cursor, { ...cursor.data, waiting: null });
    return true;
  }
  return {
    poll,
    confirmAbsent,
    provenance: (projectId, issueId) => readMailProvenance(store, projectId, issueId),
  };
}
