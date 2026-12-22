import React, { useEffect, useState } from 'react';
import { call, exampleSetup, exampleLocations, openPath } from 'appraise-host';
import { PROPERTY_TYPES, STAGES, CURRENT_STAGES, UNITS } from '../src/model.js';
import { Input, Button, Head, Steps, Notice, Link, personLabel, personLabels } from './shared.jsx';
import { KnowledgeSetup, pageCount } from './knowledge-setup.jsx';
import { DispatchSettings } from './dispatch-settings.jsx';
import { OfficeSettings, newOffice } from './office-settings.jsx';
const steps = [
  'Firm details',
  'Jira project',
  'Workflow',
  'Knowledge sources',
  'Inspection templates',
  'Team permissions',
  'Test and activate',
];
const roles = {
  offices: 'Office intake',
  fieldTeam: 'Field executives',
  reviewers: 'Reviewing officers',
};
function mappingFor(type) {
  const options = type?.statuses || [];
  return Object.fromEntries(
    STAGES.map((stage, i) => {
      const exact = options.find((s) => s.name.toLowerCase() === stage.toLowerCase());
      const category = i === 0 ? 'new' : i >= 6 ? 'done' : 'indeterminate';
      return [
        stage,
        (exact || options.find((s) => s.statusCategory?.key === category) || options[0])?.id || '',
      ];
    }),
  );
}
export function Setup({ ws, run, finish, startAtKnowledge = false }) {
  const [step, setStep] = useState(startAtKnowledge ? steps.indexOf('Knowledge sources') : 0),
    [types, setTypes] = useState([]),
    [query, setQuery] = useState(''),
    [users, setUsers] = useState([]),
    [knownNames, setKnownNames] = useState(null),
    [choice, setChoice] = useState('');
  const [draft, setDraft] = useState(
    () =>
      ws.config || {
        firm: '',
        unit: 'sq ft',
        bank: '',
        types: ['Independent house', 'Apartment'],
        sopPage: '',
        bankPage: '',
        locations: exampleLocations,
        offices: [],
        fieldTeam: [],
        reviewers: [],
        approvers: [],
        mapping: {},
        ...exampleSetup,
      },
  );
  const set = (key, v) => setDraft((d) => ({ ...d, [key]: v }));
  useEffect(() => {
    let alive = true;
    run(async () => {
      const data = await call('catalog');
      if (!alive) return;
      setTypes(data);
      setDraft((d) => {
        if (d.workType) return d;
        const type = data.find((t) => !t.subtask);
        return {
          ...d,
          workType: type?.id || '',
          correctionType: data.find((t) => t.subtask)?.id || '',
          mapping: mappingFor(type),
        };
      });
    });
    return () => {
      alive = false;
    };
  }, []);
  const selected = types.find((t) => t.id === draft.workType);
  const sourceCount = pageCount(draft);
  const rememberNames = (rows) =>
    setKnownNames((previous) => ({ ...previous, ...personLabels(rows) }));
  useEffect(() => {
    if (step !== 5) return;
    let active = true;
    call('people', { roster: 'team' })
      .catch(() => [])
      .then((rows) => {
        if (active) rememberNames(rows);
      });
    return () => {
      active = false;
    };
  }, [step, ws.projectId, ws.configRevision, ws.actor]);
  const lookup = () =>
    run(async () => {
      const result = await call('people', { query });
      rememberNames(result);
      setUsers(result);
      setChoice(result[0]?.id || '');
    });
  const toggle = (key, item) =>
    setDraft((current) => {
      const removing = current[key].includes(item);
      const next = {
        ...current,
        [key]: removing ? current[key].filter((x) => x !== item) : [...current[key], item],
      };
      if (removing && key === 'fieldTeam' && current.dispatch) {
        next.dispatch = {
          ...current.dispatch,
          profiles: current.dispatch.profiles.filter((p) => p.accountId !== item),
        };
      }
      return next;
    });
  return (
    <>
      <Head over={'Project ' + (ws.projectKey || ws.projectId)} title="Set up appraise.ai" />
      <Steps items={steps} index={step} set={setStep} />
      <section className="panel">
        <h2>{steps[step]}</h2>
        {step === 0 && !ws.config && (
          <div className="knowledge-ready">
            <strong>Before you start</strong>
            <p>You can use the built-in library right away. Confluence is optional. To add firm
              procedures or bank guidelines, ask a site admin to connect Confluence for this installation.
              Choose your pages in step 4.</p>
            <p>Before creating a case, enable one <Link to="https://github.com/visirion07/appraiseAI/blob/main/docs/submission/judges.md#2-enable-the-rovo-rule-before-creating-a-case">Jira Automation rule for Rovo</Link> in this project.</p>
          </div>
        )}
        {step === 0 && (
          <div className="grid">
            <Input label="Firm name" value={draft.firm} onChange={(v) => set('firm', v)} required />
            <Input
              label="Preferred area unit"
              value={draft.unit}
              onChange={(v) => set('unit', v)}
              options={UNITS}
            />
          </div>
        )}
        {step === 1 && (
          <>
            <p>
              Configure this Jira project, or create a project in Jira and open its appraise.ai
              page.
            </p>
            <Button onClick={() => openPath('/jira/projects')}>Open Jira projects</Button>
            <div className="grid">
              <Input
                label="Valuation work type"
                value={draft.workType}
                options={types
                  .filter((t) => !t.subtask)
                  .map((t) => ({ value: t.id, label: t.name }))}
                onChange={(v) => {
                  set('workType', v);
                  set('mapping', mappingFor(types.find((t) => t.id === v)));
                }}
              />
              <Input
                label="Correction subtask type"
                value={draft.correctionType}
                options={[
                  { value: '', label: 'Choose a subtask type' },
                  ...types.filter((t) => t.subtask).map((t) => ({ value: t.id, label: t.name })),
                ]}
                onChange={(v) => set('correctionType', v)}
              />
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <p>
              Map each case stage to a status in the selected work type. Multiple stages can share a
              Jira status.
            </p>
            <div className="grid">
              {CURRENT_STAGES.map((s) => (
                <Input
                  key={s}
                  label={s}
                  placeholder="Choose a Jira status"
                  value={draft.mapping[s]}
                  options={(selected?.statuses || []).map((t) => ({ value: t.id, label: t.name }))}
                  onChange={(v) => set('mapping', { ...draft.mapping, [s]: v })}
                />
              ))}
            </div>
          </>
        )}
        {step === 3 && (
          <KnowledgeSetup draft={draft} set={set} run={run} connected={ws.confluenceConnected} />
        )}
        {step === 4 && (
          <>
            <Input
              label="Requester profile"
              value={draft.bank}
              onChange={(v) => set('bank', v)}
              required
            />
            <fieldset>
              <legend>Enabled property types</legend>
              {PROPERTY_TYPES.map((t) => (
                <label className="check" key={t}>
                  <input
                    type="checkbox"
                    checked={draft.types.includes(t)}
                    onChange={() => toggle('types', t)}
                  />
                  {t}
                </label>
              ))}
            </fieldset>
          </>
        )}
        {step === 5 && (
          <>
            <div className="row">
              <Input label="Find a Jira user" type="search" value={query} onChange={setQuery} />
              <Button onClick={lookup}>Find users</Button>
            </div>
            {users.length > 0 && (
              <Input
                label="Person to add"
                value={choice}
                options={users.map((u) => ({ value: u.id, label: u.name }))}
                onChange={setChoice}
              />
            )}
            {draft.locations ? (
              <OfficeSettings locations={draft.locations} selected={choice} names={knownNames}
                onChange={(v) => set('locations', v)} />
            ) : (
              <Button onClick={() => set('locations', [newOffice(draft)])}>Set up office locations</Button>
            )}
            <div className="grid">
              {Object.entries(roles).filter(([key]) => !draft.locations || key === 'reviewers').map(([key, label]) => (
                <div className="rolebox" key={key}>
                  <h3>{label}</h3>
                  {key === 'offices' && (
                    <p>
                      These people can receive new valuations and assign inspections to field
                      executives.
                    </p>
                  )}
                  {draft[key].map((id) => (
                    <div key={id} className="between">
                      <span>{personLabel(knownNames, id)}</span>
                      <Button
                        kind="link"
                        aria-label={'Remove ' + personLabel(knownNames, id) + ' from ' + label}
                        onClick={() => toggle(key, id)}
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                  <div className="actions">
                    <Button
                      disabled={!choice || draft[key].includes(choice)}
                      onClick={() => toggle(key, choice)}
                    >
                      Add selected
                    </Button>
                    <Button
                      disabled={draft[key].includes(ws.actor)}
                      onClick={() => toggle(key, ws.actor)}
                    >
                      Add me
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            {!draft.locations && <DispatchSettings
              value={draft.dispatch}
              fieldTeam={draft.fieldTeam}
              names={knownNames}
              onChange={(v) => set('dispatch', v)}
            />}
          </>
        )}
        {step === 6 && (
          <>
            <dl>
              <dt>Firm and project</dt>
              <dd>
                {draft.firm} · {ws.projectKey || ws.projectId}
              </dd>
              <dt>Inspection templates</dt>
              <dd>{draft.types.join(', ')}</dd>
              {draft.locations && <><dt>Office locations</dt><dd>{draft.locations.length}</dd></>}
              <dt>Field executives</dt>
              <dd>{draft.locations ? draft.locations.flatMap((o) => o.employees).filter((p) => p.role !== 'office').length : draft.fieldTeam.length}</dd>
              <dt>Knowledge sources</dt>
              <dd>{sourceCount
                ? 'Built-in library and ' + sourceCount + ' Confluence ' + (sourceCount === 1 ? 'page' : 'pages')
                : 'Built-in library only · Confluence is optional'}</dd>
            </dl>
            <Notice>
              Activation checks Jira status mappings and reads each configured source as your
              account.
            </Notice>
          </>
        )}
        <div className="actions">
          <Button disabled={!step} onClick={() => setStep(step - 1)}>
            Back
          </Button>
          {step < 6 ? (
            <Button kind="primary" onClick={() => setStep(step + 1)}>
              Continue
            </Button>
          ) : (
            <Button
              kind="primary"
              onClick={() =>
                run(async () => {
                  await call('configure', { revision: ws.configRevision, config: draft });
                  await finish();
                })
              }
            >
              Test and activate
            </Button>
          )}
        </div>
      </section>
    </>
  );
}
