import React, { useEffect, useRef, useState } from 'react';
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { baseKeymap, chainCommands, setBlockType, toggleMark } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import {
  liftListItem,
  sinkListItem,
  splitListItemKeepMarks,
  wrapInList,
} from 'prosemirror-schema-list';
import {
  addColumnAfter,
  addRowAfter,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
  tableEditing,
} from 'prosemirror-tables';
import { openPath, thumbnail } from 'appraise-host';
import { reportSchema as schema, safeReportLink, tableBlock } from '../src/report-document.js';
import 'prosemirror-view/style/prosemirror.css';
import './report-editor.css';

function imageView(initial, allowed) {
  let node = initial,
    cancelled = false,
    url;
  const dom = document.createElement('figure');
  const photo = document.createElement('img');
  const caption = document.createElement('figcaption');
  dom.className = 'report-photo';
  dom.append(photo, caption);
  function describe() {
    photo.alt = node.attrs.alt || 'Inspection photograph';
    caption.textContent = node.attrs.alt || 'Jira attachment ' + node.attrs.id;
  }
  describe();
  const load = async () => {
    if (!allowed.has(node.attrs.id)) {
      caption.textContent += ' · Original unavailable in this inspection';
      return;
    }
    try {
      const bytes = await thumbnail(node.attrs.id);
      if (cancelled) return;
      url = URL.createObjectURL(bytes);
      photo.src = url;
    } catch {
      if (!cancelled) {
        const original = document.createElement('button');
        original.type = 'button';
        original.textContent = 'Open original photograph';
        original.addEventListener('click', () =>
          openPath('/rest/api/3/attachment/content/' + node.attrs.id),
        );
        dom.insertBefore(original, caption);
      }
    }
  };
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer.disconnect();
      load();
    }
  });
  observer.observe(dom);
  return {
    dom,
    update(next) {
      if (next.type !== node.type || next.attrs.id !== node.attrs.id) return false;
      node = next;
      describe();
      return true;
    },
    destroy() {
      cancelled = true;
      observer.disconnect();
      if (url) URL.revokeObjectURL(url);
    },
  };
}

const listType = schema.nodes.list_item;
const shortcuts = keymap({
  'Mod-z': undo,
  'Mod-Shift-z': redo,
  'Mod-y': redo,
  'Mod-b': toggleMark(schema.marks.strong),
  'Mod-i': toggleMark(schema.marks.em),
  'Mod-u': toggleMark(schema.marks.underline),
  Enter: splitListItemKeepMarks(listType),
  Tab: chainCommands(goToNextCell(1), sinkListItem(listType)),
  'Shift-Tab': chainCommands(goToNextCell(-1), liftListItem(listType)),
  'Shift-Enter': (state, dispatch) => {
    dispatch?.(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView());
    return true;
  },
});
function selectionInfo(state) {
  const { $from, from, to, empty, node } = state.selection;
  const marks = empty ? state.storedMarks || $from.marks() : [];
  const active = (mark) =>
    empty ? marks.some((m) => m.type === mark) : state.doc.rangeHasMark(from, to, mark);
  return {
    block: $from.parent.type === schema.nodes.heading ? String($from.parent.attrs.level) : '0',
    bold: active(schema.marks.strong),
    italic: active(schema.marks.em),
    underline: active(schema.marks.underline),
    table: isInTable(state),
    image: node?.type === schema.nodes.attachment_image ? node.attrs : null,
  };
}
function documentHeadings(doc) {
  const headings = [];
  doc.forEach((node, pos) => {
    if (node.type === schema.nodes.heading && node.textContent)
      headings.push({ pos, title: node.textContent });
  });
  return headings;
}
function linkSelection(state) {
  const { from, to, empty, $from } = state.selection;
  const link = schema.marks.link;
  if (!empty) return { from, to, mark: link.isInSet($from.marks()) };
  const parent = $from.parent;
  const next = parent.childAfter($from.parentOffset),
    prev = parent.childBefore($from.parentOffset);
  const at = next.node && link.isInSet(next.node.marks) ? next : prev;
  const mark = at.node && link.isInSet(at.node.marks);
  if (!mark) return { from, to };
  let start = $from.start() + at.offset,
    end = start + at.node.nodeSize;
  for (let i = at.index - 1; i >= 0 && mark.isInSet(parent.child(i).marks); i--)
    start -= parent.child(i).nodeSize;
  for (let i = at.index + 1; i < parent.childCount && mark.isInSet(parent.child(i).marks); i++)
    end += parent.child(i).nodeSize;
  return { from: start, to: end, mark };
}

