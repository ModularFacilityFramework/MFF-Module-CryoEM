// The cryoSPARC tab's Classification view: every cryoSPARC project the person may
// see, with the datasets its import jobs used, its folder, who has access and a
// proposed owner, and which MFF account each cryoSPARC user is. It is for
// checking only: nothing is changed and no MFF project is made from it. From
// backend/routes/classifyRoutes.js.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatWhen, styles } from '../cryosparcFormat';
import { formatDate } from '../dates';
import { Help } from '../help';

const PARTS = [{ key: 'projects', label: 'Projects' }, { key: 'accounts', label: 'Accounts' }];
const SHOW = [
  { key: 'all', label: 'All' },
  { key: 'classified', label: 'Classified' },
  { key: 'proposal', label: 'Proposals' },
  { key: 'unclassified', label: 'Unclassified' }
];
const CLASSES = { classified: 'Classified', proposal: 'Proposal', unclassified: 'Unclassified' };
const MATCHES = { exact: 'same name', proposal: 'proposal', unclassified: 'not found' };
const LEVELS = { owner: 'owner', full: 'full access', read: 'read-only' };

const partStyle = active => ({
  ...styles.smallButton, fontSize: '12px', padding: '4px 12px',
  ...(active ? { backgroundColor: 'var(--brand)', border: '1px solid var(--brand)', color: 'var(--on-chrome)' } : {})
});

const who = x => (x.name && x.name !== x.login ? `${x.name} (${x.login})` : x.login || x.csId);
const mffOf = x => (x.mff ? `${x.mff.username}${x.mff.inactive ? ' (inactive)' : ''}` : 'no MFF account');
const datasetText = p => p.datasets.map(d => d.name).join(', ');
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
  owner: { value: p => (p.proposedOwner ? who(p.proposedOwner) : ''), type: 'text' }
};
const ACCOUNT_COLUMNS = {
  login: { value: a => a.login, type: 'text' },
  name: { value: a => a.name, type: 'text' },
  mff: { value: a => (a.mff ? a.mff.username : ''), type: 'text' },
  how: { value: a => (a.mff ? a.mff.how : ''), type: 'text' }
};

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

function Projects({ coreApi, projects }) {
  const table = useTableSort(coreApi, projects, PROJECT_COLUMNS, 'cryoem.cryosparc.classify.projects');
  const heads = [['uid', 'Project'], ['title', 'Title'], ['created', 'Created'], ['state', 'State'], ['folder', 'Folder'],
    ['datasets', 'Datasets used'], ['classification', 'Classification'], ['people', 'Access'], ['owner', 'Proposed owner']];
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '1100px' }}>
        <thead>
          <tr>
            {heads.map(([column, label]) => (
              <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(p => (
            <tr key={p.uid} data-project={p.uid}>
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
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Accounts({ coreApi, accounts }) {
  const table = useTableSort(coreApi, accounts, ACCOUNT_COLUMNS, 'cryoem.cryosparc.classify.accounts');
  const heads = [['login', 'cryoSPARC user'], ['name', 'Name'], ['mff', 'MFF account'], ['how', 'Matched by']];
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '600px' }}>
        <thead>
          <tr>
            {heads.map(([column, label]) => (
              <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(a => (
            <tr key={a.csId} data-account={a.login}>
              <td style={styles.td}>{a.login}{a.signIn ? ' (MFF\'s account)' : ''}</td>
              <td style={styles.td}>{a.name}</td>
              <td style={styles.td}>{a.mff ? `${a.mff.username}${a.mff.inactive ? ' (inactive)' : ''}` : <strong>No MFF account</strong>}</td>
              <td style={styles.td}>{a.mff ? a.mff.how : ''}</td>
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

  const load = useCallback(fresh => {
    setReading(true);
    coreApi.api.get(`/cryoem/cryosparc/classification${fresh ? '?fresh=1' : ''}`, { timeout: 5 * 60 * 1000 })
      .then(res => { setData(res.data); setProblem(''); })
      .catch(err => setProblem(errorText(err)))
      .finally(() => setReading(false));
  }, [coreApi.api]);
  useEffect(() => { load(false); }, [load]);

  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const projects = useMemo(() => (data ? data.projects : []).filter(p => (show === 'all' || p.classification === show) &&
    words.every(w => `${p.uid} ${p.title} ${p.dir} ${datasetText(p)} ${peopleText(p)} ${p.imports.map(i => i.folderName).join(' ')}`
      .toLowerCase().includes(w))), [data, show, search]); // eslint-disable-line react-hooks/exhaustive-deps
  const accounts = useMemo(() => (data ? data.accounts : []).filter(a => words.every(w =>
    `${a.login} ${a.name} ${a.mff ? a.mff.username : ''}`.toLowerCase().includes(w))), [data, search]); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = data ? Object.fromEntries(Object.keys(CLASSES).map(k => [k, data.projects.filter(p => p.classification === k).length])) : {};
  const unmatched = data ? data.accounts.filter(a => !a.mff).length : 0;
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
      {data && data.why && <div style={styles.warn}>{data.why}</div>}
      {data && (
        <p style={styles.hint}>
          {data.projects.length} projects: {counts.classified} classified, {counts.proposal} with proposals,
          {' '}{counts.unclassified} unclassified. {data.accounts.length} cryoSPARC users, {unmatched} with no MFF account.
        </p>
      )}
      {data && (part === 'projects'
        ? <Projects coreApi={coreApi} projects={projects} />
        : <Accounts coreApi={coreApi} accounts={accounts} />)}
    </div>
  );
}

export default CryosparcClassification;
