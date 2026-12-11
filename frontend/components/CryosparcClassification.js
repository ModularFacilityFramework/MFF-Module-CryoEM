// The cryoSPARC tab's Classification view: every cryoSPARC project the person may
// see, with the datasets its import jobs used, its folder, who has access and a
// proposed owner, and which MFF account each cryoSPARC user is. Administrators
// and developers correct it here, many rows at once or one cell at a time: a
// project's datasets and owner, the MFF account of a cryoSPARC user, and a
// project marked validated, and once its owner is set, the name of the MFF
// project it will go into (the same owner and name make one). A correction is kept by cryoEM and shown over the
// automatic match, which stays shown next to it. Nothing in cryoSPARC is changed
// and no MFF project is made from it. From backend/routes/classifyRoutes.js.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatWhen, styles } from '../cryosparcFormat';
import { formatDate, formatDateTime } from '../dates';
import { Help } from '../help';

const PARTS = [{ key: 'projects', label: 'Projects' }, { key: 'accounts', label: 'Accounts' }];
// A project is done when it has an MFF owner, an MFF project name, and a
// dataset or the Validated mark; until then it is to do
const isDone = p => !!p.owner && !!p.mffProject && (p.datasets.length > 0 || !!p.validated);
// A cryoSPARC user is done when it has an MFF account, or is set to have none
const accountDone = a => !!a.mff || !!(a.mffFix && a.mffFix.none);
const SHOW = [
  { key: 'todo', label: 'To do' },
  { key: 'done', label: 'Done' },
  { key: 'all', label: 'All' },
  { key: 'classified', label: 'Classified' },
  { key: 'proposal', label: 'Proposals' },
  { key: 'unclassified', label: 'Unclassified' },
  { key: 'toDecide', label: 'Owner to decide' },
  { key: 'noName', label: 'No MFF project name' },
  { key: 'validated', label: 'Validated' },
  { key: 'notValidated', label: 'Not validated' }
];
const shownBy = (p, show) => {
  if (show === 'all') return true;
  if (show === 'todo') return !isDone(p);
  if (show === 'done') return isDone(p);
  if (show === 'toDecide') return !p.owner;
  if (show === 'noName') return !p.mffProject;
  if (show === 'validated') return !!p.validated;
  if (show === 'notValidated') return !p.validated;
  return p.classification === show;
};
const SHOW_ACCOUNTS = [
  { key: 'todo', label: 'To do' },
  { key: 'done', label: 'Done' },
  { key: 'all', label: 'All' },
  { key: 'matched', label: 'With an MFF account' },
  { key: 'unmatched', label: 'No MFF account' },
  { key: 'byHand', label: 'Set by hand' }
];
const accountShownBy = (a, show) => {
  if (show === 'all') return true;
  if (show === 'todo') return !accountDone(a);
  if (show === 'done') return accountDone(a);
  if (show === 'matched') return !!a.mff;
  if (show === 'unmatched') return !a.mff;
  return !!a.mffFix;
};
const CLASSES = { classified: 'Classified', proposal: 'Proposal', unclassified: 'Unclassified' };
const MATCHES = { exact: 'same name', proposal: 'proposal', unclassified: 'not found' };
const LEVELS = { owner: 'owner', full: 'full access', read: 'read-only' };
const isList = v => Array.isArray(v) && v.every(x => typeof x === 'string');
const isText = v => typeof v === 'string';

const partStyle = active => ({
  ...styles.smallButton, fontSize: '12px', padding: '4px 12px',
  ...(active ? { backgroundColor: 'var(--brand)', border: '1px solid var(--brand)', color: 'var(--on-chrome)' } : {})
});
const linkStyle = { ...styles.smallButton, fontSize: '11px', padding: '1px 6px', marginTop: '2px' };