export function ReportEditor({
  initialDocument,
  editable = false,
  onChange,
  exhibits = [],
  ariaLabel,
}) {
  const container = useRef(null),
    view = useRef(null),
    changed = useRef(onChange),
    source = useRef(exhibits);
  changed.current = onChange;
  source.current = exhibits;
  const [selection, setSelection] = useState({});
  const [headings, setHeadings] = useState([]);
  const [tool, setTool] = useState('');
  const [href, setHref] = useState('');
  const [imageId, setImageId] = useState('');
  const [imageCaption, setImageCaption] = useState('');
  const [error, setError] = useState('');
  const photos = exhibits.filter((file) => /^image\/(?:jpeg|png)$/i.test(file.mime));

  useEffect(() => {
    const state = EditorState.create({
      doc: schema.nodeFromJSON(initialDocument),
      plugins: editable ? [history(), shortcuts, keymap(baseKeymap), tableEditing()] : [],
    });
    const allowed = new Set(
      source.current.filter((e) => /^image\/(?:jpeg|png)$/i.test(e.mime)).map((e) => String(e.id)),
    );
    const editor = new EditorView(container.current, {
      state,
      editable: () => editable,
      nodeViews: { attachment_image: (node) => imageView(node, allowed) },
      attributes: editable
        ? ({ doc }) => ({
            role: 'textbox',
            'aria-label': ariaLabel || 'Report working document',
            'aria-multiline': 'true',
            'aria-placeholder': 'Start writing the valuation report',
            'data-empty': String(doc.childCount === 1 && doc.firstChild.isTextblock && doc.firstChild.content.size === 0),
            spellcheck: 'true',
          })
        : { role: 'document', 'aria-label': ariaLabel || 'Valuation report document' },
      handleClick: (_view, _pos, event) => {
        const anchor = event.target.closest?.('a[href]');
        if (!anchor || (editable && !event.metaKey && !event.ctrlKey)) return false;
        const url = anchor.getAttribute('href');
        if (safeReportLink(url)) openPath(url);
        event.preventDefault();
        return true;
      },
      dispatchTransaction(tr) {
        // applyTransaction includes table normalization appended by editor plugins.
        const { state: next, transactions } = editor.state.applyTransaction(tr);
        editor.updateState(next);
        if (editable) setSelection(selectionInfo(next));
        if (transactions.some((tx) => tx.docChanged)) {
          setHeadings(documentHeadings(next.doc));
          changed.current?.(next.doc.toJSON());
        }
      },
    });
    view.current = editor;
    if (editable) setSelection(selectionInfo(state));
    setHeadings(documentHeadings(state.doc));
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [editable, initialDocument, ariaLabel]);

  const run = (command) => {
    const editor = view.current;
    if (!editor) return;
    command(editor.state, editor.dispatch, editor);
    editor.focus();
  };
  const button = (label, command, pressed) => (
    <button
      type="button"
      aria-pressed={pressed}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => run(command)}
    >
      {label}
    </button>
  );
  const insert = (node) =>
    run((state, dispatch) => {
      dispatch(state.tr.replaceSelectionWith(schema.nodeFromJSON(node)).scrollIntoView());
      return true;
    });
  function listCommand(kind) {
    return (state, dispatch) => {
      const { $from } = state.selection;
      const sameList = Array.from({ length: $from.depth }, (_, i) => $from.node(i + 1)).some(
        (n) => n.type === kind,
      );
      return (sameList ? liftListItem(listType) : wrapInList(kind))(state, dispatch);
    };
  }
  function openTool(value) {
    setError('');
    setTool(tool === value ? '' : value);
    if (value === 'link') {
      const { state } = view.current;
      setHref(linkSelection(state).mark?.attrs.href || '');
    }
    if (value === 'photo') {
      setImageId(photos[0]?.id || '');
      setImageCaption(photos[0]?.caption || '');
    }
  }
  function applyLink() {
    const target = href.trim();
    if (!safeReportLink(target)) {
      setError('Enter an HTTPS URL or a Jira source path.');
      return;
    }
    run((state, dispatch) => {
      const { from, to } = linkSelection(state);
      const mark = schema.marks.link.create({ href: target });
      dispatch(
        from === to
          ? state.tr.replaceSelectionWith(schema.text(target, [mark]), false).scrollIntoView()
          : state.tr.addMark(from, to, mark).scrollIntoView(),
      );
      return true;
    });
    setTool('');
    setError('');
  }
  return (
    <div className={'working-report' + (editable ? ' editable' : '')}>
      {headings.length > 1 && (
        <label className="report-outline">
          Go to section
          <select
            aria-label="Go to report section"
            value=""
            onChange={(e) => {
              if (!e.target.value) return;
              const pos = Number(e.target.value),
                editor = view.current;
              if (editable) {
                editor.dispatch(
                  editor.state.tr
                    .setSelection(TextSelection.near(editor.state.doc.resolve(pos + 1)))
                    .scrollIntoView(),
                );
                editor.focus();
              } else editor.nodeDOM(pos)?.scrollIntoView({ block: 'nearest' });
            }}
          >
            <option value="">Choose a section</option>
            {headings.map(({ pos, title }) => (
              <option key={pos} value={pos}>
                {title}
              </option>
            ))}
          </select>
        </label>
      )}
      {editable && (
        <>
          <div role="toolbar" aria-label="Report formatting" className="report-toolbar">
            <select
              aria-label="Text style"
              value={selection.block || '0'}
              onChange={(e) => {
                const level = Number(e.target.value);
                run(
                  level
                    ? setBlockType(schema.nodes.heading, { level })
                    : setBlockType(schema.nodes.paragraph),
                );
              }}
            >
              <option value="0">Paragraph</option>
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  Heading {n}
                </option>
              ))}
            </select>
            {button('Bold', toggleMark(schema.marks.strong), !!selection.bold)}
            {button('Italic', toggleMark(schema.marks.em), !!selection.italic)}
            {button('Underline', toggleMark(schema.marks.underline), !!selection.underline)}
            {button('Bulleted list', listCommand(schema.nodes.bullet_list))}
            {button('Numbered list', listCommand(schema.nodes.ordered_list))}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => openTool('link')}
            >
              Link
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(tableBlock(['Column 1', 'Column 2'], [['', '']]))}
            >
              Insert table
            </button>
            {photos.length > 0 && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openTool('photo')}
              >
                Insert photograph
              </button>
            )}
            {button('Undo', undo)}
            {button('Redo', redo)}
            {selection.table && (
              <div className="report-table-tools" role="group" aria-label="Table actions">
                {button('Add row', addRowAfter)}
                {button('Add column', addColumnAfter)}
                {button('Remove row', deleteRow)}
                {button('Remove column', deleteColumn)}
                {button('Remove table', deleteTable)}
              </div>
            )}
          </div>
          {tool === 'link' && (
            <div className="report-tool-form">
              <label>
                Source link
                <input placeholder="Paste a source URL" value={href} onChange={(e) => setHref(e.target.value)} />
              </label>
              <button type="button" onClick={applyLink}>
                Apply link
              </button>
              <button
                type="button"
                onClick={() => {
                  run((state, dispatch) => {
                    const { from, to } = linkSelection(state);
                    dispatch(state.tr.removeMark(from, to, schema.marks.link));
                    return true;
                  });
                  setTool('');
                }}
              >
                Remove link
              </button>
              {error && <span role="alert">{error}</span>}
            </div>
          )}
          {tool === 'photo' && (
            <div className="report-tool-form">
              <label>
                Inspection photograph
                <select
                  value={imageId}
                  onChange={(e) => {
                    setImageId(e.target.value);
                    setImageCaption(photos.find((f) => f.id === e.target.value)?.caption || '');
                  }}
                >
                  {!imageId && <option value="" disabled hidden>Choose a photograph</option>}
                  {photos.map((file) => (
                    <option key={file.id} value={file.id}>
                      {file.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Photograph caption
                <input
                  value={imageCaption}
                  placeholder="Describe what the photograph shows"
                  maxLength={3000}
                  onChange={(e) => setImageCaption(e.target.value)}
                />
              </label>
              <button
                type="button"
                disabled={!imageId}
                onClick={() => {
                  insert({ type: 'attachment_image', attrs: { id: imageId, alt: imageCaption } });
                  setTool('');
                }}
              >
                Add photograph
              </button>
            </div>
          )}
          {selection.image && (
            <div className="report-tool-form">
              <label>
                Selected photograph caption
                <input
                  value={selection.image.alt}
                  placeholder="Describe what the photograph shows"
                  maxLength={3000}
                  onChange={(e) => {
                    const editor = view.current,
                      { from } = editor.state.selection,
                      tr = editor.state.tr.setNodeMarkup(from, undefined, {
                        ...selection.image,
                        alt: e.target.value,
                      });
                    editor.dispatch(tr.setSelection(NodeSelection.create(tr.doc, from)));
                  }}
                />
              </label>
            </div>
          )}
        </>
      )}
      <div ref={container} className="report-page" />
    </div>
  );
}
