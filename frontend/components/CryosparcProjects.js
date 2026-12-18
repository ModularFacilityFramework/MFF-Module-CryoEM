// The cryoSPARC page's Projects view: figures at the top, filters as buttons
// with their counts, then one table per research group, "Not assigned" first,
// one row per project folder. Everything is shown: the tables are as wide as
// the page, long text wraps, the head row stays in view while the page
// scrolls. A group chosen in a row is saved at once; ticked rows (Shift-click
// ticks a range) get a group together from the bar at the bottom of the
// window. Filters, folded tables, open and ticked rows are page state; each
// table keeps its own sort (core's).
import React, { useEffect, useRef, useState } from 'react';
import { errorText } from '../cryosparcFeed';
import { datesInText } from '../dates';
import { ActionLog } from './CryosparcActions';
import { NO_GROUP, age, byGroup, formatBytes, formatNumber, outsideGroup, personName, personResult, rowName, sharingOf, stateLabel, stateStyle, styles, totals } from '../cryosparcFormat';

const isFilters = v => !!v && typeof v === 'object' &&
  ['search', 'state', 'mount'].every(k => typeof v[k] === 'string');
const isStrings = v => Array.isArray(v) && v.every(x => typeof x === 'string');
const isIds = v => Array.isArray(v) && v.every(Number.isInteger);

const NO_FILTERS = { search: '', state: '', mount: '' };

// column -> its tip in docs/help/cryoem/tips.md, group cryosparc
const TIPS = { state: 'no_record', size: 'size', sharing: 'shared_with' };

const COLUMNS = {
  project: { value: r => rowName(r), type: 'text' },
  number: { value: r => r.uid || r.uidInFolder || '', type: 'text' },
  state: { value: r => stateLabel(r.state), type: 'text' },
  files: { value: r => r.files, type: 'number' },
  links: { value: r => r.links, type: 'number' },
  size: { value: r => r.bytes, type: 'number' },
  // those with most to look at first when sorted downwards
  sharing: {
    value: r => {
      const shared = sharingOf(r);
      return shared ? shared.outside.length * 1000 + shared.total : null;
    },
    type: 'number'
  },
  counted: { value: r => (r.countedAt === null ? null : r.countedAt), type: 'date' }
};

function counted(row, now) {
  if (row.counting === 'counting') return 'counting…';
  if (row.counting === 'queued') return 'waiting to be counted';
  if (row.countState === 'never') {
    if (!row.searched) return 'outside /home';
    return row.hasFolder ? 'never' : '';
  }
  const when = age(row.countedAt, now);
  if (row.countState === 'failed') return `last count failed, ${when}`;
  if (row.countState === 'incomplete') return `incomplete, ${when}`;
  return when;
}

// a figure from an incomplete count is a lower bound
const atLeast = (row, text) => (text && row.countState === 'incomplete' ? `≥ ${text}` : text);

