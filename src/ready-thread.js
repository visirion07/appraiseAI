import { requireThat } from './model.js';
import { currentMailBody } from './mail-text.js';

// Providers page the approved native messages inside one conversation. Never read a reply solely because its thread was tagged.
export async function readySnapshot(source, id, isActive, deadline) {
  const messageIds = [],
    attachments = [],
    bodyParts = [];
  let more = false,
    firstPage,
    bodyTruncated = false;
  do {
    if (!(await isActive()))
      throw Object.assign(Error('Mailbox connection changed.'), { inactive: true });
    const page = await source.getReadyThread({ id, excludeMessageIds: [...messageIds] });
    requireThat(page && page.id === id, 'The mailbox returned a different thread.');
    if (page.eligible !== true) break;
    requireThat(
      Array.isArray(page.messageIds) &&
        page.messageIds.length > 0 &&
        page.messageIds.length <= 100 &&
        page.messageIds.every(
          (messageId) =>
            typeof messageId === 'string' &&
            messageId &&
            messageId.length <= 2048 &&
            !messageIds.includes(messageId),
        ) &&
        new Set(page.messageIds).size === page.messageIds.length,
      'Invalid Ready message snapshot.',
    );
    const originals = page.attachments || [];
    requireThat(
      Array.isArray(originals) &&
        originals.length <= 500 &&
        originals.every(
          (attachment) =>
            page.messageIds.includes(attachment.sourceMessageId) ||
            (!attachment.sourceMessageId && page.messageIds.length === 1),
        ),
      'Verify which approved message owns each original.',
    );
    if (
      messageIds.length &&
      (messageIds.length + page.messageIds.length > 100 ||
        attachments.length + originals.length > 500 ||
        Buffer.byteLength(JSON.stringify([...messageIds, ...page.messageIds])) > 100000)
    ) {
      more = true;
      break;
    }
    if (!firstPage) firstPage = page;
    messageIds.push(...page.messageIds);
    attachments.push(
      ...originals.map((attachment) => ({
        ...attachment,
        sourceMessageId: attachment.sourceMessageId || page.messageIds[0],
      })),
    );
    if (Array.isArray(page.messages) && page.messages.length) {
      requireThat(
        page.messages.length === page.messageIds.length &&
          new Set(page.messages.map((message) => message.id)).size === page.messageIds.length &&
          page.messages.every((message) => page.messageIds.includes(message.id)),
        'Ready message metadata did not match its snapshot.',
      );
      for (const message of page.messages) {
        bodyParts.push(currentMailBody(message.body));
        bodyTruncated ||= Boolean(message.bodyTruncated);
      }
    } else bodyParts.push(currentMailBody(page.body));
    bodyTruncated ||= Boolean(page.bodyTruncated);
    more = page.more === true;
  } while (more && messageIds.length < 100 && attachments.length < 500 && Date.now() < deadline);
  if (!messageIds.length) return null;
  requireThat(
    new Set(attachments.map((attachment) => attachment.id)).size === attachments.length,
    'The mailbox returned repeated original file IDs.',
  );
  const body = bodyParts.join('\n'),
    received = Date.parse(firstPage.receivedAt);
  return {
    id,
    messageIds,
    attachments,
    subject: firstPage.subject || '',
    from: firstPage.from || '',
    receivedAt: Number.isFinite(received) ? new Date(received).toISOString() : '',
    body,
    bodyTruncated,
    more,
  };
}
