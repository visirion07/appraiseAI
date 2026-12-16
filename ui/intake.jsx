import React, { useState } from 'react';
import { call, createIssue } from 'appraise-host';
import { INTAKE, normalizeIntake } from '../src/model.js';
import { TerritoryInput } from './dispatch-settings.jsx';
import { Head, Input, Button, Notice, Link } from './shared.jsx';
import { sampleIntake } from './example-request.js';
export function Intake({ ws, issue, mail, run, onOpen }) {
  const cfg = ws.config;
  const [d, set] = useState(() =>
    mail
      ? {
          ...mail.intake,
          source: 'Email',
          type: cfg.types.includes(mail.intake?.type) ? mail.intake.type : '',
        }
      : {
          bank: cfg.bank,
          address: issue?.summary || '',
          type: cfg.types[0],
          source: 'Email',
          priority: 'Medium',
          historyKey: cfg.historyKey,
          received: new Date().toISOString().slice(0, 10),
        },
  );
  const [created, setCreated] = useState(issue?.id || '');
  if (mail?.state === 'held') {
    return (
      <>
        <Head over={issue?.key || 'Case intake'} title="Email intake held" />
        <section className="panel">
          <h2>Mailbox decision</h2>
          <p>This work item has no field case document.</p>
          {mail.reasons?.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
        </section>
      </>
    );
  }
  const opt = {
    type: mail ? [{ value: '', label: 'Select the property type' }, ...cfg.types] : cfg.types,
    reportType: [
      { value: '', label: 'As supplied at intake' },
      'Flat',
      'Land',
      'Land and Building',
    ],
    source: ['Email', 'Bank portal', 'Phone', 'Direct client'],
    priority: [...(mail ? [{ value: '', label: 'Unspecified' }] : []), 'Low', 'Medium', 'High'],
  };
  const create = () =>
    run(async () => {
      const intake = normalizeIntake(d, cfg);
      let id = created;
      if (!id) {
        id = await createIssue(ws, intake);
        if (!id) return;
        setCreated(id);
      }
      await call('enroll', { issueId: String(id), intake });
      await onOpen(String(id));
    });
  return (
    <>
      <Head
        over={issue?.key || 'Case intake'}
        title="New valuation request"
        action={
          !mail && (
            <Button
              onClick={() => set({ ...d, ...sampleIntake, bank: cfg.bank, type: cfg.types[0] })}
            >
              Use fictional request
            </Button>
          )
        }
      />
      <section className="panel">
        {mail && (
          <>
            <h2>Mailbox intake</h2>
            <dl>
              <dt>Subject</dt>
              <dd>{mail.subject}</dd>
              <dt>Sender</dt>
              <dd>{mail.from}</dd>
              <dt>Received</dt>
              <dd>{mail.receivedAt}</dd>
            </dl>
            {mail.state === 'importing' && (
              <Notice>Importing the original attachments. Refresh to check progress.</Notice>
            )}
            {!!mail.reasons?.length && (
              <ul>
                {mail.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}
            {!!mail.attachments?.length && (
              <details>
                <summary>Original attachments ({mail.attachments.length})</summary>
                <ul>
                  {mail.attachments.map((a) => (
                    <li key={a.providerId}>
                      {a.jiraAttachmentId && /^\d+$/.test(a.jiraAttachmentId) ? (
                        <Link to={'/rest/api/3/attachment/content/' + a.jiraAttachmentId}>
                          {a.originalName}
                        </Link>
                      ) : (
                        a.originalName
                      )}{' '}
                      · {a.status}
                      {a.reason && ' · ' + a.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
        <div className="grid">
          {Object.entries(INTAKE).map(([key, label]) =>
            key === 'territory' ? (
              <TerritoryInput
                key={key}
                value={d[key]}
                config={cfg}
                onChange={(v) => set({ ...d, [key]: v })}
              />
            ) : (
              <Input
                key={key}
                label={label}
                value={d[key]}
                options={opt[key]}
                type={['received', 'due', 'effectiveDate'].includes(key) ? 'date' : 'text'}
                multiline={key === 'notes'}
                wide={['address', 'notes'].includes(key)}
                required={
                  ['bank', 'applicant', 'address', 'propertyId', 'purpose'].includes(key) ||
                  (Boolean(mail) && key === 'type')
                }
                disabled={Boolean(mail) && key === 'source'}
                onChange={(v) => set({ ...d, [key]: v })}
              />
            ),
          )}
        </div>
        {created && <Notice>Using the existing Jira work item for this request.</Notice>}
        <div className="actions">
          <Button
            kind="primary"
            onClick={create}
            disabled={Boolean(mail) && mail.state !== 'triage'}
          >
            {created ? 'Open valuation on this issue' : 'Create Jira work item'}
          </Button>
        </div>
      </section>
    </>
  );
}
