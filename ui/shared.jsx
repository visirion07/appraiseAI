import React from 'react';
import { openPath, thumbnail } from 'appraise-host';

export function Button({ children, kind = '', ...props }) {
  return (
    <button type="button" className={kind} {...props}>
      {children}
    </button>
  );
}
export function Link({ to, children }) {
  return (
    <button type="button" className="link" onClick={() => openPath(to)}>
      {children}
    </button>
  );
}
export function PhotoPreview({ file }) {
  const [expanded, setExpanded] = React.useState(false),
    [url, setUrl] = React.useState(''),
    [error, setError] = React.useState('');
  React.useEffect(() => {
    if (!expanded) return;
    let active = true,
      objectUrl = '';
    thumbnail(file.id)
      .then((blob) => {
        if (active) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [expanded, file.id]);
  return (
    <details
      onToggle={(e) => {
        setExpanded(e.currentTarget.open);
        if (!e.currentTarget.open) {
          setUrl('');
          setError('');
        }
      }}
    >
      <summary>Preview photograph</summary>
      {url && <img className="photo" src={url} alt={file.caption || file.category} />}
      {error && <small>{error}</small>}
    </details>
  );
}
export function Input({
  label,
  value,
  onChange,
  options,
  type = 'text',
  required = false,
  wide = false,
  help,
  disabled = false,
  multiline = false,
  ...rest
}) {
  const id = React.useId();
  const props = {
    id,
    value: value ?? '',
    onChange: (e) => onChange(e.target.value),
    required,
    disabled,
    'aria-describedby': help ? id + '-hint' : undefined,
    ...rest,
  };
  return (
    <div className={'control' + (wide ? ' wide' : '')}>
      <label htmlFor={id}>
        {label}
        {required && ' *'}
      </label>
      {options ? (
        <select {...props}>
          {options.map((o) => {
            const [v, l] = typeof o === 'string' ? [o, o] : [o.value, o.label];
            return (
              <option key={v} value={v}>
                {l}
              </option>
            );
          })}
        </select>
      ) : multiline ? (
        <textarea rows={3} {...props} />
      ) : (
        <input type={type} {...props} />
      )}
      {help && <small id={id + '-hint'}>{help}</small>}
    </div>
  );
}
export function Tag({ children }) {
  const tone = ['Closed', 'Submitted', 'Report approved', 'Resolved', 'Ready for report'].includes(
    children,
  )
    ? 'success'
    : ['Report rejected', 'Corrections required', 'Open'].includes(children)
      ? 'warning'
      : '';
  return <span className={'tag ' + tone}>{children}</span>;
}
export function Notice({ children, warn = false }) {
  return <div className={'notice' + (warn ? ' warn' : '')}>{children}</div>;
}
export function Tabs({ items, value, set, label = 'Sections' }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((t) => (
        <button
          type="button"
          aria-current={t === value ? 'page' : undefined}
          key={t}
          onClick={() => set(t)}
        >
          {t}
        </button>
      ))}
    </nav>
  );
}
export function Head({ over, title, action }) {
  return (
    <div className="head">
      <div>
        {over && <div className="eyebrow">{over}</div>}
        <h1>{title}</h1>
      </div>
      {action}
    </div>
  );
}
export function Steps({ items, index, set }) {
  return (
    <div className="steps">
      {items.map((t, i) => (
        <button
          type="button"
          aria-current={index === i ? 'step' : undefined}
          key={t}
          onClick={() => set(i)}
        >
          <span>{i + 1}</span>
          {t}
        </button>
      ))}
    </div>
  );
}
export function History({ rows }) {
  return rows.length ? (
    <ol className="history">
      {[...rows].reverse().map((a, i) => (
        <li key={i}>
          <b>{a.event}</b>
          <small>
            {a.actor} · {new Date(a.time).toLocaleString()}
          </small>
        </li>
      ))}
    </ol>
  ) : (
    <p className="empty">No activity yet.</p>
  );
}
export function SourceList({ sources }) {
  return (
    <div>
      {sources.pages.map((p) => (
        <div className="source" key={p.role}>
          <b>{p.role === 'bank' ? 'Requester guideline' : 'Firm SOP'}</b>
          {p.unavailable ? (
            <Notice warn>Page unavailable to this account.</Notice>
          ) : (
            <>
              <Link to={p.source.href}>
                {p.source.label} · v{p.source.version}
              </Link>
              <p>{p.excerpt}</p>
            </>
          )}
        </div>
      ))}
      {sources.history && (
        <div className="source">
          <b>Historical valuation</b>
          {sources.history.unavailable ? (
            <Notice warn>Historical issue unavailable to this account.</Notice>
          ) : (
            <>
              <Link to={'/browse/' + sources.history.key}>{sources.history.key}</Link>
              <p>
                {sources.history.propertyId} · {sources.history.areaKind} · {sources.history.area}{' '}
                {sources.history.unit} · {sources.history.basis}
              </p>
            </>
          )}
        </div>
      )}
      {!sources.pages.length && !sources.history && (
        <p className="empty">No external sources configured for this case.</p>
      )}
    </div>
  );
}
