// The cryoSPARC tab's Classification view, laid out as a work list: every
// cryoSPARC project the person may see, with what it was made from, who has
// access, and the two things to decide for each, its MFF owner and the MFF
// project it goes into: one of MFF's existing projects (core's list, picked by
// number or title), or a typed name, which creates that MFF project (owned by
// the row's MFF owner) when saved. A project is done once it has both; "To do"
// is what is left. The cryoSPARC users part says which MFF account each
// cryoSPARC user is.
//
// Administrators and developers edit in the row, as in a spreadsheet: click a
// cell or press Enter (or just type) to edit, Enter saves and goes down, Tab
// saves and goes right, Escape gives up, the arrow keys move between cells.
// Every change is saved at once and the row says so. Ticked rows (Shift-click
// ticks a range) are changed together from the bar at the bottom of the window.
// Everything is shown: the table is as wide as the page, long text wraps, and
// the page itself scrolls. Corrections are cryoEM's own; nothing in cryoSPARC
// is changed and no MFF project is made. From backend/routes/classifyRoutes.js.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Combo from './Combo';
import { errorText } from '../cryosparcFeed';
import { styles } from '../cryosparcFormat';

const PARTS = [{ key: 'projects', label: 'cryoSPARC projects' }, { key: 'accounts', label: 'cryoSPARC users' }];
// A project is done when it has an MFF owner and an MFF project name
// done: an MFF owner and a real MFF project linked (a saved name that is not
// an MFF project yet is still to do)
const linked = p => !!(p.mffProject && p.mffProject.projectId);
const isDone = p => !!p.owner && linked(p);
// A cryoSPARC user is done when it has an MFF account, or is set to have none
const accountDone = a => !!a.mff || !!(a.mffFix && a.mffFix.none);
const VIEWS = ['todo', 'done', 'all'];
const inView = (done, view) => view === 'all' || (view === 'done' ? done : !done);
// narrower choices inside To do, Done or All
const NARROW = [
  { key: 'noOwner', label: 'No owner', test: p => !p.owner },
  { key: 'proposedOwner', label: 'Owner only proposed', test: p => !!p.owner && !(p.fix && p.fix.owner) },
  { key: 'noName', label: 'No MFF project', test: p => !linked(p) },
  { key: 'classified', label: 'Datasets found', test: p => p.classification === 'classified' },
  { key: 'proposal', label: 'Datasets proposed', test: p => p.classification === 'proposal' },
  { key: 'unclassified', label: 'No dataset found', test: p => p.classification === 'unclassified' },
  { key: 'notValidated', label: 'Not validated', test: p => !p.validated }
];
const NARROW_ACCOUNTS = [
  { key: 'noAccount', label: 'No MFF account', test: a => !a.mff },
  { key: 'byHand', label: 'Set by hand', test: a => !!a.mffFix },
  { key: 'automatic', label: 'Matched automatically', test: a => !!a.mff && !a.mffFix }
];
const CLASSES = { classified: 'Datasets found', proposal: 'Datasets proposed', unclassified: 'No dataset found' };
const MATCHES = { exact: 'same name', proposal: 'proposal', unclassified: 'not found' };
const LEVELS = { owner: 'owner', full: 'full access', read: 'read-only' };
const isList = v => Array.isArray(v) && v.every(x => typeof x === 'string');
const isText = v => typeof v === 'string';

const who = x => (x.name && x.name !== x.login ? `${x.name} (${x.login})` : x.login || x.csId);
const personText = o => (o ? `${o.name}${o.username && o.username !== o.name ? ` (${o.username})` : ''}${o.inactive ? ' (disabled)' : ''}` : '');
const datasetText = p => p.datasets.map(d => d.name).join(', ');
const nameText = p => (p.mffProject ? p.mffProject.name : '');
const peopleText = p => p.people.map(x => `${who(x)} ${LEVELS[x.level]}`).join(', ');
const ownerFixed = p => !!(p.fix && p.fix.owner && p.owner);
const ownerId = p => (p.owner ? Number(p.owner.id) : null);

// the new MFF project names (no MFF project picked) already given, by owner
const namesByOwner = projects => {
  const names = new Map();
  for (const p of projects) {
    const owner = ownerId(p);
    if (owner === null || !p.mffProject || p.mffProject.projectId) continue;
    if (!names.has(owner)) names.set(owner, new Map());
    const list = names.get(owner);
    list.set(p.mffProject.name, (list.get(p.mffProject.name) || 0) + 1);
  }
  return names;
};

// an MFF project as core's project lists show it: number and title
const projectLabel = mp => (mp.personal || !mp.number ? mp.title : `${mp.number} ${mp.title}`);
// What can go in the MFF project cell: MFF's existing projects (those of the
// row's owner first), then names saved before that are not MFF projects yet.
// Typing anything else creates an MFF project of that name when saved.
const projectChoices = (mffProjects, owner, newNames) => {
  const ownerIs = owner ? [owner.name, owner.username].filter(Boolean).map(x => x.toLowerCase()) : [];
  const theirs = mp => (ownerIs.includes(String(mp.owner || '').toLowerCase()) ? 1 : 0);
  const sorted = mffProjects.map((mp, i) => [mp, i])
    .sort((a, b) => (theirs(b[0]) - theirs(a[0])) || ((a[0].archived ? 1 : 0) - (b[0].archived ? 1 : 0)) || (a[1] - b[1]))
    .map(([mp]) => mp);
  return [
    ...sorted.map(mp => ({
      key: `p${mp.id}`, projectId: mp.id, name: mp.title, exact: mp.title, label: projectLabel(mp), search: `${mp.number} ${mp.owner}`,
      hint: ['MFF project', mp.owner ? `owner ${mp.owner}` : '', mp.archived ? 'archived' : ''].filter(Boolean).join(' · ')
    })),
    ...[...newNames.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true, sensitivity: 'base' }))
      .map(([n, count]) => ({ key: `n:${n}`, name: n, label: n, hint: `saved name, not an MFF project yet · on ${count} cryoSPARC project${count === 1 ? '' : 's'}` }))
  ];
};
// a typed name that is no MFF project: saving creates it
const CREATE_LABEL = text => `Create the MFF project “${text}”`;
const createHint = owner => (owner ? `no MFF project has this name; it will be owned by ${personText(owner)}` : 'no MFF project has this name');