function GroupSelect({ groups, value, onChange, label, disabled }) {
  const choices = groups.filter(g => !g.archived || g.id === value)
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
  const known = value === null || choices.some(g => g.id === value);
  return (
    <select aria-label={label} className="mff-input" style={{ fontSize: '12px', padding: '3px 4px', width: '100%' }}
      value={known && value !== null ? String(value) : ''} disabled={disabled}
      onChange={e => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">Not assigned</option>
      {choices.map(g => (
        <option key={g.id} value={String(g.id)} disabled={g.archived}>
          {g.archived ? `${g.name} (archived)` : g.name}
        </option>
      ))}
    </select>
  );
}

const groupName = (groups, id) => (groups.find(g => g.id === id) || {}).name || 'a group that has gone';

// where a row's group comes from, in a few words, or ''
function groupSource(row, groups) {
  const link = row.groupLink || {};
  const folder = link.folder;
  if (link.how === 'name') return `from its folder ${folder}/`;
  if (link.how === 'pi') return `from its folder ${folder}/ (a PI's name)`;
  if (link.how === 'neighbours') return `given by hand to the other projects in ${folder}/`;
  if (link.how === 'above') return `from the folder ${folder}/ above it`;
  if (folder === null || folder === undefined) return link.how === 'hand' ? 'given by hand' : '';
  const why = (link.several || []).length
    ? `the folder ${folder}/ could be ${link.several.map(id => groupName(groups, id)).join(' or ')}`
    : `the folder ${folder}/ names no MFF group`;
  return link.how === 'hand' ? `given by hand; ${why}` : why;
}

// the folder decides, but something else was chosen by hand: both are said
function HandDiffers({ row, groups, canManage, onAssign }) {
  const link = row.groupLink || {};
  if (!['name', 'pi'].includes(link.how) || row.handGroupId === null || row.handGroupId === row.groupId) return null;
  return (
    <div className="mff-hint" style={{ color: 'var(--ink)' }}>
      Given by hand: {groupName(groups, row.handGroupId)} (not used).{' '}
      {canManage && (
        <button type="button" className="mff-btn mff-btn-small" onClick={() => onAssign([row.id], null)}>
          Forget the hand choice
        </button>
      )}
    </div>
  );
}

// who a project is shared with, besides MFF's own cryoSPARC account, in short.
// Those outside the project's group are always named
function SharingCell({ row }) {
  const shared = sharingOf(row);
  if (!shared) return null;
  if (!shared.total) return <span style={{ color: 'var(--ink-muted)' }}>nobody else</span>;
  if (row.groupId === null) {
    return <div>{row.sharing.map(personName).join(', ')}<div className="mff-hint">no group to check against</div></div>;
  }
  if (!shared.outside.length) {
    return <span style={{ color: 'var(--ink)' }}>✓ {shared.total === 1 ? '1, in the group' : `${shared.total}, all in the group`}</span>;
  }
  return (
    <div data-mismatch style={{ color: 'var(--ink)' }}>
      <strong>⚠ {shared.outside.length} of {shared.total} not in the group</strong>
      {shared.outside.map(p => <div key={p.login} style={{ overflowWrap: 'anywhere' }}>{personName(p)}</div>)}
    </div>
  );
}

function List({ title, items }) {
  if (!items.length) return null;
  return (
    <div style={{ marginTop: '8px' }}>
      <strong>{title}</strong>
      <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>{items}</ul>
    </div>
  );
}

function RowDetail({ coreApi, row, groups, canManage, actions, onRemove, now, logStamp }) {
  const { api } = coreApi;
  const [detail, setDetail] = useState(null);
  const [problem, setProblem] = useState('');
  const [asked, setAsked] = useState('');

  // read again when the folder has been counted, has changed state, or after a
  // fresh reading (an action's log changes with it)
  useEffect(() => {
    let stopped = false;
    api.get(`/cryoem/cryosparc/rows/${row.id}`, { timeout: 60000 })
      .then(res => { if (!stopped) { setDetail(res.data); setProblem(''); } })
      .catch(err => { if (!stopped) setProblem(errorText(err)); });
    return () => { stopped = true; };
  }, [api, row.id, row.countedAt, row.state, logStamp]);

  const recount = () => api.post(`/cryoem/cryosparc/rows/${row.id}/recount`, {})
    .then(res => setAsked(res.data.queued ? 'Queued for counting.' : 'This folder cannot be counted now, or is already queued.'))
    .catch(err => setAsked(errorText(err)));

  const group = groups.find(g => g.id === row.groupId);
  const lock = { this: 'this cryoSPARC', another: 'another cryoSPARC', none: 'no lock file', locked: 'locked (by which cryoSPARC is not known)' }[row.lock];
  const facts = [
    ['Folder', <span key="p" className="mff-mono mff-meta">{row.path}</span>],
    ['cryoSPARC owner', row.owner],
    ['Group', [group ? group.name : 'Not assigned', groupSource(row, groups)].filter(Boolean).join(': ')],
    ['Lock', lock]
  ];
  if (detail) {
    facts.push(
      ['Size on disc', row.bytes === null ? '' : atLeast(row, formatBytes(row.bytes))],
      ['Apparent size', atLeast(row, formatBytes(detail.bytesApparent))],
      ['cryoSPARC\'s own size', detail.cryosparcSize === null || detail.cryosparcSize === undefined ? '' :
        `${formatBytes(detail.cryosparcSize)}${detail.cryosparcSizeAt ? `, worked out ${coreApi.dates.formatDateTime(detail.cryosparcSizeAt)}` : ''}`],
      ['Links', row.links === null ? '' :
        `${formatNumber(row.links)}: ${formatNumber(detail.outsideLinks)} lead outside the folder, ${formatNumber(row.brokenLinks)} broken, ${formatNumber(row.uncheckedLinks)} not checked`]
    );
  }
  if (row.earlier.length) {
    facts.push(['Earlier records here', row.earlier.map(e => `${e.uid} (${stateLabel(e.state).toLowerCase()})`).join(', ')]);
  }
  if (row.state === 'deleted' && row.deletedAt) facts.push(['Seen to be gone', coreApi.dates.formatDateTime(row.deletedAt)]);

  return (
    <div style={{ padding: '10px 12px', backgroundColor: 'var(--surface-alt)', fontSize: '12px' }}>
      {row.notes.map(note => <div key={note} className="mff-warning">{datesInText(note)}</div>)}
      <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px 14px', margin: 0 }}>
        {facts.filter(f => f[1]).map(([name, value]) => (
          <React.Fragment key={name}><dt style={{ color: 'var(--ink-muted)' }}>{name}</dt><dd style={{ margin: 0 }}>{value}</dd></React.Fragment>
        ))}
      </dl>
      {row.sharing && (
        <List title="Shared with" items={row.sharing.length
          ? row.sharing.map(p => (
            <li key={p.login} style={outsideGroup(p, row.groupId !== null) ? { color: 'var(--ink)' } : undefined}>
              {personName(p)}, {p.level === 'full' ? 'full access' : 'read-only'}: {personResult(p)}
              {p.account ? <span className="mff-hint"> MFF: {p.account}</span> : null}
            </li>
          )) : [<li key="none">nobody</li>]} />
      )}
      {problem && <div className="mff-error">{problem}</div>}
      {!detail && !problem && <div className="mff-hint">Loading…</div>}
      {detail && (
        <>
          {detail.errorCount > 0 && (
            <div className="mff-warning" style={{ marginTop: '8px' }}>
              {formatNumber(detail.errorCount)} item(s) could not be read. First: {detail.errors[0]}
            </div>
          )}
          {detail.timedOut && <div className="mff-warning" style={{ marginTop: '8px' }}>The last count ran out of time.</div>}
          <List title="Links in other project folders that lead into this one" items={detail.linksFromOthers.slice(0, 50).map(l => (
            <li key={`${l.folderId}:${l.target}`}>
              <span className="mff-mono mff-meta">{l.path}</span>: {formatNumber(l.links)} link(s), for example <span className="mff-mono mff-meta">{l.example}</span>
            </li>
          ))} />
          <List title="Links here that lead into other project folders" items={detail.linksIntoOthers.map(l => (
            <li key={l.path}><span className="mff-mono mff-meta">{l.path}</span>{l.uid ? ` (${l.uid})` : ''}: {formatNumber(l.links)}</li>
          ))} />
          <List title={`Where links lead outside the folder${detail.outsidePlaces > detail.outsideExamples.length ? ` (first ${detail.outsideExamples.length} of ${formatNumber(detail.outsidePlaces)} places)` : ''}`}
            items={detail.outsideExamples.map(l => (
              <li key={l.target}><span className="mff-mono mff-meta">{l.target}</span>: {formatNumber(l.links)}</li>
            ))} />
          <List title="At the top of the folder, besides job folders" items={detail.topItems.map(i => (
            <li key={i.name}><span className="mff-mono mff-meta">{i.name}</span> ({i.kind})</li>
          ))} />
          <List title="Project folders inside this one" items={detail.nested.map(p => <li key={p}><span className="mff-mono mff-meta">{p}</span></li>)} />
          <List title="Discs mounted inside this folder (not counted)" items={detail.mountsInside.map(p => <li key={p}><span className="mff-mono mff-meta">{p}</span></li>)} />
        </>
      )}
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px', flexWrap: 'wrap' }}>
        {row.searched && row.hasFolder && (
          <button type="button" className="mff-btn mff-btn-small" disabled={!!row.counting} onClick={recount}>Recount</button>
        )}
        {canManage && row.state === 'deleted' && !row.hasFolder && (
          <button type="button" className="mff-btn mff-btn-small" onClick={() => onRemove(row)}>Remove from this list</button>
        )}
        {asked && <span>{asked}</span>}
        {row.countedAt !== null && <span className="mff-hint">Counted {coreApi.dates.formatDateTime(row.countedAt)} ({age(row.countedAt, now)}).</span>}
      </div>
      {actions}
      {detail && <ActionLog coreApi={coreApi} actions={detail.actions || []} />}
    </div>
  );
}

// The page's look: the table is as wide as the page, long text wraps, the head
// row stays in view while the page scrolls
const cell = { padding: '8px 10px', verticalAlign: 'top', borderBottom: '1px solid var(--line)', fontSize: '13px', overflowWrap: 'break-word', lineHeight: 1.4 };
const numberCell = { ...cell, textAlign: 'right', whiteSpace: 'nowrap' };
const head = {
  padding: '8px 10px', textAlign: 'left', fontSize: '12px', fontWeight: 600, whiteSpace: 'normal',
  position: 'sticky', top: 0, zIndex: 2, backgroundColor: 'var(--surface-alt)', borderBottom: '2px solid var(--line)'
};
const tableStyle = { width: '100%', tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0, border: '1px solid var(--line)', borderRadius: '6px' };
const small = { fontSize: '12px', color: 'var(--ink-muted)' };
const button = { ...styles.smallButton, fontSize: '12px', padding: '3px 10px' };
const tileStyle = (active, clickable) => ({
  minWidth: '130px', padding: '10px 18px', textAlign: 'left', borderRadius: '8px', color: 'var(--ink)',
  cursor: clickable ? 'pointer' : 'default', border: active ? '2px solid var(--brand)' : '1px solid var(--line)',
  backgroundColor: active ? 'color-mix(in srgb, var(--brand) 10%, var(--surface))' : 'var(--surface)'
});
const chipStyle = active => ({
  padding: '4px 12px', borderRadius: '14px', fontSize: '12px', cursor: 'pointer',
  border: active ? '1px solid var(--brand)' : '1px solid var(--line)',
  backgroundColor: active ? 'var(--brand)' : 'var(--surface)', color: active ? 'var(--on-chrome)' : 'var(--ink)'
});

function Tile({ value, label, note, active, onClick, name }) {
  const inside = (
    <>
      <div style={{ fontSize: '24px', fontWeight: 700, lineHeight: 1.1 }}>{value}</div>
      <div style={{ fontSize: '13px' }}>{label}</div>
      {note && <div style={small}>{note}</div>}
    </>
  );
  if (!onClick) return <div style={tileStyle(false, false)} data-tile={name}>{inside}</div>;
  return <button type="button" aria-pressed={active} style={tileStyle(active, true)} onClick={onClick} data-tile={name}>{inside}</button>;
}

function Chips({ label, choices, value, onChange }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }} role="group" aria-label={label}>
      <span style={small}>{label}:</span>
      {choices.map(c => (
        <button key={c.key} type="button" aria-pressed={value === c.key} style={chipStyle(value === c.key)}
          onClick={() => onChange(c.key)}>{c.label} ({c.count})</button>
      ))}
    </div>
  );
}

