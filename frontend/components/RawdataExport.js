// "Export to cryoSPARC" for one dataset: a pop-up. The movies, gain, where the
// work goes, the Import Movies values, the jobs and who it is shared with are
// filled in as far as they can be (ExportSettings.js). "Check" has the server
// look at the files and at cryoSPARC, creating nothing; an export can only start
// from a check that passed, and only while creating in cryoSPARC is switched on
// (backend/export). What the person changed, which check was last run, and which
// parts and the folder picker are open are page state (RawdataTab.js and here);
// the ticks that say a value was checked are not.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import ExportSettings from './ExportSettings';
import ExportHistory from './ExportHistory';
import { Section, Head, row, tick, button } from './ExportParts';
import { usePageState } from '../usePageState';
import { useTableSort } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatBytes, formatNumber, formatWhen, styles } from '../cryosparcFormat';
import { datasetName } from '../rawdataFormat';
import { datesInText } from '../dates';
import {
  changed, checkProblem, defaultsOf, folderMeaning, formOf, missingIn, namesOf, pickGain, projectOfDataset,
  proposedShare, suggestedParent, summaryOf, targetGroup, tickedFor, withoutAcquisition
} from '../exportForm';

const POLL_MS = 3000;
// how often the exports are asked about: while one is under way, and otherwise
const EXPORT_BUSY_MS = 4000;
const EXPORT_QUIET_MS = 30000;
// where "no gain" and "not chosen yet" differ: '' is no gain, null not chosen
const NO_GAIN = '';
const NOT_CHOSEN = '?';
const UNFINISHED = ['creating', 'stopped', 'unknown'];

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
  excluded_folder: 'leads into a folder of excluded movies',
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

// when to ask about the exports again: soon while one is under way, and as soon
// as one that waits may go on
function againIn(exports) {
  if (exports.some(e => e.state.tone === 'busy' || (e.sharing && e.sharing.state === 'sharing'))) return EXPORT_BUSY_MS;
  const waits = exports.flatMap(e => [e.waitSeconds, e.sharing ? e.sharing.waitSeconds : 0])
    .filter(seconds => seconds > 0).map(seconds => (seconds + 1) * 1000);
  return Math.min(EXPORT_QUIET_MS, ...waits);
}

// what the gain box offers of a file from another folder
const outsideEntry = (g, folder) => ({ ...g, folder, outside: true });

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

function Result({ coreApi, check, stale, folded, toggle }) {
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
        <Section name="values" title="Everything read from the files" folded={folded} toggle={toggle}>
          <Values coreApi={coreApi} values={check.values} />
        </Section>
      )}
    </div>
  );
}

// what a folder for a new project means for the group
function meaningText(lists, parent) {
  if (!parent || !lists || !lists.folderGroups) return '';
  const meaning = folderMeaning(lists, parent);
  if (!meaning) return 'It is not in a folder added on the cryoSPARC tab, so no MFF group is known for it.';
  const group = (lists.groups || []).find(g => g.id === meaning.groupId);
  if (group) {
    return ['hand', 'neighbours'].includes(meaning.how)
      ? `Group ${group.name}: set by hand on the cryoSPARC page for projects in this folder.`
      : `It is in ${meaning.name}/, the folder of the group ${group.name}.`;
  }
  if (!meaning.name) return 'No MFF group is known for this folder.';
  return (meaning.several || []).length
    ? `The folder ${meaning.name}/ could be ${meaning.several.join(' or ')}, so no group is taken for it.`
    : `The folder ${meaning.name}/ names no MFF group.`;
}

