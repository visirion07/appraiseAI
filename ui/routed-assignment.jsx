import React, { useEffect, useState } from 'react';
import { call } from 'appraise-host';
import { canReplaceFailedAssignment } from '../src/office-routing.js';
import { Button, Input, Notice, personLabel, personLabels } from './shared.jsx';
import { TerritoryInput } from './dispatch-settings.jsx';

export function RoutedAssignment({ ws, detail, change }) {
  const c = detail.record.data;
  const { officeName } = c.routing;
  const rejected = c.phase === 'Assignment rejected';
  const legacyUnassigned = c.status === 'New request' && !c.routing.dispatchAttempted;
  const [names, setNames] = useState(null);
  const [notes, setNotes] = useState(c.brief.notes ?? c.intake.notes);
  const [manual, setManual] = useState('');
  const [location, setLocation] = useState({
    postalCode: c.intake.postalCode || '',
    territory: c.intake.territory || '',
    coordinates: c.intake.coordinates || '',
  });
  useEffect(() => {
    if (rejected) return;
    let active = true;
    call('people', { roster: 'routing', issueId: c.issueId })
      .catch(() => [])
      .then((people) => {
        if (active) setNames(personLabels(people));
      });
    return () => {
      active = false;
    };
  }, [rejected, c.issueId, ws.configRevision]);

  const locked = !!(c.pending || detail.drift);
  const overrideLocked = locked && !canReplaceFailedAssignment(c, ws.config, detail.issue);
  const options = (field) => [
    { value: '', label: 'Choose an employee' },
    ...ws.config.locations.flatMap((o) =>
      o.employees
        .filter((p) => (field ? p.role !== 'office' : p.role !== 'field'))
        .map((p) => ({
          value: p.accountId,
          label: personLabel(names, p.accountId) + ' · ' + o.name,
        })),
    ),
  ];
  const [desk, setDesk] = useState('');
  return (
    <section className="panel">
      <h2>{rejected ? 'Returned to the office' : 'Field assignment'}</h2>
      {officeName && (
        <p>
          <b>{officeName}</b> · Responsible office employee: {personLabel(names, c.officeOwner)}
        </p>
      )}
      {rejected || legacyUnassigned ? (
        <>
          {c.assignmentRejection && <p>Rejection reason · {c.assignmentRejection.reason}</p>}
          {ws.roles.office && (
            <>
              <Input
                label="Instructions for the visit"
                value={notes}
                onChange={setNotes}
                multiline
              />
              <Button
                kind="primary"
                disabled={locked}
                onClick={() => change('readyForProcessing', { notes })}
              >
                Mark ready for processing
              </Button>
            </>
          )}
        </>
      ) : (
        <>
          {c.fieldOwner ? (
            <p>
              Assigned field executive: <b>{personLabel(names, c.fieldOwner)}</b>
            </p>
          ) : (
            <Notice warn>
              {officeName
                ? 'No field executive at this office covers this property.'
                : 'No single office matches this property.'}{' '}
              Correct the location or select a field executive.
            </Notice>
          )}
          <Input
            label="Override field executive"
            value={manual}
            options={options(true)}
            onChange={setManual}
          />
          <Button
            disabled={overrideLocked || !manual || manual === c.fieldOwner}
            onClick={() => change('overrideField', { accountId: manual })}
          >
            Override field assignment
          </Button>
          {!c.fieldOwner && (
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
              <Input
                label="Responsible office employee"
                value={desk}
                options={options(false)}
                onChange={setDesk}
              />
              <Button
                disabled={overrideLocked || !desk}
                onClick={() => change('routeOffice', { ...location, accountId: desk })}
              >
                Use selected office
              </Button>
            </details>
          )}
        </>
      )}
    </section>
  );
}
