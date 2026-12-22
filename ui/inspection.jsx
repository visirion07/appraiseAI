import React, { useEffect, useState } from 'react';
import * as host from 'appraise-host';
import { FIELD_GROUPS, FIELD_OPTIONS } from '../src/model.js';
import { Button, Input, Steps, Notice, Link, PhotoPreview } from './shared.jsx';
import { caseFieldPrompts, handoffValues } from '../src/field-handoff.js';
import { caseDocumentPlan } from '../src/knowledge.js';
import { FieldPlan, FormatAnswers, HandoffTable } from './field-handoff.jsx';

const steps = [
  'Request and visit',
  'Visit verification',
  'Property and site',
  'Measurements',
  'Photographs',
  'Documents and observations',
  'Data checks',
];
const fieldNames = Object.assign({}, ...Object.values(FIELD_GROUPS));

function matchesSavedDraft(form, evidence, saved) {
  const fieldsMatch = Object.keys(fieldNames).every((key) => {
    const value = form[key];
    return (typeof value === 'string' ? value.trim() : value) === saved.form[key];
  });
  return (
    fieldsMatch &&
    JSON.stringify(handoffValues(form.handoff)) ===
      JSON.stringify(handoffValues(saved.form.handoff)) &&
    evidence.length === saved.evidence.length &&
    evidence.every((file, i) => {
      const original = saved.evidence[i];
      return (
        file.id === original.id &&
        file.category === original.category &&
        (file.caption || '').trim() === (original.caption || '')
      );
    })
  );
}

function CheckFindings({ check, setStep }) {
  return (
    <>
      {check.findings.map((flag) => (
        <article className="finding" key={flag.id}>
          <div className="between">
            <h4>{flag.title}</h4>
            <small>{flag.blocking ? 'Action required' : 'Explanation recorded'}</small>
          </div>
          <p>
            {flag.id === 'fields'
              ? flag.detail
                  .split(', ')
                  .map((k) => fieldNames[k] || k)
                  .join(', ')
              : flag.detail}
          </p>
          {!flag.mandatory && flag.blocking && flag.id !== 'correction-response' && (
            <p>Enter the measurement explanation below for the office valuer.</p>
          )}
          {flag.source.href ? (
            <Link to={flag.source.href}>{flag.source.label}</Link>
          ) : (
            <small>{flag.source.label}</small>
          )}
          {flag.additionalSources.map((source) => (
            <Link key={source.href} to={source.href}>
              {source.label}
            </Link>
          ))}
          {flag.id === 'photos' && (
            <Button kind="link" onClick={() => setStep(4)}>
              Review photographs
            </Button>
          )}
          {flag.id === 'handoff' && (
            <Button kind="link" onClick={() => setStep(5)}>
              Review documents and case questions
            </Button>
          )}
        </article>
      ))}
    </>
  );
}

