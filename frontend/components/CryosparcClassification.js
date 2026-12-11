// The cryoSPARC tab's Classification view: every cryoSPARC project the person may
// see, with the datasets its import jobs used, its folder, who has access and a
// proposed owner, and which MFF account each cryoSPARC user is. Administrators
// and developers correct it here: a project's datasets and owner, the MFF
// account of a cryoSPARC user, and a project marked validated. A correction is
// kept by cryoEM and shown over the automatic match, which stays shown next to
// it. Nothing in cryoSPARC is changed and no MFF project is made from it. From
// backend/routes/classifyRoutes.js.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatWhen, styles } from '../cryosparcFormat';
import { formatDate, formatDateTime } from '../dates';
import { Help } from '../help';

const PARTS = [{ key: 'projects', label: 'Projects' }, { key: 'accounts', label: 'Accounts' }];
const SHOW = [
  { key: 'all', label: 'All' },
  { key: 'classified', label: 'Classified' },
  { key: 'proposal', label: 'Proposals' },
  { key: 'unclassified', label: 'Unclassified' },
  { key: 'validated', label: 'Validated' },
  { key: 'notValidated', label: 'Not validated' }
];
const shownBy = (p, show) => (show === 'all' || (show === 'validated' ? !!p.validated
  : show === 'notValidated' ? !p.validated : p.classification === show));
const CLASSES = { classified: 'Classified', proposal: 'Proposal', unclassified: 'Unclassified' };
const MATCHES = { exact: 'same name', proposal: 'proposal', unclassified: 'not found' };
const LEVELS = { owner: 'owner', full: 'full access', read: 'read-only' };

const partStyle = active => ({
  ...styles.smallButton, fontSize: '12px', padding: '4px 12px',
  ...(active ? { backgroundColor: 'var(--brand)', border: '1px solid var(--brand)', color: 'var(--on-chrome)' } : {})
});

const who = x => (x.name && x.name !== x.login ? `${x.name} (${x.login})` : x.login || x.csId);
const mffOf = x => (x.mff ? `${x.mff.username}${x.mff.inactive ? ' (inactive)' : ''}` : 'no MFF account');
const datasetText = p => (p.autoDatasets || p.datasets).map(d => d.name).join(', ');
const chosenText = p => p.datasets.map(d => d.name).join(', ');
const ownerText = o => (o ? `${o.name}${o.username ? ` (${o.username})` : ''}${o.inactive ? ' (inactive)' : ''}` : '');
const byLine = fix => (fix ? `set by ${fix.updatedByName}, ${formatDateTime(fix.updatedAt)}` : '');
const peopleText = p => p.people.map(x => `${who(x)} ${LEVELS[x.level]}`).join(', ');

const PROJECT_COLUMNS = {
  uid: { value: p => p.uid, type: 'text' },
  title: { value: p => p.title, type: 'text' },
  created: { value: p => p.createdAt, type: 'date' },
  state: { value: p => p.state, type: 'text' },
  folder: { value: p => (p.folder ? p.folder.id : null), type: 'number' },
  datasets: { value: datasetText, type: 'text' },
  classification: { value: p => CLASSES[p.classification], type: 'text' },
  people: { value: peopleText, type: 'text' },
  owner: { value: p => (p.proposedOwner ? who(p.proposedOwner) : ''), type: 'text' },
  chosen: { value: chosenText, type: 'text' },
  mffOwner: { value: p => ownerText(p.owner), type: 'text' },
  validated: { value: p => (p.validated ? p.validated.at : null), type: 'date' }
};
const ACCOUNT_COLUMNS = {
  login: { value: a => a.login, type: 'text' },
  name: { value: a => a.name, type: 'text' },
  mff: { value: a => (a.mff ? a.mff.username : ''), type: 'text' },
  how: { value: a => (a.mff ? a.mff.how : ''), type: 'text' },
  auto: { value: a => (a.autoMff ? a.autoMff.username : ''), type: 'text' }
};