// what the MFF project cell shows
function MffProjectShown({ coreApi, p, byId, problem }) {
  const chosen = p.mffProject;
  if (chosen.projectId) {
    const mp = byId.get(Number(chosen.projectId));
    return (
      <>
        <div data-mff-project={chosen.projectId}><strong>{mp ? projectLabel(mp) : chosen.name}</strong></div>
        <div style={small}>
          {mp ? `MFF project${mp.owner ? `, owner ${mp.owner}` : ''}${mp.archived ? ', archived' : ''}` : `MFF project ${chosen.projectId}, not in MFF's list now`}
        </div>
        <div style={small}>picked by {chosen.byName}, {coreApi.dates.formatDateTime(chosen.at)}</div>
      </>
    );
  }
  if (chosen.creating) {
    return (
      <>
        <div><strong>{chosen.name}</strong></div>
        <div style={small} data-creating>Finding or creating the MFF project…</div>
      </>
    );
  }
  // a name saved before MFF projects were made from names
  return (
    <>
      <div><strong>{chosen.name}</strong></div>
      {problem
        ? <div style={{ ...small, color: 'var(--danger)' }} data-name-problem>Not an MFF project yet: {problem}</div>
        : <div style={small} data-new-name-shown>Not an MFF project yet: MFF creates it when this list is read again.</div>}
      <div style={small}>by {chosen.byName}, {coreApi.dates.formatDateTime(chosen.at)}</div>
    </>
  );
}

const PROJECT_COLUMNS = {
  project: { value: p => p.uid, type: 'text' },
  created: { value: p => p.createdAt, type: 'date' },
  data: { value: p => `${CLASSES[p.classification]} ${datasetText(p)}`, type: 'text' },
  access: { value: peopleText, type: 'text' },
  owner: { value: p => personText(p.owner), type: 'text' },
  name: { value: nameText, type: 'text' },
  status: { value: p => `${isDone(p) ? 'b' : 'a'}${p.validated ? 'b' : 'a'}`, type: 'text' }
};
const ACCOUNT_COLUMNS = {
  user: { value: a => a.login, type: 'text' },
  account: { value: a => (a.mff ? personText(a.mff) : ''), type: 'text' },
  how: { value: a => (a.mffFix ? 'set by hand' : (a.mff ? a.mff.how : '')), type: 'text' },
  status: { value: a => (accountDone(a) ? 'b' : 'a'), type: 'text' }
};
const EDIT_COLUMNS = { projects: ['owner', 'name'], accounts: ['account'] };

// What the page looks like: a work list, not a box of controls
const CSS = `
[data-classification] td[data-cell] { cursor: pointer; }
[data-classification] td[data-cell]:not([data-cell="off"]):hover { background-color: color-mix(in srgb, var(--brand) 7%, transparent); }
[data-classification] td[data-cell]:focus { outline: 2px solid var(--brand); outline-offset: -2px; }
[data-classification] td[data-cell="off"] { cursor: default; }
[data-classification] tbody tr:hover > td { box-shadow: inset 0 1px 0 var(--line), inset 0 -1px 0 var(--line); }
`;
const cell = { padding: '8px 10px', verticalAlign: 'top', borderBottom: '1px solid var(--line)', fontSize: '13px', overflowWrap: 'break-word', lineHeight: 1.4 };
const head = {
  padding: '8px 10px', textAlign: 'left', fontSize: '12px', fontWeight: 600, whiteSpace: 'normal',
  position: 'sticky', top: 0, zIndex: 2, backgroundColor: 'var(--surface-alt)', borderBottom: '2px solid var(--line)'
};
const small = { fontSize: '12px', color: 'var(--ink-muted)' };
const mono = { fontFamily: 'monospace', fontSize: '11px', color: 'var(--ink-muted)', overflowWrap: 'anywhere' };
const tableStyle = { width: '100%', tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0, border: '1px solid var(--line)', borderRadius: '6px' };
const button = { ...styles.smallButton, fontSize: '12px', padding: '3px 10px' };
const badge = tone => ({
  display: 'inline-block', padding: '1px 8px', borderRadius: '10px', fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap',
  color: 'var(--ink)', border: `1px solid var(${tone})`, backgroundColor: `color-mix(in srgb, var(${tone}) 18%, var(--surface))`
});
const DONE_TONE = '--status-ok';
const TODO_TONE = '--status-warn';
const tileStyle = active => ({
  minWidth: '120px', padding: '10px 18px', textAlign: 'left', cursor: 'pointer', borderRadius: '8px',
  border: active ? '2px solid var(--brand)' : '1px solid var(--line)',
  backgroundColor: active ? 'color-mix(in srgb, var(--brand) 10%, var(--surface))' : 'var(--surface)', color: 'var(--ink)'
});
const chipStyle = active => ({
  padding: '4px 12px', borderRadius: '14px', fontSize: '12px', cursor: 'pointer',
  border: active ? '1px solid var(--brand)' : '1px solid var(--line)',
  backgroundColor: active ? 'var(--brand)' : 'var(--surface)', color: active ? 'var(--on-chrome)' : 'var(--ink)'
});
const placeholder = { color: 'var(--ink-muted)', fontStyle: 'italic' };

function Tile({ label, count, active, onClick, note }) {
  return (
    <button type="button" aria-pressed={active} style={tileStyle(active)} onClick={onClick} data-tile={label}>
      <div style={{ fontSize: '24px', fontWeight: 700, lineHeight: 1.1 }}>{count}</div>
      <div style={{ fontSize: '13px' }}>{label}</div>
      {note && <div style={small}>{note}</div>}
    </button>
  );
}

function Chips({ choices, value, onChange, counts }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }} role="group" aria-label="Only show">
      <span style={small}>Only show:</span>
      <button type="button" aria-pressed={!value} style={chipStyle(!value)} onClick={() => onChange('')}>Everything</button>
      {choices.map(c => (
        <button key={c.key} type="button" aria-pressed={value === c.key} style={chipStyle(value === c.key)}
          onClick={() => onChange(value === c.key ? '' : c.key)}>{c.label} ({counts[c.key]})</button>
      ))}
    </div>
  );
}

