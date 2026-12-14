import React, { useState } from 'react';
import { call } from 'appraise-host';
import { INTAKE, CURRENT_STAGES, FIELD_GROUPS } from '../src/model.js';
import { canReviewReport } from '../src/report.js';
import { Button, Input, Head, Tabs, Tag, Link, History, Notice, SourceList } from './shared.jsx';
import { Inspection } from './inspection.jsx';
import { Review } from './review.jsx';
import { Report } from './report.jsx';
function Assignment({ ws, detail, run, change }) {
  const c = detail.record.data;
  const [accountId, setId] = useState(ws.config.fieldTeam[0] || ''),
    [notes, setNotes] = useState(c.intake.notes),
    [load, setLoad] = useState(null),
    [names, setNames] = useState({});
  React.useEffect(() => {
    let active = true;
    call('people', { query: '' })
      .then((users) => {
        if (active) setNames(Object.fromEntries(users.map((u) => [u.id, u.name])));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return (
    <section className="panel">
      <h2>Confirm inspection brief</h2>
      <div className="grid">
        <Input
          label="Assign field executive"
          value={accountId}
          options={ws.config.fieldTeam.map((id) => ({ value: id, label: names[id] || id }))}
          onChange={(v) => {
            setId(v);
            setLoad(null);
          }}
        />
        <Input label="Instructions for the visit" value={notes} onChange={setNotes} multiline />
      </div>
      <p>Evidence required · {c.brief.photos.join(', ')}</p>
      <div className="actions">
        <Button
          disabled={!accountId}
          onClick={() => run(async () => setLoad(await call('workload', { accountId })))}
        >
          Check Teamwork Graph workload
        </Button>
        <Button
          kind="primary"
          disabled={!accountId}
          onClick={() => change('assign', { accountId, notes })}
        >
          Assign inspection
        </Button>
      </div>
      {load && (
        <div className="source">
          <b>
            Teamwork Graph · {load.titles.length}
            {load.more ? '+' : ''} visible assigned work items
          </b>
          <ul>
            {load.titles.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
function Exceptions({ change }) {
  const [kind, setKind] = useState('Awaiting documents'),
    [reason, setReason] = useState('');
  return (
    <details>
      <summary>Record a case exception</summary>
      <div className="grid">
        <Input
          label="Exception type"
          value={kind}
          onChange={setKind}
          options={[
            'Awaiting information',
            'Awaiting documents',
            'Visit rescheduled',
            'Access denied',
            'Partial inspection',
            'Agent failure',
          ]}
        />
        <Input label="Exception reason" value={reason} onChange={setReason} />
      </div>
      <Button onClick={() => change('exception', { kind, reason })}>Record exception</Button>
    </details>
  );
}
function Snapshots({ c }) {
  const titles = Object.assign({}, ...Object.values(FIELD_GROUPS));
  return (
    <section className="panel">
      <h2>{c.accepted ? 'Accepted case document' : 'Submission history'}</h2>
      {c.submissions.length ? (
        [...c.submissions].reverse().map((v) => (
          <details key={v.version}>
            <summary>
              Inspection v{v.version} · {v.form.area} {v.form.unit} · {v.evidence.length} exhibits
              {c.accepted === v.version
                ? ' · Accepted'
                : c.accepted
                  ? ' · Previous submission'
                  : ''}
            </summary>
            <p>
              {new Date(v.time).toLocaleString()} · {v.actor}
            </p>
            <dl>
              {Object.entries(v.form)
                .filter(([, val]) => val !== '' && val != null)
                .map(([k, val]) => (
                  <React.Fragment key={k}>
                    <dt>{titles[k] || k}</dt>
                    <dd>{String(val)}</dd>
                  </React.Fragment>
                ))}
            </dl>
            {v.evidence.map((e) => (
              <p key={e.id}>
                {e.category} · <Link to={'/rest/api/3/attachment/content/' + e.id}>{e.name}</Link>{' '}
                {e.caption}
              </p>
            ))}
          </details>
        ))
      ) : (
        <p className="empty">No field submission yet.</p>
      )}
    </section>
  );
}
export function CaseView({ ws, detail, run, reload, back }) {
  const c = detail.record.data;
  const [tab, setTab] = useState(() =>
    c.status === 'Report review' && canReviewReport(c, ws.roles, ws.actor) ? 'Report' : 'Overview',
  );
  const [inspectionStep, setInspectionStep] = useState(0);
  const change = (command, args = {}) =>
    run(async () => {
      try {
        await call('change', {
          issueId: c.issueId,
          revision: detail.record.revision,
          command,
          args,
        });
      } catch (error) {
        if (command === 'submit') await reload();
        throw error;
      }
      await reload();
    });
  const pending = c.pending;
  return (
    <>
      {back && (
        <Button kind="link" onClick={back}>
          ← Valuation workspace
        </Button>
      )}
      <Head
        over={c.key + ' / ' + c.intake.bank}
        title={c.intake.address}
        action={<Link to={'/browse/' + c.key}>Open in Jira ↗</Link>}
      />
      <div className="summaryline">
        <Tag>{c.status}</Tag>
        {c.phase && <strong>{c.phase}</strong>}
        <span>{c.intake.type}</span>
        {c.intake.due && <span>Due {c.intake.due}</span>}
      </div>
      {c.escalated && (
        <Notice warn>Office intervention required after {c.declines} declined assignments.</Notice>
      )}
      {(pending || detail.drift) && (
        <Notice warn>
          <b>{pending ? 'Jira update pending' : 'Jira assignment or workflow changed'}</b>
          <p>
            {pending?.error || 'Refresh the assignment and status in Jira before the next action.'}
          </p>
          <Button onClick={() => change('sync')}>
            {pending ? 'Retry Jira update' : 'Reconcile Jira'}
          </Button>
          {pending?.attempted && ws.roles.review && (
            <Button
              onClick={() => {
                if (
                  window.confirm(
                    'Have you checked the Jira parent and confirmed that no correction subtask was created?',
                  )
                )
                  change('retryCreation', { confirm: true });
              }}
            >
              Retry missing subtask after checking Jira
            </Button>
          )}
        </Notice>
      )}
      <Tabs
        items={['Overview', 'Case document', 'Report', 'Sources', 'Activity']}
        value={tab}
        set={setTab}
      />
      {tab === 'Overview' && (
        <>
          <section className="panel">
            <h2>Case readiness</h2>
            <div className="stagebar">
              {CURRENT_STAGES.map((s) => (
                <span className={s === c.status ? 'current' : ''} key={s}>
                  {s}
                </span>
              ))}
            </div>
            <dl>
              {Object.entries(INTAKE)
                .filter(([k]) => c.intake[k])
                .map(([k, l]) => (
                  <React.Fragment key={k}>
                    <dt>{l}</dt>
                    <dd>{c.intake[k]}</dd>
                  </React.Fragment>
                ))}
            </dl>
            {c.exception && (
              <Notice>
                {c.exception.kind} · {c.exception.reason}
              </Notice>
            )}
            {c.status !== 'Closed' && <Exceptions change={change} />}
          </section>
          {c.status === 'New request' && ws.roles.office && (
            <Assignment ws={ws} detail={detail} run={run} change={change} />
          )}
          {c.status === 'Assigned' && (
            <Button kind="primary" onClick={() => setTab('Case document')}>
              Open field assignment
            </Button>
          )}
        </>
      )}
      {tab === 'Case document' && (
        <>
          <Inspection
            key={detail.record.revision}
            ws={ws}
            detail={detail}
            run={run}
            change={change}
            step={inspectionStep}
            setStep={setInspectionStep}
          />
          {c.submissions.length > 0 && <Snapshots c={c} />}
          {(c.corrections.length > 0 ||
            (c.submissions.length > 0 && !c.submissions.at(-1).fieldCheck)) && (
            <Review key={detail.record.revision} ws={ws} detail={detail} change={change} />
          )}
        </>
      )}
      {tab === 'Report' && (
        <Report key={detail.record.revision} ws={ws} detail={detail} run={run} change={change} />
      )}
      {tab === 'Sources' && (
        <section className="panel">
          <h2>Knowledge sources</h2>
          <SourceList sources={detail.sources} />
        </section>
      )}
      {tab === 'Activity' && (
        <section className="panel">
          <h2>Case activity</h2>
          <History rows={c.audit} />
        </section>
      )}
    </>
  );
}