// "Saving…", "Saved" or what went wrong, under the group that was changed
function SaveState({ state }) {
  if (!state) return null;
  if (state.state === 'saving') return <div style={small} role="status">Saving…</div>;
  if (state.state === 'saved') return <div style={{ ...small, color: 'var(--ink)' }} role="status">✓ Saved</div>;
  return <div style={{ fontSize: '12px', color: 'var(--danger)' }} role="alert" data-save-error>Not saved: {state.text}</div>;
}

function GroupTable({ coreApi, section, groups, canManage, selected, onTick, open, onOpen, onAssign, onRemove, now, logStamp,
  renderActions, renderDetailActions, rowStates }) {
  const table = coreApi.useSortedRows(section.rows, COLUMNS, { rememberAs: `cryoem.cryosparc.group.${section.key}`, defaultSort: null });
  const last = useRef(null);
  const th = (column, text) => (
    <coreApi.ui.SortHeader table={table} column={column} label={text} style={head}>
      {TIPS[column] ? <coreApi.ui.HelpTip module="cryoem" tab="cryosparc" tipKey={TIPS[column]}>{text}</coreApi.ui.HelpTip> : text}
    </coreApi.ui.SortHeader>
  );
  const columns = 9 + (canManage ? 2 : 0) + (renderActions ? 1 : 0);
  const allTicked = section.rows.every(r => selected.includes(r.id));
  // Shift-click ticks (or unticks) every row between the last one and this one
  const tick = (row, e) => {
    const on = !selected.includes(row.id);
    let ids = [row.id];
    if (e.shiftKey && last.current !== null) {
      const at = table.rows.findIndex(r => r.id === row.id);
      const from = table.rows.findIndex(r => r.id === last.current);
      if (at >= 0 && from >= 0) ids = table.rows.slice(Math.min(at, from), Math.max(at, from) + 1).map(r => r.id);
    }
    last.current = row.id;
    onTick(ids, on);
  };
  return (
    <table style={tableStyle}>
      <colgroup>
        {canManage && <col style={{ width: '36px' }} />}
        <col style={{ width: '42px' }} />
        <col />
        <col style={{ width: '70px' }} />
        <col style={{ width: '112px' }} />
        <col style={{ width: '74px' }} />
        <col style={{ width: '66px' }} />
        <col style={{ width: '80px' }} />
        <col style={{ width: '92px' }} />
        <col style={{ width: '20%' }} />
        {canManage && <col style={{ width: '160px' }} />}
        {renderActions && <col style={{ width: '104px' }} />}
      </colgroup>
      <thead>
        <tr>
          {canManage && (
            <th style={head}>
              <input type="checkbox" aria-label={`Tick all in ${section.name}`} checked={allTicked} style={{ width: '16px', height: '16px' }}
                onChange={() => onTick(section.rows.map(r => r.id), !allTicked)} />
            </th>
          )}
          <th style={head}><span aria-hidden="true" /></th>
          {th('project', 'Project')}
          {th('number', 'Number')}
          {th('state', 'State')}
          {th('files', 'Files')}
          {th('links', 'Links')}
          {th('size', 'Size')}
          {th('counted', 'Counted')}
          {th('sharing', 'Shared with')}
          {canManage && <th style={head}>Group</th>}
          {renderActions && <th style={head}>Actions</th>}
        </tr>
      </thead>
      <tbody>
        {table.rows.map(row => {
          const isOpen = open.includes(row.id);
          const ticked = selected.includes(row.id);
          const shared = sharingOf(row);
          const outside = !!shared && shared.outside.length > 0;
          return (
            <React.Fragment key={row.id}>
              <tr data-row={row.id} style={{ backgroundColor: ticked ? 'color-mix(in srgb, var(--brand) 9%, var(--surface))' : undefined }}>
                {canManage && (
                  <td style={cell}>
                    <input type="checkbox" aria-label={`Tick ${row.path}`} title="Shift-click ticks every row between" checked={ticked}
                      style={{ width: '16px', height: '16px', cursor: 'pointer' }} onChange={() => {}} onClick={e => tick(row, e)} />
                  </td>
                )}
                <td style={cell}>
                  <button type="button" style={button} aria-expanded={isOpen}
                    aria-label={`${isOpen ? 'Close' : 'Open'} ${row.path}`} onClick={() => onOpen(row.id)}>
                    {isOpen ? '▾' : '▸'}
                  </button>
                </td>
                <td style={cell}>
                  <div><strong>{rowName(row)}</strong></div>
                  <div className="mff-mono mff-meta">{row.path}</div>
                  <HandDiffers row={row} groups={groups} canManage={canManage} onAssign={onAssign} />
                  {row.groupSuggestion && canManage && groups.some(g => g.id === row.groupSuggestion.groupId && !g.archived) && (
                    <div style={small}>
                      This looks like the folder that was at {row.groupSuggestion.fromPath}.{' '}
                      <button type="button" style={button}
                        onClick={() => onAssign([row.id], row.groupSuggestion.groupId)}>
                        Keep its group: {groups.find(g => g.id === row.groupSuggestion.groupId).name}
                      </button>
                    </div>
                  )}
                </td>
                <td style={cell}>
                  {row.uid || (row.uidInFolder && (
                    <span style={{ color: 'var(--ink-muted)' }}>{row.uidInFolder}<br /><small>from the folder</small></span>
                  ))}
                </td>
                <td style={cell}>
                  <span style={{ ...stateStyle(row.state), whiteSpace: 'normal' }}>{stateLabel(row.state)}</span>
                  {!row.searched && <div style={small}>outside /home</div>}
                  {row.notes.map(note => <div key={note} style={small}>{datesInText(note)}</div>)}
                </td>
                <td style={numberCell}>{atLeast(row, formatNumber(row.files))}</td>
                <td style={numberCell}>
                  {atLeast(row, formatNumber(row.links))}
                  {row.brokenLinks > 0 && <div style={{ color: 'var(--danger)' }}>{formatNumber(row.brokenLinks)} broken</div>}
                </td>
                <td style={numberCell}>{atLeast(row, formatBytes(row.bytes))}</td>
                <td style={cell}>{counted(row, now)}</td>
                <td style={{ ...cell, ...(outside ? { backgroundColor: 'color-mix(in srgb, var(--status-warn) 14%, transparent)' } : {}) }}>
                  <SharingCell row={row} />
                </td>
                {canManage && (
                  <td style={cell}>
                    {['name', 'pi'].includes((row.groupLink || {}).how) ? (
                      <div>{groupName(groups, row.groupId)}</div>
                    ) : (
                      <GroupSelect groups={groups} value={row.handGroupId} label={`Group of ${row.path}`}
                        onChange={groupId => onAssign([row.id], groupId)} />
                    )}
                    <div style={small}>{groupSource(row, groups)}</div>
                    <SaveState state={rowStates[row.id]} />
                  </td>
                )}
                {renderActions && <td style={cell}>{renderActions(row)}</td>}
              </tr>
              {isOpen && (
                <tr>
                  <td colSpan={columns} style={{ padding: 0, borderBottom: '1px solid var(--line)' }}>
                    <RowDetail coreApi={coreApi} row={row} groups={groups} canManage={canManage} onRemove={onRemove}
                      now={now} logStamp={logStamp} actions={renderDetailActions ? renderDetailActions(row) : null} />
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

function CryosparcProjects({ coreApi, data, reload, canManage, renderActions, renderDetailActions }) {
  const [filters, setFilters] = coreApi.usePageState('cryoem.cryosparc.filters', NO_FILTERS, isFilters);
  const [folded, setFolded] = coreApi.usePageState('cryoem.cryosparc.folded', [], isStrings);
  const [open, setOpen] = coreApi.usePageState('cryoem.cryosparc.open', [], isIds);
  const [selected, setSelected] = coreApi.usePageState('cryoem.cryosparc.selected', [], isIds);
  const [bulkGroup, setBulkGroup] = useState(null);
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');
  const [rowStates, setRowStates] = useState({});

  const states = [...new Set(data.rows.map(r => r.state))].sort((a, b) => stateLabel(a).localeCompare(stateLabel(b)));
  const mounts = [...new Set(data.rows.map(r => r.mount).filter(Boolean))].sort();
  // a saved choice that is not offered now filters nothing
  const state = states.includes(filters.state) ? filters.state : '';
  const mount = mounts.includes(filters.mount) ? filters.mount : '';
  const search = filters.search.trim().toLowerCase();
  const mismatched = data.rows.filter(r => { const s = sharingOf(r); return !!s && s.outside.length > 0; });
  // a saved "only these" filters nothing once there are none
  const onlyMismatched = filters.mismatched === true && mismatched.length > 0;
  const searched = data.rows.filter(r => !search || [r.title, r.path, r.uid, r.uidInFolder, r.owner].some(v => v && v.toLowerCase().includes(search)));
  const keep = (r, skip) => (skip === 'state' || !state || r.state === state) && (skip === 'mount' || !mount || r.mount === mount) &&
    (!onlyMismatched || mismatched.includes(r));
  const shown = searched.filter(r => keep(r));
  const sections = byGroup(shown, data.groups);
  const logStamp = `${data.refreshedAt} ${(data.unresolved || []).map(a => `${a.id}:${a.status}`).join()}`;
  const ticked = shown.filter(r => selected.includes(r.id)).map(r => r.id);
  const all = totals(data.rows);
  const notAssigned = data.rows.filter(r => r.groupId === null || !data.groups.some(g => g.id === r.groupId)).length;

  const set = (key, value) => setFilters({ ...filters, [key]: value });
  const toggle = (list, setList, value) => setList(list.includes(value) ? list.filter(v => v !== value) : [...list, value]);
  const listed = new Set(data.rows.map(r => r.id));
  const tick = (ids, on) => setSelected(current => {
    const kept = current.filter(id => listed.has(id) && !ids.includes(id));
    return on ? [...kept, ...ids] : kept;
  });
  const assign = (ids, groupId, after) => {
    setProblem('');
    setMessage('');
    setRowStates(s => ({ ...s, ...Object.fromEntries(ids.map(id => [id, { state: 'saving' }])) }));
    return coreApi.api.post('/cryoem/cryosparc/groups', { ids, groupId })
      .then(() => {
        setRowStates(s => ({ ...s, ...Object.fromEntries(ids.map(id => [id, { state: 'saved' }])) }));
        if (ids.length > 1) setMessage(`${ids.length} projects given to ${groupId === null ? 'no group' : groupName(data.groups, groupId)}.`);
        if (after) after();
      })
      .catch(err => {
        const text = errorText(err);
        setRowStates(s => ({ ...s, ...Object.fromEntries(ids.map(id => [id, { state: 'error', text }])) }));
        if (ids.length > 1) setProblem(text);
      })
      .finally(reload);
  };
  const remove = row => {
    setProblem('');
    return coreApi.api.post(`/cryoem/cryosparc/rows/${row.id}/remove-from-list`, {})
      .catch(err => setProblem(errorText(err))).finally(reload);
  };

  const stateChoices = [{ key: '', label: 'All', count: searched.filter(r => keep(r, 'state')).length },
    ...states.map(s => ({ key: s, label: stateLabel(s), count: searched.filter(r => r.state === s && keep(r, 'state')).length }))];
  const mountChoices = [{ key: '', label: 'All', count: searched.filter(r => keep(r, 'mount')).length },
    ...mounts.map(m => ({ key: m, label: m, count: searched.filter(r => r.mount === m && keep(r, 'mount')).length }))];

  return (
    <div data-projects-view>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
        <Tile name="projects" value={data.rows.length} label="Projects" active={!onlyMismatched}
          note={`${notAssigned} not in a group`} onClick={onlyMismatched ? () => set('mismatched', false) : undefined} />
        <Tile name="size" value={formatBytes(all.bytes) || '0 B'} label="On disc"
          note={all.counted < data.rows.length ? `in the ${all.counted} counted` : 'all counted'} />
        <Tile name="mismatched" value={mismatched.length} label="Shared outside their group" active={onlyMismatched}
          note={mismatched.length ? (onlyMismatched ? 'only these shown; click for all' : 'click to show only these') : 'none'}
          onClick={mismatched.length ? () => set('mismatched', !onlyMismatched) : undefined} />
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px 18px', alignItems: 'center', marginBottom: '10px' }}>
        <input type="search" aria-label="Search projects" placeholder="Search title, folder, number, owner"
          className="mff-input" style={{ flex: '0 1 320px' }} value={filters.search} onChange={e => set('search', e.target.value)} />
        <Chips label="State" choices={stateChoices} value={state} onChange={v => set('state', v)} />
        {mounts.length > 1 && <Chips label="Disc" choices={mountChoices} value={mount} onChange={v => set('mount', v)} />}
      </div>
      <div style={{ ...small, marginBottom: '8px' }}>
        Showing <strong style={{ color: 'var(--ink)' }}>{shown.length}</strong> of {data.rows.length}.
        {canManage && ' A group chosen in a row is saved at once. Shift-click ticks every row between.'}
      </div>
      {data.sharingProblem && <div className="mff-warning">Sharing cannot be checked: {data.sharingProblem}</div>}
      {problem && <div className="mff-error" role="alert">{problem}</div>}
      {message && <div className="mff-note" role="status">{message}</div>}
      {!sections.length && (
        <div style={{ padding: '24px', textAlign: 'center', border: '1px dashed var(--line)', borderRadius: '6px' }}>
          {data.rows.length ? 'Nothing matches what is chosen above.' : 'No project folder is listed.'}
        </div>
      )}
      {sections.map(section => {
        const isFolded = folded.includes(section.key);
        const sum = totals(section.rows);
        return (
          <section key={section.key} style={{ marginBottom: '20px' }} data-group={section.key === NO_GROUP ? 'none' : section.key}>
            <button type="button" aria-expanded={!isFolded} onClick={() => toggle(folded, setFolded, section.key)}
              style={{
                display: 'flex', gap: '10px', alignItems: 'baseline', width: '100%', textAlign: 'left', cursor: 'pointer',
                padding: '8px 12px', marginBottom: '6px', borderRadius: '6px', border: '1px solid var(--line)',
                backgroundColor: 'var(--surface-alt)', color: 'var(--ink)'
              }}>
              <span aria-hidden="true">{isFolded ? '▸' : '▾'}</span>
              <span style={{ fontSize: '15px', fontWeight: 700 }}>{section.name}</span>
              <span style={small}>
                {section.rows.length} project(s) · {formatBytes(sum.bytes) || '0 B'}
                {sum.counted < section.rows.length ? ` in the ${sum.counted} counted` : ''}
                {isFolded ? ' · folded, click to show' : ''}
              </span>
            </button>
            {!isFolded && (
              <GroupTable coreApi={coreApi} section={section} groups={data.groups} canManage={canManage} now={data.now}
                selected={selected} onTick={tick} open={open} onOpen={id => toggle(open, setOpen, id)}
                onAssign={(ids, groupId) => assign(ids, groupId)} onRemove={remove} logStamp={logStamp} rowStates={rowStates}
                renderActions={renderActions} renderDetailActions={renderDetailActions} />
            )}
          </section>
        );
      })}
      {canManage && ticked.length > 0 && (
        <div data-bulk="groups" style={{
          position: 'sticky', bottom: 0, zIndex: 5, marginTop: '12px', padding: '10px 14px', borderRadius: '8px',
          display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center',
          border: '2px solid var(--brand)', backgroundColor: 'var(--surface)', boxShadow: '0 -4px 16px color-mix(in srgb, var(--chrome) 20%, transparent)'
        }}>
          <strong style={{ fontSize: '14px' }}>{ticked.length} ticked</strong>
          <span style={small}>Give them the group</span>
          <div style={{ width: '260px', maxWidth: '100%' }}>
            <GroupSelect groups={data.groups} value={bulkGroup} label="Group for the ticked projects" onChange={setBulkGroup} />
          </div>
          <button type="button" style={button} onClick={() => assign(ticked, bulkGroup, () => setSelected([]))}>Assign</button>
          <button type="button" style={button} onClick={() => setSelected([])}>Untick all</button>
        </div>
      )}
    </div>
  );
}

export default CryosparcProjects;
