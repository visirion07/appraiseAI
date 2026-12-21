import React, { useState } from 'react';
import { Button, Input, Notice, Link, Tag } from './shared.jsx';
const options = [
  'Request correction',
  'Request clarification',
  'Accepted exception',
  'Resolved',
  'Not applicable',
  'Rejected',
];
function Finding({ flag, decision, can, change }) {
  const [choice, setChoice] = useState(decision?.choice || options[0]),
    [reason, setReason] = useState(decision?.reason || '');
  return (
    <article className="finding">
      <div className="between">
        <h3>{flag.title}</h3>
        <Tag>{decision?.choice || 'Open'}</Tag>
      </div>
      <p>{flag.detail}</p>
      <small>
        {flag.mandatory ? 'Required evidence' : 'Reviewer judgment'} · {flag.source.kind}
      </small>{' '}
      {flag.source.href ? (
        <Link to={flag.source.href}>{flag.source.label}</Link>
      ) : (
        flag.source.label
      )}
      {flag.source.version && <small> · {flag.source.version}</small>}
      {flag.additionalSources?.map((s) => (
        <Link key={s.href} to={s.href}>
          {s.label}
        </Link>
      ))}
      {decision && <p>Decision · {decision.reason}</p>}
      {can && (
        <div className="choice">
          <Input label="Decision" value={choice} options={options} onChange={setChoice} />
          <Input label="Decision rationale" multiline value={reason} onChange={setReason} />
          <Button onClick={() => change('decide', { id: flag.id, choice, reason })}>
            Record decision
          </Button>
        </div>
      )}
    </article>
  );
}
function Correction({ item, can, change }) {
  const [reason, setReason] = useState('');
  return (
    <article className="finding">
      <div className="between">
        <h3>
          {item.key ? (
            <Link to={'/browse/' + item.key}>{item.key}</Link>
          ) : (
            'Correction ' + item.number
          )}
        </h3>
        <Tag>{item.status}</Tag>
      </div>
      <p>{item.requests.map((r) => r.reason).join(' · ')}</p>
      {item.response && <p>Field response · {item.response}</p>}
      {item.resolution && <p>Resolution · {item.resolution}</p>}
      {can && item.status === 'Resubmitted' && (
        <>
          <Input label="Correction resolution" value={reason} onChange={setReason} />
          <Button onClick={() => change('resolveCorrection', { number: item.number, reason })}>
            Resolve correction
          </Button>
        </>
      )}
    </article>
  );
}
export function Review({ detail, ws, change }) {
  const c = detail.record.data,
    review = detail.review,
    can = ws.roles.review && c.phase === 'Evidence review' && !c.pending;
  return (
    <section className="panel">
      <div className="between">
        <h2>Review history</h2>
        {can && <Button onClick={() => change('recheck')}>Rerun context check</Button>}
      </div>
      {review ? (
        <>
          <p>
            Inspection v{review.version} · {review.flags.length} findings returned
          </p>
          <details>
            <summary>
              {detail.criteria.filter((item) => item.ok).length} of {detail.criteria.length}{' '}
              acceptance criteria met
            </summary>
            <ul>
              {detail.criteria.map((item) => (
                <li key={item.name}>
                  {item.ok ? '✓' : '○'} {item.name}
                </li>
              ))}
            </ul>
          </details>
          {review.stamp !== c.checks?.stamp && (
            <Notice warn>
              Sources or attachments changed. Rerun the check before recording a decision.
            </Notice>
          )}
          {review.flags.map((f) => (
            <Finding
              key={f.signature}
              flag={f}
              decision={c.decisions[f.id]}
              can={can}
              change={change}
            />
          ))}
          {!review.flags.length && <Notice success>All automated evidence checks passed.</Notice>}
          {c.corrections.map((t) => (
            <Correction key={t.number} item={t} can={can} change={change} />
          ))}
          {can && (
            <div className="actions">
              {Object.values(c.decisions).some((d) => d.choice.startsWith('Request ')) && (
                <Button onClick={() => change('requestChanges')}>Send corrections to field</Button>
              )}
              <Button kind="primary" disabled={!detail.ready} onClick={() => change('accept')}>
                Accept case document
              </Button>
            </div>
          )}
        </>
      ) : (
        <p className="empty">Checks run when the field executive submits an inspection.</p>
      )}
    </section>
  );
}
