// "Export to cryoSPARC" for one dataset: a pop-up. Only the check is built: the
// movies, gain and project folder are chosen, and "Check" has the server look at
// them and at cryoSPARC without creating anything (backend/export). What is
// chosen, which check was last run and whether the pop-up and the folder picker
// are open are page state (RawdataTab.js and here).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatBytes, formatNumber, formatWhen, styles } from '../cryosparcFormat';
import { datasetName } from '../rawdataFormat';
import { datesInText, formatDate } from '../dates';

const POLL_MS = 3000;
// where "no gain" and "not chosen yet" differ: '' is no gain, null not chosen
const NO_GAIN = '';
const NOT_CHOSEN = '?';

const RESULTS = {
  waiting: { label: 'Waiting', color: '#6c757d' },
  running: { label: 'Running…', color: '#0c5460' },
  ok: { label: 'OK', color: '#155724' },
  warn: { label: 'Look at this', color: '#856404' },
  fail: { label: 'Failed', color: '#721c24' },
  skipped: { label: 'Not done', color: '#6c757d' }
};
const TRUSTS = {
  filled: { label: 'Filled in', color: '#155724' },
  confirm: { label: 'To be confirmed', color: '#856404' },
  ask: { label: 'Needs your answer', color: '#721c24' },
  info: { label: 'For information', color: '#6c757d' }
};
const WHY_REFUSED = {
  outside: 'leads outside the dataset folder',
  excluded_place: 'leads into an excluded place',
  excluded_folder: 'leads into a folder of excluded movies',
  away: 'is on a disc that is not mounted',
  missing: 'leads nowhere',
  unreadable: 'could not be looked at',
  not_a_file: 'is not a file'
};

const PATTERN_COLUMNS = {
  pattern: { value: c => c.pattern, type: 'text' },
  sample: { value: c => c.sample, type: 'text' },
  kind: { value: c => (c.links ? 'Links' : 'Files'), type: 'text' },
  folders: { value: c => c.folders, type: 'number' },
  files: { value: c => c.files, type: 'number' },
  size: { value: c => c.bytes, type: 'number' },
  newest: { value: c => c.newest, type: 'date' }
};
const PATTERN_HEADS = [
  ['pattern', 'Movie files'], ['sample', 'Sample'], ['kind', 'Kind'], ['folders', 'Folders'], ['files', 'Files'],
  ['size', 'Size'], ['newest', 'Newest']
];
const STEP_COLUMNS = {
  step: { value: s => s.label, type: 'text' },
  result: { value: s => (RESULTS[s.status] || RESULTS.waiting).label, type: 'text' },
  details: { value: s => s.text, type: 'text' }
};
const VALUE_COLUMNS = {
  setting: { value: v => v.label, type: 'text' },
  value: { value: v => v.value, type: 'text' },
  trust: { value: v => (TRUSTS[v.trust] || TRUSTS.info).label, type: 'text' },
  source: { value: v => v.source, type: 'text' }
};

const overlay = {
  position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0, 0, 0, 0.45)', zIndex: 1000,
  display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '2vh 8px', overflowY: 'auto'
};
const box = {
  backgroundColor: '#fff', borderRadius: '6px', width: '100%', maxWidth: '1040px', padding: '14px 16px',
  boxShadow: '0 6px 24px rgba(0, 0, 0, 0.3)', fontSize: '13px', boxSizing: 'border-box', margin: 'auto 0'
};
const sectionButton = {
  border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: 'bold'
};

// the gain to choose beforehand: the only file in the chosen sample's own "gain"
// folder; with no gain file at all, none
function defaultGain(gains, candidate) {
  if (!gains.length) return NO_GAIN;
  if (!candidate) return NOT_CHOSEN;
  const root = candidate.sampleRoot;
  const own = gains.filter(g => (!root || g.path.startsWith(`${root}/`)) && /(^|\/)gain$/i.test(g.folder));
  return own.length === 1 ? own[0].path : NOT_CHOSEN;
}

function Head({ coreApi, table, heads }) {
  return heads.map(([column, label]) => (
    <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
  ));
}

function Section({ name, title, folded, toggle, children }) {
  const open = !folded.includes(name);
  return (
    <div style={{ ...styles.section, marginBottom: '10px' }} data-section={name}>
      <button type="button" aria-expanded={open} onClick={() => toggle(name)} style={sectionButton}>
        {open ? '▾' : '▸'} {title}
      </button>
      {open && <div style={{ marginTop: '8px' }}>{children}</div>}
    </div>
  );
}

