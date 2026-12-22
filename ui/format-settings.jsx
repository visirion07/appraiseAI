import React from 'react';
import { Button, Input } from './shared.jsx';

export function FormatSettings({ formats = [], onChange, propertyTypes }) {
  function update(index, key, value) {
    onChange(formats.map((rule, i) => (i === index ? { ...rule, [key]: value } : rule)));
  }
  return (
    <fieldset>
      <legend>Firm document formats</legend>
      <p>
        Register a published Confluence page for each case or report format. Leave the scope blank
        for a firm default. New cases use the most specific matching format and retain its page
        version.
      </p>
      {formats.map((rule, i) => (
        <div className="source" key={i}>
          <div className="grid">
            <Input
              label="Document type"
              options={[
                { value: 'case', label: 'Field case document' },
                { value: 'report', label: 'Officer report' },
              ]}
              value={rule.kind}
              onChange={(v) => update(i, 'kind', v)}
            />
            <Input
              label="Format page ID"
              value={rule.pageId}
              onChange={(v) => update(i, 'pageId', v)}
              required
            />
            <Input
              label="Requester"
              value={rule.requester}
              onChange={(v) => update(i, 'requester', v)}
            />
            <Input label="Branch" value={rule.branch} onChange={(v) => update(i, 'branch', v)} />
            <Input label="Program" value={rule.program} onChange={(v) => update(i, 'program', v)} />
            <Input
              label="Property type"
              options={[{ value: '', label: 'All property types' }, ...propertyTypes]}
              value={rule.propertyType}
              onChange={(v) => update(i, 'propertyType', v)}
            />
          </div>
          <Button kind="link" onClick={() => onChange(formats.filter((_, j) => j !== i))}>
            Remove format
          </Button>
        </div>
      ))}
      <Button onClick={() => onChange([...formats, { kind: 'case', pageId: '' }])}>
        Add document format
      </Button>
      <details>
        <summary>How to author a format in Confluence</summary>
        <p>
          Use headings for sections and tables for schedules. On a case page, write{' '}
          <b>Required: Plot boundary material</b> or put a question in the first cell of an otherwise empty
          row. A trailing * makes a table question required.
        </p>
        <p>
          On a report page, use a two-column label and value table, or insert fields such as{' '}
          <code>{'{{applicant}}'}</code>, <code>{'{{property}}'}</code> and{' '}
          <code>{'{{built-up area}}'}</code>. Use <code>{'{{section}}'}</code> for Rovo’s
          observations under a heading. The officer can edit the resulting text and tables.
        </p>
      </details>
    </fieldset>
  );
}