// A searchable list of the Raw data tab's datasets; picking one calls onPick
function DatasetFinder({ coreApi, stateKey, choices, exclude = [], onPick, busy, placeholder: text }) {
  const [find, setFind] = coreApi.usePageState(`cryoem.${stateKey}`, '', isText);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? choices.filter(d => !exclude.includes(Number(d.id)) &&
    words.every(w => `${d.id} ${d.name} ${d.path}`.toLowerCase().includes(w))).slice(0, 30) : [];
  return (
    <div>
      <input style={{ ...styles.input, width: '100%' }} type="search" value={find} placeholder={text}
        aria-label={text} onChange={e => setFind(e.target.value)} />
      {found.map(d => (
        <div key={d.id} style={{ marginTop: '4px' }}>
          <button type="button" style={button} disabled={busy} onClick={() => { onPick(Number(d.id)); setFind(''); }}>Pick</button>
          {' '}{d.name} (#{d.id})<div style={mono}>{d.path}</div>
        </div>
      ))}
      {words.length > 0 && !found.length && <div style={small}>No other dataset has these words.</div>}
    </div>
  );
}

// What the project was made from, and the datasets that count
function DataCell({ coreApi, p, canEdit, editing, setEditing, choices, save }) {
  const chosen = p.datasets.map(d => Number(d.id));
  const fixed = p.fix && p.fix.datasets;
  const tone = { classified: DONE_TONE, proposal: '--info', unclassified: TODO_TONE }[p.classification];
  return (
    <>
      <span style={badge(tone)}>{CLASSES[p.classification]}</span>
      <div style={{ marginTop: '4px' }}>
        {p.datasets.length ? p.datasets.map(d => (
          <div key={d.id}>
            <strong>{d.name}</strong> (#{d.id}){d.missing ? <span style={small}> no longer on the Raw data tab</span> : null}
            {editing && (
              <button type="button" style={{ ...button, marginLeft: '6px' }}
                onClick={() => save({ datasetIds: chosen.filter(id => id !== Number(d.id)) })}>Remove</button>
            )}
          </div>
        )) : <span style={placeholder}>no dataset</span>}
        <div style={small}>{fixed ? 'set by hand' : 'found automatically'}</div>
        {fixed && p.autoDatasets.length > 0 && (
          <div style={small}>Found automatically: {p.autoDatasets.map(d => `${d.name} (#${d.id})`).join(', ')}</div>
        )}
      </div>
      {p.imports.length > 0 && (
        <div style={{ marginTop: '6px' }}>
          <div style={small}>Import jobs:</div>
          {p.imports.map(i => (
            <div key={i.job} data-import={`${p.uid}-${i.job}`} style={{ fontSize: '12px', marginTop: '2px' }}>
              {i.job}: {i.folderName || <em>no folder after a year</em>}
              {' → '}{i.dataset ? `${i.dataset.name} (#${i.dataset.id})` : null}
              {!i.dataset && i.choices.length > 0 ? i.choices.map(c => `${c.name} (#${c.id})`).join(' or ') : null}
              {' '}<span style={small}>[{MATCHES[i.match]}{i.why ? `: ${i.why}` : ''}]</span>
              {i.path && <div style={mono}>{i.path}</div>}
            </div>
          ))}
        </div>
      )}
      {!p.imports.length && <div style={small}>No import job.</div>}
      {canEdit && (editing ? (
        <div data-datasets-editor={p.uid} style={{ marginTop: '6px' }}>
          <DatasetFinder coreApi={coreApi} stateKey="cryosparc.classify.cellFind" choices={choices} exclude={chosen}
            placeholder="Find a dataset to add" onPick={id => save({ datasetIds: [...chosen, id] })} />
          <div style={{ display: 'flex', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
            {fixed && <button type="button" style={button} onClick={() => save({ datasetIds: null })}>Use the automatic ones</button>}
            <button type="button" style={button} onClick={() => setEditing('')}>Close</button>
          </div>
        </div>
      ) : (
        <div style={{ marginTop: '6px' }}>
          <button type="button" style={button} onClick={() => setEditing(`${p.uid}:datasets`)}>Change datasets</button>
        </div>
      ))}
    </>
  );
}

function AccessCell({ p }) {
  return (
    <>
      {p.people.map(x => (
        <div key={x.csId} style={{ marginBottom: '3px' }}>
          {p.proposedOwner && p.proposedOwner.csId === x.csId ? <span title="Proposed owner" aria-label="Proposed owner">★ </span> : null}
          {who(x)}<span style={small}>, {LEVELS[x.level]}{x.signIn ? ', MFF\'s own account' : ''}</span>
          <div style={small}>MFF: {x.mff ? personText(x.mff) : 'no MFF account'}</div>
        </div>
      ))}
      {!p.proposedOwner && p.ownerWhy && <div style={small}>No owner proposed: {p.ownerWhy}</div>}
    </>
  );
}

const ownerChoices = (people, extra) => [
  ...extra,
  ...people.map(u => ({
    key: `u${u.id}`, id: u.id, label: personText(u),
    hint: [u.noLogin ? 'no login' : '', u.inactive ? 'disabled' : ''].filter(Boolean).join(', ') || undefined
  }))
];

// One editable cell: shows its value, and its editor when being edited
function EditCell({ grid, uid, col, enabled, editing, onStart, onKey, label, children, editor, rowState }) {
  const onKeyDown = e => {
    if (e.target !== e.currentTarget) return;
    onKey(e, uid, col);
    if (e.defaultPrevented || !enabled) return;
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); onStart(uid, col, null); return; }
    if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); onStart(uid, col, ''); return; }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') { e.preventDefault(); onStart(uid, col, e.key); }
  };
  return (
    <td style={{ ...cell, ...(editing ? { overflow: 'visible' } : {}) }} tabIndex={editing ? -1 : 0}
      data-cell={enabled ? `${uid}:${col}` : 'off'} data-at={`${uid}:${col}`} data-grid-cell={grid}
      aria-label={label} onKeyDown={onKeyDown} onClick={() => { if (enabled && !editing) onStart(uid, col, null); }}>
      {editing ? editor : children}
      {rowState}
    </td>
  );
}

// "Saving…", "Saved" or what went wrong, under the cell that was changed
function SaveState({ state, col }) {
  if (!state || state.col !== col) return null;
  if (state.state === 'saving') return <div style={small} role="status">Saving…</div>;
  if (state.state === 'saved') return <div style={{ ...small, color: 'var(--ink)' }} role="status">✓ Saved</div>;
  return (
    <div style={{ fontSize: '12px', color: 'var(--danger)' }} role="alert" data-save-error>
      Not saved: {state.text}{' '}
      {state.retry && <button type="button" style={button} onClick={e => { e.stopPropagation(); state.retry(); }}>Try again</button>}
    </div>
  );
}

function Checkbox({ checked, label, onClick }) {
  return (
    <input type="checkbox" checked={checked} aria-label={label} title="Shift-click ticks every row between"
      style={{ width: '16px', height: '16px', cursor: 'pointer' }} onChange={() => {}} onClick={onClick} />
  );
}

// ticks between the last row ticked and this one when Shift is held
function useTicks(rows, keyOf, selected, setSelected) {
  const last = useRef(null);
  return (key, e) => {
    const on = !selected.includes(key);
    let keys = [key];
    if (e.shiftKey && last.current !== null) {
      const at = rows.findIndex(r => keyOf(r) === key);
      const from = rows.findIndex(r => keyOf(r) === last.current);
      if (at >= 0 && from >= 0) keys = rows.slice(Math.min(at, from), Math.max(at, from) + 1).map(keyOf);
    }
    last.current = key;
    setSelected(on ? [...new Set([...selected, ...keys])] : selected.filter(k => !keys.includes(k)));
  };
}

function SelectAll({ rows, keyOf, selected, setSelected }) {
  const keys = rows.map(keyOf);
  const all = keys.length > 0 && keys.every(k => selected.includes(k));
  return (
    <input type="checkbox" aria-label="Tick all rows shown" title="Tick all rows shown" checked={all} disabled={!keys.length}
      style={{ width: '16px', height: '16px' }}
      onChange={() => setSelected(all ? selected.filter(k => !keys.includes(k)) : [...new Set([...selected, ...keys])])} />
  );
}

