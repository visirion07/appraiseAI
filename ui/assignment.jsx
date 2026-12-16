import React, { useEffect, useState } from 'react';
import { call } from 'appraise-host';
import { Button, Input, Notice, personLabel, personLabels } from './shared.jsx';
import { TerritoryInput } from './dispatch-settings.jsx';

export function Assignment({ ws, detail, run, change }) {
  const c = detail.record.data;
  const configured = Boolean(ws.config.dispatch?.profiles.length);
  const [territory, setTerritory] = useState(c.intake.territory || '');
  const [manualId, setManualId] = useState(null);
  const [notes, setNotes] = useState(c.intake.notes);
  const [load, setLoad] = useState(null);
  const [names, setNames] = useState(null);
  const [attempt, refreshAdvice] = useState(0);
  const [response, setResponse] = useState(null);
  const revision = detail.record.revision;
  const requestKey = JSON.stringify([c.issueId, revision, ws.configRevision, territory, attempt]);
  const advice = response?.key === requestKey ? response.data : null;
  const failure = response?.key === requestKey ? response.error : '';
  const accountId =
    manualId ?? (configured ? advice?.recommendedId || '' : ws.config.fieldTeam[0] || '');
  useEffect(() => {
    let active = true;
    call('people', { roster: 'fieldTeam' })
      .catch(() => [])
      .then((users) => {
        if (active) setNames(personLabels(users));
      });
    return () => {
      active = false;
    };
  }, [ws.projectId, ws.configRevision, ws.actor]);
  useEffect(() => {
    if (!configured || !territory.trim()) return;
    let active = true;
    // Territory is editable. A completed edit makes only one Graph comparison.
    const timer = setTimeout(async () => {
      try {
        const data = await call('dispatchRecommendation', {
          issueId: c.issueId,
          revision,
          territory,
        });
        if (data.configRevision !== ws.configRevision) {
          throw Error('The field roster changed. Reload this Jira page to see the current team.');
        }
        if (active) setResponse({ key: requestKey, data });
      } catch (e) {
        if (active) setResponse({ key: requestKey, error: e.message });
      }
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [configured, requestKey]);
  const recommended = Boolean(
    advice?.recommendedId && accountId === advice.recommendedId && manualId === null,
  );
  return (
    <section className="panel">
      <h2>Confirm inspection brief</h2>
      {c.casePreparation?.state === 'waiting' && (
        <Notice>
          Rovo is preparing the case document from the intake and the selected format.
          {Date.now() - Date.parse(c.casePreparation.time) >= 120000 && (
            <Button kind="link" onClick={() => change('retryCasePreparation')}>
              Retry case preparation
            </Button>
          )}
        </Notice>
      )}
      {c.casePreparation?.instructions && <p>{c.casePreparation.instructions}</p>}
      {(configured || c.intake.territory) && (
        <TerritoryInput
          value={territory}
          config={ws.config}
          onChange={(v) => {
            setTerritory(v);
            setManualId(null);
          }}
        />
      )}
      {configured && (
        <div className="source" aria-live="polite">
          <h3>Dispatch recommendation</h3>
          {!territory.trim() ? (
            <p>Enter the inspection territory or select a field executive manually.</p>
          ) : failure ? (
            <Notice warn>{failure} You can still select a field executive manually.</Notice>
          ) : !advice ? (
            <p>Checking territory, current shift and Teamwork Graph workload…</p>
          ) : (
            <>
              {advice.recommendedId && <strong>{personLabel(names, advice.recommendedId)}</strong>}
              <p>{advice.reason}</p>
              {advice.candidates.length > 0 && (
                <ul>
                  {advice.candidates.map((p) => (
                    <li key={p.accountId}>
                      {personLabel(names, p.accountId)} · {p.shift} ({advice.timeZone}) ·{' '}
                      {p.workload
                        ? p.workload.count +
                          (p.workload.more ? '+' : '') +
                          ' visible assigned work items'
                        : 'Teamwork Graph workload unavailable'}
                    </li>
                  ))}
                </ul>
              )}
              {advice.recommendedId && manualId !== null && (
                <Button kind="link" onClick={() => setManualId(null)}>
                  Use recommended executive
                </Button>
              )}
            </>
          )}
          {territory.trim() && (
            <Button kind="link" onClick={() => refreshAdvice((n) => n + 1)}>
              Refresh recommendation
            </Button>
          )}
        </div>
      )}
      <div className="grid">
        <Input
          label="Assign field executive"
          value={accountId}
          options={[
            ...(configured ? [{ value: '', label: 'Select a field executive' }] : []),
            ...ws.config.fieldTeam.map((id) => ({ value: id, label: personLabel(names, id) })),
          ]}
          onChange={setManualId}
        />
        <Input label="Instructions for the visit" value={notes} onChange={setNotes} multiline />
      </div>
      <p>Evidence required · {c.brief.photos.join(', ')}</p>
      <div className="actions">
        <Button
          disabled={!accountId}
          onClick={() =>
            run(async () => setLoad({ accountId, ...(await call('workload', { accountId })) }))
          }
        >
          Check Teamwork Graph workload
        </Button>
        <Button
          kind="primary"
          disabled={!accountId || c.casePreparation?.state === 'waiting'}
          onClick={() =>
            change('assign', {
              accountId,
              notes,
              territory,
              dispatchMode: recommended ? 'recommended' : 'manual',
              ...(recommended ? { dispatchConfigRevision: advice.configRevision } : {}),
            })
          }
        >
          Assign inspection
        </Button>
      </div>
      {load?.accountId === accountId && load && (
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
