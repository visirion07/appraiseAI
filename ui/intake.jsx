import React, { useState } from 'react';
import { call, createIssue } from 'appraise-host';
import { INTAKE, normalizeIntake } from '../src/model.js';
import { Head, Input, Button, Notice } from './shared.jsx';
import { sampleIntake } from './example-request.js';
export function Intake({ ws, issue, run, onOpen }) {
  const cfg = ws.config;
  const [d, set] = useState({
    bank: cfg.bank,
    address: issue?.summary || '',
    type: cfg.types[0],
    source: 'Email',
    priority: 'Medium',
    historyKey: cfg.historyKey,
    received: new Date().toISOString().slice(0, 10),
  });
  const [created, setCreated] = useState(issue?.id || '');
  const opt = {
    type: cfg.types,
    reportType: [
      { value: '', label: 'As supplied at intake' },
      'Flat',
      'Land',
      'Land and Building',
    ],
    source: ['Email', 'Bank portal', 'Phone', 'Direct client'],
    priority: ['Low', 'Medium', 'High'],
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
          <Button
            onClick={() => set({ ...d, ...sampleIntake, bank: cfg.bank, type: cfg.types[0] })}
          >
            Use fictional request
          </Button>
        }
      />
      <section className="panel">
        <div className="grid">
          {Object.entries(INTAKE).map(([key, label]) => (
            <Input
              key={key}
              label={label}
              value={d[key]}
              options={opt[key]}
              type={['received', 'due', 'effectiveDate'].includes(key) ? 'date' : 'text'}
              multiline={key === 'notes'}
              wide={['address', 'notes'].includes(key)}
              required={['bank', 'applicant', 'address', 'propertyId', 'purpose'].includes(key)}
              onChange={(v) => set({ ...d, [key]: v })}
            />
          ))}
        </div>
        {created && <Notice>Using the existing Jira work item for this request.</Notice>}
        <div className="actions">
          <Button kind="primary" onClick={create}>
            {created ? 'Open valuation on this issue' : 'Create Jira work item'}
          </Button>
        </div>
      </section>
    </>
  );
}
