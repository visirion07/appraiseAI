import React, { useEffect, useId, useState } from 'react';
import { call, openPath } from 'appraise-host';
import { Button, Input, Link, Notice, personLabel, personLabels } from './shared.jsx';

import { READY_LABEL, PROCESSING_LABEL, TAGGED_WORKFLOW } from '../src/mail-tags.js';

const providers = { google: 'Google Gmail', microsoft: 'Microsoft 365' };
function dateTime(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms)
    ? new Date(ms).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : '';
}
function sourceLabel(provider, folder) {
  if (folder === READY_LABEL) return ['Office tag', READY_LABEL];
  if (provider === 'google' && folder?.startsWith('to:'))
    return ['Recipient address', folder.slice(3)];
  return [provider === 'google' ? 'Gmail label' : 'Mail folder', folder];
}
function MailAccess({ provider }) {
  return (
    <p>
      {provider === 'google'
        ? 'Google grants Gmail read and modify access across the selected mailbox.'
        : 'Microsoft grants Mail.ReadWrite across the selected mailbox.'}{' '}
      The app reads messages marked <strong>{READY_LABEL}</strong> and adds{' '}
      <strong>{PROCESSING_LABEL}</strong> after Jira records the intake. You can connect a dedicated
      office mailbox.
    </p>
  );
}
function consentLink(name, address) {
  const url = new URL(address);
  const host = name === 'google' ? 'accounts.google.com' : 'login.microsoftonline.com';
  if (
    url.protocol !== 'https:' ||
    url.hostname !== host ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw Error('The mailbox provider returned an invalid consent URL.');
  }
  return url.href;
}
function MailRecovery({ waiting, projectId, recover }) {
  const [checked, setChecked] = useState('');
  const kind = waiting.kind || (waiting.issueId ? 'attachment' : 'issue');
  const file = kind === 'attachment';
  const item = kind === 'comment' ? 'follow-up comment' : file ? 'attachment' : 'ticket';
  const validMarker =
    /^appraise-mail-[a-f0-9]{64}$/.test(waiting.marker) && /^\d+$/.test(projectId);
  const knownIssue = /^\d+$/.test(waiting.issueId || '');
  return (
    <div className="source">
      <h3>Check the Jira receipt</h3>
      <p>{waiting.reason}</p>
      {validMarker && (
        <Link
          to={
            '/issues/?jql=' +
            encodeURIComponent(
              'project = ' +
                projectId +
                (knownIssue
                  ? ' AND id = ' + waiting.issueId
                  : ' AND labels = "' + waiting.marker + '"'),
            )
          }
        >
          Find the ticket in Jira
        </Link>
      )}
      <dl>
        <dt>Receipt label</dt>
        <dd>
          <code>{waiting.marker}</code>
        </dd>
        {file && (
          <>
            <dt>Original attachment</dt>
            <dd>{waiting.originalName}</dd>
            <dt>Look for this Jira filename</dt>
            <dd>{waiting.jiraFilename}</dd>
          </>
        )}
      </dl>
      {kind === 'comment' && (
        <p>
          Look for <code>{waiting.sourceReference}</code> in the ticket's comments.
        </p>
      )}
      <p>If the {item} is already in Jira, select Poll now to pick up its receipt.</p>
      <label className="check">
        <input
          type="checkbox"
          checked={checked === waiting.confirmationId}
          onChange={(e) => setChecked(e.target.checked ? waiting.confirmationId : '')}
        />
        I checked Jira and the {item} with this reference is absent.
      </label>
      <Button
        disabled={!waiting.confirmationId || checked !== waiting.confirmationId}
        onClick={() =>
          recover({
            marker: waiting.marker,
            confirmationId: waiting.confirmationId,
            confirmed: true,
          })
        }
      >
        Allow retry
      </Button>
    </div>
  );
}
const outcomes = {
  idle: 'Up to date',
  progress: 'More mail to process',
  complete: 'Polling window completed',
  busy: 'Poll already in progress',
  screening: 'Intake waiting to retry',
  waiting: 'Waiting for Jira',
  inactive: 'Connection inactive',
  error: 'Poll failed',
  reconnect: 'Reconnect required',
  ownerRequired: 'Office assignee needs updating',
};
const decisionLabels = {
  followup: 'Follow-ups added to existing tickets',
  duplicate: 'Existing valuation found',
  review: 'Possible duplicate held',
  triage: 'Sent to office triage',
  enrolled: 'Valuation opened',
};
function PollStatus({ status, projectId, recover }) {
  const { progress, lastRun } = status;
  if (!progress && !lastRun) return null;
  const lastDecision = progress?.lastDecision;
  return (
    <>
      <h3>Polling activity</h3>
      <dl>
        {lastRun && (
          <>
            <dt>Last poll</dt>
            <dd>
              {dateTime(lastRun.at)} · {outcomes[lastRun.status] || lastRun.status}
            </dd>
            {lastRun.message && (
              <>
                <dt>Last result</dt>
                <dd>{lastRun.message}</dd>
              </>
            )}
          </>
        )}
        {progress && (
          <>
            <dt>Processed through</dt>
            <dd>{dateTime(progress.cursor)}</dd>
            <dt>Intake results recorded</dt>
            <dd>{progress.processed}</dd>
            {Object.entries(decisionLabels).map(([key, label]) =>
              progress.outcomes?.[key] > 0 ? (
                <React.Fragment key={key}>
                  <dt>{label}</dt>
                  <dd>{progress.outcomes[key]}</dd>
                </React.Fragment>
              ) : null,
            )}
            {lastDecision && decisionLabels[lastDecision.state] && (
              <>
                <dt>Latest intake</dt>
                <dd>
                  {decisionLabels[lastDecision.state]}
                  {lastDecision.reason && ' · ' + lastDecision.reason}
                  {/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(lastDecision.issueKey || '') && (
                    <>
                      {' '}
                      · <Link to={'/browse/' + lastDecision.issueKey}>{lastDecision.issueKey}</Link>
                    </>
                  )}
                </dd>
              </>
            )}
            {progress.screening && (
              <>
                <dt>Pending step</dt>
                <dd>
                  {progress.screening.reason || 'The next poll will resume this conversation.'}
                </dd>
              </>
            )}
            {progress.windowEnd && (
              <>
                <dt>Current window ends</dt>
                <dd>{dateTime(progress.windowEnd)}</dd>
              </>
            )}
          </>
        )}
      </dl>
      {progress?.held?.length > 0 && (
        <details className="source">
          <summary>Possible duplicates to review ({progress.held.length})</summary>
          <p>
            Find the original message by subject in the connected mailbox and compare the request
            references.
          </p>
          <ul>
            {progress.held.map((item) => (
              <li key={item.marker}>
                {item.subject || 'Untitled email'} · {dateTime(item.receivedAt)}
                {item.reason && <span> · {item.reason}</span>}
                {/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(item.issueKey || '') && (
                  <>
                    {' '}
                    · <Link to={'/browse/' + item.issueKey}>{item.issueKey}</Link>
                  </>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {status.connected && progress?.waiting && (
        <MailRecovery waiting={progress.waiting} projectId={projectId} recover={recover} />
      )}
    </>
  );
}
export function Mailbox({ ws, run, configure }) {
  const shared = Boolean(ws.config.locations);
  const callbackId = useId();
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [names, setNames] = useState(null);
  const [provider, setProvider] = useState('');
  const [ownerId, setOwner] = useState('');
  const [consent, setConsent] = useState(null);

  useEffect(() => {
    let live = true;
    run(async () => {
      try {
        const [data, users] = await Promise.all([
          call('mailboxStatus'),
          shared ? [] : call('people', { roster: 'offices' }).catch(() => []),
        ]);
        if (live) {
          setStatus(data);
          setNames(personLabels(users));
        }
      } finally {
        if (live) setLoading(false);
      }
    });
    return () => {
      live = false;
    };
  }, [ws.projectId, ws.configRevision, ws.actor, run]);

  function acceptStatus(data) {
    setStatus(data);
    if (!data.pending) setConsent(null);
  }
  const action = (method, args = {}) => run(async () => acceptStatus(await call(method, args)));
  const connectedOrPending =
    status && (status.connected || status.pending || status.needsReconnect);
  const credentialPrefix = provider === 'google' ? 'APPRAISE_GOOGLE' : 'APPRAISE_MICROSOFT';
  const connect = () =>
    run(async () => {
      const request = await call('mailboxConnect', {
        provider,
        ownerId: shared ? '' : ownerId,
        workflow: TAGGED_WORKFLOW,
      });
      const url = consentLink(provider, request.url);
      setConsent({ url, expiresAt: request.expiresAt });
      const next = await call('mailboxStatus');
      acceptStatus(next);
      if (!next.pending || next.provider !== provider || (!shared && next.ownerId !== ownerId)) {
        throw Error('The mailbox settings changed. Refresh the mailbox status before connecting.');
      }
      await openPath(url);
    });
  return (
    <section className="panel">
      <div className="between">
        <h2>Mailbox intake</h2>
        <Button onClick={() => action('mailboxStatus')}>Refresh mailbox status</Button>
      </div>
      {!status ? (
        <p>
          {loading
            ? 'Loading mailbox settings…'
            : 'Refresh mailbox status to load the connection settings.'}
        </p>
      ) : (
        <>
          {status.previewMessage && <Notice>{status.previewMessage}</Notice>}
          <p role="status">
            {status.connected
              ? 'Mailbox intake is connected.'
              : status.pending
                ? 'Waiting for mailbox consent.'
                : status.needsReconnect
                  ? 'Mailbox authorization needs renewal.'
                  : 'Mailbox intake is off.'}
          </p>
          <p>
            {shared && 'One firm mailbox serves all office locations. '}
            In the office mailbox, tag an email or a conversation <strong>{READY_LABEL}</strong>{' '}
            when the instruction is complete. Every five minutes, the app checks newly tagged mail.
            The tagged messages in one conversation go to the same Jira ticket. A later tagged reply
            updates that ticket.
          </p>
          {!ws.config.offices.length && (
            <Notice>
              Choose who will receive new email tickets. In Configuration → Team permissions, add
              that person to Office intake and select Test and activate.
              <Button kind="link" onClick={configure}>
                Open configuration
              </Button>
            </Notice>
          )}
          {connectedOrPending ? (
            <>
              <dl>
                <dt>Provider</dt>
                <dd>{providers[status.provider] || status.provider}</dd>
                {status.mailboxAddress && (
                  <>
                    <dt>Connected mailbox</dt>
                    <dd>{status.mailboxAddress}</dd>
                  </>
                )}
                <dt>Office tag</dt>
                <dd>{READY_LABEL}</dd>
                <dt>Added after intake</dt>
                <dd>{PROCESSING_LABEL}</dd>
                <dt>{shared ? 'Routing' : 'Office assignee'}</dt>
                <dd>{shared ? 'Shared intake for all offices' : personLabel(names, status.ownerId)}</dd>
                {status.connectedAt && (
                  <>
                    <dt>Connected</dt>
                    <dd>{dateTime(status.connectedAt)}</dd>
                  </>
                )}
              </dl>
              {status.provider && <MailAccess provider={status.provider} />}
              {status.pending && (
                <Notice>
                  Finish consent with your provider, then refresh the mailbox status in Jira.
                  {consent && Date.parse(consent.expiresAt) > Date.now() && (
                    <Button kind="link" onClick={() => run(() => openPath(consent.url))}>
                      Open provider consent
                    </Button>
                  )}
                </Notice>
              )}
              {status.needsReconnect && (
                <Notice warn>
                  Disconnect the old grant and reconnect to allow the app to mark messages as
                  processing.
                </Notice>
              )}
              <div className="actions">
                {status.connected && (
                  <Button kind="primary" onClick={() => action('mailboxPoll')}>
                    Poll now
                  </Button>
                )}
                <Button onClick={() => action('mailboxDisconnect')}>Disconnect mailbox</Button>
              </div>
              <PollStatus
                status={status}
                projectId={ws.projectId}
                recover={(args) => action('mailboxConfirmAbsent', args)}
              />
            </>
          ) : status.previewMessage ? null : (
            <>
              <div className="grid">
                <Input
                  label="Mailbox provider"
                  value={provider}
                  options={[
                    { value: '', label: 'Select a provider' },
                    ...Object.entries(providers).map(([value, label]) => ({ value, label })),
                  ]}
                  onChange={setProvider}
                />
                {!shared && <Input
                  label="Office assignee"
                  value={ownerId}
                  options={[
                    { value: '', label: 'Select an office user' },
                    ...ws.config.offices.map((id) => ({
                      value: id,
                      label: personLabel(names, id),
                    })),
                  ]}
                  onChange={setOwner}
                />}
              </div>
              {provider && <MailAccess provider={provider} />}
              {provider && !status.ready?.[provider] && (
                <Notice>
                  The app owner can enable {providers[provider]} by setting{' '}
                  <code>{credentialPrefix}_CLIENT_ID</code> and the encrypted{' '}
                  <code>{credentialPrefix}_CLIENT_SECRET</code> in Forge. Register the redirect URL
                  below.
                </Notice>
              )}
              <Button
                kind="primary"
                disabled={!status.ready?.[provider] || (!shared && !ws.config.offices.includes(ownerId))}
                onClick={connect}
              >
                Connect mailbox
              </Button>
            </>
          )}
          {!status.previewMessage && (
            <>
              <h3>OAuth setup</h3>
              <p>
                Register this redirect URL in the provider’s OAuth client for this Forge
                environment.
              </p>
              <div className="control">
                <label htmlFor={callbackId}>OAuth redirect URL</label>
                <input
                  id={callbackId}
                  readOnly
                  value={status.callbackUrl || ''}
                  placeholder="Redirect URL unavailable"
                  onFocus={(e) => e.target.select()}
                />
              </div>
              <dl>
                {Object.entries(providers).map(([key, label]) => (
                  <React.Fragment key={key}>
                    <dt>{label}</dt>
                    <dd>
                      {status.ready?.[key]
                        ? 'OAuth client configured'
                        : 'OAuth client credentials needed in Forge'}
                    </dd>
                  </React.Fragment>
                ))}
              </dl>
            </>
          )}
        </>
      )}
    </section>
  );
}

function MailFiles({ files }) {
  if (!files?.length) return null;
  return (
    <ul>
      {files.map((file) => (
        <li key={file.providerId}>
          {file.jiraAttachmentId && /^\d+$/.test(file.jiraAttachmentId) ? (
            <Link to={'/rest/api/3/attachment/content/' + file.jiraAttachmentId}>
              {file.originalName}
            </Link>
          ) : (
            file.originalName
          )}
          {' · ' + file.status}
          {file.reason && ' · ' + file.reason}
        </li>
      ))}
    </ul>
  );
}

export function MailOrigin({ mail }) {
  const [source, value] = sourceLabel(mail.provider, mail.folder);
  return (
    <details className="panel">
      <summary>
        {mail.threadId && mail.state !== 'followup'
          ? 'Intake conversation'
          : mail.messageId
            ? 'Original intake email'
            : 'Email follow-ups'}
      </summary>
      {mail.state !== 'followup' && (mail.threadId || mail.messageId) && (
        <>
          <dl>
            <dt>Subject</dt>
            <dd>{mail.subject}</dd>
            <dt>Sender</dt>
            <dd>{mail.from}</dd>
            <dt>Received</dt>
            <dd>{dateTime(mail.receivedAt)}</dd>
            <dt>Provider</dt>
            <dd>{providers[mail.provider] || mail.provider}</dd>
            <dt>{source}</dt>
            <dd>{value}</dd>
            {mail.threadId && (
              <>
                <dt>Conversation ID</dt>
                <dd>{mail.threadId}</dd>
              </>
            )}
            <dt>{mail.messageIds?.length ? 'Tagged messages' : 'Provider message ID'}</dt>
            <dd>{mail.messageIds?.length ? mail.messageIds.join(', ') : mail.messageId}</dd>
          </dl>
          <MailFiles files={mail.attachments} />
        </>
      )}
      {!!mail.followups?.length && (
        <>
          <h3>
            {mail.followupCount > mail.followups.length
              ? `Latest ${mail.followups.length} of ${mail.followupCount} tagged updates`
              : 'Tagged replies'}
          </h3>
          <ul>
            {mail.followups.map((reply) => (
              <li key={reply.noteId || reply.messageIds.join(',')}>
                <strong>{reply.subject || 'Follow-up'}</strong> · {reply.from} ·{' '}
                {dateTime(reply.receivedAt)}
                <MailFiles files={reply.attachments} />
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