// Adds and removes datasets of a project: each change is saved at once
function DatasetChooser({ coreApi, project, choices, save, busy }) {
  const [find, setFind] = usePageState(coreApi, 'cryosparc.classify.datasetFind', '', v => typeof v === 'string');
  const chosen = project.datasets.map(d => Number(d.id));
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? choices.filter(d => !chosen.includes(Number(d.id)) &&
    words.every(w => `${d.id} ${d.name} ${d.path}`.toLowerCase().includes(w))).slice(0, 30) : [];
  const set = list => save({ datasetIds: list });
  return (
    <div data-datasets-chooser>
      {project.datasets.length ? project.datasets.map(d => (
        <div key={d.id}>
          {d.name} (#{d.id}){d.missing ? <span style={styles.hint}> no longer on the Raw data tab</span> : null}
          {' '}
          <button type="button" style={styles.smallButton} disabled={busy}
            onClick={() => set(chosen.filter(id => id !== Number(d.id)))}>Remove</button>
        </div>
      )) : <div style={styles.hint}>No dataset.</div>}
      <input style={{ ...styles.input, minWidth: '240px', marginTop: '6px' }} type="search" value={find}
        placeholder="Find a dataset to add" aria-label="Find a dataset to add" onChange={e => setFind(e.target.value)} />
      {found.map(d => (
        <div key={d.id}>
          <button type="button" style={styles.smallButton} disabled={busy}
            onClick={() => { set([...chosen, Number(d.id)]); setFind(''); }}>Add</button>
          {' '}{d.name} (#{d.id})<div style={styles.path}>{d.path}</div>
        </div>
      ))}
      {words.length > 0 && !found.length && <div style={styles.hint}>No other dataset has these words.</div>}
    </div>
  );
}

// The corrections of one project, under its row
function ProjectEditor({ coreApi, project, choices, save, busy }) {
  const { UserPicker } = coreApi.ui || {};
  const fix = project.fix || {};
  return (
    <div style={{ display: 'flex', gap: '24px', flexWrap: 'wrap', padding: '8px 0' }} data-project-editor={project.uid}>
      <div style={{ flex: '1 1 320px' }}>
        <strong>Datasets</strong>
        <div style={styles.hint}>
          {fix.datasets ? 'Set by hand.' : 'From the import jobs.'}
          {' '}Found automatically: {datasetText(project) || 'none'}.
        </div>
        <DatasetChooser coreApi={coreApi} project={project} choices={choices} save={save} busy={busy} />
        {fix.datasets && (
          <button type="button" style={{ ...styles.smallButton, marginTop: '6px' }} disabled={busy}
            onClick={() => save({ datasetIds: null })}>Use the datasets found automatically</button>
        )}
      </div>
      <div style={{ flex: '1 1 260px' }}>
        <strong>Owner</strong>
        <div style={styles.hint}>
          Proposed automatically: {project.autoOwner ? ownerText(project.autoOwner) : (project.proposedOwner ? `${who(project.proposedOwner)}, no MFF account` : project.ownerWhy)}
        </div>
        {UserPicker ? (
          <UserPicker mode="single" label="Owner set by hand" placeholder="Choose an MFF account…" disabled={busy}
            value={fix.owner && project.owner ? project.owner.id : null}
            onChange={id => save({ ownerUserId: id || null })} />
        ) : <div style={styles.warn}>This MFF-core has no person picker.</div>}
        <div style={styles.hint}>Clear the choice to use the proposed owner again.</div>
      </div>
      <div style={{ flex: '0 1 220px' }}>
        <label>
          <input type="checkbox" checked={!!project.validated} disabled={busy}
            onChange={e => save({ validated: e.target.checked })} /> Validated
        </label>
        {project.validated && <div style={styles.hint}>by {project.validated.byName}, {formatDateTime(project.validated.at)}</div>}
        {project.fix && <div style={styles.hint}>Last change {byLine(project.fix)}.</div>}
      </div>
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

function Projects({ coreApi, projects, canEdit, choices, saveProject, busy, open, setOpen }) {
  const table = useTableSort(coreApi, projects, PROJECT_COLUMNS, 'cryoem.cryosparc.classify.projects');
  const heads = [['uid', 'Project'], ['title', 'Title'], ['created', 'Created'], ['state', 'State'], ['folder', 'Folder'],
    ['datasets', 'Import jobs (automatic)'], ['classification', 'Classification'], ['chosen', 'Datasets'], ['people', 'Access'],
    ['owner', 'Proposed owner (automatic)'], ['mffOwner', 'MFF owner'], ['validated', 'Validated']];
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '1400px' }}>
        <thead>
          <tr>
            {heads.map(([column, label]) => (
              <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
            ))}
            {canEdit && <th style={styles.th}>Correct</th>}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(p => (
            <React.Fragment key={p.uid}>
            <tr data-project={p.uid}>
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
                {p.datasets.length ? p.datasets.map(d => <div key={d.id}>{d.name} (#{d.id})</div>) : <span style={styles.hint}>none</span>}
                <div style={styles.hint}>{p.fix && p.fix.datasets ? 'set by hand' : 'automatic'}</div>
              </td>
              <td style={styles.td}>
                {p.owner ? ownerText(p.owner) : <span style={styles.hint}>to decide</span>}
                {p.owner && <div style={styles.hint}>{p.owner.how}</div>}
              </td>
              <td style={styles.td}>
                {p.validated ? <>{formatDate(p.validated.at)}<div style={styles.hint}>{p.validated.byName}</div></> : <span style={styles.hint}>no</span>}
              </td>
              {canEdit && (
                <td style={styles.td}>
                  <button type="button" style={partStyle(open === p.uid)} aria-expanded={open === p.uid}
                    onClick={() => setOpen(open === p.uid ? '' : p.uid)}>{open === p.uid ? 'Close' : 'Correct'}</button>
                </td>
              )}
            </tr>
            {canEdit && open === p.uid && (
              <tr>
                <td style={styles.td} colSpan={heads.length + 1}>
                  <ProjectEditor coreApi={coreApi} project={p} choices={choices} busy={busy}
                    save={change => saveProject(p.uid, change)} />
                </td>
              </tr>
            )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Accounts({ coreApi, accounts, canEdit, saveAccount, busy }) {
  const { UserPicker } = coreApi.ui || {};
  const table = useTableSort(coreApi, accounts, ACCOUNT_COLUMNS, 'cryoem.cryosparc.classify.accounts');
  const heads = [['login', 'cryoSPARC user'], ['name', 'Name'], ['mff', 'MFF account'], ['how', 'Matched by'],
    ['auto', 'Automatic match']];
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '600px' }}>
        <thead>
          <tr>
            {heads.map(([column, label]) => (
              <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
            ))}
            {canEdit && <th style={styles.th}>Set by hand</th>}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(a => (
            <tr key={a.csId} data-account={a.login}>
              <td style={styles.td}>{a.login}{a.signIn ? ' (MFF\'s account)' : ''}</td>
              <td style={styles.td}>{a.name}</td>
              <td style={styles.td}>{a.mff ? `${a.mff.username}${a.mff.inactive ? ' (inactive)' : ''}` : <strong>No MFF account</strong>}</td>
              <td style={styles.td}>
                {a.mff ? a.mff.how : (a.mffFix ? 'set by hand' : '')}
                {a.mffFix && <div style={styles.hint}>{byLine(a.mffFix)}</div>}
              </td>
              <td style={styles.td}>
                {a.autoMff ? `${a.autoMff.username} (by ${a.autoMff.how})` : <span style={styles.hint}>none found</span>}
              </td>
              {canEdit && (
                <td style={{ ...styles.td, minWidth: '260px' }} data-account-editor={a.login}>
                  {UserPicker && (
                    <UserPicker mode="single" placeholder="Choose an MFF account…" disabled={busy}
                      value={a.mffFix && !a.mffFix.none && a.mff ? a.mff.id : null}
                      onChange={id => saveAccount(a.csId, id ? { mffUserId: id } : { automatic: true })} />
                  )}
                  <div style={{ display: 'flex', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
                    {!(a.mffFix && a.mffFix.none) && (
                      <button type="button" style={styles.smallButton} disabled={busy}
                        onClick={() => saveAccount(a.csId, { mffUserId: null })}>No MFF account</button>
                    )}
                    {a.mffFix && (
                      <button type="button" style={styles.smallButton} disabled={busy}
                        onClick={() => saveAccount(a.csId, { automatic: true })}>Use the automatic match</button>
                    )}
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CryosparcClassification({ coreApi }) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const [reading, setReading] = useState(false);
  const [part, setPart] = usePageState(coreApi, 'cryosparc.classify.part', 'projects', PARTS.map(p => p.key));
  const [show, setShow] = usePageState(coreApi, 'cryosparc.classify.show', 'all', SHOW.map(s => s.key));
  const [search, setSearch] = usePageState(coreApi, 'cryosparc.classify.search', '', v => typeof v === 'string');
  const [open, setOpen] = usePageState(coreApi, 'cryosparc.classify.open', '', v => typeof v === 'string');
  const [busy, setBusy] = useState(false);
  const [saveProblem, setSaveProblem] = useState('');

  const load = useCallback(fresh => {
    setReading(true);
    coreApi.api.get(`/cryoem/cryosparc/classification${fresh ? '?fresh=1' : ''}`, { timeout: 5 * 60 * 1000 })
      .then(res => { setData(res.data); setProblem(''); })
      .catch(err => setProblem(errorText(err)))
      .finally(() => setReading(false));
  }, [coreApi.api]);
  useEffect(() => { load(false); }, [load]);

  // a correction is saved at once; the list is read again after it
  const put = (url, body) => {
    setBusy(true);
    coreApi.api.put(url, body)
      .then(() => { setSaveProblem(''); load(false); })
      .catch(err => setSaveProblem(errorText(err)))
      .finally(() => setBusy(false));
  };
  const saveProject = (uid, change) => put(`/cryoem/cryosparc/classification/projects/${uid}`, change);
  const saveAccount = (csId, change) => put(`/cryoem/cryosparc/classification/accounts/${encodeURIComponent(csId)}`, change);

  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const projects = useMemo(() => (data ? data.projects : []).filter(p => shownBy(p, show) &&
    words.every(w => `${p.uid} ${p.title} ${p.dir} ${datasetText(p)} ${chosenText(p)} ${ownerText(p.owner)} ${peopleText(p)} ${p.imports.map(i => i.folderName).join(' ')}`
      .toLowerCase().includes(w))), [data, show, search]); // eslint-disable-line react-hooks/exhaustive-deps
  const accounts = useMemo(() => (data ? data.accounts : []).filter(a => words.every(w =>
    `${a.login} ${a.name} ${a.mff ? a.mff.username : ''}`.toLowerCase().includes(w))), [data, search]); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = data ? Object.fromEntries(Object.keys(CLASSES).map(k => [k, data.projects.filter(p => p.classification === k).length])) : {};
  const unmatched = data ? data.accounts.filter(a => !a.mff).length : 0;
  const validated = data ? data.projects.filter(p => p.validated).length : 0;
  const canEdit = !!(data && data.canEdit);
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
        {part === 'projects' && (
          <select style={styles.input} value={show} onChange={e => setShow(e.target.value)} aria-label="Show">
            {SHOW.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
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
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      {saveProblem && <div style={styles.error} role="alert">{saveProblem}</div>}
      {data && data.why && <div style={styles.warn}>{data.why}</div>}
      {data && (
        <p style={styles.hint}>
          {data.projects.length} projects: {counts.classified} classified, {counts.proposal} with proposals,
          {' '}{counts.unclassified} unclassified; {validated} validated. {data.accounts.length} cryoSPARC users, {unmatched} with no MFF account.
        </p>
      )}
      {data && (part === 'projects'
        ? <Projects coreApi={coreApi} projects={projects} canEdit={canEdit} choices={data.datasetChoices || []}
          saveProject={saveProject} busy={busy} open={open} setOpen={setOpen} />
        : <Accounts coreApi={coreApi} accounts={accounts} canEdit={canEdit} saveAccount={saveAccount} busy={busy} />)}
    </div>
  );
}

export default CryosparcClassification;
