// The cryoSPARC page's Projects view: one table per research group, "Not
// assigned" first, one row per project folder. Filters, folded tables, open and
// ticked rows are page state; each table keeps its own sort (core's).
import React, { useEffect, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { headTip } from '../help';
import { errorText } from '../cryosparcFeed';
import { datesInText } from '../dates';
import { ActionLog } from './CryosparcActions';
import {
  NO_GROUP, age, byGroup, formatBytes, formatNumber, formatWhen, outsideGroup, personName, personResult, rowName,
  sharingOf, stateLabel, stateStyle, styles, totals
} from '../cryosparcFormat';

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
    <select aria-label={label} style={{ ...styles.input, fontSize: '12px', padding: '2px 4px', maxWidth: '170px' }}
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
    <div style={{ ...styles.hint, color: 'var(--ink)' }}>
      Given by hand: {groupName(groups, row.handGroupId)} (not used).{' '}
      {canManage && (
        <button type="button" style={styles.smallButton} onClick={() => onAssign([row.id], null)}>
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
    return <div>{row.sharing.map(personName).join(', ')}<div style={styles.hint}>no group to check against</div></div>;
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
    ['Folder', <span key="p" style={styles.path}>{row.path}</span>],
    ['cryoSPARC owner', row.owner],
    ['Group', [group ? group.name : 'Not assigned', groupSource(row, groups)].filter(Boolean).join(': ')],
    ['Lock', lock]
  ];
  if (detail) {
    facts.push(
      ['Size on disc', row.bytes === null ? '' : atLeast(row, formatBytes(row.bytes))],
      ['Apparent size', atLeast(row, formatBytes(detail.bytesApparent))],
      ['cryoSPARC\'s own size', detail.cryosparcSize === null || detail.cryosparcSize === undefined ? '' :
        `${formatBytes(detail.cryosparcSize)}${detail.cryosparcSizeAt ? `, worked out ${formatWhen(detail.cryosparcSizeAt)}` : ''}`],
      ['Links', row.links === null ? '' :
        `${formatNumber(row.links)}: ${formatNumber(detail.outsideLinks)} lead outside the folder, ${formatNumber(row.brokenLinks)} broken, ${formatNumber(row.uncheckedLinks)} not checked`]
    );
  }
  if (row.earlier.length) {
    facts.push(['Earlier records here', row.earlier.map(e => `${e.uid} (${stateLabel(e.state).toLowerCase()})`).join(', ')]);
  }
  if (row.state === 'deleted' && row.deletedAt) facts.push(['Seen to be gone', formatWhen(row.deletedAt)]);

  return (
    <div style={{ padding: '10px 12px', backgroundColor: 'var(--surface-alt)', fontSize: '12px' }}>
      {row.notes.map(note => <div key={note} style={styles.warn}>{datesInText(note)}</div>)}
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
              {p.account ? <span style={styles.hint}> MFF: {p.account}</span> : null}
            </li>
          )) : [<li key="none">nobody</li>]} />
      )}
      {problem && <div style={styles.error}>{problem}</div>}
      {!detail && !problem && <div style={styles.hint}>Loading…</div>}
      {detail && (
        <>
          {detail.errorCount > 0 && (
            <div style={{ ...styles.warn, marginTop: '8px' }}>
              {formatNumber(detail.errorCount)} item(s) could not be read. First: {detail.errors[0]}
            </div>
          )}
          {detail.timedOut && <div style={{ ...styles.warn, marginTop: '8px' }}>The last count ran out of time.</div>}
          <List title="Links in other project folders that lead into this one" items={detail.linksFromOthers.slice(0, 50).map(l => (
            <li key={`${l.folderId}:${l.target}`}>
              <span style={styles.path}>{l.path}</span>: {formatNumber(l.links)} link(s), for example <span style={styles.path}>{l.example}</span>
            </li>
          ))} />
          <List title="Links here that lead into other project folders" items={detail.linksIntoOthers.map(l => (
            <li key={l.path}><span style={styles.path}>{l.path}</span>{l.uid ? ` (${l.uid})` : ''}: {formatNumber(l.links)}</li>
          ))} />
          <List title={`Where links lead outside the folder${detail.outsidePlaces > detail.outsideExamples.length ? ` (first ${detail.outsideExamples.length} of ${formatNumber(detail.outsidePlaces)} places)` : ''}`}
            items={detail.outsideExamples.map(l => (
              <li key={l.target}><span style={styles.path}>{l.target}</span>: {formatNumber(l.links)}</li>
            ))} />
          <List title="At the top of the folder, besides job folders" items={detail.topItems.map(i => (
            <li key={i.name}><span style={styles.path}>{i.name}</span> ({i.kind})</li>
          ))} />
          <List title="Project folders inside this one" items={detail.nested.map(p => <li key={p}><span style={styles.path}>{p}</span></li>)} />
          <List title="Discs mounted inside this folder (not counted)" items={detail.mountsInside.map(p => <li key={p}><span style={styles.path}>{p}</span></li>)} />
        </>
      )}
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px', flexWrap: 'wrap' }}>
        {row.searched && row.hasFolder && (
          <button type="button" style={styles.smallButton} disabled={!!row.counting} onClick={recount}>Recount</button>
        )}
        {canManage && row.state === 'deleted' && !row.hasFolder && (
          <button type="button" style={styles.smallButton} onClick={() => onRemove(row)}>Remove from this list</button>
        )}
        {asked && <span>{asked}</span>}
        {row.countedAt !== null && <span style={styles.hint}>Counted {formatWhen(row.countedAt)} ({age(row.countedAt, now)}).</span>}
      </div>
      {actions}
      {detail && <ActionLog coreApi={coreApi} actions={detail.actions || []} />}
    </div>
  );
}

