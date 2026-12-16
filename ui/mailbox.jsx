import React, { useEffect, useId, useState } from 'react';
import { call, openPath } from 'appraise-host';
import { Button, Input, Link, Notice, personLabel, personLabels } from './shared.jsx';

const providers = { google: 'Google Gmail', microsoft: 'Microsoft 365' };
const defaultFolder = { google: 'INBOX', microsoft: 'inbox' };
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
  if (provider === 'google' && folder?.startsWith('to:'))
    return ['Recipient address', folder.slice(3)];
  return [provider === 'google' ? 'Gmail label' : 'Mail folder', folder];
}
function GmailAccess({ byRecipient }) {
  return (
    <p>
      Google grants read-only access to the entire signed-in Gmail mailbox. appraise.ai imports only
      new messages{' '}
      {byRecipient ? 'delivered to the selected tagged recipient' : 'with the selected Gmail label'}
      . Your firm can connect a dedicated valuation mailbox to keep other mail outside this
      permission.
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
  const file = Boolean(waiting.issueId);
  const validMarker =
    /^appraise-mail-[a-f0-9]{64}$/.test(waiting.marker) && /^\d+$/.test(projectId);
  return (
    <div className="source">
      <h3>Check the Jira receipt</h3>
      <p>{waiting.reason}</p>
      {validMarker && (
        <Link
          to={
            '/issues/?jql=' +
            encodeURIComponent('project = ' + projectId + ' AND labels = "' + waiting.marker + '"')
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
      <p>
        If the {file ? 'attachment' : 'ticket'} is already in Jira, select Poll now to pick up its
        receipt.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={checked === waiting.confirmationId}
          onChange={(e) => setChecked(e.target.checked ? waiting.confirmationId : '')}
        />
        I checked Jira and the {file ? 'named attachment' : 'ticket with this receipt label'} is
        absent.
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
  screening: 'Checking matched email',
  waiting: 'Waiting for Jira',
  inactive: 'Connection inactive',
  error: 'Poll failed',
  reconnect: 'Reconnect required',
  ownerRequired: 'Office assignee needs updating',
};
const decisionLabels = {
  irrelevant: 'Unrelated mail skipped',
  uncertain: 'Relevance unclear',
  duplicate: 'Existing valuation found',
  review: 'Possible duplicate held',
  triage: 'Sent to office triage',
  enrolled: 'Valuation opened',
};
function ScreeningFlowSettings({ configured, projectId, projectKey, save }) {
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  async function submit() {
    if (await save(url.trim(), token.trim())) {
      setUrl('');
      setToken('');
    }
  }
  return (
    <details className="source">
      <summary>Rovo screening flow · {configured ? 'Configured' : 'Setup needed'}</summary>
      <p>
        Copy the incoming webhook URL and secret from this project's mail screening flow in Jira
        Automation. Use project ID <strong>{projectId}</strong> in both appraise.ai actions. Forge
        sends an empty notification when a matched email is ready for Rovo.
      </p>
      {projectKey && (
        <Link
          to={'/jira/software/projects/' + encodeURIComponent(projectKey) + '/settings/automation'}
        >
          Open project automation
        </Link>
      )}
      <Input label="Jira Automation webhook URL" value={url} type="url" onChange={setUrl} />
      <Input
        label="Jira Automation webhook secret"
        value={token}
        type="password"
        autoComplete="new-password"
        onChange={setToken}
      />
      <Button disabled={!url.trim() || !token.trim()} onClick={submit}>
        Save screening flow
      </Button>
    </details>
  );
}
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
            <dt>Messages processed</dt>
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
                <dt>Last email decision</dt>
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
                <dt>Pending check</dt>
                <dd>
                  {progress.screening.reason ||
                    (progress.screening.stage === 'rovo'
                      ? 'Waiting for the Mailbox Valuation Screener in Jira Automation.'
                      : 'Checking for an existing valuation.')}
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
  const callbackId = useId();
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [names, setNames] = useState(null);
  const [provider, setProvider] = useState('');
  const [googleSource, setGoogleSource] = useState('label');
  const [folder, setFolder] = useState('');
  const [recipient, setRecipient] = useState('');
  const [ownerId, setOwner] = useState('');
  const [consent, setConsent] = useState(null);

  useEffect(() => {
    let live = true;
    run(async () => {
      try {
        const [data, users] = await Promise.all([
          call('mailboxStatus'),
          call('people', { roster: 'offices' }).catch(() => []),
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
  const receiveByAddress = provider === 'google' && googleSource === 'recipient';
  const selectedFolder = receiveByAddress ? 'to:' + recipient.trim() : folder.trim();
  const targetReady = receiveByAddress
    ? /^[^+@\s]+\+[^+@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient.trim())
    : Boolean(selectedFolder);
  const connectedOrPending =
    status && (status.connected || status.pending || status.needsReconnect);
  const [activeSourceLabel, activeSource] = sourceLabel(status?.provider, status?.folder);
  const credentialPrefix = provider === 'google' ? 'APPRAISE_GOOGLE' : 'APPRAISE_MICROSOFT';
  const connect = () =>
    run(async () => {
      const request = await call('mailboxConnect', { provider, folder: selectedFolder, ownerId });
      const url = consentLink(provider, request.url);
      setConsent({ url, expiresAt: request.expiresAt });
      const next = await call('mailboxStatus');
      acceptStatus(next);
      if (!next.pending || next.provider !== provider || next.ownerId !== ownerId) {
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
          {typeof status.screeningFlowReady === 'boolean' && (
            <ScreeningFlowSettings
              configured={status.screeningFlowReady}
              projectId={ws.projectId}
              projectKey={ws.projectKey}
              save={(url, token) =>
                run(async () => {
                  acceptStatus(await call('mailboxSetScreeningFlow', { url, token }));
                  return true;
                })
              }
            />
          )}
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
            Rovo checks the subject and an excerpt of each matching email for a valuation request.
            The app skips unrelated mail and checks existing cases for duplicates. A new request
            with missing details goes to the office. The field case document starts when the request
            is unique and its required details are complete.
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
                <dt>{activeSourceLabel}</dt>
                <dd>{activeSource}</dd>
                <dt>Office assignee</dt>
                <dd>{personLabel(names, status.ownerId)}</dd>
                {status.connectedAt && (
                  <>
                    <dt>Connected</dt>
                    <dd>{dateTime(status.connectedAt)}</dd>
                  </>
                )}
              </dl>
              {status.provider === 'google' && (
                <GmailAccess byRecipient={status.folder?.startsWith('to:')} />
              )}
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
                  Disconnect this grant, then connect the mailbox again to authorize polling.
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
                  onChange={(value) => {
                    setProvider(value);
                    setFolder(defaultFolder[value] || '');
                    setGoogleSource('label');
                  }}
                />
                <Input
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
                />
                {provider === 'google' && (
                  <Input
                    label="Gmail source"
                    value={googleSource}
                    options={[
                      { value: 'label', label: 'Gmail label' },
                      { value: 'recipient', label: 'Recipient address' },
                    ]}
                    onChange={setGoogleSource}
                  />
                )}
                {receiveByAddress ? (
                  <Input
                    label="Recipient address"
                    type="email"
                    value={recipient}
                    onChange={setRecipient}
                    maxLength={254}
                    placeholder="team+valuations@example.org"
                    help="Add a +tag to the primary address of the Google mailbox you will connect."
                  />
                ) : (
                  provider && (
                    <Input
                      label={provider === 'google' ? 'Gmail label ID' : 'Microsoft folder ID'}
                      value={folder}
                      onChange={setFolder}
                      help={
                        provider === 'google'
                          ? 'Use INBOX or the ID of a dedicated Gmail label.'
                          : 'Use inbox or the ID of a dedicated mail folder.'
                      }
                    />
                  )
                )}
              </div>
              {provider === 'google' && <GmailAccess byRecipient={receiveByAddress} />}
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
                disabled={
                  !status.ready?.[provider] || !ws.config.offices.includes(ownerId) || !targetReady
                }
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

export function MailOrigin({ mail }) {
  const [source, value] = sourceLabel(mail.provider, mail.folder);
  return (
    <details className="panel">
      <summary>Original intake email</summary>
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
        <dt>Provider message ID</dt>
        <dd>{mail.messageId}</dd>
      </dl>
      {!!mail.attachments?.length && (
        <ul>
          {mail.attachments.map((file) => (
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
      )}
    </details>
  );
}
