import { createHash, randomUUID } from 'node:crypto';
import { INTAKE, normalizeIntake, requireThat } from './model.js';
import { attachmentName } from './mail-jira.js';
import { makeReadyPoll } from './ready-poll.js';
import { READY_LABEL } from './mail-tags.js';
import { readySnapshot } from './ready-thread.js';
import { currentMailBody, mailEffectiveDate } from './mail-text.js';

const hash = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const issuePointer = (project, issue) => 'mail-issue:' + project + ':' + issue;
const generationKey = (project, generation) =>
  'mail-connection:' + project + ':' + hash(generation);
const receiptKey = (project, digest) => 'mail-receipt:' + project + ':' + digest;
const followupLog = (project, issue) => 'mail-followups:' + project + ':' + issue;
const maxFileBytes = 10 * 1024 * 1024;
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
  'postalCode',
  'coordinates',
]) {
  labels.set(INTAKE[key].toLowerCase(), key);
  labels.set(key.toLowerCase(), key);
}
for (const [name, key] of Object.entries({
  requester: 'bank',
  'requester name': 'bank',
  'applicant name': 'applicant',
  'property id': 'propertyId',
  'pin': 'postalCode',
  'pin code': 'postalCode',
  'pincode': 'postalCode',
  'zip': 'postalCode',
  'zip code': 'postalCode',
  'postal code': 'postalCode',
  'area': 'territory',
  'property coordinates': 'coordinates',
  address: 'address',
  'loan purpose': 'purpose',
}))
  labels.set(name, key);

