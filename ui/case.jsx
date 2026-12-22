import React, { useState } from 'react';
import { call } from 'appraise-host';
import { INTAKE, CURRENT_STAGES, FIELD_GROUPS } from '../src/model.js';
import { canEditReport, canReviewReport, isFieldReport } from '../src/report.js';
import { Button, Input, Head, Tabs, Tag, Link, History, Notice, SourceList } from './shared.jsx';
import { Inspection } from './inspection.jsx';
import { Review } from './review.jsx';
import { Report } from './report.jsx';
import { FormatAnswers, HandoffTable } from './field-handoff.jsx';
import { handoffTables } from '../src/field-handoff.js';
import { Assignment } from './assignment.jsx';
import { RoutedAssignment } from './routed-assignment.jsx';
import { beforeAcceptance } from '../src/office-routing.js';
function JiraSyncNotice({ detail, ws, change }) {
  const pending = detail.record.data.pending;
  if (!pending && !detail.drift) return null;
  const restoreLabel = detail.canUseJiraAssignee
    ? 'Restore previous assignee in Jira'
    : 'Reconcile Jira';
  return (
    <Notice warn>
      <b>{pending ? 'Jira update pending' : 'Jira assignment or workflow changed'}</b>
      {detail.canUseJiraAssignee ? (
        <>
          <p>
            Jira assigned this visit to {detail.issue.assigneeName || 'a different field executive'}
            . Confirm that assignment to update the case document.
          </p>
          <Button
            kind="primary"
            onClick={() => change('useJiraAssignee', { accountId: detail.issue.assignee })}
          >
            Use Jira assignee
          </Button>
        </>
      ) : (
        <>
          <p>Current Jira status · {detail.issue.statusName}</p>
          {pending?.error && <p>{pending.error}</p>}
        </>
      )}
      {pending || ws.roles.office || beforeAcceptance(detail.record.data) ? (
        <Button kind={detail.canUseJiraAssignee ? 'link' : ''} onClick={() => change('sync')}>
          {pending ? 'Retry Jira update' : restoreLabel}
        </Button>
      ) : (
        <p>The office can reconcile this case with Jira.</p>
      )}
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
                .filter(([key, val]) => key !== 'handoff' && val !== '' && val != null)
                .map(([k, val]) => (
                  <React.Fragment key={k}>
                    <dt>{titles[k] || k}</dt>
                    <dd>{String(val)}</dd>
                  </React.Fragment>
                ))}
            </dl>
            {v.caseDocument?.caseFormatVersion && (
              <p>
                {c.caseFormat?.title} · v{v.caseDocument.caseFormatVersion}
              </p>
            )}
            <FormatAnswers c={c} packet={v.form.handoff} />
            {Object.keys(handoffTables).map((group) => (
              <HandoffTable key={group} group={group} packet={v.form.handoff} />
            ))}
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
export function CaseView({ ws, detail, run, reload, back, onReturned }) {
  const c = detail.record.data;
  const inspecting = c.phase === 'Inspection in progress' && ws.roles.field && c.fieldOwner === ws.actor;
  const [tab, setTab] = useState(() => {
    if (canEditReport(c, ws.roles, ws.actor)) return 'Report';
    if (c.status === 'Report review') return 'Case document';
    return inspecting ? 'Case document' : 'Overview';
  });
  const [inspectionStep, setInspectionStep] = useState(inspecting ? 1 : 0);
  const change = (command, args = {}) =>
    run(async () => {
      let submitError;
      try {
        await call('change', {
          issueId: c.issueId,
          revision: detail.record.revision,
          command,
          args,
        });
      } catch (error) {
        if (command !== 'submit' && command !== 'sendForReview') throw error;
        submitError = error;
      }
      if (command === 'decline' && !ws.roles.office && !ws.roles.review && !ws.roles.approve) {
        await onReturned();
        return;
      }
      const fresh = await reload();
      if (command === 'start') setInspectionStep(1);
      if (command === 'sendForReview' && submitError) {
        const report = fresh.record.data.reports.find((r) => r.version === args.version);
        if (!isFieldReport(c) || report?.fieldCompletion?.actor !== ws.actor) throw submitError;
      }
      if (command !== 'submit') return;
      const saved = fresh.record.data;
      if (submitError) {
        // A lost response can follow a successful write. Confirm this caller's exact submission.
        const version = (c.submissions.at(-1)?.version || 0) + 1;
        const submitted = saved.submissions.find(
          (v) => v.version === version && v.actor === ws.actor,
        );
        if (!c.fieldCheck || submitted?.fieldCheck?.stamp !== c.fieldCheck.stamp) throw submitError;
      }
      if (!saved.pending && !fresh.drift && canEditReport(saved, ws.roles, ws.actor))
        setTab('Report');
    });
  const pending = c.pending;
  const syncNotice = <JiraSyncNotice detail={detail} ws={ws} change={change} />;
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
        {detail.issue.assignee && (
          <span>Assigned to {detail.issue.assigneeName || detail.issue.assignee}</span>
        )}
        <span>{c.intake.type}</span>
        {c.intake.due && <span>Due {c.intake.due}</span>}
      </div>
      {c.escalated && (
        <Notice warn>Office intervention required after {c.declines} declined assignments.</Notice>
      )}
      {tab !== 'Case document' && syncNotice}
      {c.casePreparation?.state === 'waiting' && (
        <Notice>
          Rovo is preparing the visit instructions and case questions.
          {(canReviewReport(c, ws.roles, ws.actor) || ws.roles.office ||
            (ws.roles.field && c.fieldOwner === ws.actor)) &&
            !pending && !detail.drift && Date.now() - Date.parse(c.casePreparation.time) >= 120000 && (
              <Button kind="link" onClick={() => change('retryCasePreparation')}>Retry case preparation</Button>
            )}
        </Notice>
      )}
      {(isFieldReport(c) || c.status === 'Report review') &&
        c.accepted > 0 &&
        c.reportRequest &&
        !pending &&
        !detail.drift && (
          <div role="status">
            <Notice>
              <strong>Case document v{c.accepted} submitted.</strong>{' '}
              {isFieldReport(c)
                ? c.reportRequest.state === 'ready'
                  ? 'The field executive can now complete the report and send it for office review.'
                  : 'Rovo is preparing the report for the field executive.'
                : c.reportRequest.state === 'ready'
                  ? 'Report v' + c.reports.at(-1).version + ' is ready for office review.'
                  : 'Rovo is preparing the report for the officer.'}
            </Notice>
          </div>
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
          {c.routing && ['New request', 'Assigned'].includes(c.status) && (
            <RoutedAssignment key={detail.record.revision} ws={ws} detail={detail} change={change} />
          )}
          {!c.routing && c.status === 'New request' && ws.roles.office && (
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
            syncNotice={syncNotice}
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