function ProjectsGrid({ coreApi, rows, table, people, names, mffProjects, projectById, nameProblems, canEdit, choices, saveProject, rowStates, selected, setSelected,
  active, start, finish, onKey, editingDatasets, setEditingDatasets }) {
  const tick = useTicks(table.rows, p => p.uid, selected, setSelected);
  const heads = [['project', 'cryoSPARC project'], ['created', 'Created'], ['data', 'Made from'], ['access', 'Access in cryoSPARC'],
    ['owner', 'MFF owner'], ['name', 'MFF project'], ['status', 'Status']];
  // the narrow columns are fixed; the others share what is left
  const widths = [null, '100px', '26%', null, null, null, '128px'];
  if (!rows.length) return null;
  return (
    <table style={tableStyle} data-grid="projects">
      <colgroup>
        {canEdit && <col style={{ width: '36px' }} />}
        {widths.map((w, i) => <col key={heads[i][0]} style={w ? { width: w } : undefined} />)}
      </colgroup>
      <thead>
        <tr>
          {canEdit && <th style={head}><SelectAll rows={table.rows} keyOf={p => p.uid} selected={selected} setSelected={setSelected} /></th>}
          {heads.map(([column, label]) => (
            <coreApi.ui.SortHeader key={column} table={table} column={column} label={label} style={head}>{label}</coreApi.ui.SortHeader>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map(p => {
          const state = rowStates[p.uid];
          const ticked = selected.includes(p.uid);
          const done = isDone(p);
          const owner = ownerId(p);
          const fixedOwner = ownerFixed(p);
          const nameChoices = [
            ...(p.mffProject ? [{ key: 'remove', action: true, label: '✕ Remove the MFF project', remove: true }] : []),
            ...projectChoices(mffProjects, p.owner, names.get(owner) || new Map())
          ];
          const bg = state && state.state === 'error' ? 'color-mix(in srgb, var(--danger) 8%, var(--surface))'
            : ticked ? 'color-mix(in srgb, var(--brand) 9%, var(--surface))' : undefined;
          return (
            <tr key={p.uid} data-project={p.uid} style={{ backgroundColor: bg }}>
              {canEdit && (
                <td style={cell}><Checkbox checked={ticked} label={`Tick ${p.uid}`} onClick={e => tick(p.uid, e)} /></td>
              )}
              <td style={cell}>
                <div><strong>{p.uid}</strong> {p.title}</div>
                <div style={small}>{p.state}{p.folder ? ` · folder #${p.folder.id}` : ' · not on the Projects view'}</div>
                {p.dir && <div style={mono}>{p.dir}</div>}
              </td>
              <td style={cell}>{p.createdAt ? coreApi.dates.formatDate(p.createdAt) : ''}</td>
              <td style={cell}>
                <DataCell coreApi={coreApi} p={p} canEdit={canEdit} choices={choices} editing={editingDatasets === `${p.uid}:datasets`}
                  setEditing={setEditingDatasets} save={change => saveProject(p, change, 'data')} />
                <SaveState state={state} col="data" />
              </td>
              <td style={cell}><AccessCell p={p} /></td>
              <EditCell grid="projects" uid={p.uid} col="owner" enabled={canEdit} editing={active && active.uid === p.uid && active.col === 'owner'}
                onStart={start} onKey={onKey} label={`MFF owner of ${p.uid}`} rowState={<SaveState state={state} col="owner" />}
                editor={(
                  <Combo id={`owner-${p.uid}`} label={`MFF owner of ${p.uid}`} placeholder="Type a name or user name"
                    initial={active ? active.seed || '' : ''}
                    choices={ownerChoices(people, [
                      ...(!fixedOwner && p.autoOwner ? [{ key: 'accept', action: true, label: `✓ Accept the proposal: ${personText(p.autoOwner)}`, id: p.autoOwner.id }] : []),
                      ...(fixedOwner ? [{ key: 'auto', action: true, id: null, label: p.autoOwner ? `↺ Back to the proposal: ${personText(p.autoOwner)}` : '✕ No owner' }] : [])
                    ])}
                    onPick={(c, how) => { finish(p.uid, 'owner', how); if (!(fixedOwner && c.id !== null && Number(c.id) === owner)) saveProject(p, { ownerUserId: c.id }, 'owner'); }}
                    onCancel={how => finish(p.uid, 'owner', how)} />
                )}>
                {p.owner ? (
                  <>
                    <div style={fixedOwner ? undefined : { fontStyle: 'italic' }}>{personText(p.owner)}</div>
                    <div style={small}>{fixedOwner ? 'set by hand' : 'proposed from cryoSPARC, not accepted yet'}</div>
                    {canEdit && !fixedOwner && (
                      <button type="button" style={{ ...button, marginTop: '4px' }}
                        onClick={e => { e.stopPropagation(); saveProject(p, { ownerUserId: p.autoOwner.id }, 'owner'); }}>✓ Accept</button>
                    )}
                  </>
                ) : <span style={placeholder}>{canEdit ? 'Choose the owner' : 'none'}</span>}
              </EditCell>
              <EditCell grid="projects" uid={p.uid} col="name" enabled={canEdit && !!p.owner}
                editing={active && active.uid === p.uid && active.col === 'name'}
                onStart={start} onKey={onKey} label={`MFF project of ${p.uid}`} rowState={<SaveState state={state} col="name" />}
                editor={(
                  <Combo id={`name-${p.uid}`} label={`MFF project of ${p.uid}`} placeholder="Type a project number or name" allowFree commitOnBlur
                    initial={active && active.seed !== null ? active.seed : nameText(p)} choices={nameChoices}
                    freeLabel={CREATE_LABEL} freeHint={createHint(p.owner)}
                    note={fixedOwner ? null : `Saving also accepts ${personText(p.owner)} as the owner.`}
                    onPick={(c, how) => {
                      finish(p.uid, 'name', how);
                      const now = p.mffProject;
                      let change;
                      if (c.remove) change = { projectName: null };
                      else if (c.projectId) {
                        if (now && Number(now.projectId) === Number(c.projectId)) return;
                        change = { mffProjectId: c.projectId };
                      } else {
                        const name = c.free || c.name;
                        if (now && now.projectId && name.toLowerCase() === String(now.name).toLowerCase()) return;
                        change = { projectName: name };
                      }
                      saveProject(p, fixedOwner || c.remove ? change : { ownerUserId: owner, ...change }, 'name');
                    }}
                    onCancel={how => finish(p.uid, 'name', how)} />
                )}>
                {p.mffProject ? <MffProjectShown coreApi={coreApi} p={p} byId={projectById} problem={(nameProblems || {})[p.uid]} />
                  : <span style={placeholder}>{!canEdit ? 'none' : (p.owner ? 'Pick or type the MFF project' : 'Choose the owner first')}</span>}
              </EditCell>
              <td style={cell}>
                <span style={badge(done ? DONE_TONE : TODO_TONE)} data-status={done ? 'done' : 'todo'}>{done ? '✓ Done' : 'To do'}</span>
                <label style={{ display: 'flex', gap: '4px', alignItems: 'center', marginTop: '6px', fontSize: '12px' }}>
                  {canEdit && (
                    <input type="checkbox" checked={!!p.validated} aria-label={`${p.uid} validated`}
                      onChange={e => saveProject(p, { validated: e.target.checked }, 'status')} />
                  )}
                  {p.validated ? `Validated ${coreApi.dates.formatDate(p.validated.at)}` : (canEdit ? 'Validated' : 'Not validated')}
                </label>
                {p.validated && <div style={small}>by {p.validated.byName}</div>}
                <SaveState state={state} col="status" />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function AccountsGrid({ coreApi, rows, table, people, canEdit, saveAccount, rowStates, selected, setSelected, active, start, finish, onKey }) {
  const tick = useTicks(table.rows, a => a.csId, selected, setSelected);
  const heads = [['user', 'cryoSPARC user'], ['account', 'MFF account'], ['how', 'How it was matched'], ['status', 'Status']];
  const widths = ['28%', '30%', null, '128px'];
  if (!rows.length) return null;
  return (
    <table style={tableStyle} data-grid="accounts">
      <colgroup>
        {canEdit && <col style={{ width: '36px' }} />}
        {widths.map((w, i) => <col key={heads[i][0]} style={w ? { width: w } : undefined} />)}
      </colgroup>
      <thead>
        <tr>
          {canEdit && <th style={head}><SelectAll rows={table.rows} keyOf={a => a.csId} selected={selected} setSelected={setSelected} /></th>}
          {heads.map(([column, label]) => (
            <coreApi.ui.SortHeader key={column} table={table} column={column} label={label} style={head}>{label}</coreApi.ui.SortHeader>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map(a => {
          const state = rowStates[a.csId];
          const ticked = selected.includes(a.csId);
          const done = accountDone(a);
          const extra = [
            ...(!(a.mffFix && a.mffFix.none) ? [{ key: 'none', action: true, id: null, label: '✕ No MFF account' }] : []),
            ...(a.mffFix ? [{ key: 'auto', action: true, automatic: true, label: a.autoMff ? `↺ Back to the automatic match: ${personText(a.autoMff)}` : '↺ Back to automatic (none found)' }] : [])
          ];
          return (
            <tr key={a.csId} data-account={a.login} style={{ backgroundColor: ticked ? 'color-mix(in srgb, var(--brand) 9%, var(--surface))' : undefined }}>
              {canEdit && <td style={cell}><Checkbox checked={ticked} label={`Tick ${a.login}`} onClick={e => tick(a.csId, e)} /></td>}
              <td style={cell}>
                <div><strong>{a.login}</strong></div>
                {a.name && a.name !== a.login && <div>{a.name}</div>}
                {a.signIn && <div style={small}>MFF&apos;s own cryoSPARC account</div>}
              </td>
              <EditCell grid="accounts" uid={a.csId} col="account" enabled={canEdit} editing={active && active.uid === a.csId && active.col === 'account'}
                onStart={start} onKey={onKey} label={`MFF account of ${a.login}`} rowState={<SaveState state={state} col="account" />}
                editor={(
                  <Combo id={`account-${a.csId}`} label={`MFF account of ${a.login}`} placeholder="Type a name or user name"
                    initial={active ? active.seed || '' : ''} choices={ownerChoices(people, extra)}
                    onPick={(c, how) => {
                      finish(a.csId, 'account', how);
                      saveAccount(a, c.automatic ? { automatic: true } : { mffUserId: c.id });
                    }}
                    onCancel={how => finish(a.csId, 'account', how)} />
                )}>
                {a.mff ? personText(a.mff) : (
                  <span style={placeholder}>{a.mffFix && a.mffFix.none ? 'No MFF account (set by hand)' : (canEdit ? 'Choose the MFF account' : 'No MFF account')}</span>
                )}
              </EditCell>
              <td style={cell}>
                {a.mffFix ? `Set by hand by ${a.mffFix.updatedByName}, ${coreApi.dates.formatDateTime(a.mffFix.updatedAt)}` : (a.mff ? `Automatically, by ${a.mff.how}` : 'Not matched')}
                <div style={small}>Automatic match: {a.autoMff ? `${personText(a.autoMff)}, by ${a.autoMff.how}` : 'none found'}</div>
              </td>
              <td style={cell}>
                <span style={badge(done ? DONE_TONE : TODO_TONE)} data-status={done ? 'done' : 'todo'}>{done ? '✓ Done' : 'To do'}</span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// What a change to many rows did
const doneText = (answer, noun, keyOf) => {
  const skipped = answer.skipped || [];
  const first = `Changed ${answer.changed} ${noun}.`;
  if (!skipped.length) return first;
  return `${first} Not changed or only in part: ${skipped.map(s => `${keyOf(s)} (${s.why})`).join(', ')}.`;
};

// the change as the page shows it until the list is read again
function patchProject(p, change, people, projectById = new Map()) {
  const next = { ...p, fix: { datasets: false, owner: false, ...(p.fix || {}) } };
  const person = id => {
    const u = people.find(x => Number(x.id) === Number(id));
    return u ? { id: u.id, name: u.name, username: u.username, how: 'set by hand', ...(u.inactive ? { inactive: true } : {}) }
      : { id, name: `account ${id}`, username: '', how: 'set by hand' };
  };
  if ('ownerUserId' in change) {
    if (change.ownerUserId === null) {
      next.owner = p.autoOwner;
      next.fix.owner = false;
      next.mffProject = null;
    } else {
      next.owner = person(change.ownerUserId);
      next.fix.owner = true;
    }
  }
  if ('projectName' in change) next.mffProject = change.projectName ? { name: change.projectName, at: Date.now(), byName: 'you', projectId: null, creating: true } : null;
  if (change.mffProjectId) {
    const mp = projectById.get(Number(change.mffProjectId));
    next.mffProject = { name: mp ? mp.title : `project ${change.mffProjectId}`, at: Date.now(), byName: 'you', projectId: change.mffProjectId };
  }
  if ('validated' in change) next.validated = change.validated ? { at: Date.now(), byName: 'you' } : null;
  return next;
}
function patchAccount(a, change, people) {
  if (change.automatic) return { ...a, mff: a.autoMff, mffFix: null };
  const fix = { none: change.mffUserId === null, updatedAt: Date.now(), updatedByName: 'you' };
  if (change.mffUserId === null) return { ...a, mff: null, mffFix: fix };
  const u = people.find(x => Number(x.id) === Number(change.mffUserId)) || { id: change.mffUserId, name: `account ${change.mffUserId}`, username: '' };
  return { ...a, mff: { id: u.id, name: u.name, username: u.username, how: 'set by hand' }, mffFix: fix };
}

function CryosparcClassification({ coreApi }) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [rowStates, setRowStates] = useState({});
  const [active, setActive] = useState(null);
  const [part, setPart] = coreApi.usePageState('cryoem.cryosparc.classify.part', 'projects', PARTS.map(p => p.key));
  const [view, setView] = coreApi.usePageState('cryoem.cryosparc.classify.show', 'todo', VIEWS);
  const [viewAccounts, setViewAccounts] = coreApi.usePageState('cryoem.cryosparc.classify.showAccounts', 'todo', VIEWS);
  const [narrow, setNarrow] = coreApi.usePageState('cryoem.cryosparc.classify.narrow', '', ['', ...NARROW.map(n => n.key)]);
  const [narrowAccounts, setNarrowAccounts] = coreApi.usePageState('cryoem.cryosparc.classify.narrowAccounts', '', ['', ...NARROW_ACCOUNTS.map(n => n.key)]);
  const [search, setSearch] = coreApi.usePageState('cryoem.cryosparc.classify.search', '', isText);
  const [picked, setPicked] = coreApi.usePageState('cryoem.cryosparc.classify.selected', [], isList);
  const [pickedAccounts, setPickedAccounts] = coreApi.usePageState('cryoem.cryosparc.classify.selectedAccounts', [], isList);
  const [editingDatasets, setEditingDatasets] = coreApi.usePageState('cryoem.cryosparc.classify.editing', '', isText);
  const [bulkDataset, setBulkDataset] = coreApi.usePageState('cryoem.cryosparc.classify.bulk', '', ['', 'dataset']);
  const reads = useRef(0);
  const focusLater = useRef(null);

  // only the last reading asked for is shown, so an older answer never wins
  const load = useCallback(fresh => {
    const n = ++reads.current;
    setReading(true);
    return coreApi.api.get(`/cryoem/cryosparc/classification${fresh ? '?fresh=1' : ''}`, { timeout: 5 * 60 * 1000 })
      .then(res => { if (n === reads.current) { setData(res.data); setProblem(''); } })
      .catch(err => { if (n === reads.current) setProblem(errorText(err)); })
      .finally(() => { if (n === reads.current) setReading(false); });
  }, [coreApi.api]);
  useEffect(() => { load(false); }, [load]);

  const canEdit = !!(data && data.canEdit);
  const people = useMemo(() => (data && data.people) || [], [data]);
  const mffProjects = useMemo(() => (data && data.mffProjects) || [], [data]);
  const projectById = useMemo(() => new Map(mffProjects.map(mp => [Number(mp.id), mp])), [mffProjects]);
  // the MFF project as shown, for search and sorting: number and title
  const projectText = p => {
    if (!p.mffProject) return '';
    const mp = p.mffProject.projectId ? projectById.get(Number(p.mffProject.projectId)) : null;
    return mp ? projectLabel(mp) : p.mffProject.name;
  };
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const allProjects = useMemo(() => (data ? data.projects : []), [data]);
  const allAccounts = useMemo(() => (data ? data.accounts : []), [data]);
  const searched = useMemo(() => allProjects.filter(p => words.every(w =>
    `${p.uid} ${p.title} ${p.dir} ${datasetText(p)} ${personText(p.owner)} ${projectText(p)} ${peopleText(p)} ${p.imports.map(i => i.folderName).join(' ')}`
      .toLowerCase().includes(w))), [allProjects, search]); // eslint-disable-line react-hooks/exhaustive-deps
  const searchedAccounts = useMemo(() => allAccounts.filter(a => words.every(w =>
    `${a.login} ${a.name} ${personText(a.mff)}`.toLowerCase().includes(w))), [allAccounts, search]); // eslint-disable-line react-hooks/exhaustive-deps
  const inProjectView = searched.filter(p => inView(isDone(p), view));
  const inAccountView = searchedAccounts.filter(a => inView(accountDone(a), viewAccounts));
  const narrowTest = (NARROW.find(n => n.key === narrow) || { test: () => true }).test;
  const narrowAccountTest = (NARROW_ACCOUNTS.find(n => n.key === narrowAccounts) || { test: () => true }).test;
  const projects = useMemo(() => inProjectView.filter(narrowTest), [searched, view, narrow]); // eslint-disable-line react-hooks/exhaustive-deps
  const accounts = useMemo(() => inAccountView.filter(narrowAccountTest), [searchedAccounts, viewAccounts, narrowAccounts]); // eslint-disable-line react-hooks/exhaustive-deps
  const projectTable = coreApi.useSortedRows(projects, PROJECT_COLUMNS, { rememberAs: 'cryoem.cryosparc.classify.projects', defaultSort: null });
  const accountTable = coreApi.useSortedRows(accounts, ACCOUNT_COLUMNS, { rememberAs: 'cryoem.cryosparc.classify.accounts', defaultSort: null });
  const names = useMemo(() => namesByOwner(allProjects), [allProjects]);

  // only ticked rows shown now count: a row that has left the list is not acted on
  const selected = picked.filter(uid => projects.some(p => p.uid === uid));
  const selectedAccounts = pickedAccounts.filter(id => accounts.some(a => a.csId === id));

  const setRow = (key, state) => setRowStates(s => ({ ...s, [key]: state }));
  const replace = (list, key, keyOf, patch) => list.map(x => (keyOf(x) === key ? patch(x) : x));

  // a change is shown at once, saved, and the list read again
  const saveProject = (p, change, col) => {
    const was = isDone(p);
    const next = patchProject(p, change, people, projectById);
    if ('datasetIds' in change) setRow(p.uid, { state: 'saving', col });
    else {
      setData(d => ({ ...d, projects: replace(d.projects, p.uid, x => x.uid, x => patchProject(x, change, people, projectById)) }));
      setRow(p.uid, { state: 'saving', col });
    }
    setMessage('');
    return coreApi.api.put(`/cryoem/cryosparc/classification/projects/${p.uid}`, change)
      .then(res => {
        setRow(p.uid, { state: 'saved', col });
        const got = res && res.data && res.data.project ? res.data.project : null;
        const made = got && got.made ? got : null;
        if (got && next.mffProject) next.mffProject = { ...next.mffProject, projectId: got.id, name: got.title, creating: false };
        const createdText = made ? `MFF project ${projectLabel(made)} created, owned by ${personText(next.owner)}. ` : '';
        if (made && typeof coreApi.notifyProjectsChanged === 'function') coreApi.notifyProjectsChanged();
        if (!was && isDone(next)) {
          const name = got ? projectLabel(got) : next.mffProject.name;
          setMessage(`${createdText}${p.uid} is done: ${personText(next.owner)}, “${name}”.${view === 'todo' ? ' It has left the To do list.' : ''}`);
        } else if (createdText) setMessage(createdText.trim());
      })
      .catch(err => setRow(p.uid, { state: 'error', col, text: errorText(err), retry: () => saveProject(p, change, col) }))
      .finally(() => load(false));
  };
  const saveAccount = (a, change) => {
    setData(d => ({ ...d, accounts: replace(d.accounts, a.csId, x => x.csId, x => patchAccount(x, change, people)) }));
    setRow(a.csId, { state: 'saving', col: 'account' });
    setMessage('');
    return coreApi.api.put(`/cryoem/cryosparc/classification/accounts/${encodeURIComponent(a.csId)}`, change)
      .then(() => setRow(a.csId, { state: 'saved', col: 'account' }))
      .catch(err => setRow(a.csId, { state: 'error', col: 'account', text: errorText(err), retry: () => saveAccount(a, change) }))
      .finally(() => load(false));
  };
  const many = (url, body, noun, keyOf, after) => {
    setBusy(true);
    setMessage('');
    return coreApi.api.put(url, body)
      .then(res => {
        const made = res.data && res.data.project && res.data.project.made ? res.data.project : null;
        setMessage(`${made ? `MFF project ${projectLabel(made)} created. ` : ''}${doneText(res.data, noun, keyOf)}`);
        if (made && typeof coreApi.notifyProjectsChanged === 'function') coreApi.notifyProjectsChanged();
        if (after) after();
      })
      .catch(err => setMessage(`Not saved: ${errorText(err)}`))
      .finally(() => { setBusy(false); load(false); });
  };
  const manyProjects = (body, after) => many('/cryoem/cryosparc/classification/projects', { uids: selected, ...body }, 'project(s)', s => s.uid, after);

  // moving about the table with the keyboard, as in a spreadsheet
  const grid = part === 'projects' ? 'projects' : 'accounts';
  const gridRows = part === 'projects' ? projectTable.rows.map(p => p.uid) : accountTable.rows.map(a => a.csId);
  const focusAt = (key, col) => {
    const found = document.querySelector(`[data-grid="${grid}"] [data-at="${CSS_ESCAPE(`${key}:${col}`)}"]`);
    if (found) found.focus();
    return !!found;
  };
  const neighbour = (key, col, how) => {
    const cols = EDIT_COLUMNS[grid];
    const r = gridRows.indexOf(key);
    const c = cols.indexOf(col);
    if (how === 'down' || how === 'enter') return r + 1 < gridRows.length ? [gridRows[r + 1], col] : null;
    if (how === 'up') return r > 0 ? [gridRows[r - 1], col] : null;
    if (how === 'right' || how === 'tab') {
      if (c + 1 < cols.length) return [key, cols[c + 1]];
      return how === 'tab' && r + 1 < gridRows.length ? [gridRows[r + 1], cols[0]] : null;
    }
    if (how === 'left' || how === 'shiftTab') {
      if (c > 0) return [key, cols[c - 1]];
      return how === 'shiftTab' && r > 0 ? [gridRows[r - 1], cols[cols.length - 1]] : null;
    }
    return null;
  };
  const onKey = (e, key, col) => {
    const how = { ArrowDown: 'down', ArrowUp: 'up', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
    if (how) {
      e.preventDefault();
      const to = neighbour(key, col, how);
      if (to) focusAt(...to);
    } else if (e.key === ' ') {
      e.preventDefault();
      if (!canEdit) return;
      const [list, setList] = part === 'projects' ? [picked, setPicked] : [pickedAccounts, setPickedAccounts];
      setList(list.includes(key) ? list.filter(k => k !== key) : [...list, key]);
    }
  };
  const start = (key, col, seed) => setActive({ uid: key, col, seed });
  const finish = (key, col, how) => {
    setActive(null);
    if (how === 'blur') return;
    const to = how === 'escape' ? [key, col] : (neighbour(key, col, how) || [key, col]);
    focusLater.current = { to, from: gridRows.indexOf(to[0]) };
  };
  useEffect(() => {
    if (!focusLater.current) return;
    const { to } = focusLater.current;
    focusLater.current = null;
    focusAt(...to);
  });

  const projectCounts = Object.fromEntries(NARROW.map(n => [n.key, inProjectView.filter(n.test).length]));
  const accountCounts = Object.fromEntries(NARROW_ACCOUNTS.map(n => [n.key, inAccountView.filter(n.test).length]));
  const projectsDone = allProjects.filter(isDone).length;
  const accountsDone = allAccounts.filter(accountDone).length;
  const isProjects = part === 'projects';
  const [doneCount, total] = isProjects ? [projectsDone, allProjects.length] : [accountsDone, allAccounts.length];
  const [curView, setCurView] = isProjects ? [view, setView] : [viewAccounts, setViewAccounts];
  const shownRows = isProjects ? projects : accounts;
  const tickedCount = isProjects ? selected.length : selectedAccounts.length;

  return (
    <div style={{ ...styles.section, padding: '16px 18px' }} data-classification>
      <style>{CSS}</style>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '14px' }}>
        <h3 style={{ margin: 0, fontSize: '17px' }}>
          Classification <coreApi.ui.HelpIcon module="cryoem" page="cryosparc" anchor="classification" label="Classification" />
        </h3>
        <div role="group" aria-label="What to classify" style={{ display: 'flex', gap: 0, marginLeft: '12px' }}>
          {PARTS.map((p, i) => (
            <button key={p.key} type="button" aria-pressed={part === p.key} onClick={() => { setPart(p.key); setActive(null); }}
              style={{
                padding: '6px 16px', fontSize: '13px', cursor: 'pointer', border: '1px solid var(--brand)',
                borderRadius: i === 0 ? '6px 0 0 6px' : '0 6px 6px 0',
                backgroundColor: part === p.key ? 'var(--brand)' : 'var(--surface)', color: part === p.key ? 'var(--on-chrome)' : 'var(--ink)'
              }}>
              {p.label}{data ? ` (${p.key === 'projects' ? allProjects.length : allAccounts.length})` : ''}
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <span role="status" style={small}>{reading ? 'Reading cryoSPARC…' : (data ? `Read ${coreApi.dates.formatDateTime(data.readAt)}.` : '')}</span>
        <button type="button" style={button} disabled={reading} onClick={() => load(true)}>Read again</button>
      </div>

      {problem && <div style={styles.error} role="alert">{problem}</div>}
      {data && data.why && <div style={styles.warn}>{data.why}</div>}
      {data && data.mffProjectsProblem && <div style={styles.warn}>{data.mffProjectsProblem} A typed name is still found or created when saved.</div>}
      {data && data.canEdit && data.canMakeProjects === false && (
        <div style={styles.warn} data-cannot-create>This MFF cannot create MFF projects yet (MFF-core needs an update): pick an existing MFF project for now.</div>
      )}

      {data && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }} data-todo={`${total - doneCount} to do · ${doneCount} done`}>
            <Tile label="To do" count={total - doneCount} active={curView === 'todo'} onClick={() => setCurView('todo')}
              note={isProjects ? 'no owner or no MFF project yet' : 'no MFF account set'} />
            <Tile label="Done" count={doneCount} active={curView === 'done'} onClick={() => setCurView('done')}
              note={isProjects ? 'owner and MFF project set' : 'MFF account set'} />
            <Tile label="All" count={total} active={curView === 'all'} onClick={() => setCurView('all')} />
            <div style={{ alignSelf: 'center', flex: '1 1 260px', minWidth: '220px' }}>
              <div role="progressbar" aria-label="Done" aria-valuemin={0} aria-valuemax={total} aria-valuenow={doneCount}
                style={{ height: '10px', borderRadius: '5px', backgroundColor: 'var(--surface-alt)', border: '1px solid var(--line)', overflow: 'hidden' }}>
                <div style={{ width: `${total ? (100 * doneCount) / total : 0}%`, height: '100%', backgroundColor: `var(${DONE_TONE})` }} />
              </div>
              <div style={small}>{total ? Math.round((100 * doneCount) / total) : 0}% done</div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '10px' }}>
            <input style={{ ...styles.input, flex: '0 1 320px' }} type="search" value={search} placeholder="Search everything shown"
              aria-label="Search" onChange={e => setSearch(e.target.value)} />
            {isProjects
              ? <Chips choices={NARROW} value={narrow} onChange={setNarrow} counts={projectCounts} />
              : <Chips choices={NARROW_ACCOUNTS} value={narrowAccounts} onChange={setNarrowAccounts} counts={accountCounts} />}
          </div>

          <div style={{ ...small, marginBottom: '8px' }}>
            Showing <strong style={{ color: 'var(--ink)' }}>{shownRows.length}</strong> of {total}.
            {canEdit && ' Click a cell, or move to it with the arrow keys and type: Enter saves and goes down, Tab saves and goes right, Esc gives up. Shift-click ticks every row between.'}
          </div>

          {message && <div style={styles.info} role="status" data-done>{message}</div>}

          {isProjects ? (
            <ProjectsGrid coreApi={coreApi} rows={projects} table={projectTable} people={people} names={names} mffProjects={mffProjects} projectById={projectById}
              nameProblems={data.nameProblems} canEdit={canEdit}
              choices={data.datasetChoices || []} saveProject={saveProject} rowStates={rowStates} selected={selected} setSelected={setPicked}
              active={active} start={start} finish={finish} onKey={onKey} editingDatasets={editingDatasets} setEditingDatasets={setEditingDatasets} />
          ) : (
            <AccountsGrid coreApi={coreApi} rows={accounts} table={accountTable} people={people} canEdit={canEdit} saveAccount={saveAccount}
              rowStates={rowStates} selected={selectedAccounts} setSelected={setPickedAccounts} active={active} start={start} finish={finish} onKey={onKey} />
          )}
          {!shownRows.length && (
            <div style={{ padding: '24px', textAlign: 'center', border: '1px dashed var(--line)', borderRadius: '6px' }} data-empty>
              {curView === 'todo' && !narrow && !words.length ? 'Nothing left to do here.' : 'No row matches what is chosen above.'}
            </div>
          )}

          {canEdit && tickedCount > 0 && (
            <div data-bulk={part} style={{
              position: 'sticky', bottom: 0, zIndex: 5, marginTop: '12px', padding: '10px 14px', borderRadius: '8px',
              border: '2px solid var(--brand)', backgroundColor: 'var(--surface)', boxShadow: '0 -4px 16px color-mix(in srgb, var(--chrome) 20%, transparent)'
            }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-start' }}>
                <strong style={{ fontSize: '14px', alignSelf: 'center' }}>{tickedCount} ticked</strong>
                {isProjects ? (
                  <>
                    <div style={{ flex: '1 1 240px', minWidth: '220px' }} data-bulk-owner>
                      <div style={small}>Set the MFF owner of all of them</div>
                      <Combo id="bulk-owner" label={`MFF owner of the ${tickedCount} ticked`} placeholder="Type a name or user name"
                        autoFocus={false} keepOpen disabled={busy} choices={ownerChoices(people, [])}
                        onPick={c => manyProjects({ ownerUserId: c.id })} />
                    </div>
                    <div style={{ flex: '1 1 240px', minWidth: '220px' }} data-bulk-name>
                      <div style={small}>Set the MFF project of all of them</div>
                      <Combo id="bulk-name" label={`MFF project of the ${tickedCount} ticked`} placeholder="Type a project number or name"
                        autoFocus={false} keepOpen allowFree disabled={busy} freeLabel={CREATE_LABEL}
                        freeHint="no MFF project has this name; one project is created, owned by the ticked rows' MFF owner"
                        choices={projectChoices(mffProjects, null, allProjects.filter(p => selected.includes(p.uid))
                          .reduce((all, p) => { for (const [n, c] of names.get(ownerId(p)) || new Map()) all.set(n, (all.get(n) || 0) + c); return all; }, new Map()))}
                        onPick={c => manyProjects(c.projectId ? { mffProjectId: c.projectId } : { projectName: c.free || c.name })} />
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignSelf: 'flex-end' }}>
                      <button type="button" style={button} disabled={busy} onClick={() => manyProjects({ accept: true })}>Accept proposals</button>
                      <button type="button" style={button} disabled={busy} onClick={() => manyProjects({ validated: true })}>Mark validated</button>
                      <button type="button" style={button} aria-pressed={bulkDataset === 'dataset'}
                        onClick={() => setBulkDataset(bulkDataset === 'dataset' ? '' : 'dataset')}>Set dataset…</button>
                      <button type="button" style={button} onClick={() => setPicked([])}>Untick all</button>
                    </div>
                  </>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignSelf: 'center' }}>
                    <button type="button" style={button} disabled={busy}
                      onClick={() => many('/cryoem/cryosparc/classification/accounts', { csIds: selectedAccounts, accept: true }, 'account(s)', s => s.login || s.csId)}>
                      Accept the automatic matches
                    </button>
                    <button type="button" style={button} onClick={() => setPickedAccounts([])}>Untick all</button>
                  </div>
                )}
              </div>
              {isProjects && bulkDataset === 'dataset' && (
                <div data-bulk-dataset style={{ marginTop: '8px', maxWidth: '640px' }}>
                  <DatasetFinder coreApi={coreApi} stateKey="cryosparc.classify.bulkFind" choices={data.datasetChoices || []} busy={busy}
                    placeholder={`Dataset of the ${tickedCount} ticked`} onPick={id => manyProjects({ datasetIds: [id] }, () => setBulkDataset(''))} />
                </div>
              )}
              {busy && <div style={small} role="status">Saving…</div>}
            </div>
          )}
        </>
      )}
      {!data && !problem && <div style={small}>Reading cryoSPARC…</div>}
    </div>
  );
}

// a key for a CSS attribute selector: cryoSPARC ids are letters and digits,
// but quotes and backslashes are escaped anyway
const CSS_ESCAPE = text => text.replace(/["\\]/g, '\\$&');

export default CryosparcClassification;