export function parseMailIntake(message, config) {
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
  if (!seen.has('effectiveDate')) {
    const source = withoutControls(message.subject) + '\n' + body;
    const dates = new Set(source.match(/\b\d{4}-\d{2}-\d{2}\b/g) || []);
    for (const date of [...dates].slice(0, 25)) {
      if (mailEffectiveDate(source, date)) {
        intake.effectiveDate = date;
        break;
      }
    }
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
    ...(item.sourceMessageId && { sourceMessageId: item.sourceMessageId }),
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
  const log = await store.read(followupLog(projectId, issueId));
  if (!record && !log?.data.last) return null;
  const followups = [];
  let entryKey = log?.data.last;
  while (entryKey && followups.length < 20) {
    const entry = (await store.read(entryKey))?.data;
    if (!entry || entry.issueId !== String(issueId)) break;
    const { subject, from, receivedAt, messageIds, noteId, threadId } = entry;
    followups.push({
      subject,
      from,
      receivedAt,
      messageIds,
      noteId,
      threadId,
      attachments: await originalAttachments(store, entry.filePages),
    });
    entryKey = entry.previous;
  }
  if (!record)
    return {
      state: 'followup',
      messageId: '',
      threadId: followups[0]?.threadId || '',
      issueId: String(issueId),
      attachments: [],
      followups,
      followupCount: log.data.count,
    };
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
  const attachments = await originalAttachments(store, filePages);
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
    threadId: record.data.threadId || '',
    messageIds: record.data.messageIds || [messageId],
    followups,
    followupCount: log?.data.count || 0,
  };
}
async function originalAttachments(store, filePages = []) {
  const parts = await Promise.all(filePages.map((key) => store.read(key)));
  return parts.flatMap((part) =>
    part.data.rows.map((file) => ({
      providerId: file.providerId,
      ...(file.sourceMessageId && { sourceMessageId: file.sourceMessageId }),
      originalName: file.originalName,
      mime: file.mime,
      size: file.size,
      status: file.status === 'uploading' ? 'pending' : file.status,
      ...(file.jiraAttachmentId ? { jiraAttachmentId: file.jiraAttachmentId } : {}),
      ...(file.reason ? { reason: file.reason } : {}),
    })),
  );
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
          kind: waiting.kind,
          sourceReference: waiting.sourceReference || '',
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

export function makeMailIntake({ store, jira, enroll, identity, now = () => new Date() }) {
  async function assertActive(options) {
    if (!(await options.isActive())) {
      const error = new Error('Mailbox connection or routing changed.');
      error.inactive = true;
      throw error;
    }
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
  async function importOriginals(options, key, record, budget) {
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
        if (!budget.files || Date.now() >= budget.until) return { more: true };
        budget.files--;
        const writeFile = async (changes) => {
          const rows = [...page.data.rows];
          file = { ...file, ...changes };
          rows[i] = file;
          page = await save(store, pageKey, page, { rows });
        };
        const destination = {
          projectId: options.projectId,
          issueId: receipt.issueId,
          marker: receipt.marker,
          ...(receipt.targetKey && { targetKey: receipt.targetKey }),
        };
        await assertActive(options);
        let attachmentId;
        if (file.status === 'uploading') {
          attachmentId = await jira.findAttachment({ ...destination, descriptor: file });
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
              await options.source.getReadyAttachment({
                messageId: receipt.threadId || receipt.messageId,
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
          await assertActive(options);
          const fingerprint = {
            uploadBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          };
          // A withdrawn sibling message can change the group while the same original already exists in Jira.
          attachmentId = await jira.findAttachment({
            ...destination,
            descriptor: { ...file, ...fingerprint },
          });
          if (attachmentId) {
            await writeFile({ ...fingerprint, status: 'imported', jiraAttachmentId: attachmentId });
            continue;
          }
          await writeFile({ ...fingerprint, status: 'uploading', uploadAttempt: randomUUID() });
          try {
            await assertActive(options);
            attachmentId = await jira.upload({
              ...destination,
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
  const delivery = (options, id) =>
    'mail-ready-delivery:' +
    options.projectId +
    ':' +
    hash(options.provider, options.mailboxId, id);
  const validIssue = (id, key) =>
    typeof id === 'string' && /^\d+$/.test(id) && /^[A-Z][A-Z0-9_]*-\d+$/.test(key || '');
  async function prepareJob(options, threadReceipt, key, marker, snapshot) {
    const jobKey =
      'mail-ready-job:' + options.projectId + ':' + hash(marker, [...snapshot.messageIds].sort());
    let job = await store.read(jobKey);
    if (!job) {
      const parsed = parseMailIntake(snapshot, options.config);
      if (snapshot.more)
        parsed.reasons.push(
          'More approved messages remain in this thread. Review all follow-ups before completing intake.',
        );
      const filePages = await writeFilePages(store, jobKey, snapshot.attachments.map(originalFile));
      const data = {
        projectId: options.projectId,
        marker,
        threadId: snapshot.id,
        messageId: snapshot.messageIds[0],
        messageIds: snapshot.messageIds,
        subject: line(snapshot.subject, 500),
        from: line(snapshot.from, 600),
        receivedAt: snapshot.receivedAt,
        bodyExcerpt: withoutControls(snapshot.body).slice(0, 12000),
        truncated: snapshot.bodyTruncated || snapshot.body.length > 12000,
        hasMore: snapshot.more,
        filePages,
        ...parsed,
        sourceReference: 'mail-followup-' + hash(marker, [...snapshot.messageIds].sort()),
        kind:
          threadReceipt?.data.issueId || threadReceipt?.data.existingIssueId
            ? 'followup'
            : 'initial',
        state: 'prepared',
      };
      job = await save(store, jobKey, null, data);
    }
    const base = {
      ...threadReceipt?.data,
      projectId: options.projectId,
      provider: options.provider,
      mailboxId: options.mailboxId,
      folder: READY_LABEL,
      threadId: snapshot.id,
      marker,
      state: threadReceipt?.data.state || 'importing',
    };
    threadReceipt = await save(store, key, threadReceipt, { ...base, activeJob: jobKey });
    return { threadReceipt, job, jobKey };
  }
  async function recordFollowup(options, job) {
    const entry = job.data,
      key = followupLog(options.projectId, entry.issueId),
      item = 'mail-followup-entry:' + options.projectId + ':' + entry.sourceReference;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (await store.read(item)) return;
      const head = await store.read(key);
      const ok = await store.commitRequestClaims([
        {
          key,
          expected: head?.revision || 0,
          data: { last: item, count: (head?.data.count || 0) + 1 },
        },
        {
          key: item,
          expected: 0,
          data: {
            previous: head?.data.last || '',
            subject: entry.subject,
            from: entry.from,
            receivedAt: entry.receivedAt,
            messageIds: entry.messageIds,
            threadId: entry.threadId,
            noteId: entry.noteId,
            issueId: entry.issueId,
            filePages: entry.filePages,
          },
        },
      ]);
      if (ok) return;
    }
    throw Error('Another thread updated this ticket. Retry the follow-up.');
  }
  async function ensureFollowup(options, jobKey, job) {
    const data = job.data;
    if (data.noteId) return { job };
    const destination = {
      projectId: options.projectId,
      issueId: data.issueId,
      targetKey: data.targetKey,
      marker: data.marker,
      sourceReference: data.sourceReference,
      assertActive: () => assertActive(options),
    };
    let noteId;
    if (data.commentAttempt) {
      noteId = await jira.findFollowup(destination);
      if (!noteId)
        return {
          waiting: {
            kind: 'comment',
            ref: jobKey,
            marker: data.marker,
            issueId: data.issueId,
            sourceReference: data.sourceReference,
            confirmationId: data.commentAttempt,
            reason:
              'Check the linked Jira ticket for the email follow-up reference before allowing a retry.',
          },
        };
    } else {
      job = await save(store, jobKey, job, { ...data, commentAttempt: randomUUID() });
      try {
        await assertActive(options);
        noteId = await jira.addFollowup({ ...destination, message: data });
      } catch (error) {
        if (error.beforeWrite || error.inactive || error.definitiveRejection)
          await save(store, jobKey, job, { ...job.data, commentAttempt: null });
        throw error;
      }
    }
    requireThat(/^\d+$/.test(noteId), 'Jira returned an incomplete follow-up comment receipt.');
    return { job: await save(store, jobKey, job, { ...job.data, noteId: String(noteId) }) };
  }
  async function saveDeliveries(options, messageIds, target) {
    // Bound each transaction and avoid two sequential KVS requests for every approved native message.
    for (let start = 0; start < messageIds.length; start += 15) {
      const keys = messageIds.slice(start, start + 15).map((id) => delivery(options, id));
      const records = await Promise.all(keys.map((key) => store.read(key)));
      const writes = [];
      for (const [index, saved] of records.entries()) {
        if (!saved) writes.push({ key: keys[index], expected: 0, data: target });
        else
          requireThat(
            saved.data.issueId === target.issueId,
            'Review competing Jira references for this native email.',
          );
      }
      if (writes.length)
        requireThat(
          await store.commitRequestClaims(writes),
          'The native email delivery changed. Retry the receipt.',
        );
    }
  }
  async function removeReviewed(options, marker) {
    return updateHeldMail(store, options.projectId, options.connectionId, async (previous) => {
      await assertActive(options);
      return { held: previous.filter((item) => item.marker !== marker) };
    });
  }
  async function markProcessed(options, threadKey, threadReceipt, jobKey, job) {
    const data = job.data;
    // Persist delivery receipts before the idempotent provider call. Do not infer the snapshot again after Jira commits.
    await saveDeliveries(options, data.messageIds, {
      job: jobKey,
      issueId: data.issueId,
      issueKey: data.issueKey,
    });
    try {
      await assertActive(options);
      await options.source.markProcessing({ id: data.threadId, messageIds: data.messageIds });
    } catch (error) {
      if (error.inactive || error.code === 'mail_tags_changed') throw error;
      return {
        screening: {
          stage: 'labels',
          reason: 'Jira is saved. The next poll will retry the Processing tag.',
        },
      };
    }
    if (threadReceipt.data.reviewedJob) await removeReviewed(options, data.marker);
    await save(store, threadKey, threadReceipt, {
      ...threadReceipt.data,
      activeJob: null,
      reviewedJob: null,
    });
    return { decision: data.decision, ...(data.hasMore && { more: true }) };
  }
  async function commitJob(options, threadKey, threadReceipt, jobKey, job, state, reason) {
    const issueId = threadReceipt.data.issueId || threadReceipt.data.existingIssueId,
      issueKey = threadReceipt.data.issueKey || threadReceipt.data.existingIssueKey;
    requireThat(
      validIssue(issueId, issueKey),
      'A confirmed Jira ticket is required before applying the Processing tag.',
    );
    const decision = { state, issueKey, ...(reason && { reason }) };
    job = await save(store, jobKey, job, {
      ...job.data,
      state: 'committed',
      issueId,
      issueKey,
      decision,
      bodyExcerpt: '',
    });
    return markProcessed(options, threadKey, threadReceipt, jobKey, job);
  }
  async function holdForOffice(
    options,
    threadKey,
    threadReceipt,
    receipt,
    reason,
    reviewId,
    issueKey,
  ) {
    const held = {
      marker: receipt.marker,
      subject: receipt.subject,
      receivedAt: receipt.receivedAt,
      reason,
      ...(issueKey && { issueKey }),
    };
    await updateHeldMail(store, options.projectId, options.connectionId, async (previous) => {
      await assertActive(options);
      return {
        held: [held, ...previous.filter((entry) => entry.marker !== receipt.marker)]
          .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
          .slice(0, 20),
      };
    });
    const already = threadReceipt?.data.reviewedJob === reviewId;
    await save(store, threadKey, threadReceipt, {
      ...threadReceipt?.data,
      projectId: options.projectId,
      marker: receipt.marker,
      reviewedJob: reviewId,
      activeJob: null,
      state: 'review',
    });
    return already ? {} : { decision: { state: 'review', reason } };
  }
  async function adoptHistoricalDelivery(options, threadKey, threadReceipt, marker, snapshot) {
    const claims = await Promise.all(
      snapshot.messageIds.map(async (nativeId) => {
        const digest = hash(options.projectId, options.provider, options.mailboxId, nativeId);
        const oldKey = receiptKey(options.projectId, digest);
        const old = (await store.read(oldKey))?.data;
        if (
          !old ||
          old.projectId !== options.projectId ||
          old.marker !== 'appraise-mail-' + digest ||
          (old.mailboxId && old.mailboxId !== options.mailboxId) ||
          (old.provider && old.provider !== options.provider) ||
          (old.messageId && old.messageId !== nativeId)
        )
          return null;
        const issueId = old.issueId || old.existingIssueId,
          issueKey = old.issueKey || old.existingIssueKey;
        if (
          ['enrolled', 'triage', 'duplicate'].includes(old.state) &&
          validIssue(issueId, issueKey)
        )
          return { nativeId, issueId, issueKey };
        return old.issueId || old.createAttempt || old.existingIssueId
          ? { unresolved: true }
          : null;
      }),
    );
    const history = claims.filter(Boolean);
    if (!history.length) return null;
    const destinations = new Set(history.map(({ issueId, issueKey }) => issueId + ':' + issueKey));
    if (history.some((claim) => claim.unresolved) || destinations.size !== 1) {
      return holdForOffice(
        options,
        threadKey,
        threadReceipt,
        { marker, subject: line(snapshot.subject, 500), receivedAt: snapshot.receivedAt },
        'Check the earlier Jira receipts for this approved thread before opening a valuation.',
        hash(snapshot.messageIds),
      );
    }
    const { issueId, issueKey } = history[0];
    await jira.inspectTarget(options.projectId, issueId, issueKey);
    const nativeIds = history.map((claim) => claim.nativeId);
    const already = threadReceipt?.data.existingIssueId === issueId;
    if (!already)
      threadReceipt = await save(store, threadKey, threadReceipt, {
        ...threadReceipt?.data,
        projectId: options.projectId,
        provider: options.provider,
        mailboxId: options.mailboxId,
        threadId: snapshot.id,
        marker,
        folder: READY_LABEL,
        state: 'duplicate',
        existingIssueId: issueId,
        existingIssueKey: issueKey,
      });
    // Copy the old confirmed delivery identity before marking it. A response loss can only retry the same native IDs.
    await saveDeliveries(options, nativeIds, { issueId, issueKey });
    await assertActive(options);
    await options.source.markProcessing({ id: snapshot.id, messageIds: nativeIds });
    return {
      ...(!already && { decision: { state: 'duplicate', issueKey } }),
      ...(snapshot.more || nativeIds.length < snapshot.messageIds.length ? { more: true } : {}),
    };
  }
  async function processThread(options, id, budget) {
    const digest = hash('ready-thread', options.projectId, options.provider, options.mailboxId, id),
      marker = 'appraise-mail-' + digest,
      key = receiptKey(options.projectId, digest);
    let threadReceipt = await store.read(key),
      jobKey = threadReceipt?.data.activeJob,
      job = jobKey && (await store.read(jobKey));
    if (job?.data.state === 'committed')
      return markProcessed(options, key, threadReceipt, jobKey, job);
    // Finish the exact snapshot whose Jira outcome is already durable, even when the office subsequently edits its labels.
    if (
      job?.data.kind === 'initial' &&
      ['triage', 'enrolled', 'duplicate'].includes(threadReceipt.data.state)
    )
      return commitJob(
        options,
        key,
        threadReceipt,
        jobKey,
        job,
        threadReceipt.data.state,
        threadReceipt.data.reasons?.[0],
      );
    if (job?.data.kind === 'followup' && (job.data.noteId || job.data.commentAttempt)) {
      const recovered = await ensureFollowup(options, jobKey, job);
      if (recovered.waiting) return recovered;
      await recordFollowup(options, recovered.job);
      return commitJob(options, key, threadReceipt, jobKey, recovered.job, 'followup');
    }
    if (threadReceipt?.data.createAttempt && !threadReceipt.data.issueId) {
      await assertActive(options);
      const reconciled = await ensureIssue(options, key, threadReceipt);
      if (!reconciled.record) return reconciled;
      threadReceipt = reconciled.record;
    }
    const snapshot = await readySnapshot(options.source, id, options.isActive, budget.until);
    if (job && (!snapshot || !job.data.messageIds.every((v) => snapshot.messageIds.includes(v)))) {
      if (!threadReceipt.data.issueId) await releasePreflight(options, key, marker, threadReceipt);
      await save(store, key, threadReceipt, {
        ...threadReceipt.data,
        activeJob: null,
        ...(threadReceipt.data.issueId &&
          job.data.kind === 'initial' &&
          threadReceipt.data.state === 'importing' && {
            state: 'held',
            screeningDecision: 'withdrawn',
            reasons: ['Office approval changed before the email import completed.'],
          }),
      });
      return snapshot?.messageIds.length ? { more: true } : {};
    }
    if (!snapshot) {
      if (threadReceipt?.data.reviewedJob) await removeReviewed(options, marker);
      return {};
    }
    if (
      job &&
      !job.data.hasMore &&
      snapshot.messageIds.some((nativeId) => !job.data.messageIds.includes(nativeId))
    ) {
      job = await save(store, jobKey, job, { ...job.data, hasMore: true });
    }
    if (!job) {
      const deliveries = await Promise.all(
        snapshot.messageIds.map((native) => store.read(delivery(options, native))),
      );
      const deliveredIds = snapshot.messageIds.filter((_, i) => deliveries[i]);
      if (deliveredIds.length) {
        await assertActive(options);
        try {
          await options.source.markProcessing({ id, messageIds: deliveredIds });
        } catch (error) {
          if (error.inactive || error.code === 'mail_tags_changed') throw error;
          return {
            screening: { stage: 'labels', reason: 'The next poll will retry the Processing tag.' },
          };
        }
        return deliveredIds.length < snapshot.messageIds.length || snapshot.more
          ? { more: true }
          : {};
      }
      if (!threadReceipt || (!threadReceipt.data.issueId && !threadReceipt.data.existingIssueId)) {
        const priorConfirmation = await adoptHistoricalDelivery(
          options,
          key,
          threadReceipt,
          marker,
          snapshot,
        );
        if (priorConfirmation) return priorConfirmation;
      }
      ({ threadReceipt, job, jobKey } = await prepareJob(
        options,
        threadReceipt,
        key,
        marker,
        snapshot,
      ));
      if (job.data.state === 'committed')
        return markProcessed(options, key, threadReceipt, jobKey, job);
    }
    if (job.data.kind === 'followup') {
      const issueId = threadReceipt.data.issueId || threadReceipt.data.existingIssueId,
        targetKey = threadReceipt.data.issueKey || threadReceipt.data.existingIssueKey;
      requireThat(validIssue(issueId, targetKey), 'Verify the recorded Jira thread target.');
      if (!job.data.issueId)
        job = await save(store, jobKey, job, {
          ...job.data,
          issueId,
          issueKey: targetKey,
          targetKey,
        });
      const files = await importOriginals(options, jobKey, job, budget);
      if (files.more || files.waiting) return files;
      const noted = await ensureFollowup(options, jobKey, job);
      if (noted.waiting) return noted;
      job = noted.job;
      await recordFollowup(options, job);
      return commitJob(options, key, threadReceipt, jobKey, job, 'followup');
    }
    if (threadReceipt.data.existingIssueId)
      return commitJob(options, key, threadReceipt, jobKey, job, 'duplicate');
    if (['triage', 'enrolled'].includes(threadReceipt.data.state))
      return commitJob(options, key, threadReceipt, jobKey, job, threadReceipt.data.state);
    if (!threadReceipt.data.issueId) {
      if (!identity?.screen || !identity.bind) return waitingForIdentity();
      let match;
      await assertActive(options);
      try {
        match = await identity.screen({
          projectId: options.projectId,
          intake: job.data.intake,
          owner: marker,
          isActive: options.isActive,
        });
      } catch (error) {
        if (error.inactive) throw error;
        return waitingForIdentity();
      }
      await assertActive(options);
      if (
        (match?.state === 'duplicate' || (match?.state === 'new' && match.issueId)) &&
        validIssue(match.issueId, match.issueKey)
      ) {
        await jira.inspectTarget(options.projectId, match.issueId, match.issueKey);
        threadReceipt = await save(store, key, threadReceipt, {
          ...threadReceipt.data,
          state: 'duplicate',
          existingIssueId: match.issueId,
          existingIssueKey: match.issueKey,
        });
        return commitJob(options, key, threadReceipt, jobKey, job, 'duplicate');
      }
      if (match?.state === 'review') {
        const reason =
          line(match.reason, 300) || 'Compare this approved request with the existing valuation.';
        return holdForOffice(
          options,
          key,
          threadReceipt,
          job.data,
          reason,
          jobKey,
          validIssue(match.issueId, match.issueKey) ? match.issueKey : '',
        );
      }
      if (match?.state !== 'new' || match.issueId) return waitingForIdentity();
      const reasons = [...job.data.reasons];
      if (match.weak)
        reasons.push(
          line(match.reason, 300) || 'Confirm the request identity before opening a case.',
        );
      const {
        subject,
        from,
        receivedAt,
        messageId,
        messageIds,
        bodyExcerpt,
        truncated,
        intake,
        filePages,
      } = job.data;
      threadReceipt = await save(store, key, threadReceipt, {
        ...threadReceipt.data,
        subject,
        from,
        receivedAt,
        messageId,
        messageIds,
        bodyExcerpt,
        truncated,
        intake,
        filePages,
        state: 'importing',
        reasons,
        officeOwner: options.ownerId,
        workType: options.config.workType,
        ...(match.reservation && { reservation: match.reservation }),
      });
    }
    const created = await ensureIssue(options, key, threadReceipt);
    if (!created.record) return created;
    threadReceipt = created.record;
    if (!(await bindExisting(options, threadReceipt.data))) return waitingForIdentity();
    const files = await importOriginals(options, key, threadReceipt, budget);
    if (files.more || files.waiting) return files;
    const reasons = [...threadReceipt.data.reasons];
    if (files.incomplete) reasons.push('Review the original attachments marked unavailable.');
    if (!options.config.locations && !options.config.offices.includes(threadReceipt.data.officeOwner))
      reasons.push('Choose an active office owner.');
    if (!reasons.length) {
      await assertActive(options);
      await jira.inspect(options.projectId, threadReceipt.data.issueId, marker);
      await assertActive(options);
      const result = await enroll({
        projectId: options.projectId,
        issueId: threadReceipt.data.issueId,
        ownerId: threadReceipt.data.officeOwner,
        intake: threadReceipt.data.intake,
      });
      if (result?.triageReason) reasons.push(line(result.triageReason, 400));
    }
    const exists =
      reasons.length &&
      (await (store.summary || store.read)(
        'case:' + options.projectId + ':' + threadReceipt.data.issueId,
      ));
    const state = reasons.length && !exists ? 'triage' : 'enrolled';
    if (state === 'triage') {
      await assertActive(options);
      await jira.arrangeTriage({
        projectId: options.projectId,
        issueId: threadReceipt.data.issueId,
        marker,
        statusId: options.config.mapping['New request'],
        assertActive: () => assertActive(options),
      });
    }
    threadReceipt = await save(store, key, threadReceipt, {
      ...threadReceipt.data,
      state,
      reasons,
      bodyExcerpt: '',
    });
    return commitJob(options, key, threadReceipt, jobKey, job, state, reasons[0]);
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
        ['importing', 'prepared'].includes(record.data.state),
      'Invalid mail reconciliation.',
    );
    if (wait.kind === 'issue') {
      requireThat(
        record.data.createAttempt === confirmationId && !record.data.issueId,
        'Refresh the ticket receipt.',
      );
      if (!(await jira.findIssue(projectId, marker))) {
        requireThat(await isActive(), 'Reconnect the mailbox first.');
        const reset = await save(store, wait.ref, record, { ...record.data, createAttempt: false });
        await releasePreflight({ projectId, isActive }, wait.ref, marker, reset);
      }
    } else if (wait.kind === 'comment') {
      const receipt = record.data;
      requireThat(
        receipt.kind === 'followup' &&
          receipt.issueId === wait.issueId &&
          receipt.commentAttempt === confirmationId &&
          receipt.sourceReference === wait.sourceReference,
        'Refresh the follow-up receipt.',
      );
      const found = await jira.findFollowup({
        projectId,
        issueId: wait.issueId,
        targetKey: receipt.targetKey,
        marker,
        sourceReference: wait.sourceReference,
      });
      if (!found) {
        requireThat(await isActive(), 'Reconnect the mailbox first.');
        await save(store, wait.ref, record, { ...receipt, commentAttempt: null });
      }
    } else {
      requireThat(
        wait.kind === 'attachment' &&
          record.data.issueId === wait.issueId &&
          record.data.filePages.includes(wait.pageKey),
        'Invalid attachment receipt.',
      );
      const page = await store.read(wait.pageKey);
      const file = page.data.rows[wait.index];
      requireThat(
        file?.status === 'uploading' && file.uploadAttempt === confirmationId,
        'Refresh the attachment receipt.',
      );
      if (
        !(await jira.findAttachment({
          projectId,
          issueId: wait.issueId,
          targetKey: record.data.targetKey,
          marker,
          descriptor: file,
        }))
      ) {
        requireThat(await isActive(), 'Reconnect the mailbox first.');
        const rows = [...page.data.rows];
        rows[wait.index] = { ...file, status: 'pending' };
        await save(store, wait.pageKey, page, { rows });
      }
    }
    await save(store, key, cursor, { ...cursor.data, waiting: null });
    return true;
  }
  const poll = makeReadyPoll({ store, now, processThread, generationKey, hash, save });
  return {
    poll,
    confirmAbsent,
    provenance: (projectId, issueId) => readMailProvenance(store, projectId, issueId),
  };
}