const who = x => (x.name && x.name !== x.login ? `${x.name} (${x.login})` : x.login || x.csId);
const mffOf = x => (x.mff ? `${x.mff.username}${x.mff.inactive ? ' (inactive)' : ''}` : 'no MFF account');
const datasetText = p => (p.autoDatasets || p.datasets).map(d => d.name).join(', ');
const chosenText = p => p.datasets.map(d => d.name).join(', ');
const ownerText = o => (o ? `${o.name}${o.username ? ` (${o.username})` : ''}${o.inactive ? ' (inactive)' : ''}` : '');
const byLine = fix => (fix ? `set by ${fix.updatedByName}, ${formatDateTime(fix.updatedAt)}` : '');
const nameText = p => (p.mffProject ? p.mffProject.name : '');
const ownerSet = p => (p.fix && p.fix.owner && p.owner ? p.owner.id : null);
// the MFF project names already given, by the owner set by hand
const namesByOwner = projects => {
  const names = new Map();
  for (const p of projects) {
    const owner = ownerSet(p);
    if (!owner || !p.mffProject) continue;
    if (!names.has(owner)) names.set(owner, new Set());
    names.get(owner).add(p.mffProject.name);
  }
  return names;
};
const peopleText = p => p.people.map(x => `${who(x)} ${LEVELS[x.level]}`).join(', ');

const PROJECT_COLUMNS = {
  uid: { value: p => p.uid, type: 'text' },
  title: { value: p => p.title, type: 'text' },
  created: { value: p => p.createdAt, type: 'date' },
  state: { value: p => p.state, type: 'text' },
  folder: { value: p => (p.folder ? p.folder.id : null), type: 'number' },
  datasets: { value: datasetText, type: 'text' },
  classification: { value: p => CLASSES[p.classification], type: 'text' },
  chosen: { value: chosenText, type: 'text' },
  people: { value: peopleText, type: 'text' },
  owner: { value: p => (p.proposedOwner ? who(p.proposedOwner) : ''), type: 'text' },
  mffOwner: { value: p => ownerText(p.owner), type: 'text' },
  mffProject: { value: nameText, type: 'text' },
  validated: { value: p => (p.validated ? p.validated.at : null), type: 'date' }
};
const ACCOUNT_COLUMNS = {
  login: { value: a => a.login, type: 'text' },
  name: { value: a => a.name, type: 'text' },
  mff: { value: a => (a.mff ? a.mff.username : ''), type: 'text' },
  how: { value: a => (a.mff ? a.mff.how : (a.mffFix ? 'set by hand' : '')), type: 'text' },
  auto: { value: a => (a.autoMff ? a.autoMff.username : ''), type: 'text' }
};

