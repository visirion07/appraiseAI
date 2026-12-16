import React from 'react';
import { Button, Input, personLabel } from './shared.jsx';
import { dispatchTerritories } from '../src/model.js';

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function TerritoryInput({ config, value, onChange }) {
  const id = React.useId();
  return (
    <>
      <Input
        label="Inspection territory"
        value={value}
        onChange={onChange}
        list={id}
        maxLength={80}
      />
      <datalist id={id}>
        {dispatchTerritories(config).map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  );
}

export function DispatchSettings({ value, fieldTeam, names, onChange }) {
  const roster = value || {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    profiles: [],
  };
  const update = (profile) => {
    const others = roster.profiles.filter((p) => p.accountId !== profile.accountId);
    onChange({ ...roster, profiles: [...others, profile] });
  };
  return (
    <section>
      <h3>Field territories and shifts</h3>
      <Input
        label="Dispatch time zone"
        value={roster.timeZone}
        help="Use a named time zone, such as Asia/Kolkata. All shifts use this clock."
        onChange={(timeZone) => onChange({ ...roster, timeZone })}
      />
      {fieldTeam.map((accountId) => {
        const name = personLabel(names, accountId);
        const p = roster.profiles.find((profile) => profile.accountId === accountId);
        if (!p)
          return (
            <p key={accountId}>
              <Button
                onClick={() =>
                  update({
                    accountId,
                    territories: [],
                    days: [1, 2, 3, 4, 5],
                    allDay: false,
                    start: '09:00',
                    end: '17:00',
                  })
                }
              >
                Set coverage for {name}
              </Button>
            </p>
          );
        return (
          <fieldset key={accountId}>
            <legend>{name}</legend>
            <Input
              label="Territories"
              value={p.territories.join('\n')}
              multiline
              help="Enter one territory per line. An inspection matches by its territory name."
              onChange={(v) => update({ ...p, territories: v.split('\n') })}
            />
            <fieldset>
              <legend>Shift starts on</legend>
              {days.map((day, i) => (
                <label className="check" key={day}>
                  <input
                    type="checkbox"
                    checked={p.days.includes(i + 1)}
                    onChange={(event) =>
                      update({
                        ...p,
                        days: event.target.checked
                          ? [...p.days, i + 1]
                          : p.days.filter((d) => d !== i + 1),
                      })
                    }
                  />
                  {day}
                </label>
              ))}
            </fieldset>
            <label className="check">
              <input
                type="checkbox"
                checked={p.allDay === true}
                onChange={(event) =>
                  update({
                    ...p,
                    allDay: event.target.checked,
                    start: p.start || '09:00',
                    end: p.end || '17:00',
                  })
                }
              />
              All day
            </label>
            {!p.allDay && (
              <div className="grid">
                <Input
                  label="Shift starts"
                  type="time"
                  value={p.start}
                  onChange={(start) => update({ ...p, start })}
                />
                <Input
                  label="Shift ends"
                  type="time"
                  value={p.end}
                  onChange={(end) => update({ ...p, end })}
                  help="An earlier end time finishes the following day."
                />
              </div>
            )}
            <Button
              kind="link"
              onClick={() =>
                onChange({
                  ...roster,
                  profiles: roster.profiles.filter((profile) => profile.accountId !== accountId),
                })
              }
            >
              Remove coverage
            </Button>
          </fieldset>
        );
      })}
    </section>
  );
}
