import React, { useState } from 'react';
import { call } from 'appraise-host';
import { PROPERTY_TYPES } from '../src/model.js';
import { Button, Input, Link, Notice } from './shared.jsx';
import { FormatSettings } from './format-settings.jsx';

export function pageCount(draft) {
  return (
    [draft.sopPage, draft.bankPage].filter((id) => id?.trim()).length + (draft.formats?.length || 0)
  );
}

export function KnowledgeSetup({ draft, set, run, connected }) {
  const [check, setCheck] = useState(null);
  const [status, setStatus] = useState(connected);
  const count = pageCount(draft);
  function edit(key, value) {
    setCheck(null);
    set(key, value);
  }
  function checkPages() {
    setCheck(null);
    run(async () => {
      const { sopPage, bankPage, formats } = draft;
      const result = await call('checkKnowledgeSources', { sopPage, bankPage, formats });
      setStatus(result.connected);
      setCheck(result);
    });
  }
  return (
    <>
      <div className="knowledge-ready">
        <strong>Built-in library ready</strong>
        <p>
          Field checklists, valuation guidance and report forms are included. Leave the fields blank
          and select <b>Continue</b> to use them on their own.
        </p>
      </div>
      <div className="between knowledge-heading">
        <h3>
          Confluence <small>Optional</small>
        </h3>
        <span className={status === true ? 'tag success' : 'tag'}>
          {status === true
            ? 'Connected to this site'
            : status === false
              ? 'Not connected to this site'
              : 'Connection unconfirmed'}
        </span>
      </div>
      {status === true ? (
        <p>
          This installation is connected. Choose the firm and requester pages for this Jira project.
        </p>
      ) : (
        <p className="knowledge-admin">
          A site admin connects Confluence once for each appraise.ai installation. In{' '}
          <Link to="https://admin.atlassian.com/">Atlassian Administration</Link>, select this site,
          open <b>Connected apps → appraise.ai → View app details</b> and connect Confluence. Return
          here to check the connection.
        </p>
      )}
      <p>
        Use published pages on this site. In a page URL, copy the number after <code>/pages/</code>.
        Give your team and the Rovo rule’s account permission to view each page.
      </p>
      <div className="grid">
        <Input
          label="Firm SOP page ID"
          value={draft.sopPage}
          inputMode="numeric"
          onChange={(value) => edit('sopPage', value)}
        />
        <Input
          label="Requester guideline page ID"
          value={draft.bankPage}
          inputMode="numeric"
          onChange={(value) => edit('bankPage', value)}
        />
      </div>
      <FormatSettings
        formats={draft.formats}
        onChange={(value) => edit('formats', value)}
        propertyTypes={PROPERTY_TYPES}
      />
      <div className="row">
        <Button onClick={checkPages}>{count ? 'Check pages' : 'Check connection'}</Button>
        <small>
          {count
            ? 'Tests page access with your account. No changes are saved.'
            : 'Checks this installation without saving changes.'}
        </small>
      </div>
      <div aria-live="polite">
        {check && !count && (
          <Notice success={status === true}>
            {status === true
              ? 'Confluence is connected. Add page IDs to check access.'
              : status === false
                ? 'Confluence is not connected. You can still use the built-in library.'
                : 'The site connection could not be confirmed. Check a published page ID or continue with the built-in library.'}
          </Notice>
        )}
        {check?.results.map(({ label, pageId, title, version }, i) => (
          <Notice key={i} success={!!title} warn={!title}>
            <b>
              {label} · {pageId}
            </b>{' '}
            {title
              ? '— ' + title + ' · v' + version
              : '— Unavailable. Check the site connection, page ID, published content and view permissions.'}
          </Notice>
        ))}
      </div>
    </>
  );
}