// A searchable list of the Raw data tab's datasets; picking one calls onPick
function DatasetFinder({ coreApi, stateKey, choices, exclude = [], onPick, busy, placeholder }) {
  const [find, setFind] = usePageState(coreApi, stateKey, '', isText);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? choices.filter(d => !exclude.includes(Number(d.id)) &&
    words.every(w => `${d.id} ${d.name} ${d.path}`.toLowerCase().includes(w))).slice(0, 30) : [];
  return (
    <div>
      <input style={{ ...styles.input, minWidth: '220px' }} type="search" value={find} placeholder={placeholder}
        aria-label={placeholder} onChange={e => setFind(e.target.value)} />
      {found.map(d => (
        <div key={d.id}>
          <button type="button" style={linkStyle} disabled={busy} onClick={() => { onPick(Number(d.id)); setFind(''); }}>Pick</button>
          {' '}{d.name} (#{d.id})<div style={styles.path}>{d.path}</div>
        </div>
      ))}
      {words.length > 0 && !found.length && <div style={styles.hint}>No other dataset has these words.</div>}
    </div>
  );
}

function Imports({ project }) {
  if (!project.imports.length) return <span style={styles.hint}>No import job.</span>;
  return (
    <ul style={{ margin: 0, paddingLeft: '16px' }}>
      {project.imports.map(i => (
        <li key={i.job} data-import={`${project.uid}-${i.job}`}>
          {i.job}: {i.folderName || <em>no folder after a year</em>}
          {' → '}
          {i.dataset ? <strong>{i.dataset.name} (#{i.dataset.id})</strong> : null}
          {!i.dataset && i.choices.length > 0 ? i.choices.map(c => `${c.name} (#${c.id})`).join(' or ') : null}
          {' '}
          <span style={styles.hint}>[{MATCHES[i.match]}{i.why ? `: ${i.why}` : ''}]</span>
          {i.path && <div style={styles.path}>{i.path}</div>}
        </li>
      ))}
    </ul>
  );
}

// The Datasets cell: what counts, and when it is being edited, its pick list
function DatasetsCell({ coreApi, p, editing, setEditing, canEdit, choices, save, busy }) {
  const fixed = p.fix && p.fix.datasets;
  const chosen = p.datasets.map(d => Number(d.id));
  return (
    <>
      {p.datasets.length ? p.datasets.map(d => (
        <div key={d.id}>
          {d.name} (#{d.id}){d.missing ? <span style={styles.hint}> no longer on the Raw data tab</span> : null}
          {editing && (
            <button type="button" style={{ ...linkStyle, marginLeft: '4px' }} disabled={busy}
              onClick={() => save({ datasetIds: chosen.filter(id => id !== Number(d.id)) })}>Remove</button>
          )}
        </div>
      )) : <span style={styles.hint}>none</span>}
      <div style={styles.hint}>{fixed ? 'set by hand' : 'automatic'}</div>
      {editing ? (
        <div data-datasets-editor={p.uid}>
          <DatasetFinder coreApi={coreApi} stateKey="cryosparc.classify.cellFind" choices={choices} exclude={chosen} busy={busy}
            placeholder="Find a dataset to add" onPick={id => save({ datasetIds: [...chosen, id] })} />
          {fixed && (
            <button type="button" style={linkStyle} disabled={busy} onClick={() => save({ datasetIds: null })}>Use the automatic ones</button>
          )}
          {' '}<button type="button" style={linkStyle} onClick={() => setEditing('')}>Done</button>
        </div>
      ) : canEdit && <button type="button" style={linkStyle} onClick={() => setEditing(`${p.uid}:datasets`)}>Change</button>}
    </>
  );
}

// The MFF owner cell
function OwnerCell({ coreApi, p, editing, setEditing, canEdit, save, busy }) {
  const { UserPicker } = coreApi.ui || {};
  const fixed = p.fix && p.fix.owner;
  return (
    <>
      {p.owner ? ownerText(p.owner) : <strong>to decide</strong>}
      {p.owner && <div style={styles.hint}>{p.owner.how}</div>}
      {editing ? (
        <div data-owner-editor={p.uid} style={{ minWidth: '220px' }}>
          {UserPicker && (
            <UserPicker mode="single" includeNoLogin placeholder="Choose an MFF account…" disabled={busy}
              value={fixed && p.owner ? p.owner.id : null} onChange={id => save({ ownerUserId: id || null })} />
          )}
          {fixed && (
            <button type="button" style={linkStyle} disabled={busy} onClick={() => save({ ownerUserId: null })}>Use the proposed owner</button>
          )}
          {' '}<button type="button" style={linkStyle} onClick={() => setEditing('')}>Done</button>
        </div>
      ) : canEdit && <button type="button" style={linkStyle} onClick={() => setEditing(`${p.uid}:owner`)}>Change</button>}
    </>
  );
}

// A text box for an MFF project name, suggesting the names the owner has already
function NameInput({ coreApi, stateKey, names, listId, onSave, busy, placeholder }) {
  const [text, setText] = usePageState(coreApi, stateKey, '', isText);
  const save = () => { if (text.trim()) onSave(text.trim(), () => setText('')); };
  return (
    <span>
      <input style={{ ...styles.input, minWidth: '200px' }} type="text" value={text} list={listId} maxLength={120}
        placeholder={placeholder} aria-label={placeholder} disabled={busy}
        onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(); }} />
      <datalist id={listId}>{[...names].sort((a, b) => a.localeCompare(b)).map(n => <option key={n} value={n} />)}</datalist>
      {' '}<button type="button" style={linkStyle} disabled={busy || !text.trim()} onClick={save}>Save</button>
    </span>
  );
}

// The MFF project cell: a name only once the owner is set by hand
function ProjectNameCell({ coreApi, p, names, editing, setEditing, canEdit, save, busy }) {
  const owner = ownerSet(p);
  return (
    <>
      {p.mffProject ? <>{p.mffProject.name}<div style={styles.hint}>by {p.mffProject.byName}, {formatDateTime(p.mffProject.at)}</div></>
        : <span style={styles.hint}>none</span>}
      {canEdit && !owner && <div style={styles.hint}>Set the MFF owner first.</div>}
      {editing && owner ? (
        <div data-name-editor={p.uid} style={{ minWidth: '240px' }}>
          <NameInput coreApi={coreApi} stateKey="cryosparc.classify.nameDraft" names={names.get(owner) || []} listId={`cryoem-names-${p.uid}`}
            busy={busy} placeholder="MFF project name" onSave={(name, clear) => { save({ projectName: name }); clear(); }} />
          {p.mffProject && (
            <button type="button" style={linkStyle} disabled={busy} onClick={() => save({ projectName: null })}>Remove the name</button>
          )}
          {' '}<button type="button" style={linkStyle} onClick={() => setEditing('')}>Done</button>
        </div>
      ) : canEdit && owner && <div><button type="button" style={linkStyle} onClick={() => setEditing(`${p.uid}:name`)}>Change</button></div>}
    </>
  );
}

// The tick box at the head of a table: all rows shown, or none of them
function SelectAll({ rows, keyOf, selected, setSelected, label }) {
  const keys = rows.map(keyOf);
  const all = keys.length > 0 && keys.every(k => selected.includes(k));
  return (
    <input type="checkbox" aria-label={label} title={label} checked={all} disabled={!keys.length}
      onChange={() => setSelected(all ? selected.filter(k => !keys.includes(k)) : [...new Set([...selected, ...keys])])} />
  );
}

const toggle = (selected, key) => (selected.includes(key) ? selected.filter(k => k !== key) : [...selected, key]);

function Projects({ coreApi, projects, names, canEdit, choices, saveProject, busy, selected, setSelected, editing, setEditing }) {
  const table = useTableSort(coreApi, projects, PROJECT_COLUMNS, 'cryoem.cryosparc.classify.projects');
  const heads = [['uid', 'Project'], ['title', 'Title'], ['created', 'Created'], ['state', 'State'], ['folder', 'Folder'],
    ['datasets', 'Import jobs (automatic)'], ['classification', 'Classification'], ['chosen', 'Datasets'], ['people', 'Access'],
    ['owner', 'Proposed owner (automatic)'], ['mffOwner', 'MFF owner'], ['mffProject', 'MFF project'], ['validated', 'Validated']];
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '1550px' }}>
        <thead>
          <tr>
            {canEdit && (
              <th style={styles.th}>
                <SelectAll rows={table.rows} keyOf={p => p.uid} selected={selected} setSelected={setSelected} label="Select all shown" />
              </th>
            )}
            {heads.map(([column, label]) => (
              <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(p => (
            <tr key={p.uid} data-project={p.uid}>
              {canEdit && (
                <td style={styles.td}>
                  <input type="checkbox" aria-label={`Select ${p.uid}`} checked={selected.includes(p.uid)}
                    onChange={() => setSelected(toggle(selected, p.uid))} />
                </td>
              )}
              <td style={styles.td}>{p.uid}</td>
              <td style={styles.td}>{p.title}</td>
              <td style={styles.td}>{p.createdAt ? formatDate(p.createdAt) : ''}</td>
              <td style={styles.td}>{p.state}</td>
              <td style={{ ...styles.td, minWidth: '160px' }}>
                {p.folder ? <>#{p.folder.id}</> : <span style={styles.hint}>not on the cryoSPARC tab</span>}
                {p.dir && <div style={styles.path}>{p.dir}</div>}
              </td>
              <td style={{ ...styles.td, minWidth: '280px' }}><Imports project={p} /></td>
              <td style={styles.td}>{CLASSES[p.classification]}</td>
              <td style={{ ...styles.td, minWidth: '180px' }}>
                <DatasetsCell coreApi={coreApi} p={p} editing={canEdit && editing === `${p.uid}:datasets`} setEditing={setEditing}
                  canEdit={canEdit} choices={choices} busy={busy} save={change => saveProject(p.uid, change)} />
              </td>
              <td style={{ ...styles.td, minWidth: '200px' }}>
                {p.people.map(x => (
                  <div key={x.csId}>
                    {who(x)}, {LEVELS[x.level]}{x.signIn ? ' (MFF\'s account)' : ''}
                    <span style={styles.hint}> → {mffOf(x)}</span>
                  </div>
                ))}
              </td>
              <td style={styles.td}>
                {p.proposedOwner ? <>{who(p.proposedOwner)}<div style={styles.hint}>→ {mffOf(p.proposedOwner)}</div></>
                  : <span style={styles.hint}>{p.ownerWhy}</span>}
              </td>
              <td style={{ ...styles.td, minWidth: '160px' }}>
                <OwnerCell coreApi={coreApi} p={p} editing={canEdit && editing === `${p.uid}:owner`} setEditing={setEditing}
                  canEdit={canEdit} busy={busy} save={change => saveProject(p.uid, change)} />
              </td>
              <td style={{ ...styles.td, minWidth: '160px' }}>
                <ProjectNameCell coreApi={coreApi} p={p} names={names} editing={canEdit && editing === `${p.uid}:name`} setEditing={setEditing}
                  canEdit={canEdit} busy={busy} save={change => saveProject(p.uid, change)} />
              </td>
              <td style={styles.td}>
                {canEdit && (
                  <input type="checkbox" aria-label={`${p.uid} validated`} checked={!!p.validated} disabled={busy}
                    onChange={e => saveProject(p.uid, { validated: e.target.checked })} />
                )}
                {p.validated ? <> {formatDate(p.validated.at)}<div style={styles.hint}>{p.validated.byName}</div></>
                  : !canEdit && <span style={styles.hint}>no</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AccountCell({ coreApi, a, editing, setEditing, canEdit, saveAccount, busy }) {
  const { UserPicker } = coreApi.ui || {};
  return (
    <>
      {a.mff ? `${a.mff.username}${a.mff.inactive ? ' (inactive)' : ''}` : <strong>No MFF account</strong>}
      {editing ? (
        <div data-account-editor={a.login} style={{ minWidth: '220px' }}>
          {UserPicker && (
            <UserPicker mode="single" includeNoLogin placeholder="Choose an MFF account…" disabled={busy}
              value={a.mffFix && !a.mffFix.none && a.mff ? a.mff.id : null}
              onChange={id => saveAccount(a.csId, id ? { mffUserId: id } : { automatic: true })} />
          )}
          {!(a.mffFix && a.mffFix.none) && (
            <button type="button" style={linkStyle} disabled={busy} onClick={() => saveAccount(a.csId, { mffUserId: null })}>No MFF account</button>
          )}
          {a.mffFix && (
            <button type="button" style={linkStyle} disabled={busy} onClick={() => saveAccount(a.csId, { automatic: true })}>Use the automatic match</button>
          )}
          {' '}<button type="button" style={linkStyle} onClick={() => setEditing('')}>Done</button>
        </div>
      ) : canEdit && <div><button type="button" style={linkStyle} onClick={() => setEditing(`account:${a.csId}`)}>Change</button></div>}
    </>
  );
}

function Accounts({ coreApi, accounts, canEdit, saveAccount, busy, selected, setSelected, editing, setEditing }) {
  const table = useTableSort(coreApi, accounts, ACCOUNT_COLUMNS, 'cryoem.cryosparc.classify.accounts');
  const heads = [['login', 'cryoSPARC user'], ['name', 'Name'], ['mff', 'MFF account'], ['how', 'Matched by'],
    ['auto', 'Automatic match']];
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '700px' }}>
        <thead>
          <tr>
            {canEdit && (
              <th style={styles.th}>
                <SelectAll rows={table.rows} keyOf={a => a.csId} selected={selected} setSelected={setSelected} label="Select all shown" />
              </th>
            )}
            {heads.map(([column, label]) => (
              <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(a => (
            <tr key={a.csId} data-account={a.login}>
              {canEdit && (
                <td style={styles.td}>
                  <input type="checkbox" aria-label={`Select ${a.login}`} checked={selected.includes(a.csId)}
                    onChange={() => setSelected(toggle(selected, a.csId))} />
                </td>
              )}
              <td style={styles.td}>{a.login}{a.signIn ? ' (MFF\'s account)' : ''}</td>
              <td style={styles.td}>{a.name}</td>
              <td style={styles.td}>
                <AccountCell coreApi={coreApi} a={a} editing={canEdit && editing === `account:${a.csId}`} setEditing={setEditing}
                  canEdit={canEdit} saveAccount={saveAccount} busy={busy} />
              </td>
              <td style={styles.td}>
                {a.mff ? a.mff.how : (a.mffFix ? 'set by hand' : '')}
                {a.mffFix && <div style={styles.hint}>{byLine(a.mffFix)}</div>}
              </td>
              <td style={styles.td}>
                {a.autoMff ? `${a.autoMff.username} (by ${a.autoMff.how})` : <span style={styles.hint}>none found</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// What a change to many rows did
const doneText = (answer, noun, keyOf) => {
  const skipped = answer.skipped || [];
  const head = `Changed ${answer.changed} ${noun}.`;
  if (!skipped.length) return head;
  return `${head} Not changed or only in part: ${skipped.map(s => `${keyOf(s)} (${s.why})`).join(', ')}.`;
};

function CryosparcClassification({ coreApi }) {
  const { UserPicker } = coreApi.ui || {};
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveProblem, setSaveProblem] = useState('');
  const [done, setDone] = useState('');
  const [part, setPart] = usePageState(coreApi, 'cryosparc.classify.part', 'projects', PARTS.map(p => p.key));
  const [show, setShow] = usePageState(coreApi, 'cryosparc.classify.show', 'todo', SHOW.map(s => s.key));
  const [showAccounts, setShowAccounts] = usePageState(coreApi, 'cryosparc.classify.showAccounts', 'todo', SHOW_ACCOUNTS.map(s => s.key));
  const [search, setSearch] = usePageState(coreApi, 'cryosparc.classify.search', '', isText);
  const [picked, setPicked] = usePageState(coreApi, 'cryosparc.classify.selected', [], isList);
  const [pickedAccounts, setPickedAccounts] = usePageState(coreApi, 'cryosparc.classify.selectedAccounts', [], isList);
  const [editing, setEditing] = usePageState(coreApi, 'cryosparc.classify.editing', '', isText);
  const [bulk, setBulk] = usePageState(coreApi, 'cryosparc.classify.bulk', '', ['', 'owner', 'dataset', 'name']);

  const load = useCallback(fresh => {
    setReading(true);
    coreApi.api.get(`/cryoem/cryosparc/classification${fresh ? '?fresh=1' : ''}`, { timeout: 5 * 60 * 1000 })
      .then(res => { setData(res.data); setProblem(''); })
      .catch(err => setProblem(errorText(err)))
      .finally(() => setReading(false));
  }, [coreApi.api]);
  useEffect(() => { load(false); }, [load]);

  // a correction is saved at once; the list is read again after it
  const put = (url, body, after) => {
    setBusy(true);
    setDone('');
    coreApi.api.put(url, body)
      .then(res => { setSaveProblem(''); if (after) after(res.data); load(false); })
      .catch(err => setSaveProblem(errorText(err)))
      .finally(() => setBusy(false));
  };
  const saveProject = (uid, change) => put(`/cryoem/cryosparc/classification/projects/${uid}`, change);
  const saveAccount = (csId, change) => put(`/cryoem/cryosparc/classification/accounts/${encodeURIComponent(csId)}`, change);

  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const projects = useMemo(() => (data ? data.projects : []).filter(p => shownBy(p, show) &&
    words.every(w => `${p.uid} ${p.title} ${p.dir} ${datasetText(p)} ${chosenText(p)} ${ownerText(p.owner)} ${nameText(p)} ${peopleText(p)} ${p.imports.map(i => i.folderName).join(' ')}`
      .toLowerCase().includes(w))), [data, show, search]); // eslint-disable-line react-hooks/exhaustive-deps
  const accounts = useMemo(() => (data ? data.accounts : []).filter(a => accountShownBy(a, showAccounts) && words.every(w =>
    `${a.login} ${a.name} ${a.mff ? a.mff.username : ''}`.toLowerCase().includes(w))), [data, showAccounts, search]); // eslint-disable-line react-hooks/exhaustive-deps

  // only what is still there counts as selected
  // only the selected rows shown now count: a row that has left the list (done,
  // filtered or searched out) is not acted on
  const selected = picked.filter(uid => projects.some(p => p.uid === uid));
  const selectedAccounts = pickedAccounts.filter(id => accounts.some(a => a.csId === id));
  const many = (body, after) => put('/cryoem/cryosparc/classification/projects', { uids: selected, ...body },
    answer => { setDone(doneText(answer, 'project(s)', s => s.uid)); if (after) after(); });

  const names = useMemo(() => namesByOwner(data ? data.projects : []), [data]);
  // names to suggest for the selection: those of the owners it has
  const selectedNames = new Set(data ? data.projects.filter(p => selected.includes(p.uid))
    .flatMap(p => [...(names.get(ownerSet(p)) || [])]) : []);
  const counts = data ? Object.fromEntries(Object.keys(CLASSES).map(k => [k, data.projects.filter(p => p.classification === k).length])) : {};
  const unmatched = data ? data.accounts.filter(a => !a.mff).length : 0;
  const validated = data ? data.projects.filter(p => p.validated).length : 0;
  const toDecide = data ? data.projects.filter(p => !p.owner).length : 0;
  const unnamed = data ? data.projects.filter(p => !p.mffProject).length : 0;
  const projectsDone = data ? data.projects.filter(isDone).length : 0;
  const accountsDone = data ? data.accounts.filter(accountDone).length : 0;
  const canEdit = !!(data && data.canEdit);
  const none = !selected.length || busy;
  return (
    <div style={styles.section} data-classification>
      <h3 style={styles.heading}>
        Classification <Help coreApi={coreApi} page="cryosparc" anchor="classification" label="Classification" />
      </h3>
      <div style={styles.toolbar}>
        {PARTS.map(p => (
          <button key={p.key} type="button" aria-pressed={part === p.key} style={partStyle(part === p.key)}
            onClick={() => setPart(p.key)}>{p.label}</button>
        ))}
        {part === 'projects' ? (
          <select style={styles.input} value={show} onChange={e => setShow(e.target.value)} aria-label="Show">
            {SHOW.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        ) : (
          <select style={styles.input} value={showAccounts} onChange={e => setShowAccounts(e.target.value)} aria-label="Show">
            {SHOW_ACCOUNTS.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        )}
        <input style={{ ...styles.input, minWidth: '220px' }} type="search" value={search} placeholder="Search"
          aria-label="Search" onChange={e => setSearch(e.target.value)} />
        <span style={{ flex: 1 }} />
        <span role="status" style={styles.hint}>
          {reading ? 'Reading cryoSPARC…' : (data ? `Read ${formatWhen(data.readAt)}.` : '')}
        </span>
        <button type="button" style={styles.smallButton} disabled={reading} onClick={() => load(true)}>Read again</button>
      </div>
      {canEdit && part === 'projects' && (
        <div style={{ ...styles.toolbar, alignItems: 'flex-start' }} data-bulk="projects">
          <span style={styles.hint}>{selected.length} selected:</span>
          <button type="button" style={styles.smallButton} disabled={none} onClick={() => many({ accept: true })}>Accept proposals</button>
          <button type="button" style={partStyle(bulk === 'owner')} disabled={!selected.length}
            onClick={() => setBulk(bulk === 'owner' ? '' : 'owner')}>Set owner…</button>
          <button type="button" style={partStyle(bulk === 'dataset')} disabled={!selected.length}
            onClick={() => setBulk(bulk === 'dataset' ? '' : 'dataset')}>Set dataset…</button>
          <button type="button" style={partStyle(bulk === 'name')} disabled={!selected.length}
            onClick={() => setBulk(bulk === 'name' ? '' : 'name')}>Set MFF project…</button>
          <button type="button" style={styles.smallButton} disabled={none} onClick={() => many({ validated: true })}>Mark validated</button>
          <button type="button" style={styles.smallButton} disabled={!selected.length} onClick={() => setPicked([])}>Clear selection</button>
          {bulk === 'owner' && selected.length > 0 && UserPicker && (
            <div style={{ minWidth: '260px' }} data-bulk-owner>
              <UserPicker mode="single" includeNoLogin placeholder={`Owner of the ${selected.length} selected…`} disabled={busy} value={null}
                onChange={id => { if (id) many({ ownerUserId: id }, () => setBulk('')); }} />
            </div>
          )}
          {bulk === 'name' && selected.length > 0 && (
            <div data-bulk-name>
              <NameInput coreApi={coreApi} stateKey="cryosparc.classify.bulkName" names={selectedNames} listId="cryoem-names-selected"
                busy={busy} placeholder={`MFF project of the ${selected.length} selected`}
                onSave={(name, clear) => many({ projectName: name }, () => { clear(); setBulk(''); })} />
            </div>
          )}
          {bulk === 'dataset' && selected.length > 0 && (
            <div data-bulk-dataset>
              <DatasetFinder coreApi={coreApi} stateKey="cryosparc.classify.bulkFind" choices={data.datasetChoices || []} busy={busy}
                placeholder={`Dataset of the ${selected.length} selected`} onPick={id => many({ datasetIds: [id] }, () => setBulk(''))} />
            </div>
          )}
        </div>
      )}
      {canEdit && part === 'accounts' && (
        <div style={styles.toolbar} data-bulk="accounts">
          <span style={styles.hint}>{selectedAccounts.length} selected:</span>
          <button type="button" style={styles.smallButton} disabled={!selectedAccounts.length || busy}
            onClick={() => put('/cryoem/cryosparc/classification/accounts', { csIds: selectedAccounts, accept: true },
              answer => setDone(doneText(answer, 'account(s)', s => s.login || s.csId)))}>Accept matches</button>
          <button type="button" style={styles.smallButton} disabled={!selectedAccounts.length}
            onClick={() => setPickedAccounts([])}>Clear selection</button>
        </div>
      )}
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      {saveProblem && <div style={styles.error} role="alert">{saveProblem}</div>}
      {done && <div style={styles.hint} role="status" data-done>{done}</div>}
      {data && data.why && <div style={styles.warn}>{data.why}</div>}
      {data && (
        <p style={styles.hint}>
          <strong data-todo>
            {part === 'projects'
              ? `${data.projects.length - projectsDone} to do · ${projectsDone} done`
              : `${data.accounts.length - accountsDone} to do · ${accountsDone} done`}
          </strong>
          {'. '}{data.projects.length} projects: {counts.classified} classified, {counts.proposal} with proposals,
          {' '}{counts.unclassified} unclassified; {toDecide} with the owner to decide; {unnamed} with no MFF project name; {validated} validated.
          {' '}{data.accounts.length} cryoSPARC users, {unmatched} with no MFF account.
        </p>
      )}
      {data && (part === 'projects'
        ? <Projects coreApi={coreApi} projects={projects} names={names} canEdit={canEdit} choices={data.datasetChoices || []}
          saveProject={saveProject} busy={busy} selected={selected} setSelected={setPicked} editing={editing} setEditing={setEditing} />
        : <Accounts coreApi={coreApi} accounts={accounts} canEdit={canEdit} saveAccount={saveAccount} busy={busy}
          selected={selectedAccounts} setSelected={setPickedAccounts} editing={editing} setEditing={setEditing} />)}
    </div>
  );
}

export default CryosparcClassification;