function GroupTable({ coreApi, section, groups, canManage, selected, onSelect, open, onOpen, onAssign, onRemove, now, logStamp, renderActions, renderDetailActions }) {
  const table = useTableSort(coreApi, section.rows, COLUMNS, `cryoem.cryosparc.group.${section.key}`);
  const th = (column, text, extra) => (
    <SortTh coreApi={coreApi} table={table} column={column} label={text} style={{ ...styles.th, ...extra }}>
      {headTip(coreApi, 'cryosparc', TIPS, column, text)}
    </SortTh>
  );
  const columns = 9 + (canManage ? 2 : 0) + (renderActions ? 1 : 0);
  const allTicked = section.rows.every(r => selected.includes(r.id));
  return (
    <div style={styles.scroll}>
      <table style={styles.table}>
        <thead>
          <tr>
            {canManage && (
              <th style={styles.th}>
                <input type="checkbox" aria-label={`Tick all in ${section.name}`} checked={allTicked}
                  onChange={() => onSelect(section.rows.map(r => r.id), !allTicked)} />
              </th>
            )}
            <th style={styles.th}><span aria-hidden="true" /></th>
            {th('project', 'Project', { width: '100%' })}
            {th('number', 'Number')}
            {th('state', 'State')}
            {th('files', 'Files')}
            {th('links', 'Links')}
            {th('size', 'Size')}
            {th('counted', 'Counted')}
            {th('sharing', 'Shared with')}
            {canManage && <th style={styles.th}>Group</th>}
            {renderActions && <th style={styles.th}>Actions</th>}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(row => {
            const isOpen = open.includes(row.id);
            return (
              <React.Fragment key={row.id}>
                <tr data-row={row.id}>
                  {canManage && (
                    <td style={styles.td}>
                      <input type="checkbox" aria-label={`Tick ${row.path}`} checked={selected.includes(row.id)}
                        onChange={e => onSelect([row.id], e.target.checked)} />
                    </td>
                  )}
                  <td style={styles.td}>
                    <button type="button" style={styles.smallButton} aria-expanded={isOpen}
                      aria-label={`${isOpen ? 'Close' : 'Open'} ${row.path}`} onClick={() => onOpen(row.id)}>
                      {isOpen ? '▾' : '▸'}
                    </button>
                  </td>
                  <td style={{ ...styles.td, minWidth: '220px' }}>
                    <div>{rowName(row)}</div>
                    <div style={styles.path}>{row.path}</div>
                    <HandDiffers row={row} groups={groups} canManage={canManage} onAssign={onAssign} />
                    {row.groupSuggestion && canManage && groups.some(g => g.id === row.groupSuggestion.groupId && !g.archived) && (
                      <div style={styles.hint}>
                        This looks like the folder that was at {row.groupSuggestion.fromPath}.{' '}
                        <button type="button" style={styles.smallButton}
                          onClick={() => onAssign([row.id], row.groupSuggestion.groupId)}>
                          Keep its group: {groups.find(g => g.id === row.groupSuggestion.groupId).name}
                        </button>
                      </div>
                    )}
                  </td>
                  <td style={{ ...styles.td, whiteSpace: 'nowrap' }}>
                    {row.uid || (row.uidInFolder && (
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {row.uidInFolder}<br /><small>from the folder</small>
                      </span>
                    ))}
                  </td>
                  <td style={styles.td}>
                    <span style={stateStyle(row.state)} title={datesInText(row.notes.join(' '))}>{stateLabel(row.state)}</span>
                    {!row.searched && <div style={styles.hint}>outside /home</div>}
                  </td>
                  <td style={styles.number}>{atLeast(row, formatNumber(row.files))}</td>
                  <td style={styles.number}>
                    {atLeast(row, formatNumber(row.links))}
                    {row.brokenLinks > 0 && <div style={{ color: 'var(--danger)' }}>{formatNumber(row.brokenLinks)} broken</div>}
                  </td>
                  <td style={styles.number}>{atLeast(row, formatBytes(row.bytes))}</td>
                  <td style={styles.td}>{counted(row, now)}</td>
                  <td style={{ ...styles.td, minWidth: '130px' }}><SharingCell row={row} /></td>
                  {canManage && (
                    <td style={{ ...styles.td, minWidth: '150px' }}>
                      {['name', 'pi'].includes((row.groupLink || {}).how) ? (
                        <div>{groupName(groups, row.groupId)}</div>
                      ) : (
                        <GroupSelect groups={groups} value={row.handGroupId} label={`Group of ${row.path}`}
                          onChange={groupId => onAssign([row.id], groupId)} />
                      )}
                      <div style={{ ...styles.hint, maxWidth: '190px' }}>{groupSource(row, groups)}</div>
                    </td>
                  )}
                  {renderActions && <td style={{ ...styles.td, whiteSpace: 'nowrap' }}>{renderActions(row)}</td>}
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
    </div>
  );
}

function CryosparcProjects({ coreApi, data, reload, canManage, renderActions, renderDetailActions }) {
  const [filters, setFilters] = usePageState(coreApi, 'cryosparc.filters', NO_FILTERS, isFilters);
  const [folded, setFolded] = usePageState(coreApi, 'cryosparc.folded', [], isStrings);
  const [open, setOpen] = usePageState(coreApi, 'cryosparc.open', [], isIds);
  const [selected, setSelected] = usePageState(coreApi, 'cryosparc.selected', [], isIds);
  const [bulkGroup, setBulkGroup] = useState(null);
  const [problem, setProblem] = useState('');

  const states = [...new Set(data.rows.map(r => r.state))].sort((a, b) => stateLabel(a).localeCompare(stateLabel(b)));
  const mounts = [...new Set(data.rows.map(r => r.mount).filter(Boolean))].sort();
  // a saved choice that is not offered now filters nothing
  const state = states.includes(filters.state) ? filters.state : '';
  const mount = mounts.includes(filters.mount) ? filters.mount : '';
  const search = filters.search.trim().toLowerCase();
  const mismatched = data.rows.filter(r => { const s = sharingOf(r); return !!s && s.outside.length > 0; });
  // a saved "only these" filters nothing once there are none
  const onlyMismatched = filters.mismatched === true && mismatched.length > 0;
  const shown = data.rows.filter(r => (!state || r.state === state) && (!mount || r.mount === mount) &&
    (!onlyMismatched || mismatched.includes(r)) &&
    (!search || [r.title, r.path, r.uid, r.uidInFolder, r.owner].some(v => v && v.toLowerCase().includes(search))));
  const sections = byGroup(shown, data.groups);
  const logStamp = `${data.refreshedAt} ${(data.unresolved || []).map(a => `${a.id}:${a.status}`).join()}`;
  const ticked = shown.filter(r => selected.includes(r.id)).map(r => r.id);

  const set = (key, value) => setFilters({ ...filters, [key]: value });
  const toggle = (list, setList, value) => setList(list.includes(value) ? list.filter(v => v !== value) : [...list, value]);
  const listed = new Set(data.rows.map(r => r.id));
  const select = (ids, on) => setSelected(current => {
    const kept = current.filter(id => listed.has(id) && !ids.includes(id));
    return on ? [...kept, ...ids] : kept;
  });
  const send = (request, after) => {
    setProblem('');
    return request.then(after).catch(err => setProblem(errorText(err))).finally(reload);
  };
  const assign = (ids, groupId, after) => send(coreApi.api.post('/cryoem/cryosparc/groups', { ids, groupId }), after);
  const remove = row => send(coreApi.api.post(`/cryoem/cryosparc/rows/${row.id}/remove-from-list`, {}));

  return (
    <div>
      <div style={styles.toolbar}>
        <input type="search" aria-label="Search projects" placeholder="Search title, folder, number, owner"
          style={{ ...styles.input, minWidth: '260px' }} value={filters.search} onChange={e => set('search', e.target.value)} />
        <label>State{' '}
          <select aria-label="Filter by state" style={styles.input} value={state} onChange={e => set('state', e.target.value)}>
            <option value="">All</option>
            {states.map(s => <option key={s} value={s}>{stateLabel(s)}</option>)}
          </select>
        </label>
        <label>Disc{' '}
          <select aria-label="Filter by disc" style={styles.input} value={mount} onChange={e => set('mount', e.target.value)}>
            <option value="">All</option>
            {mounts.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <span style={styles.hint}>{shown.length} of {data.rows.length} shown</span>
      </div>
      {data.sharingProblem && (
        <div style={styles.warn}>Sharing cannot be checked: {data.sharingProblem}</div>
      )}
      {mismatched.length > 0 && (
        <div style={{ ...styles.warn, display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }} data-mismatches>
          <span>
            {mismatched.length === 1 ? '1 project is' : `${mismatched.length} projects are`} shared with someone who is
            not in the project&apos;s group in MFF.
          </span>
          <label style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
            <input type="checkbox" checked={onlyMismatched} onChange={e => set('mismatched', e.target.checked)} />
            Show only these
          </label>
        </div>
      )}
      {canManage && ticked.length > 0 && (
        <div style={{ ...styles.info, display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <strong>{ticked.length} ticked</strong>
          <GroupSelect groups={data.groups} value={bulkGroup} label="Group for the ticked projects" onChange={setBulkGroup} />
          <button type="button" style={styles.smallButton} onClick={() => assign(ticked, bulkGroup, () => setSelected([]))}>
            Assign
          </button>
          <button type="button" style={styles.smallButton} onClick={() => setSelected([])}>Untick all</button>
        </div>
      )}
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      {!sections.length && <div style={styles.hint}>{data.rows.length ? 'Nothing matches the filters.' : 'No project folder is listed.'}</div>}
      {sections.map(section => {
        const isFolded = folded.includes(section.key);
        const sum = totals(section.rows);
        return (
          <div key={section.key} style={{ marginBottom: '18px' }} data-group={section.key === NO_GROUP ? 'none' : section.key}>
            <button type="button" aria-expanded={!isFolded} onClick={() => toggle(folded, setFolded, section.key)}
              style={{ background: 'none', border: 'none', padding: '0 0 6px', cursor: 'pointer', fontSize: '14px', fontWeight: 'bold' }}>
              {isFolded ? '▸' : '▾'} {section.name}
              <span style={{ fontWeight: 'normal', color: 'var(--ink-muted)', fontSize: '12px' }}>
                {' '}· {section.rows.length} project(s) · {formatBytes(sum.bytes)}
                {sum.counted < section.rows.length ? ` in the ${sum.counted} counted` : ''}
              </span>
            </button>
            {!isFolded && (
              <GroupTable coreApi={coreApi} section={section} groups={data.groups} canManage={canManage} now={data.now}
                selected={selected} onSelect={select} open={open} onOpen={id => toggle(open, setOpen, id)}
                onAssign={(ids, groupId) => assign(ids, groupId)} onRemove={remove} logStamp={logStamp}
                renderActions={renderActions} renderDetailActions={renderDetailActions} />
            )}
          </div>
        );
      })}
    </div>
  );
}

export default CryosparcProjects;
