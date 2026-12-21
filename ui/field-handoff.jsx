import React from 'react';
import {
  caseFieldPrompts,
  formatAnswer,
  handoffOptions,
  handoffTables,
} from '../src/field-handoff.js';
import { Button, Input, Link } from './shared.jsx';
import { ReportEditor } from './report-editor.jsx';

export function FieldPlan({ c, plan }) {
  const [viewFormat, setViewFormat] = React.useState(false);
  return (
    <section className="source">
      <h4>{c.caseFormat?.title || 'Inspection brief'}</h4>
      {c.caseFormat?.href && (
        <Link to={c.caseFormat.href}>
          {c.caseFormat.title} · v{c.caseFormat.version}
        </Link>
      )}
      {c.caseFormat?.document && (
        <details onToggle={(event) => setViewFormat(event.currentTarget.open)}>
          <summary>Read the firm's case format</summary>
          {viewFormat && (
            <ReportEditor
              key={c.caseFormat.pageId + '-' + c.caseFormat.version}
              initialDocument={c.caseFormat.document}
              ariaLabel="Field case template"
            />
          )}
        </details>
      )}
      {c.casePreparation?.instructions && <p>{c.casePreparation.instructions}</p>}
      <p>{plan.familyGuidance}</p>
      <details>
        <summary>Case document sections and requester guidance</summary>
        <ul>
          {(c.caseFormat?.sections?.length ? c.caseFormat.sections : plan.sections).map((title) => (
            <li key={title}>{title}</li>
          ))}
        </ul>
        <p>
          {c.reportFormat
            ? c.reportFormat.title
              ? c.reportFormat.title + ' · Firm report format'
              : 'The office selected a firm report format for this case.'
            : plan.formTitle + ' · ' + plan.formStatus}
        </p>
        {(c.reportFormat ? [] : [...(plan.routingNotes || []), ...(plan.instructions || [])]).map(
          (s, i) => (
            <p key={i}>{s}</p>
          ),
        )}
      </details>
    </section>
  );
}

export function FormatAnswers({ c, packet = {}, onChange, editable }) {
  const groups = new Map();
  for (const q of caseFieldPrompts(c)) {
    const heading = q.section || 'Case document';
    if (!groups.has(heading)) groups.set(heading, []);
    groups.get(heading).push(q);
  }
  return [...groups].map(([heading, questions]) => (
    <section key={heading} className="source">
      <h4>{heading}</h4>
      {questions.map((q) =>
        editable ? (
          <Input
            key={q.key}
            label={q.label}
            placeholder="Enter your findings for this item"
            value={
              Object.hasOwn(packet.formatAnswers || {}, q.key) ? packet.formatAnswers[q.key] : ''
            }
            multiline
            required={!!q.required}
            onChange={(val) =>
              onChange({ ...packet, formatAnswers: { ...packet.formatAnswers, [q.key]: val } })
            }
          />
        ) : (
          <p key={q.key}>
            <b>{q.label}</b> · {formatAnswer(packet, q.key) || 'Unrecorded'}
          </p>
        ),
      )}
    </section>
  ));
}

export function HandoffTable({ group, packet = {}, files = [], prompts = [], editable, onChange }) {
  const spec = handoffTables[group],
    rows = packet[group] || [];
  if (!editable && !rows.length) return null;
  const commit = (next) => onChange({ ...packet, [group]: next });
  const update = (idx, key, value) =>
    commit(rows.map((row, i) => (i === idx ? { ...row, [key]: value } : row)));
  function add() {
    let row = {};
    if (group === 'sources') {
      const ids = new Set(rows.map((r) => r.id));
      let index = 1;
      while (ids.has('E' + index)) index++;
      row = { id: 'E' + index };
    }
    commit([...rows, row]);
  }
  function optionsFor(key) {
    if (key === 'attachmentId') return files.map((f) => ({ value: f.id, label: f.name }));
    if (key === 'source')
      return (packet.sources || [])
        .filter((r) => r.id)
        .map((r) => ({ value: r.id, label: r.id + ' · ' + (r.title || 'Evidence source') }));
    return handoffOptions[group + '.' + key];
  }
  return (
    <details className="handoff-table">
      <summary>
        {spec.title}
        {rows.length ? ' · ' + rows.length : ''}
      </summary>
      {group === 'observations' && prompts.length > 0 && editable && (
        <Input
          label="Add a requester item"
          value=""
          options={[
            { value: '', label: 'Choose a question from the requester form' },
            ...prompts.map((p) => ({ value: p.key, label: p.label })),
          ]}
          onChange={(key) => {
            const q = prompts.find((p) => p.key === key);
            if (q) commit([...rows, { item: q.label }]);
          }}
        />
      )}
      {rows.map((row, i) =>
        editable ? (
          <div className="exhibit" key={i}>
            <div className="grid">
              {Object.entries(spec.columns).map(([key, label]) => {
                const opts = optionsFor(key);
                return (
                  <Input
                    key={key}
                    label={label}
                    type={key === 'date' ? 'date' : 'text'}
                    value={row[key]}
                    options={opts && ['', ...opts]}
                    onChange={(value) => update(i, key, value)}
                  />
                );
              })}
            </div>
            <Button kind="link" onClick={() => commit(rows.filter((_, idx) => idx !== i))}>
              Remove {spec.row}
            </Button>
          </div>
        ) : (
          <dl key={i}>
            {Object.entries(spec.columns)
              .filter(([key]) => row[key])
              .map(([key, label]) => (
                <React.Fragment key={key}>
                  <dt>{label}</dt>
                  <dd>
                    {key === 'attachmentId' ? (
                      <Link to={'/rest/api/3/attachment/content/' + row[key]}>
                        Jira attachment {row[key]}
                      </Link>
                    ) : (
                      row[key]
                    )}
                  </dd>
                </React.Fragment>
              ))}
          </dl>
        ),
      )}
      {editable && <Button onClick={add}>Add {spec.row}</Button>}
    </details>
  );
}
