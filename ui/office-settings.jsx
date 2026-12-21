import React, { useState } from 'react';
import { Button, Input, personLabel } from './shared.jsx';

const roleOptions = [
  { value: 'office', label: 'In office' },
  { value: 'field', label: 'Field executive' },
  { value: 'both', label: 'Both' },
];

function CoverageInput({ label, areas, onChange, required }) {
  const [text, setText] = useState(() => areas.join(', '));
  return (
    <Input
      label={label}
      required={required}
      value={text}
      help="Separate PIN/ZIP codes or locality names with commas."
      onChange={(v) => {
        setText(v);
        onChange(
          v
            .split(/[,\n]/)
            .map((area) => area.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}

export function newOffice(config) {
  const office = { id: crypto.randomUUID(), name: '', coordinates: '', areas: [], employees: [] };
  if (config) {
    const { offices, fieldTeam } = config;
    office.employees = [...new Set([...offices, ...fieldTeam])].map((accountId) => ({
      accountId,
      role: offices.includes(accountId)
        ? fieldTeam.includes(accountId)
          ? 'both'
          : 'office'
        : 'field',
      areas: config.dispatch?.profiles.find((p) => p.accountId === accountId)?.territories || [],
    }));
  }
  return office;
}

export function OfficeSettings({ locations, selected, names, onChange }) {
  const used = new Set(locations.flatMap((o) => o.employees.map((p) => p.accountId)));
  function update(id, fields) {
    onChange(locations.map((o) => (o.id === id ? { ...o, ...fields } : o)));
  }
  return (
    <section>
      <h3>Offices and employees</h3>
      <p>
        Add one office per location. Each employee belongs to one office. The firm shares one
        mailbox.
      </p>
      {locations.map((office) => {
        const setEmployees = (employees) => update(office.id, { employees });
        const edit = (accountId, fields) =>
          setEmployees(
            office.employees.map((p) => (p.accountId === accountId ? { ...p, ...fields } : p)),
          );
        return (
          <fieldset key={office.id}>
            <legend>{office.name || 'New office'}</legend>
            <div className="grid">
              <Input
                label="Office location"
                required
                value={office.name}
                onChange={(name) => update(office.id, { name })}
              />
              <Input
                label="Office coordinates"
                value={office.coordinates}
                help="Latitude, longitude. Add coordinates for each office to route by distance."
                onChange={(coordinates) => update(office.id, { coordinates })}
              />
              <CoverageInput
                label="Office PINs or areas"
                areas={office.areas}
                onChange={(areas) => update(office.id, { areas })}
              />
            </div>
            {office.employees.map((p) => (
              <div className="rolebox" key={p.accountId}>
                <h4>{personLabel(names, p.accountId)}</h4>
                <div className="grid">
                  <Input
                    label="Employee role"
                    value={p.role}
                    options={roleOptions}
                    onChange={(role) => edit(p.accountId, { role })}
                  />
                  {p.role !== 'office' && (
                    <CoverageInput
                      label="Field coverage"
                      required
                      areas={p.areas}
                      onChange={(areas) => edit(p.accountId, { areas })}
                    />
                  )}
                </div>
                <Button
                  kind="link"
                  onClick={() =>
                    setEmployees(office.employees.filter((m) => m.accountId !== p.accountId))
                  }
                >
                  Remove employee
                </Button>
              </div>
            ))}
            <div className="actions">
              <Button
                disabled={!selected || used.has(selected)}
                onClick={() =>
                  setEmployees([
                    ...office.employees,
                    { accountId: selected, role: 'office', areas: [] },
                  ])
                }
              >
                Add selected employee
              </Button>
              <Button
                kind="link"
                onClick={() => onChange(locations.filter((o) => o.id !== office.id))}
              >
                Remove office
              </Button>
            </div>
          </fieldset>
        );
      })}
      <Button onClick={() => onChange([...locations, newOffice()])}>Add office</Button>
    </section>
  );
}
