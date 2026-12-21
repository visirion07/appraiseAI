import React, { useEffect, useState } from 'react';
import { call } from 'appraise-host';
import { caseFieldPrompts } from '../src/field-handoff.js';
import { canReplaceFailedAssignment } from '../src/office-routing.js';
import { Button, Input, Notice, personLabel, personLabels } from './shared.jsx';
import { TerritoryInput } from './dispatch-settings.jsx';

export function RoutedAssignment({ ws, detail, change, openDocument }) {
  const c = detail.record.data;
  const { verified, officeName } = c.routing;
  const ready = c.casePreparation?.state === 'ready';
  const [names, setNames] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [manual, setManual] = useState('');
  const [location, setLocation] = useState({
    postalCode: c.intake.postalCode || '',
    territory: c.intake.territory || '',
    coordinates: c.intake.coordinates || '',
  });
  useEffect(() => {
    if (!ready) return;
    let active = true;
    call('people', { roster: 'routing', issueId: c.issueId })
      .catch(() => [])
      .then((people) => {
        if (active) setNames(personLabels(people));
      });
    return () => {
      active = false;
    };
  }, [ready, c.issueId, ws.configRevision]);

  if (!ready)
    return (
      <section className="panel">
        <h2>Office verification</h2>
        <Notice>
          Rovo is preparing the case document. It will go to an in-office employee when ready.
        </Notice>
        {ws.roles.office && Date.now() - Date.parse(c.casePreparation?.time) >= 120000 && (
          <Button onClick={() => change('retryCasePreparation')}>Retry case preparation</Button>
        )}
      </section>
    );

  const locked = !!(c.pending || detail.drift);
  const overrideLocked = locked && !canReplaceFailedAssignment(c, ws.config, detail.issue);
  const options = [
    { value: '', label: 'Choose an employee' },
    ...ws.config.locations.flatMap((o) =>
      o.employees
        .filter((p) => (verified ? p.role !== 'office' : p.role !== 'field'))
        .map((p) => ({
          value: p.accountId,
          label: personLabel(names, p.accountId) + ' · ' + o.name,
        })),
    ),
  ];
  const prompts = caseFieldPrompts(c);
  return (
    <section className="panel">
      <h2>{verified ? 'Field assignment' : 'Office verification'}</h2>
      {officeName && (
        <p>
          <b>{officeName}</b> · Office verifier: {personLabel(names, c.officeOwner)}
        </p>
      )}
      {verified ? (
        <>
          {c.fieldOwner ? (
            <p>
              Assigned field executive: <b>{personLabel(names, c.fieldOwner)}</b>
            </p>
          ) : (
            <Notice warn>
              No field executive in {officeName} covers this property. Choose an executive manually.
            </Notice>
          )}
          <Input
            label="Override field executive"
            value={manual}
            options={options}
            onChange={setManual}
          />
          <Button
            disabled={overrideLocked || !manual || manual === c.fieldOwner}
            onClick={() => change('overrideField', { accountId: manual })}
          >
            Override field assignment
          </Button>
        </>
      ) : (
        <>
          {!officeName && (
            <Notice warn>
              No single office matches this property. Update its location or choose an office
              verifier.
            </Notice>
          )}
          <p>{c.casePreparation.instructions}</p>
          {prompts.length > 0 && (
            <ul>
              {prompts.map((p) => (
                <li key={p.key}>{p.label}</li>
              ))}
            </ul>
          )}
          <Button kind="link" onClick={openDocument}>
            Open case document
          </Button>
          {c.officeOwner === ws.actor && (
            <>
              <label className="check">
                <input
                  type="checkbox"
                  checked={confirm}
                  onChange={(e) => setConfirm(e.target.checked)}
                />
                I verified the case document
              </label>
              <Button
                kind="primary"
                disabled={locked || !confirm}
                onClick={() => change('assign', { confirm })}
              >
                Verify and assign
              </Button>
            </>
          )}
          <details open={!officeName || undefined}>
            <summary>Change office routing</summary>
            <div className="grid">
              <Input
                label="Property PIN / ZIP code"
                value={location.postalCode}
                onChange={(postalCode) => setLocation({ ...location, postalCode })}
              />
              <TerritoryInput
                config={ws.config}
                value={location.territory}
                onChange={(territory) => setLocation({ ...location, territory })}
              />
              <Input
                label="Property coordinates"
                value={location.coordinates}
                onChange={(coordinates) => setLocation({ ...location, coordinates })}
              />
            </div>
            <Button disabled={overrideLocked} onClick={() => change('routeOffice', location)}>
              Route by property location
            </Button>
            <Input label="Office verifier" value={manual} options={options} onChange={setManual} />
            <Button
              disabled={overrideLocked || !manual}
              onClick={() => change('routeOffice', { ...location, accountId: manual })}
            >
              Assign office verifier
            </Button>
          </details>
        </>
      )}
    </section>
  );
}
