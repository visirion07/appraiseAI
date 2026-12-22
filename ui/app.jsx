import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import * as host from 'appraise-host';
import { Button, Input, Head, Tabs, Tag, Notice, History, SourceList } from './shared.jsx';
import { CaseView } from './case.jsx';
import { Setup } from './setup.jsx';
import { Intake } from './intake.jsx';
import { Mailbox, MailOrigin } from './mailbox.jsx';
import './style.css';

function Queue({ rows, tab, ws, open }) {
  const [q, search] = useState('');
  const filtered = rows
    .filter((r) =>
      tab === 'My assignments'
        ? r.assignee === ws.actor
        : tab === 'Review queue'
          ? [
              'Assignment rejected',
              'Evidence review',
              'Corrections required',
              'Report review',
              'Report rejected',
            ].includes(r.phase || r.status)
          : true,
    )
    .filter((r) =>
      [r.address, r.key, r.bank, r.status, r.phase, r.assigneeName]
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase()),
    );
  return (
    <>
      {tab === 'Summary' && (
        <div className="metrics">
          {[
            ['Active cases', rows.filter((r) => r.status !== 'Closed').length],
            [
              'Awaiting review',
              rows.filter(
                (r) =>
                  ['Assignment rejected', 'Evidence review'].includes(r.phase) ||
                  r.status === 'Report review',
              ).length,
            ],
            ['Open findings', rows.reduce((n, r) => n + (r.open || 0), 0)],
          ].map(([label, n]) => (
            <div key={label}>
              <span>{label}</span>
              <strong>{n}</strong>
            </div>
          ))}
        </div>
      )}
      <section className="panel">
        <div className="between">
          <h2>{tab === 'Summary' ? 'Recent valuations' : tab}</h2>
          <Input label="Search cases" type="search" value={q} onChange={search} />
        </div>
        {filtered.length ? (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Case</th>
                  <th>Property and requester</th>
                  <th>Assignee</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Button kind="link" onClick={() => open(r.id)}>
                        {r.key}
                      </Button>
                    </td>
                    <td>
                      <b>{r.address}</b>
                      <small>
                        {r.bank}
                        {r.escalated ? ' · Escalated to office' : ''}
                      </small>
                    </td>
                    <td>{r.assigneeName || r.assignee || 'Unassigned'}</td>
                    <td>
                      <Tag>{r.status}</Tag>
                      <small>
                        {r.pending
                          ? 'Jira update pending'
                          : r.drafting
                            ? 'Waiting for Rovo'
                            : r.phase}
                      </small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">{q ? 'No cases match this search.' : 'No cases in this view.'}</p>
        )}
      </section>
    </>
  );
}
function App() {
  const [ws, setWs] = useState(null),
    [detail, setDetail] = useState(null),
    [id, setId] = useState(''),
    [tab, setTab] = useState('Summary'),
    [startAtKnowledge, setStartAtKnowledge] = useState(false);
  const [rows, setRows] = useState([]),
    [activity, setActivity] = useState([]),
    [sources, setSources] = useState(null);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(0);
  const run = useCallback(async (fn) => {
    setBusy((n) => n + 1);
    setError('');
    try {
      return await fn();
    } catch (e) {
      setError(e.message || 'Request failed.');
    } finally {
      setBusy((n) => n - 1);
    }
  }, []);
  async function readRows(method) {
    let cursor = '';
    const seen = new Set(),
      items = new Map();
    do {
      if (seen.has(cursor)) throw Error('Jira returned a repeated page. Refresh to reload cases.');
      seen.add(cursor);
      const page = await host.call(method, { cursor });
      for (const row of page.rows) items.set(row.id, row);
      cursor = page.cursor;
    } while (cursor);
    return [...items.values()];
  }
  async function queue() {
    setRows(await readRows('list'));
  }
  async function open(issueId) {
    const d = await host.call('detail', { issueId });
    setId(issueId);
    setDetail(d);
    setTab('Case');
    return d;
  }
  async function reloadCase(refreshTicket = false) {
    const fresh = await open(id);
    const nativeChange =
      detail.issue.statusId !== fresh.issue.statusId ||
      detail.issue.assignee !== fresh.issue.assignee;
    if (ws.issueId && host.refreshIssueView && (refreshTicket || nativeChange)) {
      try {
        await host.refreshIssueView();
      } catch {
        setError('The case is up to date. Reload this Jira tab to refresh the ticket.');
      }
    }
    return fresh;
  }
  async function boot() {
    const data = await host.call('workspace');
    setWs(data);
    if (!data.config) {
      setTab('Configuration');
      return;
    }
    if (data.issueId) {
      await open(data.issueId);
      return;
    }
    await queue();
    setTab(data.roles.field && !data.roles.office ? 'My assignments' : 'Summary');
  }
  async function showReturnedAssignment() {
    setDetail(null);
    setId('');
    setTab('Assignment returned');
    if (ws.issueId && host.refreshIssueView) await host.refreshIssueView();
  }
  useEffect(() => {
    run(boot);
  }, []);
  const waiting =
    detail?.record?.data.reportRequest?.state === 'waiting' ||
    detail?.record?.data.casePreparation?.state === 'waiting' ||
    (detail?.record?.data.pending?.kind === 'clearDraftLabel' && !detail.record.data.pending.error);
  useEffect(() => {
    if (!waiting || !id) return;
    let active = true,
      timer;
    async function refreshDraft() {
      try {
        const fresh = await host.call('detail', { issueId: id });
        if (active)
          setDetail((previous) =>
            previous?.issue.id === id && previous.record.revision <= fresh.record.revision
              ? fresh
              : previous,
          );
      } catch (error) {
        if (active) setError(error.message);
      }
      if (active) timer = setTimeout(refreshDraft, 15000);
    }
    timer = setTimeout(refreshDraft, 5000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [waiting, id]);
  async function nav(t, openKnowledgeSetup = false) {
    setError('');
    setDetail(null);
    setId('');
    if (t === 'Configuration') setStartAtKnowledge(openKnowledgeSetup);
    setTab(t);
    if (t === 'Knowledge Brain') setSources(await host.call('knowledge'));
    if (t === 'Activity')
      setActivity((await readRows('activity')).sort((a, b) => a.time.localeCompare(b.time)));
    if (['Summary', 'All work', 'My assignments', 'Review queue'].includes(t)) await queue();
  }
  const tabs = [
    'Summary',
    'All work',
    'My assignments',
    ...(ws?.roles.review || ws?.roles.office ? ['Review queue'] : []),
    'Knowledge Brain',
    'Activity',
    ...(ws?.roles.admin ? ['Configuration', 'Mailbox'] : []),
  ];
  const isCase = tab === 'Case' && !!detail;
  const refresh = () => run(isCase ? () => reloadCase(true) : boot);
  return (
    <main className={ws?.issueId ? 'issueapp' : 'projectapp'}>
      {host.preview && (
        <div className="fixturebar">
          <span>Local preview · fictional firm</span>
          <label>
            Act as{' '}
            <select
              aria-label="Preview identity"
              value={host.preview.actor()}
              onChange={(e) => host.preview.switchActor(e.target.value)}
            >
              {host.preview.team.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <header className="mast">
        <div className="wordmark">
          <img src="./app-icon.svg" alt="" width="32" height="32" />
          appraise<span>.ai</span>
        </div>
        <span className="firm">{ws?.config?.firm || 'Property valuations'}</span>
        {ws && (
          <Button kind="link" onClick={refresh}>
            Refresh
          </Button>
        )}
      </header>
      {busy > 0 && (
        <div className="progress" role="status">
          Working…
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}{' '}
          <Button kind="link" onClick={refresh}>
            Refresh view
          </Button>
        </div>
      )}
      <div aria-busy={!!busy} inert={busy ? '' : undefined} className="content">
        {!ws && !error && <p>Opening valuation workspace…</p>}
        {ws && ws.config && !ws.issueId && !isCase && (
          <>
            <Head
              over={ws.projectKey || 'Jira project'}
              title="Valuation workspace"
              action={
                ws.roles.office && (
                  <Button kind="primary" onClick={() => run(() => nav('Intake'))}>
                    Create valuation
                  </Button>
                )
              }
            />
            <Tabs value={tab} items={tabs} set={(t) => run(() => nav(t))} />
          </>
        )}
        {ws &&
          tab === 'Configuration' &&
          (ws.roles.admin ? (
            <Setup ws={ws} run={run} finish={boot} startAtKnowledge={startAtKnowledge} />
          ) : (
            <Notice>A project administrator can activate appraise.ai for this project.</Notice>
          ))}
        {ws?.config && ws.roles.admin && tab === 'Mailbox' && (
          <Mailbox ws={ws} run={run} configure={() => run(() => nav('Configuration'))} />
        )}
        {ws?.config && tab === 'Intake' && <Intake ws={ws} run={run} onOpen={open} />}
        {ws?.config && tab === 'Assignment returned' && (
          <Notice>Assignment rejected. The office has received your reason.</Notice>
        )}
        {ws?.config && ['Summary', 'All work', 'My assignments', 'Review queue'].includes(tab) && (
          <Queue ws={ws} tab={tab} rows={rows} open={(i) => run(() => open(i))} />
        )}
        {ws?.config && tab === 'Knowledge Brain' && sources && (
          <section className="panel">
            <h2>Knowledge Brain</h2>
            <SourceList
              sources={sources}
              workspace
              configure={ws.roles.admin ? () => run(() => nav('Configuration', true)) : null}
            />
          </section>
        )}
        {ws?.config && tab === 'Activity' && (
          <section className="panel">
            <h2>Case activity</h2>
            <History rows={activity} />
          </section>
        )}
        {ws &&
          isCase &&
          (detail.record ? (
            <>
              <CaseView
                key={id}
                ws={ws}
                detail={detail}
                run={run}
                reload={reloadCase}
                onReturned={showReturnedAssignment}
                back={ws.issueId ? null : () => run(() => nav('Summary'))}
              />
              {(detail.mail?.threadId || detail.mail?.messageId || Boolean(detail.mail?.followups?.length)) && <MailOrigin mail={detail.mail} />}
            </>
          ) : (
            <Intake
              key={detail.issue.id}
              ws={ws}
              mail={detail.mail}
              issue={detail.issue}
              run={run}
              onOpen={() => reloadCase()}
            />
          ))}
      </div>
    </main>
  );
}
createRoot(document.getElementById('root')).render(<App />);
