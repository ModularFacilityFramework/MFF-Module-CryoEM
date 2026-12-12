// "Export to cryoSPARC" for one dataset: a pop-up. The movies, gain, where the
// work goes, the Import Movies values, the jobs and who it is shared with are
// filled in as far as they can be (ExportSettings.js). One button makes the
// export: the server looks at the files and at cryoSPARC and then creates and
// queues (backend/export), and "Exports of this dataset" shows how far it is.
// What the person changed, and which parts and the folder picker are open, are
// page state (RawdataTab.js and here).
import React, { useEffect, useRef, useState } from 'react';
import ExportSettings from './ExportSettings';
import ExportHistory from './ExportHistory';
import { Section, Head, row, button, exportHelp } from './ExportParts';
import { Help, Tip } from '../help';
import { usePageState } from '../usePageState';
import { useTableSort } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatBytes, formatNumber, formatWhen, styles } from '../cryosparcFormat';
import { datasetName } from '../rawdataFormat';
import { datesInText } from '../dates';
import {
  changed, defaultsOf, ESTIMATED_LABEL, folderMeaning, isEstimatedGain, formOf, missingIn, namesOf, pickGain, projectOfDataset,
  suggestedParent, targetGroup, withoutAcquisition
} from '../exportForm';

// how often the exports are asked about: while one is under way, and otherwise
const EXPORT_BUSY_MS = 4000;
const EXPORT_QUIET_MS = 30000;
// where "no gain" and "not chosen yet" differ: '' is no gain, null not chosen
const NO_GAIN = '';
const NOT_CHOSEN = '?';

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
const overlay = {
  position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'color-mix(in srgb, var(--chrome) 70%, transparent)', zIndex: 1000,
  display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '2vh 8px', overflowY: 'auto'
};
const box = {
  backgroundColor: 'var(--surface)', borderRadius: '6px', width: '95%', maxWidth: '1600px', padding: '14px 16px',
  boxShadow: '0 6px 24px color-mix(in srgb, var(--chrome) 30%, transparent)', fontSize: '13px', boxSizing: 'border-box', margin: 'auto 0'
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

// the MFF group of the folder chosen for a new project
function meaningText(lists, parent) {
  if (!parent || !lists || !lists.folderGroups) return '';
  const meaning = folderMeaning(lists, parent);
  const group = meaning && (lists.groups || []).find(g => g.id === meaning.groupId);
  return group ? `Group: ${group.name}` : 'No MFF group';
}

// the folder a new project goes in: proposed where something says which, picked
// from the folders of the cryoSPARC tab, or chosen anywhere under /home
function ParentFolder({ lists, parent, choose, browse }) {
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
  return (
    <div style={{ marginTop: '8px' }}>
      Folder for the new project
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
      {lists && !places.length && <p style={styles.hint}>No group folder to list.</p>}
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
      {meaningText(lists, parent) && <p style={styles.hint} data-parent-group>{meaningText(lists, parent)}</p>}
      {!browse && <p style={styles.hint}>Needs MFF-core 0.1.244.</p>}
    </div>
  );
}

//   draft      this dataset's saved choices: { candidate, gain, gainFolder,
//              parent, form }, each null until set; patch(changes) saves them
//   onChanged  the tab's list is to be fetched again
function RawdataExport({ coreApi, dataset, draft, patch, onClose, onChanged }) {
  const [options, setOptions] = useState(null);
  const [problem, setProblem] = useState('');
  const [lists, setLists] = useState(null);
  const [listsProblem, setListsProblem] = useState('');
  const [listsAsked, setListsAsked] = useState(0);
  const [read, setRead] = useState(null);
  const [readProblem, setReadProblem] = useState('');
  const [latest, setLatest] = useState(null);
  // the diameters earlier processing picked with, for the project `for`
  const [earlier, setEarlier] = useState(null);
  const [nudge, setNudge] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [refused, setRefused] = useState('');
  // the server has taken the export: the window closes
  const [accepted, setAccepted] = useState(false);
  // the folder picker open: true for a new project's folder, 'gain' for the gain's
  const [picking, setPicking] = usePageState(coreApi, 'rawdata.export.picking', false, [true, false, 'gain']);
  // the gain files of the folder chosen for them: { folder, gains, links, capped, problem }
  const [outside, setOutside] = useState(null);
  const takeBest = useRef(false);
  const [folded, setFolded] = usePageState(coreApi, 'rawdata.export.folded', [],
    v => Array.isArray(v) && v.every(x => typeof x === 'string'));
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
    // always read live: a project made minutes ago, even by another dataset's export, is in it
    api.get('/cryoem/rawdata/export/cryosparc?fresh=1', { timeout: 2 * 60 * 1000 })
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

  // patch changes with every render: what is read later saves with the newest one
  const save = useRef(patch);
  save.current = patch;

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
          const best = pickGain(res.data.gains.map(g => outsideEntry(g, gainFolder)), { eer });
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
  const proposedGain = named || picked || NOT_CHOSEN;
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
  // the diameters are looked for in the project the export goes into, if it is there
  const destination = mode === 'existing' ? (listed || ownProject) : ownProject;
  const earlierFor = lists ? (destination ? destination.uid : '-') : '';
  useEffect(() => {
    if (!earlierFor) return undefined;
    let stopped = false;
    api.get(`/cryoem/rawdata/datasets/${dataset.id}/export/diameters`,
      { params: { project: earlierFor === '-' ? '' : earlierFor }, timeout: 2 * 60 * 1000 })
      .then(res => { if (!stopped) setEarlier({ ...res.data, for: earlierFor }); })
      .catch(err => { if (!stopped) setEarlier({ found: null, problem: errorText(err), for: earlierFor }); });
    return () => { stopped = true; };
  }, [api, dataset.id, earlierFor]);
  const earlierNow = earlier && earlier.for === earlierFor ? earlier : null;
  const form = formOf(defaultsOf({
    names, values, lanes: lists ? lists.lanes : [], projectId: ownProject ? ownProject.id : '',
    earlier: (earlierNow || {}).found || null
  }), draft.form, lists);
  // null: not chosen, which is not the same as no gain
  const gainPath = gain === NOT_CHOSEN ? null : gain;

  const newProject = form.mode === 'new';

  const current = latest || options || { exports: [] };
  const exportsList = current.exports || [];

  // why "Export to cryoSPARC" is off
  const reasons = [];
  if (!lists) reasons.push('cryoSPARC has not been read.');
  else if (lists.submitProblem) reasons.push(lists.submitProblem);
  if (!chosen) reasons.push('Choose the movies to import.');
  if (gain === NOT_CHOSEN) reasons.push('Choose the gain reference, or None.');
  // whether picking is on depends on what is found, unless the person has said
  if (lists && !earlierNow && ((draft.form || {}).pick || {}).on === undefined) reasons.push('Earlier diameters are being looked for.');
  reasons.push(...missingIn(form, {
    eer, parent, readOnly: lists ? lists.readOnly : true, movies: !!chosen, gpu: (options || {}).gpu
  }));
  const canExport = !!chosen && !reasons.length;
  let whyOff = reasons;
  if (!options) whyOff = problem ? [problem] : [];
  else if (options.blocked) whyOff = [options.blocked];

  // the newest changes, also when two come before the next render
  const changes = useRef(draft.form);
  changes.current = draft.form;
  const set = (key, value, part) => {
    changes.current = changed(changes.current, key, value, part);
    // the list is the person's own picking
    if (key === 'share') {
      changes.current = changed(changes.current, 'sharePicked', true);
      // a list changed for a project that is there already is that project's only
      changes.current = changed(changes.current, 'shareFor', form.mode === 'existing' ? form.projectId : '');
    }
    save.current({ form: changes.current });
  };
  const changedExports = () => {
    setNudge(n => n + 1);
    onChanged();
  };

  const startExport = () => {
    setExporting(true);
    setRefused('');
    api.post(`/cryoem/rawdata/datasets/${dataset.id}/export`,
      // for a project that is there already, the list goes only if it was changed
      {
        candidate: chosen.key,
        gain,
        parent: newProject ? parent : '',
        form: { ...form, share: newProject || form.shareChanged ? form.share : [] }
      },
      { timeout: 3 * 60 * 1000 })
      .then(res => {
        setOpenExport(res.data.export.id);
        setFolded(folded.filter(n => n !== 'exports'));
        onChanged();
        setAccepted(true);
      })
      // refused: the window stays, with the reason
      .catch(err => {
        setRefused(errorText(err));
        setExporting(false);
        changedExports();
      });
  };

  // closed only after what was just chosen to be remembered has been saved
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (accepted) close.current();
  }, [accepted]);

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
    <ParentFolder lists={lists} parent={parent} choose={value => patch({ parent: value })}
      browse={Picker ? () => setPicking(true) : null} />
  );

  return (
    <div style={overlay}>
      <div style={box} role="dialog" aria-modal="true" aria-label={`Export ${datasetName(dataset)} to cryoSPARC`}
        onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: '15px', overflowWrap: 'anywhere' }}>
              Export to cryoSPARC: {datasetName(dataset)}{' '}
              <Help coreApi={coreApi} page="cryosparc_export" label="Export to cryoSPARC" />
            </h3>
            <div style={styles.path}>{dataset.path}</div>
          </div>
          <button type="button" ref={closeButton} style={styles.smallButton} onClick={onClose}>Close</button>
        </div>
        {problem && <div style={styles.error} role="alert">{problem}</div>}
        {!options && !problem && <div style={styles.hint}>Loading…</div>}
        {current.followProblem && (
          <div style={styles.warn}>The jobs&apos; states could not be asked: {datesInText(current.followProblem)}</div>
        )}
        {exportsList.length > 0 && (
          <Section name="exports" title={`Exports of this dataset (${exportsList.length})`} folded={folded} toggle={toggle}
            help={exportHelp(coreApi, 'export-problems', 'Earlier exports')}>
            <ExportHistory coreApi={coreApi} exports={exportsList} onChanged={changedExports}
              open={openExport} setOpen={setOpenExport} />
          </Section>
        )}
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
            <Section name="movies" title="Movies to import" folded={folded} toggle={toggle}
              help={exportHelp(coreApi, 'export-steps', 'Movies to import')}>
              {candidates.length > 0
                ? <Patterns coreApi={coreApi} candidates={candidates} chosen={chosen}
                  choose={key => {
                    // a first choice keeps what was typed: nothing was read from other movies
                    if (chosen || draft.candidate) changes.current = withoutAcquisition(changes.current);
                    patch({ candidate: key, gain: null, form: changes.current });
                  }} />
                : <div style={styles.hint}>No movie file that cryoSPARC can import is recorded in this dataset.</div>}
              {options.unusable > 0 && (
                <div style={styles.warn}>
                  {formatNumber(options.unusable)} folders have names cryoSPARC cannot be given.
                </div>
              )}
              {options.capped && <div style={styles.warn}>Not all folders are listed.</div>}
            </Section>
            <Section name="gain" title="Gain reference" folded={folded} toggle={toggle}
              help={<>
                <Tip coreApi={coreApi} tab="cryosparc_export" tipKey="gain" anchor="export-gain" />{' '}
                {exportHelp(coreApi, 'export-gain', 'Gain reference')}
              </>}>
              <select aria-label="Gain reference" value={gain} style={{ ...styles.input, fontSize: '12px', width: '100%' }}
                onChange={e => patch({ gain: e.target.value === NOT_CHOSEN ? null : e.target.value })}>
                <option value={NOT_CHOSEN}>Choose…</option>
                <option value={NO_GAIN}>None (the movies are already gain-corrected)</option>
                {recorded.map(g => <option key={g.path} value={g.path}>{g.path}{g.link ? ' (a link)' : ''}{isEstimatedGain(g) ? ` (${ESTIMATED_LABEL})` : ''}</option>)}
                {outsideGains.map(g => <option key={g.path} value={g.path}>{g.path} (another folder){isEstimatedGain(g) ? ` (${ESTIMATED_LABEL})` : ''}</option>)}
                {waiting && gain.startsWith(`${gainFolder}/`) && <option value={gain}>{gain}</option>}
              </select>
              {gain !== NOT_CHOSEN && gain !== NO_GAIN && isEstimatedGain(gain) && (
                <div style={{ ...styles.hint, marginTop: '8px' }} data-estimated-gain>
                  {gain.startsWith('/') ? 'Gain estimated by RELION.' : "Gain estimated by RELION from this dataset's movies."}
                </div>
              )}
              {!recorded.length && gain !== NO_GAIN && !gain.startsWith('/') && (
                <div style={{ ...styles.warn, marginTop: '8px' }} data-no-gain>No gain file is recorded in this dataset.</div>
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
                      {outside && outside.links ? `, ${formatNumber(outside.links)} link(s) left out` : ''}
                    </span>
                    <button type="button" style={styles.smallButton} onClick={() => patch({ gainFolder: null, gain: null })}>
                      Forget this folder
                    </button>
                  </>
                )}
              </div>
              {outside && outside.problem && <div style={{ ...styles.warn, marginTop: '8px' }}>{datesInText(outside.problem)}</div>}
            </Section>
            {chosen && !mine && !readProblem && <div style={styles.hint}>Reading the values from the files…</div>}
            {readProblem && <div style={styles.warn}>The values could not be read: {datesInText(readProblem)}</div>}
            {mine && mine.problems.map(text => <div key={text} style={styles.warn}>{datesInText(text)}</div>)}
            <ExportSettings coreApi={coreApi} form={form} set={set} values={values} lists={lists} eer={eer}
              gain={gainPath} defects={options.defects.length}
              folder={folder} folded={folded} toggle={toggle} group={group} ownProject={ownProject}
              gpu={(options || {}).gpu} parent={parent} adopt={setLists} earlier={earlierNow} />
            <div style={{ ...row, alignItems: 'center', marginBottom: '10px' }}>
              {draft.form && (
                <button type="button" style={styles.smallButton}
                  onClick={() => { changes.current = null; patch({ form: null }); }}>
                  Reset
                </button>
              )}
              <button type="button" style={styles.smallButton} disabled={!configured}
                onClick={() => setListsAsked(n => n + 1)}>
                Read cryoSPARC again
              </button>
            </div>
          </>
        )}
        {/* always there once the dataset is read: where it is off, why is said beside it */}
        {(options || problem) && (
          <div style={{ ...styles.section, marginBottom: 0 }} data-section="start">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-start' }}>
              <button type="button" style={button(!usable || !canExport || exporting)}
                disabled={!usable || !canExport || exporting} onClick={startExport}>
                Export to cryoSPARC
              </button>
              {exporting && <span style={styles.hint}>Sending…</span>}
              {!exporting && whyOff.length > 0 && (
                <div style={{ ...styles.warn, margin: 0, flex: '1 1 260px' }} data-reasons role="status">
                  <b>Export is off:</b>
                  <ul style={{ margin: '2px 0 0', paddingLeft: '18px' }}>
                    {whyOff.map(text => <li key={text}>{datesInText(text)}</li>)}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}
        {refused && <div style={{ ...styles.error, marginTop: '8px' }} role="alert">{datesInText(refused)}</div>}
      </div>
    </div>
  );
}

export default RawdataExport;
