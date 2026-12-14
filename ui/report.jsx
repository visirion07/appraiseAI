import React, { useState } from 'react';
import { call, preview } from 'appraise-host';
import { REPORT_CHECKS } from '../src/model.js';
import { canReviewReport } from '../src/report.js';
import { Button, Input, Tag, Link, Notice } from './shared.jsx';
import { ReportEditor } from './report-editor.jsx';
import { reportDocumentText } from '../src/report-document.js';
import {readReportFile} from './report-download.js';

function ReportDownload({ issueId, version, run, draft = false }) {
  const [file, setFile] = useState(null);
  if (file)
    return (
      <a className="link" href={'data:application/pdf;base64,' + file.base64} download={file.name}>
        {draft ? 'Download draft PDF' : 'Download report v' + version}
      </a>
    );
  return (
    <Button
      kind="link"
      onClick={() => run(async () => setFile(await readReportFile(call, issueId, version)))}
    >
      {draft ? 'Get draft PDF' : 'Get report PDF v' + version}
    </Button>
  );
}

export function Report({ detail, ws, change, run }) {
  const c = detail.record.data,
    latest = c.reports.at(-1),
    inspection = c.submissions.find((item) => item.version === latest?.submission),
    mayReview = canReviewReport(c, ws.roles, ws.actor),
    mayDeliver = ws.roles.review || ws.roles.office,
    waiting = c.reportRequest?.state === 'waiting',
    editing = c.status === 'Report review' && latest && !waiting && !latest.rejection;
  // CaseView keys Report to the saved revision. A same-revision refresh keeps an in-progress edit.
  const [original] = useState(() => latest?.workingCopy || latest?.document),
    [working, setWorking] = useState(original),
    [checks, setChecks] = useState(latest?.checks || REPORT_CHECKS.map(() => false));
  const editable = editing && mayReview && original;
  const hasContent = Boolean(
    working &&
    (reportDocumentText(working).trim() ||
      working.content.some((node) => node.type === 'attachment_image')),
  );
  const versions = [...c.reports]
    .reverse()
    .filter((r) => !(editable && r === latest && r.editable));
  const [delivery, setDelivery] = useState({
      recipient: c.intake.bank,
      channel: 'Email',
      reference: '',
    }),
    [confirm, setConfirm] = useState(false);
  const current = latest?.version;

  return (
    <section className="panel">
      <div className="between">
        <h2>Valuation report</h2>
        <Tag>{c.status}</Tag>
      </div>
      {!c.accepted && (
        <Notice>
          The report draft will appear after the field agent submits a checked case document.
        </Notice>
      )}
      {waiting &&
        !c.pending &&
        !detail.drift &&
        mayReview &&
        Date.now() - Date.parse(c.reportRequest.time) >= 120000 && (
          <Button onClick={() => change('retryDraft')}>Retry drafting</Button>
        )}
      {editable && (
        <>
          <h3>Officer review</h3>
          <p>
            {latest.workingCopy
              ? 'Working copy of report v' + current
              : latest.origin === 'rovo'
                ? preview
                  ? 'Local preview draft'
                  : 'Drafted by Rovo'
                : 'Prepared report'}{' '}
            · Inspection v{latest.submission} · Report v{current}
          </p>
          <ReportEditor
            initialDocument={original}
            editable
            onChange={setWorking}
            exhibits={inspection?.evidence || []}
          />
          <fieldset>
            <legend>Officer checks</legend>
            {REPORT_CHECKS.map((item, index) => (
              <label className="check" key={item}>
                <input
                  type="checkbox"
                  checked={checks[index]}
                  onChange={(event) =>
                    setChecks(
                      checks.map((value, i) => (i === index ? event.target.checked : value)),
                    )
                  }
                />
                {item}
              </label>
            ))}
          </fieldset>
          <div className="actions">
            <Button
              disabled={!hasContent}
              onClick={() => change('saveReport', { version: current, document: working, checks })}
            >
              Save draft
            </Button>
            <Button
              kind="primary"
              disabled={!hasContent || !checks.every(Boolean)}
              onClick={() =>
                change('submitReport', { version: current, document: working, checks })
              }
            >
              Submit report
            </Button>
          </div>
          {latest.editedAt && <p>Edits saved {new Date(latest.editedAt).toLocaleString()}.</p>}
          {latest.editable && original === working && (
            <ReportDownload issueId={c.issueId} version={current} run={run} draft />
          )}
        </>
      )}
      {versions.length > 0 && (
        <>
          <h3>
            {versions.length === 1 && latest?.submittedAt ? 'Filed report' : 'Report versions'}
          </h3>
          {versions.map((r) => (
            <article className="version" key={r.version}>
              <div className="between">
                <b>
                  Report v{r.version} · inspection v{r.submission}
                </b>
                {r.attachmentId ? (
                  <Link to={'/rest/api/3/attachment/content/' + r.attachmentId}>
                    Open attached PDF
                  </Link>
                ) : (
                  <ReportDownload
                    issueId={c.issueId}
                    version={r.version}
                    run={run}
                    draft={r.editable}
                  />
                )}
              </div>
              {r.document ? (
                r === latest && !editable ? (
                  <ReportEditor
                    initialDocument={r.document}
                    exhibits={c.submissions.find((s) => s.version === r.submission)?.evidence}
                  />
                ) : (
                  <details>
                    <summary>Read report v{r.version}</summary>
                    <ReportEditor
                      initialDocument={r.document}
                      exhibits={c.submissions.find((s) => s.version === r.submission)?.evidence}
                    />
                  </details>
                )
              ) : (
                <>
                  <p>
                    {r.area} {r.unit} · {r.basis}
                  </p>
                  <p>{r.conclusions}</p>
                </>
              )}
              {r.rejection && <Notice warn>Rejected · {r.rejection.reason}</Notice>}
            </article>
          ))}
        </>
      )}
      {c.approval && (
        <Notice>
          {latest?.submittedAt ? 'Submitted by officer' : 'Approved'} · v{c.approval.version} ·{' '}
          {c.approval.actor} · {new Date(c.approval.time).toLocaleString()}
        </Notice>
      )}
      {['Submitted', 'Report approved'].includes(c.status) && !c.delivery && mayDeliver && (
        <>
          <h3>Record delivery</h3>
          <div className="grid">
            {['recipient', 'channel', 'reference'].map((k) => (
              <Input
                key={k}
                label={
                  {
                    recipient: 'Recipient',
                    channel: 'Delivery channel',
                    reference: 'Delivery reference',
                  }[k]
                }
                value={delivery[k]}
                options={
                  k === 'channel'
                    ? ['Email', 'Bank portal', 'Physical delivery', 'Other']
                    : undefined
                }
                onChange={(v) => setDelivery({ ...delivery, [k]: v })}
              />
            ))}
          </div>
          <Button
            kind="primary"
            onClick={() => change('deliver', { ...delivery, version: current })}
          >
            Record report delivery
          </Button>
        </>
      )}
      {c.delivery && (
        <p>
          <b>Delivered v{c.delivery.version}</b> · {c.delivery.recipient} · {c.delivery.channel} ·{' '}
          {c.delivery.reference}
        </p>
      )}
      {c.status === 'Submitted' && c.delivery && mayDeliver && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={confirm}
              onChange={(e) => setConfirm(e.target.checked)}
            />
            I verified delivery and the supporting record
          </label>
          <Button disabled={!confirm} onClick={() => change('close', { confirm })}>
            Close case
          </Button>
        </>
      )}
      {c.status === 'Closed' && (
        <Notice>
          Case closed. Report versions and the delivery record are available for review.
        </Notice>
      )}
    </section>
  );
}