export function Inspection({ detail, ws, run, change, step, setStep, syncNotice }) {
  const c = detail.record.data,
    field = ws.roles.field && c.fieldOwner === ws.actor;
  const aligned = !c.pending && !detail.drift;
  const activeVisit = ['Inspection in progress', 'Corrections required'].includes(c.phase);
  const awaitingStart = aligned && c.status === 'Assigned' && !c.accepted;
  const editable = aligned && field && activeVisit && !c.accepted && c.casePreparation?.state !== 'waiting';
  const fieldName = detail.issue.assigneeName || 'The assigned field executive';
  const [form, setForm] = useState(c.form),
    [evidence, setEvidence] = useState(c.evidence),
    [files, setFiles] = useState(detail.issue.attachments);
  const [appointment, setAppointment] = useState(c.appointment),
    [reason, setReason] = useState('');
  const [pendingAction, setPendingAction] = useState('');
  const plan = React.useMemo(
    () => c.brief.caseDocument || caseDocumentPlan(c.intake),
    [c.brief.caseDocument, c.intake],
  );
  const check = detail.draftCheck;
  const currentCheck = check?.current && matchesSavedDraft(form, evidence, c) ? check : null;
  const checkedFindings = check?.current ? check.findings : [];
  useEffect(() => {
    setFiles(detail.issue.attachments);
  }, [detail.issue.attachments]);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const handoffProps = {
    packet: form.handoff,
    editable,
    files,
    onChange: (v) => set('handoff', v),
  };
  async function fieldAction(command, args) {
    setPendingAction(command);
    try {
      await change(command, args);
    } finally {
      setPendingAction('');
    }
  }
  const categories = [
    ...new Set([
      ...c.brief.photos,
      ...(detail.sources.pages.find((p) => p.role === 'bank')?.photos || []),
    ]),
  ];
  const missing = categories.filter((cat) => !evidence.some((e) => e.category === cat));
  async function upload(file, category) {
    if (!file) return;
    const added = await host.uploadFile(c.issueId, file);
    setFiles((old) => [...old.filter((file) => file.id !== added.id), added]);
    setEvidence((old) => [...old, { ...added, category, caption: '' }]);
  }
  function attach(category) {
    const selected = evidence.filter((e) => e.category === category);
    const available = files.filter(
      (f) =>
        !evidence.some((e) => e.id === f.id) &&
        (category === 'Supporting document' || f.mime.startsWith('image/')),
    );
    return (
      <div className="exhibit" key={category}>
        <h4>{category}</h4>
        {checkedFindings.some((f) => f.id === 'photos') && missing.includes(category) && (
          <small>Required photo missing</small>
        )}
        {selected.map((a) => (
          <div key={a.id}>
            <Link to={'/rest/api/3/attachment/content/' + a.id}>{a.name}</Link>
            {a.mime?.startsWith('image/') && <PhotoPreview file={a} />}
            {editable ? (
              <div className="row">
                <Input
                  label={'Caption for ' + a.name}
                  placeholder="Describe what the photograph shows"
                  value={a.caption}
                  onChange={(v) =>
                    setEvidence((es) => es.map((e) => (e.id === a.id ? { ...e, caption: v } : e)))
                  }
                />
                <Button
                  kind="link"
                  onClick={() => setEvidence((es) => es.filter((e) => e.id !== a.id))}
                >
                  Remove
                </Button>
              </div>
            ) : (
              <p>{a.caption}</p>
            )}
          </div>
        ))}
        {editable && (
          <>
            <label className="file">
              Upload {category === 'Supporting document' ? 'document' : 'photo'}
              <input
                type="file"
                capture={category === 'Supporting document' ? undefined : 'environment'}
                accept={category === 'Supporting document' ? 'image/*,.pdf,.doc,.docx' : 'image/*'}
                onChange={(e) => {
                  const f = e.target.files[0];
                  run(() => upload(f, category));
                  e.target.value = '';
                }}
              />
            </label>
            {available.length > 0 && (
              <Input
                label={'Use Jira attachment for ' + category}
                value=""
                options={[
                  { value: '', label: 'Choose an existing attachment' },
                  ...available.map((f) => ({ value: f.id, label: f.name })),
                ]}
                onChange={(id) => {
                  const f = files.find((a) => a.id === id);
                  if (f) setEvidence((es) => [...es, { ...f, category, caption: '' }]);
                }}
              />
            )}
          </>
        )}
      </div>
    );
  }
  const generatedSample = () =>
    run(async () => {
      const full = c.phase === 'Corrections required' || c.fieldCheck?.passed === false;
      const result = await host.preview.sampleField(c, full);
      setForm(result.form);
      setEvidence([
        ...result.evidence,
        ...evidence.filter((a) => a.category === 'Supporting document'),
      ]);
      setFiles([...new Map([...files, ...result.files].map((a) => [a.id, a])).values()]);
    });
  return (
    <section className="panel">
      <div className="between">
        <h2>Field inspection</h2>
        {editable && host.preview && (
          <Button onClick={generatedSample}>
            {c.phase === 'Corrections required' || c.fieldCheck?.passed === false
              ? 'Complete fictional inspection'
              : 'Load fictional inspection'}
          </Button>
        )}
      </div>
      <Steps items={steps} index={step} set={setStep} />
      <h3>{steps[step]}</h3>
      {syncNotice}
      {awaitingStart && (
        <Notice>
          {field ? (
            <>
              <p>Accept this visit to enter the inspection details.</p>
              <Button kind="primary" onClick={() => change('start')}>
                Accept and start inspection
              </Button>
            </>
          ) : (
            <p>{fieldName} can accept the visit and enter the inspection details.</p>
          )}
        </Notice>
      )}
      {aligned && activeVisit && !field && !c.accepted && (
        <Notice>{fieldName} is responsible for editing this inspection.</Notice>
      )}
      {aligned && c.status === 'New request' && (
        <Notice>
          The office assigns the field visit from Overview. The field executive can then accept it.
        </Notice>
      )}
      {c.accepted > 0 && (
        <Notice success>Case document v{c.accepted} is accepted. Open Report to view the valuation.</Notice>
      )}
      {step === 0 && (
        <>
          <FieldPlan c={c} plan={plan} />
          {(plan.requesterItems?.length > 0 || caseFieldPrompts(c).length > 0) && (
            <Button kind="link" onClick={() => setStep(5)}>
              Read the case questions
            </Button>
          )}
          <p>
            {c.intake.applicant} · {c.intake.address}
          </p>
          <p>{c.brief.notes || c.intake.notes}</p>
          <p>
            <b>Required exhibits</b> · {categories.join(', ')}
          </p>
          {field && (awaitingStart || editable) && (
            <>
              <Input
                label="Visit appointment"
                type="datetime-local"
                value={appointment}
                onChange={setAppointment}
              />
              <Button onClick={() => change('appointment', { appointment })}>
                Record appointment
              </Button>
            </>
          )}
          {awaitingStart && field && (
            <details>
              <summary>Reject assignment</summary>
              <Input label="Reason for rejection" value={reason} onChange={setReason} />
              <Button disabled={!reason.trim()} onClick={() => change('decline', { reason })}>Return to office</Button>
            </details>
          )}
        </>
      )}
      {FIELD_GROUPS[steps[step]] && (
        <div className="grid">
          {Object.entries(FIELD_GROUPS[steps[step]])
            .filter(
              ([k]) =>
                (!['saleable', 'commonRights'].includes(k) ||
                  c.intake.type === 'Apartment' ||
                  c.intake.reportType === 'Flat') &&
                !(
                  c.brief.areaKind === 'Plot area' &&
                  [
                    'structure',
                    'floors',
                    'year',
                    'condition',
                    'floorSchedule',
                    'carpet',
                    'approvedArea',
                  ].includes(k)
                ),
            )
            .map(([k, title]) => {
              if (k === 'verified')
                return (
                  <label className="check" key={k}>
                    <input
                      type="checkbox"
                      disabled={!editable}
                      checked={!!form[k]}
                      onChange={(e) => set(k, e.target.checked)}
                    />
                    {title}
                  </label>
                );
              const dimUnit = { 'sq ft': 'ft', 'sq m': 'm', 'sq yd': 'yd' }[form.unit];
              const label =
                k === 'area'
                  ? c.brief.areaKind
                  : ['plotLength', 'plotWidth'].includes(k)
                    ? title + ' (' + dimUnit + ')'
                    : title;
              return (
                <Input
                  key={k}
                  label={label}
                  placeholder={k === 'area' ? 'Enter the measured area' : undefined}
                  type={k === 'visitDate' ? 'date' : 'text'}
                  value={form[k]}
                  help={
                    checkedFindings.some((f) => f.id === 'fields') &&
                    c.brief.fields.includes(k) &&
                    !form[k]?.trim()
                      ? 'Complete this field before submitting.'
                      : undefined
                  }
                  options={
                    FIELD_OPTIONS[k]
                      ? ['', ...FIELD_OPTIONS[k]]
                      : undefined
                  }
                  disabled={!editable}
                  multiline={[
                    'documents',
                    'notes',
                    'response',
                    'siteNotes',
                    'limitations',
                    'floorSchedule',
                    'deviations',
                  ].includes(k)}
                  onChange={(v) => set(k, v)}
                />
              );
            })}
        </div>
      )}
      {step === 3 && Number(form.plotLength) > 0 && Number(form.plotWidth) > 0 && (
        <Notice>
          Rectangular plot estimate ·{' '}
          {(Number(form.plotLength) * Number(form.plotWidth)).toLocaleString()} {form.unit}
        </Notice>
      )}
      {step === 4 && (
        <>
          <p>
            {categories.length - missing.length} of {categories.length} categories captured
          </p>
          <div className="grid">{categories.map(attach)}</div>
        </>
      )}
      {step === 2 && <HandoffTable group="boundaries" {...handoffProps} />}
      {step === 3 && <HandoffTable group="components" {...handoffProps} />}
      {step === 5 && (
        <>
          {attach('Supporting document')}
          <HandoffTable group="sources" {...handoffProps} />
          <HandoffTable group="observations" prompts={plan.requesterItems} {...handoffProps} />
          <HandoffTable group="market" {...handoffProps} />
          <HandoffTable group="gaps" {...handoffProps} />
          <FormatAnswers c={c} {...handoffProps} />
        </>
      )}
      {step === 6 && (
        <>
          {currentCheck && <CheckFindings check={currentCheck} setStep={setStep} />}
          <ul>
            <li>{form.verified ? 'Verified' : 'Pending'} · Property identity</li>
            <li>
              {form.area || 'Unrecorded'} {form.unit} · {c.brief.areaKind}
            </li>
            <li>
              {missing.length
                ? 'Missing · ' + missing.join(', ')
                : 'All required photo categories recorded'}
            </li>
          </ul>
          {detail.sources.history && (
            <Input
              label="Measurement explanation"
              multiline
              disabled={!editable}
              value={form.deviations}
              onChange={(v) => set('deviations', v)}
            />
          )}
          <Input
            label={
              c.phase === 'Corrections required' ? 'Correction response' : 'Inspection comments'
            }
            multiline
            disabled={!editable}
            value={form.response}
            onChange={(v) => set('response', v)}
          />
        </>
      )}
      <div className="check-receipt" role="status" aria-atomic="true">
        {currentCheck && (
          <Notice warn={!currentCheck.passed} success={currentCheck.passed}>
            {currentCheck.passed
              ? 'Data checks passed. This draft is ready to submit.'
              : 'Fix the items marked Action required in Data checks, then check the draft again.'}
            {c.fieldCheck.time && (
              <small>
                Last checked{' '}
                <time dateTime={c.fieldCheck.time}>
                  {new Date(c.fieldCheck.time).toLocaleString(undefined, {
                    dateStyle: 'medium',
                    timeStyle: 'medium',
                  })}
                </time>
              </small>
            )}
          </Notice>
        )}
        {check && !currentCheck && !pendingAction && (
          <Notice warn>The draft or its sources changed. Run Check data again.</Notice>
        )}
      </div>
      <div className="actions">
        {editable && (
          <>
            <Button onClick={() => change('saveField', { form, evidence })}>Save draft</Button>
            <Button
              kind={currentCheck ? '' : 'primary'}
              disabled={!!pendingAction || !!currentCheck}
              onClick={() => {
                setStep(6);
                return fieldAction('checkData', { form, evidence });
              }}
            >
              {pendingAction === 'checkData' ? 'Checking data…' : 'Check data'}
            </Button>
            {currentCheck?.passed && (
              <Button
                kind="primary"
                disabled={!!pendingAction}
                onClick={() => fieldAction('submit')}
              >
                {pendingAction === 'submit' ? 'Submitting…' : 'Submit'}
              </Button>
            )}
          </>
        )}
        <Button disabled={!step} onClick={() => setStep(step - 1)}>
          Back
        </Button>
        <Button disabled={step === 6} onClick={() => setStep(step + 1)}>
          Next
        </Button>
      </div>
      {host.askAgent && (check || c.submissions.length > 0) && (
        <Button kind="link" onClick={() => run(() => host.askAgent(c.key))}>
          Ask Valuation Context Agent
        </Button>
      )}
    </section>
  );
}