// the folder a new project goes in: proposed where something says which, picked
// from the folders of the cryoSPARC tab, or chosen anywhere under /home
function ParentFolder({ lists, parent, suggestion, datasetName: name, choose, browse }) {
  const places = (lists && lists.places) || [];
  const first = ((lists && lists.groupFolders) || []).filter(place => places.includes(place));
  const others = places.filter(place => !first.includes(place));
  const problems = (lists && lists.folderProblems) || [];
  const groupOf = place => {
    const meaning = folderMeaning(lists, place);
    const group = meaning && (lists.groups || []).find(g => g.id === meaning.groupId);
    return group ? ` (${group.name})` : '';
  };
  const option = (place, none) => (
    <option key={place} value={place}>{place}{groupOf(place) || none}</option>
  );
  const named = suggestion.split('/').pop().toLowerCase() === name.toLowerCase();
  return (
    <div style={{ marginTop: '8px' }}>
      The folder the new project goes in (it must exist already; cryoSPARC makes the project&apos;s own folder in it)
      {places.length > 0 && (
        <select aria-label="Folder for the new project" value={places.includes(parent) ? parent : ''}
          style={{ ...styles.input, fontSize: '12px', display: 'block', width: '100%', maxWidth: '620px', marginTop: '4px' }}
          onChange={e => { if (e.target.value) choose(e.target.value); }}>
          <option value="">{parent && !places.includes(parent) ? 'Another folder (below)' : 'Choose a group folder…'}</option>
          {first.length > 0 && (
            <optgroup label={`Group folders (${first.length})`}>
              {first.map(place => option(place, ' (no MFF group)'))}
            </optgroup>
          )}
          {others.length > 0 && (
            <optgroup label="Folders inside them">{others.map(place => option(place, ''))}</optgroup>
          )}
        </select>
      )}
      {lists && lists.addedFolders && (
        <p style={styles.hint} data-folders-from>
          {lists.addedFolders.length
            ? `Listed from the ${lists.addedFolders.length === 1 ? 'folder' : `${lists.addedFolders.length} folders`} added on the cryoSPARC tab. One added there is listed the next time this opens, or after "Read cryoSPARC again".`
            : 'No folder is added on the cryoSPARC tab, so none is listed here. Add the group folders there.'}
        </p>
      )}
      {problems.length > 0 && (
        <div style={styles.warn} data-folder-problems>
          {problems.slice(0, 8).map(p => <div key={`${p.path} ${p.why}`} style={{ overflowWrap: 'anywhere' }}>{p.path ? `${p.path}: ` : ''}{p.why}</div>)}
          {problems.length > 8 && <div>and {problems.length - 8} more.</div>}
        </div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginTop: '4px' }}>
        <span style={styles.path} data-parent>{parent || 'none chosen'}</span>
        <button type="button" style={styles.smallButton} disabled={!browse} onClick={browse}>
          Choose another folder
        </button>
        {parent && <button type="button" style={styles.smallButton} onClick={() => choose('')}>Clear</button>}
      </div>
      {parent && parent === suggestion && (
        <p style={styles.hint}>
          Proposed: {named ? 'it is named like this dataset.' : 'where this dataset\'s last export put its project.'}
        </p>
      )}
      {meaningText(lists, parent) && <p style={styles.hint} data-parent-group>{meaningText(lists, parent)}</p>}
      {!browse && <p style={styles.hint}>Choosing another folder needs MFF-core 0.1.244 or later.</p>}
    </div>
  );
}