function Patterns({ coreApi, candidates, chosen, choose }) {
  const table = useTableSort(coreApi, candidates, PATTERN_COLUMNS, 'cryoem.rawdata.export.patterns');
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '720px' }}>
        <thead>
          <tr>
            <th style={styles.th} />
            <Head coreApi={coreApi} table={table} heads={PATTERN_HEADS} />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(c => (
            <tr key={c.key} data-pattern={c.pattern}>
              <td style={styles.td}>
                <input type="radio" name="cryoem-export-pattern" aria-label={`Import ${c.pattern}`}
                  checked={!!chosen && chosen.key === c.key} onChange={() => choose(c.key)} />
              </td>
              <td style={{ ...styles.td, minWidth: '220px' }}><span style={styles.path}>{c.pattern}</span></td>
              <td style={styles.td}>{c.sample}</td>
              <td style={styles.td}>{c.links ? 'Links' : 'Files'}</td>
              <td style={styles.number}>{formatNumber(c.folders)}</td>
              <td style={styles.number}>{formatNumber(c.files)}</td>
              <td style={styles.number}>{c.bytes === null ? '' : formatBytes(c.bytes)}</td>
              <td style={{ ...styles.td, whiteSpace: 'nowrap' }}>{formatWhen(c.newest)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Steps({ coreApi, steps }) {
  const table = useTableSort(coreApi, steps, STEP_COLUMNS, 'cryoem.rawdata.export.steps');
  return (
    <div style={styles.scroll}>
      <table style={styles.table}>
        <thead>
          <tr><Head coreApi={coreApi} table={table} heads={[['step', 'Check'], ['result', 'Result'], ['details', 'Details']]} /></tr>
        </thead>
        <tbody>
          {table.rows.map(s => {
            const result = RESULTS[s.status] || RESULTS.waiting;
            return (
              <tr key={s.key} data-step={s.key} data-result={s.status}>
                <td style={styles.td}>{s.label}</td>
                <td style={{ ...styles.td, color: result.color, fontWeight: 'bold', whiteSpace: 'nowrap' }}>{result.label}</td>
                <td style={{ ...styles.td, minWidth: '200px', overflowWrap: 'anywhere' }}>{datesInText(s.text)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Values({ coreApi, values }) {
  const table = useTableSort(coreApi, values, VALUE_COLUMNS, 'cryoem.rawdata.export.values');
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '640px' }}>
        <thead>
          <tr>
            <Head coreApi={coreApi} table={table}
              heads={[['setting', 'Setting'], ['value', 'Value'], ['trust', 'How sure'], ['source', 'From']]} />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(v => {
            const trust = TRUSTS[v.trust] || TRUSTS.info;
            return (
              <tr key={v.key} data-value={v.key}>
                <td style={styles.td}>{v.label}</td>
                <td style={{ ...styles.td, overflowWrap: 'anywhere', minWidth: '90px' }}>
                  {v.value === '' ? <em style={{ color: '#777' }}>empty</em> : v.value}{v.value !== '' && v.unit ? ` ${v.unit}` : ''}
                </td>
                <td style={{ ...styles.td, color: trust.color, whiteSpace: 'nowrap' }}>{trust.label}</td>
                <td style={{ ...styles.td, minWidth: '220px' }}>
                  {v.source}
                  {v.note && <div style={styles.hint}>{datesInText(v.note)}</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

//   sample   that of the pattern checked, '' for none
function Result({ coreApi, dataset, check, sample, stale, folded, toggle }) {
  const { match } = check;
  const running = check.finishedAt === null;
  return (
    <div data-check={check.id}>
      <p style={{ ...styles.hint, margin: '0 0 8px' }} role="status">
        {running ? `Checking, since ${formatWhen(check.startedAt)}. You can close this and come back.`
          : `Checked ${formatWhen(check.finishedAt)}.`}
      </p>
      {stale && <div style={styles.warn}>The choices above have changed since this check. Run it again.</div>}
      <Section name="checks" title="Checks" folded={folded} toggle={toggle}>
        <Steps coreApi={coreApi} steps={check.steps} />
        {match && match.examples.length > 0 && (
          <div style={{ ...styles.warn, marginTop: '8px' }}>
            For example:
            {match.examples.map(e => (
              <div key={e.path}>
                <span style={styles.path}>{e.path}</span> {WHY_REFUSED[e.why] || e.why}
                {e.leadsTo ? <> (<span style={styles.path}>{e.leadsTo}</span>)</> : null}
              </div>
            ))}
          </div>
        )}
        {match && match.first && (
          <p style={styles.hint}>
            First movie: <span style={styles.path}>{match.first}</span>
            {match.newest ? `. Newest changed ${formatWhen(match.newest)}.` : ''}
          </p>
        )}
      </Section>
      {check.values.length > 0 && (
        <Section name="values" title="What an import would be given" folded={folded} toggle={toggle}>
          <p style={{ ...styles.hint, marginTop: 0 }}>
            Suggested project title: {[datasetName(dataset), sample].filter(Boolean).join(' ')}. Suggested workspace
            title: {[sample || datasetName(dataset), formatDate(dataset.date)].filter(Boolean).join(' ')}.
          </p>
          <Values coreApi={coreApi} values={check.values} />
        </Section>
      )}
    </div>
  );
}

//   draft      this dataset's saved choices: { candidate, gain, parent, checkId },
//              each null until set; patch(changes) saves them
function RawdataExport({ coreApi, dataset, draft, patch, onClose }) {
  const [options, setOptions] = useState(null);
  const [problem, setProblem] = useState('');
  const [check, setCheck] = useState(null);
  const [notice, setNotice] = useState('');
  const [starting, setStarting] = useState(false);
  const [picking, setPicking] = usePageState(coreApi, 'rawdata.export.picking', false, [true, false]);
  const [folded, setFolded] = usePageState(coreApi, 'rawdata.export.folded', [],
    v => Array.isArray(v) && v.every(x => typeof x === 'string'));
  const { api } = coreApi;
  const Picker = coreApi.ui && coreApi.ui.ServerFolderPicker;
  const closeButton = useRef(null);
  const toggle = name => setFolded(folded.includes(name) ? folded.filter(n => n !== name) : [...folded, name]);

  useEffect(() => {
    let stopped = false;
    setOptions(null);
    setProblem('');
    api.get(`/cryoem/rawdata/datasets/${dataset.id}/export`, { timeout: 2 * 60 * 1000 })
      .then(res => { if (!stopped) setOptions(res.data); })
      .catch(err => { if (!stopped) setProblem(errorText(err)); });
    return () => { stopped = true; };
  }, [api, dataset.id]);

  // patch changes with every render: the polling below reads the newest one
  const save = useRef(patch);
  save.current = patch;
  const { checkId } = draft;
  const forget = useCallback(why => {
    setNotice(why);
    save.current({ checkId: null });
  }, []);

  // the saved check, asked again until it has finished
  useEffect(() => {
    if (!checkId) {
      setCheck(null);
      return undefined;
    }
    let stopped = false;
    let timer = null;
    const ask = () => api.get(`/cryoem/rawdata/export/checks/${checkId}`, { timeout: 60000 })
      .then(res => {
        if (stopped) return;
        if (res.data.check.datasetId !== dataset.id) {
          forget('');
          return;
        }
        setCheck(res.data.check);
        if (res.data.check.finishedAt === null) timer = setTimeout(ask, POLL_MS);
      })
      .catch(err => {
        if (stopped) return;
        if (err.response && err.response.status === 404) {
          setCheck(null);
          forget(errorText(err));
          return;
        }
        setNotice(`The check's progress could not be fetched: ${errorText(err)}`);
        timer = setTimeout(ask, POLL_MS * 3);
      });
    ask();
    return () => { stopped = true; clearTimeout(timer); };
  }, [api, checkId, dataset.id, forget]);

  useEffect(() => {
    if (closeButton.current) closeButton.current.focus();
  }, []);

  const candidates = options ? options.candidates : [];
  const gains = options ? options.gains : [];
  // a saved choice that is no longer offered falls back to the suggestion
  const wanted = candidates.some(c => c.key === draft.candidate) ? draft.candidate : options && options.suggested;
  const chosen = candidates.find(c => c.key === wanted) || null;
  const gain = draft.gain === NO_GAIN || gains.some(g => g.path === draft.gain) ? draft.gain : defaultGain(gains, chosen);
  const parent = draft.parent || '';
  const running = !!check && check.finishedAt === null;
  const stale = !!check && !!options && (!chosen || check.input.candidate !== chosen.key ||
    check.input.gain !== gain || check.input.parent !== parent);
  const checkedPattern = check && candidates.find(c => c.key === check.input.candidate);

  const run = () => {
    setStarting(true);
    setNotice('');
    api.post(`/cryoem/rawdata/datasets/${dataset.id}/export/check`, { candidate: chosen.key, gain, parent },
      { timeout: 2 * 60 * 1000 })
      .then(res => {
        setCheck(res.data.check);
        save.current({ checkId: res.data.check.id });
      })
      .catch(err => {
        const other = err.response && err.response.data && err.response.data.checkId;
        setNotice(errorText(err));
        // it may be this dataset's, started in another window
        if (other) save.current({ checkId: other });
      })
      .finally(() => setStarting(false));
  };

  if (picking && Picker) {
    return (
      <Picker endpoint="/cryoem/rawdata/export/server-folders" rememberAs="cryoem.rawdata.export.parent"
        title="Choose the folder a new cryoSPARC project would go in" chooseLabel="Choose this folder"
        onChoose={path => { patch({ parent: path }); setPicking(false); }} onCancel={() => setPicking(false)} />
    );
  }

  return (
    <div style={overlay}>
      <div style={box} role="dialog" aria-modal="true" aria-label={`Export ${datasetName(dataset)} to cryoSPARC`}
        onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: '15px', overflowWrap: 'anywhere' }}>
              Export to cryoSPARC: {datasetName(dataset)}
            </h3>
            <div style={styles.path}>{dataset.path}</div>
          </div>
          <button type="button" ref={closeButton} style={styles.smallButton} onClick={onClose}>Close</button>
        </div>
        <div style={{ ...styles.info, marginTop: '8px' }}>
          Only the check is built so far. It reads: nothing is created, changed or queued in cryoSPARC and nothing is
          written on disc. It signs in to cryoSPARC with the account in the server settings.
        </div>
        {problem && <div style={styles.error} role="alert">{problem}</div>}
        {!options && !problem && <div style={styles.hint}>Loading…</div>}
        {options && options.blocked && <div style={styles.warn}>{options.blocked}</div>}
        {options && !options.blocked && (
          <>
            {!options.cryosparc.configured && <div style={styles.warn}>{options.cryosparc.problem}</div>}
            <Section name="movies" title="Movies to import" folded={folded} toggle={toggle}>
              {candidates.length > 0
                ? <Patterns coreApi={coreApi} candidates={candidates} chosen={chosen}
                  choose={key => patch({ candidate: key, gain: null })} />
                : <div style={styles.hint}>No movie file that cryoSPARC can import is recorded in this dataset.</div>}
              <p style={styles.hint}>
                One export takes one pattern, so one sample. Folders of excluded movies are never offered. The scan
                records a link as a link, so a folder of links named like movies is listed by its names.
                {options.unusable ? ` ${formatNumber(options.unusable)} folders have names cryoSPARC cannot be given.` : ''}
                {options.capped ? ' There are too many folders to list them all.' : ''}
              </p>
            </Section>
            <Section name="settings" title="Gain reference and project folder" folded={folded} toggle={toggle}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '2px', maxWidth: '100%' }}>
                Gain reference
                <select value={gain === NOT_CHOSEN ? NOT_CHOSEN : gain} style={{ ...styles.input, fontSize: '12px', width: '100%' }}
                  onChange={e => patch({ gain: e.target.value === NOT_CHOSEN ? null : e.target.value })}>
                  <option value={NOT_CHOSEN}>Choose…</option>
                  <option value={NO_GAIN}>None (the movies are already gain-corrected)</option>
                  {gains.map(g => (
                    <option key={g.path} value={g.path}>{g.path}{g.link ? ' (a link)' : ''}</option>
                  ))}
                </select>
              </label>
              <div style={{ marginTop: '10px' }}>
                Folder for a new project (optional; it must exist already)
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginTop: '4px' }}>
                  <span style={styles.path} data-parent>{parent || 'none chosen'}</span>
                  <button type="button" style={styles.smallButton} disabled={!Picker} onClick={() => setPicking(true)}>
                    Choose folder
                  </button>
                  {parent && (
                    <button type="button" style={styles.smallButton} onClick={() => patch({ parent: '' })}>Clear</button>
                  )}
                </div>
                {!Picker && <p style={styles.hint}>Choosing a folder needs MFF-core 0.1.244 or later.</p>}
              </div>
            </Section>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '10px' }}>
              <button type="button" style={styles.button} onClick={run}
                disabled={starting || running || !chosen || gain === NOT_CHOSEN}>
                {check ? 'Check again' : 'Check'}
              </button>
              {!chosen && candidates.length > 0 && <span style={styles.hint}>Choose the movies first.</span>}
              {chosen && gain === NOT_CHOSEN && <span style={styles.hint}>Choose the gain reference, or None.</span>}
            </div>
          </>
        )}
        {notice && <div style={styles.warn} role="alert">{notice}</div>}
        {check && (
          <Result coreApi={coreApi} dataset={dataset} check={check}
            sample={checkedPattern ? checkedPattern.sample : ''} stale={stale} folded={folded} toggle={toggle} />
        )}
        <p style={{ ...styles.hint, marginBottom: 0 }}>
          Creating the project and jobs, queueing them and sharing them are not built yet.
        </p>
      </div>
    </div>
  );
}

export default RawdataExport;