// whether exports may create anything, and the button that says so or not
function Switch({ writes, canSwitch, lists, busy, onSwitch }) {
  const [asking, setAsking] = useState(false);
  if (writes.on) {
    return (
      <div style={{ ...styles.info, marginTop: '8px' }} data-writes="on">
        Creating in cryoSPARC is on for the account <strong>{writes.account}</strong>, switched on by{' '}
        {writes.changedByName} on {formatWhen(writes.changedAt)}.{' '}
        {canSwitch && (
          <button type="button" style={styles.smallButton} disabled={busy} onClick={() => onSwitch(false, '')}>
            Switch off
          </button>
        )}
      </div>
    );
  }
  return (
    <div style={{ ...styles.warn, marginTop: '8px' }} data-writes="off">
      Creating in cryoSPARC is switched off, so nothing can be created there. The form and the check work all the same:
      the check only reads.{' '}
      {canSwitch && !asking && (
        <button type="button" style={styles.smallButton} disabled={!lists} onClick={() => setAsking(true)}>
          Switch on…
        </button>
      )}
      {!canSwitch && 'Somebody with the cryoSPARC management permission can switch it on here.'}
      {canSwitch && !lists && ' cryoSPARC has to be read first.'}
      {asking && lists && (
        <div style={{ marginTop: '8px' }}>
          Exports will then create projects, workspaces and jobs in cryoSPARC, queue them, and share new projects once
          their jobs have finished, signed in as{' '}
          <strong>{lists.me.name}</strong>, which will own every new project. It stays on, for everybody who may export,
          until it is switched off. Creating has been tested against a stand-in only, never on the real cryoSPARC: make
          the first export a small one (few movies, or a number of movies to try) and look at the result there. MFF
          never deletes, kills or clears anything in cryoSPARC.
          <div style={{ ...row, marginTop: '6px' }}>
            <button type="button" style={styles.button} disabled={busy}
              onClick={() => { setAsking(false); onSwitch(true, lists.me.name); }}>
              Switch on for {lists.me.name}
            </button>
            <button type="button" style={styles.smallButton} onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

//   draft      this dataset's saved choices: { candidate, gain, gainFolder,
//              parent, checkId, form }, each null until set; patch(changes)
//              saves them
//   onChanged  the tab's list is to be fetched again
function RawdataExport({ coreApi, dataset, draft, patch, onClose, onChanged }) {
  const [options, setOptions] = useState(null);
  const [problem, setProblem] = useState('');
  const [check, setCheck] = useState(null);
  const [notice, setNotice] = useState('');
  const [starting, setStarting] = useState(false);
  const [lists, setLists] = useState(null);
  const [listsProblem, setListsProblem] = useState('');
  const [listsAsked, setListsAsked] = useState(0);
  const [read, setRead] = useState(null);
  const [readProblem, setReadProblem] = useState('');
  const [latest, setLatest] = useState(null);
  const [nudge, setNudge] = useState(0);
  const [ticks, setTicks] = useState({});
  const [seen, setSeen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [refused, setRefused] = useState('');
  const [started, setStarted] = useState(false);
  const [switching, setSwitching] = useState(false);
  // the folder picker open: true for a new project's folder, 'gain' for the gain's
  const [picking, setPicking] = usePageState(coreApi, 'rawdata.export.picking', false, [true, false, 'gain']);
  // the gain files of the folder chosen for them: { folder, gains, links, capped, problem }
  const [outside, setOutside] = useState(null);
  const takeBest = useRef(false);
  const [folded, setFolded] = usePageState(coreApi, 'rawdata.export.folded', [],
    v => Array.isArray(v) && v.every(x => typeof x === 'string'));
  const [last, setLast] = usePageState(coreApi, 'rawdata.export.last', [],
    v => Array.isArray(v) && v.every(s => s && typeof s.userId === 'string' && ['read', 'full'].includes(s.level)));
  const [openExport, setOpenExport] = usePageState(coreApi, 'rawdata.export.history', null,
    v => v === null || Number.isInteger(v));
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

  const usable = !!options && !options.blocked;
  const configured = usable && options.cryosparc.configured;

  // cryoSPARC's projects, people and lanes
  useEffect(() => {
    if (!configured) return undefined;
    let stopped = false;
    setListsProblem('');
    api.get(`/cryoem/rawdata/export/cryosparc${listsAsked ? '?fresh=1' : ''}`, { timeout: 2 * 60 * 1000 })
      .then(res => {
        if (stopped) return;
        setLists(res.data.problem ? null : res.data);
        setListsProblem(res.data.problem || '');
      })
      .catch(err => { if (!stopped) setListsProblem(errorText(err)); });
    return () => { stopped = true; };
  }, [api, configured, listsAsked]);

  // the dataset's exports, asked again for as long as the pop-up is open
  const ready = !!options;
  useEffect(() => {
    if (!ready) return undefined;
    let stopped = false;
    let timer = null;
    const ask = () => api.get(`/cryoem/rawdata/datasets/${dataset.id}/exports`, { timeout: 60000 })
      .then(res => {
        if (stopped) return;
        setLatest(res.data);
        timer = setTimeout(ask, againIn(res.data.exports));
      })
      .catch(() => { if (!stopped) timer = setTimeout(ask, EXPORT_QUIET_MS); });
    ask();
    return () => { stopped = true; clearTimeout(timer); };
  }, [api, ready, dataset.id, nudge]);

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
  const recorded = options ? options.gains : [];
  // a saved choice that is no longer offered falls back to the suggestion
  const wanted = candidates.some(c => c.key === draft.candidate) ? draft.candidate : options && options.suggested;
  const chosen = candidates.find(c => c.key === wanted) || null;
  const candidateKey = chosen ? chosen.key : '';
  const eer = !!chosen && /\.eer$/i.test(chosen.pattern);

  // the gain files of the folder chosen for them
  const gainFolder = draft.gainFolder || '';
  useEffect(() => {
    if (!usable || !gainFolder) {
      setOutside(null);
      return undefined;
    }
    let stopped = false;
    setOutside(null);
    api.post(`/cryoem/rawdata/datasets/${dataset.id}/export/gains`, { folder: gainFolder }, { timeout: 3 * 60 * 1000 })
      .then(res => {
        if (stopped) return;
        setOutside({ ...res.data, folder: gainFolder, problem: '' });
        // just chosen: the box is filled in from it at once
        if (takeBest.current) {
          takeBest.current = false;
          const best = pickGain(res.data.gains.map(g => outsideEntry(g, gainFolder)), { eer }).path;
          save.current({ gain: best });
        }
      })
      .catch(err => { if (!stopped) setOutside({ folder: gainFolder, gains: [], problem: errorText(err) }); });
    return () => { stopped = true; };
    // eer only matters to the choice made when the folder is first read
  }, [api, usable, dataset.id, gainFolder]); // eslint-disable-line react-hooks/exhaustive-deps
  const outsideGains = outside && outside.folder === gainFolder
    ? outside.gains.map(g => outsideEntry(g, gainFolder)) : [];
  // a saved file of that folder stays chosen while the folder is being read
  const waiting = !!gainFolder && (!outside || outside.folder !== gainFolder);
  const picked = pickGain(recorded, { candidate: chosen, candidates, eer });
  // EPU's own XML says which file is the gain, once it has been read
  const named = read && read.candidate === candidateKey && recorded.some(g => g.path === read.gainNamed)
    ? read.gainNamed : '';
  const proposedGain = named || picked.path || NOT_CHOSEN;
  const saved = draft.gain;
  const stillOffered = typeof saved === 'string' && saved !== NOT_CHOSEN && (saved === NO_GAIN ||
    recorded.some(g => g.path === saved) || outsideGains.some(g => g.path === saved) ||
    (waiting && saved.startsWith(`${gainFolder}/`)));
  // never "None" unless a person chose it
  const gain = stillOffered ? saved : proposedGain;

  // the values the form starts with, read again for other movies or another gain
  const gainToRead = gain === NOT_CHOSEN ? NO_GAIN : gain;
  useEffect(() => {
    if (!usable || !candidateKey) return undefined;
    let stopped = false;
    setReadProblem('');
    api.post(`/cryoem/rawdata/datasets/${dataset.id}/export/values`, { candidate: candidateKey, gain: gainToRead },
      { timeout: 3 * 60 * 1000 })
      .then(res => { if (!stopped) setRead(res.data); })
      .catch(err => { if (!stopped) setReadProblem(errorText(err)); });
    return () => { stopped = true; };
  }, [api, usable, dataset.id, candidateKey, gainToRead]);

  const mine = read && read.candidate === candidateKey ? read : null;
  const values = mine ? mine.values : [];
  const name = datasetName(dataset);
  const names = namesOf({ dataset: name });
  const exportsSoFar = (latest || options || {}).exports || [];
  // a project an export has just made is not in a list read before it: the list
  // is read afresh, once for each such project
  const unlisted = lists ? exportsSoFar.filter(e => e.status !== 'creating' && e.projectUid &&
    !lists.projects.some(p => p.uid === e.projectUid)).map(e => e.projectUid).join() : '';
  const soughtFor = useRef('');
  useEffect(() => {
    if (!unlisted || soughtFor.current === unlisted) return;
    soughtFor.current = unlisted;
    setListsAsked(n => n + 1);
  }, [unlisted]);
  const parentSuggestion = suggestedParent(lists, name, exportsSoFar);
  // null: nothing chosen yet, so the proposal stands; '': cleared by hand
  const parent = draft.parent === null || draft.parent === undefined ? parentSuggestion : draft.parent;
  const ownProject = projectOfDataset(lists, name, exportsSoFar);
  // where the work goes decides the group, and the group who is proposed
  const changesNow = draft.form || {};
  const mode = changesNow.mode === 'existing' ? 'existing' : 'new';
  const listed = lists && lists.projects.find(p => p.id === changesNow.projectId);
  const target = { mode, projectId: listed ? listed.id : (ownProject ? ownProject.id : '') };
  const groupId = targetGroup(lists, target, parent);
  const group = (lists && (lists.groups || []).find(g => g.id === groupId)) || null;
  const proposal = proposedShare(lists, groupId);
  const form = formOf(defaultsOf({
    names, values, lanes: lists ? lists.lanes : [], projectId: ownProject ? ownProject.id : '', share: proposal
  }), draft.form, lists, groupId);
  const signatures = tickedFor(form, { candidate: candidateKey, gain });
  const confirmed = Object.keys(signatures).filter(key => ticks[key] === signatures[key]);
  // null: not chosen, which is not the same as no gain
  const gainPath = gain === NOT_CHOSEN ? null : gain;

  const newProject = form.mode === 'new';
  const checkedParent = newProject ? parent : '';
  const running = !!check && check.finishedAt === null;
  const stale = !!check && !!options && (!chosen || check.input.candidate !== chosen.key ||
    check.input.gain !== gain || (newProject && check.input.parent !== parent));

  const current = latest || options || { exports: [] };
  const exportsList = current.exports || [];
  const writes = current.writes || { on: false };
  const unfinished = exportsList.some(e => UNFINISHED.includes(e.status));

  // why "Export to cryoSPARC" is off
  const reasons = [];
  if (!writes.on) reasons.push('Creating in cryoSPARC is switched off.');
  if (writes.on && lists && lists.me.name !== writes.account) {
    reasons.push(`MFF is signed in to cryoSPARC as "${lists.me.name}", but creating was switched on for ` +
      `"${writes.account}".`);
  }
  if (unfinished) reasons.push('An export of this dataset is not finished: see "Exports of this dataset".');
  if (!lists) reasons.push('cryoSPARC has not been read.');
  if (!chosen) reasons.push('Choose the movies to import.');
  if (gain === NOT_CHOSEN) reasons.push('Choose the gain reference, or None.');
  const notChecked = checkProblem(check, { stale, newProject, now: Date.now() });
  if (notChecked) reasons.push(notChecked);
  reasons.push(...missingIn(form, {
    eer, gain: gainPath, confirmed, parent, readOnly: lists ? lists.readOnly : true, movies: !!chosen,
    gpu: (options || {}).gpu
  }));
  const needsSeen = exportsList.length > 0;
  const canExport = !!chosen && !reasons.length && (!needsSeen || seen);

  // the newest changes, also when two come before the next render
  const changes = useRef(draft.form);
  changes.current = draft.form;
  const set = (key, value, part) => {
    changes.current = changed(changes.current, key, value, part);
    // who it is shared with was chosen for this group
    if (key === 'share') changes.current = changed(changes.current, 'shareFor', groupId || 0);
    save.current({ form: changes.current });
    setAsking(false);
    setStarted(false);
  };
  const proposeAgain = () => {
    const rest = { ...(changes.current || {}) };
    delete rest.share;
    delete rest.shareFor;
    changes.current = rest;
    save.current({ form: rest });
    setAsking(false);
  };
  const confirm = (key, on) => setTicks(before => ({ ...before, [key]: on ? signatures[key] : null }));

  const run = () => {
    setStarting(true);
    setNotice('');
    api.post(`/cryoem/rawdata/datasets/${dataset.id}/export/check`,
      { candidate: chosen.key, gain, parent: checkedParent }, { timeout: 2 * 60 * 1000 })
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

  const changedExports = () => {
    setNudge(n => n + 1);
    onChanged();
  };

  const startExport = () => {
    setExporting(true);
    setRefused('');
    api.post(`/cryoem/rawdata/datasets/${dataset.id}/export`,
      // sharing is chosen for a new project only: with an existing one none is sent
      { checkId: check.id, form: { ...form, share: newProject ? form.share : [], confirmed }, acknowledged: seen },
      { timeout: 3 * 60 * 1000 })
      .then(res => {
        setOpenExport(res.data.export.id);
        if (newProject && form.share.length) setLast(form.share);
        // the export keeps what was asked for: the form starts afresh
        save.current({ checkId: null, form: null });
        setCheck(null);
        setTicks({});
        setSeen(false);
        setStarted(true);
        setFolded(folded.filter(n => n !== 'exports'));
      })
      .catch(err => setRefused(errorText(err)))
      .finally(() => {
        setExporting(false);
        setAsking(false);
        changedExports();
      });
  };

  const turn = (on, account) => {
    setSwitching(true);
    setRefused('');
    api.post('/cryoem/rawdata/export/switch', { on, account }, { timeout: 2 * 60 * 1000 })
      .catch(err => setNotice(errorText(err)))
      .finally(() => {
        setSwitching(false);
        setNudge(n => n + 1);
      });
  };

  if (picking === 'gain' && Picker) {
    return (
      <Picker endpoint="/cryoem/rawdata/export/server-folders" rememberAs="cryoem.rawdata.export.gain"
        title="Choose the folder the gain reference is in" chooseLabel="Look in this folder"
        onChoose={chosenFolder => {
          takeBest.current = true;
          patch({ gainFolder: chosenFolder, gain: null });
          setPicking(false);
        }}
        onCancel={() => setPicking(false)} />
    );
  }
  if (picking && Picker) {
    return (
      <Picker endpoint="/cryoem/rawdata/export/server-folders" rememberAs="cryoem.rawdata.export.parent"
        title="Choose the folder the new cryoSPARC project goes in" chooseLabel="Choose this folder"
        onChoose={path => { patch({ parent: path }); setPicking(false); }} onCancel={() => setPicking(false)} />
    );
  }

  const folder = (
    <ParentFolder lists={lists} parent={parent} suggestion={parentSuggestion} datasetName={name}
      choose={value => patch({ parent: value })} browse={Picker ? () => setPicking(true) : null} />
  );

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
        {problem && <div style={styles.error} role="alert">{problem}</div>}
        {!options && !problem && <div style={styles.hint}>Loading…</div>}
        {options && (
          <Switch writes={writes} canSwitch={options.canSwitch} lists={lists} busy={switching} onSwitch={turn} />
        )}
        {current.followProblem && (
          <div style={styles.warn}>The jobs&apos; states could not be asked: {datesInText(current.followProblem)}</div>
        )}
        {exportsList.length > 0 && (
          <Section name="exports" title={`Exports of this dataset (${exportsList.length})`} folded={folded} toggle={toggle}>
            <ExportHistory coreApi={coreApi} exports={exportsList} writesOn={writes.on} onChanged={changedExports}
              open={openExport} setOpen={setOpenExport} />
          </Section>
        )}
        {started && <div style={styles.info} role="status">The export has started. It carries on if you close this.</div>}
        {options && options.blocked && <div style={styles.warn}>{options.blocked}</div>}
        {usable && (
          <>
            {!configured && <div style={styles.warn}>{options.cryosparc.problem}</div>}
            {configured && !lists && !listsProblem && <div style={styles.hint}>Reading cryoSPARC…</div>}
            {listsProblem && (
              <div style={styles.warn}>
                cryoSPARC could not be read: {datesInText(listsProblem)}{' '}
                <button type="button" style={styles.smallButton} onClick={() => setListsAsked(n => n + 1)}>Try again</button>
              </div>
            )}
            <Section name="movies" title="Movies to import" folded={folded} toggle={toggle}>
              {candidates.length > 0
                ? <Patterns coreApi={coreApi} candidates={candidates} chosen={chosen}
                  choose={key => {
                    // a first choice keeps what was typed: nothing was read from other movies
                    if (chosen || draft.candidate) changes.current = withoutAcquisition(changes.current);
                    patch({ candidate: key, gain: null, form: changes.current });
                  }} />
                : <div style={styles.hint}>No movie file that cryoSPARC can import is recorded in this dataset.</div>}
              <p style={styles.hint}>
                One export takes one pattern, so one sample. Folders of excluded movies are never offered. The scan
                records a link as a link, so a folder of links named like movies is listed by its names.
                {options.unusable ? ` ${formatNumber(options.unusable)} folders have names cryoSPARC cannot be given.` : ''}
                {options.capped ? ' There are too many folders to list them all.' : ''}
              </p>
            </Section>
            <Section name="gain" title="Gain reference" folded={folded} toggle={toggle}>
              <select aria-label="Gain reference" value={gain} style={{ ...styles.input, fontSize: '12px', width: '100%' }}
                onChange={e => patch({ gain: e.target.value === NOT_CHOSEN ? null : e.target.value })}>
                <option value={NOT_CHOSEN}>Choose…</option>
                <option value={NO_GAIN}>None (the movies are already gain-corrected)</option>
                {recorded.map(g => <option key={g.path} value={g.path}>{g.path}{g.link ? ' (a link)' : ''}</option>)}
                {outsideGains.map(g => <option key={g.path} value={g.path}>{g.path} (another folder)</option>)}
                {waiting && gain.startsWith(`${gainFolder}/`) && <option value={gain}>{gain}</option>}
              </select>
              {!stillOffered && gain !== NOT_CHOSEN && (
                <p style={styles.hint} data-gain-why>
                  Filled in by MFF. {named ? 'The EPU XML names this file.' : picked.note}
                </p>
              )}
              {!recorded.length && gain !== NO_GAIN && !gain.startsWith('/') && (
                <div style={{ ...styles.warn, marginTop: '8px' }} data-no-gain>
                  The records of this dataset hold no gain file. It may have been left where the data was copied from, or
                  not have been recorded by its last scan. Choose the folder it is in, or choose None only if the movies
                  are already gain-corrected.
                </div>
              )}
              <div style={{ ...row, alignItems: 'center', marginTop: '6px' }}>
                <button type="button" style={styles.smallButton} disabled={!Picker} onClick={() => setPicking('gain')}>
                  Gain from another folder…
                </button>
                {gainFolder && (
                  <>
                    <span style={styles.hint}>
                      Also looking in <span style={styles.path}>{gainFolder}</span>
                      {waiting ? '…' : `: ${formatNumber(outsideGains.length)} gain file(s)`}
                      {outside && outside.links ? `, and ${formatNumber(outside.links)} link(s), which are not offered` : ''}
                    </span>
                    <button type="button" style={styles.smallButton} onClick={() => patch({ gainFolder: null, gain: null })}>
                      Forget this folder
                    </button>
                  </>
                )}
              </div>
              {outside && outside.problem && <div style={{ ...styles.warn, marginTop: '8px' }}>{datesInText(outside.problem)}</div>}
            </Section>
            {!chosen && candidates.length > 0 && (
              <div style={styles.info} data-no-movies>
                No movies are chosen yet. Choose them under &quot;Movies to import&quot;: the pixel size, total dose,
                voltage and Cs are then read from their files and filled in below.
              </div>
            )}
            {chosen && !mine && !readProblem && <div style={styles.hint}>Reading the values from the files…</div>}
            {readProblem && <div style={styles.warn}>The values could not be read: {datesInText(readProblem)}</div>}
            {mine && mine.warnings.map(text => <div key={text} style={styles.warn}>{datesInText(text)}</div>)}
            <ExportSettings coreApi={coreApi} form={form} set={set} values={values} lists={lists} eer={eer}
              gain={gainPath} defects={options.defects.length} thresholds={options.thresholds}
              confirmed={confirmed} confirm={confirm} folder={folder} last={last} folded={folded} toggle={toggle}
              group={group} proposal={proposal} ownProject={ownProject}
              shareChanged={!!draft.form && Array.isArray(draft.form.share) && (draft.form.shareFor || 0) === (groupId || 0)}
              proposeAgain={proposeAgain} curationAt={(options || {}).shareCurationAt} gpu={(options || {}).gpu} />
            <div style={{ ...row, alignItems: 'center', marginBottom: '10px' }}>
              <button type="button" style={button(starting || running || !chosen || gain === NOT_CHOSEN)} onClick={run}
                disabled={starting || running || !chosen || gain === NOT_CHOSEN}>
                {check ? 'Check again' : 'Check'}
              </button>
              {!chosen && candidates.length > 0 && <span style={styles.hint}>Choose the movies first.</span>}
              {chosen && gain === NOT_CHOSEN && <span style={styles.hint}>Choose the gain reference, or None.</span>}
              {chosen && newProject && !parent && (
                <span style={styles.hint}>
                  The check can run without a folder for the new project, but an export cannot.
                </span>
              )}
              {draft.form && (
                <button type="button" style={styles.smallButton}
                  onClick={() => { changes.current = null; patch({ form: null }); setAsking(false); }}>
                  Back to the suggested values
                </button>
              )}
              <button type="button" style={styles.smallButton} disabled={!configured}
                onClick={() => setListsAsked(n => n + 1)}>
                Read cryoSPARC again
              </button>
            </div>
          </>
        )}
        {notice && <div style={styles.warn} role="alert">{notice}</div>}
        {check && <Result coreApi={coreApi} check={check} stale={stale} folded={folded} toggle={toggle} />}
        {usable && (
          <div style={{ ...styles.section, marginBottom: 0 }} data-section="start">
            {needsSeen && !unfinished && (
              <label style={{ ...tick, marginBottom: '8px' }}>
                <input type="checkbox" checked={seen} onChange={e => setSeen(e.target.checked)} />
                <span>I have seen that this dataset was exported before. Export it again.</span>
              </label>
            )}
            <button type="button" style={button(!canExport || exporting || asking)} disabled={!canExport || exporting || asking}
              onClick={() => { setRefused(''); setAsking(true); }}>
              Export to cryoSPARC
            </button>
            {reasons.length > 0 && (
              <ul style={{ ...styles.hint, marginBottom: 0 }} data-reasons>
                {reasons.map(text => <li key={text}>{datesInText(text)}</li>)}
              </ul>
            )}
            {asking && canExport && (
              <div style={{ ...styles.warn, marginTop: '8px', marginBottom: 0 }} data-confirm>
                This will be made in cryoSPARC. MFF cannot take it back.
                <ul style={{ margin: '6px 0', overflowWrap: 'anywhere' }}>
                  {summaryOf(form, {
                    project: lists.projects.find(p => p.id === form.projectId), parent,
                    gain: check.input.gain, pattern: chosen.pattern, account: lists.me.name, users: lists.users, group,
                    curationAt: options.shareCurationAt, gpu: options.gpu
                  }).map(line => <li key={line}>{line}</li>)}
                </ul>
                <div style={row}>
                  <button type="button" style={styles.button} disabled={exporting} onClick={startExport}>
                    Create in cryoSPARC
                  </button>
                  <button type="button" style={styles.smallButton} disabled={exporting} onClick={() => setAsking(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {refused && <div style={{ ...styles.error, marginTop: '8px' }} role="alert">{datesInText(refused)}</div>}
      </div>
    </div>
  );
}

export default RawdataExport;
