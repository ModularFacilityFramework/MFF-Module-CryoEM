// The "eBIC session report" form: one microscope session with its samples. The
// header, the template's data table (parameters down, one column per sample),
// and for each sample its owner, a short paragraph and pictures; then a preview
// to copy and a .docx.
//
// The data table is a form laid out as the template's table, in the template's
// order: it is not sorted.
//
// Page state, per user and per project tab: which report is open (FormsTab.js),
// the unsaved draft, and whether the preview is shown. Pictures are not page
// state: they are saved on the server as soon as they are added.
import React, { useEffect, useRef, useState } from 'react';
import ROWS from '../../backend/forms/reportRows.json';
import ImageBox from './ImageBox';
import SessionReportPreview from './SessionReportPreview';
import { STATUSES } from './ProposalTab';
import { usePageState } from '../usePageState';
import { Help, Tip } from '../help';
import { formatDate, formatDateTime } from '../dates';
import { downloadBlob } from '../download';
import { pairWarning, warningFor } from '../reportChecks';
import { CreateTask, MoveField, NewRecordProject, ReadOnlyNote, WarningNote, isReadOnly, pageScope, refreshTabs } from '../projects';

const MICROSCOPES = ['Krios 1', 'Krios 2', 'Krios 3', 'Krios 4'];
const KINDS = [['class2d', '2D classes'], ['fsc', 'FSC curve'], ['map', '3D map'], ['micrograph', 'Micrograph'], ['other', 'Other']];
const SUGGESTIONS = {
  microscope: MICROSCOPES, objective: ['100', '70', 'phase plate', 'retracted'], c1: ['2000', '70', '50', '30'], c2: ['150', '100', '70', '50'],
  detector: ['F-IVi', 'K3'], filter: ['Selectris', 'GIF'], format: ['EER', 'TIFF']
};
const MAX_SAMPLES = 20;
const HEADER_KEYS = ['title', 'bag_session', 'microscope', 'start_at', 'end_at', 'people', 'magnification_note', 'notes', 'status'];

const panelStyle = { backgroundColor: 'var(--surface)', padding: '16px', border: '1px solid var(--line)', borderRadius: '4px', marginBottom: '16px' };
const headingStyle = { fontSize: '14px', fontWeight: 'bold', margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: '6px' };
const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px', marginTop: '10px' };
const inputStyle = { width: '100%', padding: '5px 8px', fontSize: '13px', border: '1px solid var(--line)', borderRadius: '4px', boxSizing: 'border-box' };
const cellInputStyle = { ...inputStyle, minWidth: '130px', padding: '3px 6px', fontSize: '12px' };
const hintStyle = { fontSize: '11px', color: 'var(--ink-muted)', marginTop: '2px' };
const warnStyle = { fontSize: '11px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', borderRadius: '3px', padding: '1px 4px', marginTop: '2px', maxWidth: '200px' };
const errorStyle = { padding: '10px 12px', color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 10%, var(--surface))', borderRadius: '4px', margin: '0 0 10px', fontSize: '13px' };
const gridStyle = { borderCollapse: 'collapse' };
const gridCell = { border: '1px solid var(--line)', padding: '4px 6px', verticalAlign: 'top', fontSize: '12px', textAlign: 'left' };
const rowHeadStyle = { ...gridCell, backgroundColor: 'var(--surface-alt)', fontWeight: 'normal', minWidth: '220px', maxWidth: '260px', position: 'sticky', left: 0, zIndex: 1 };
const savedChipStyle = { display: 'inline-block', padding: '2px 6px', marginLeft: '4px', borderRadius: '3px', fontSize: '11px', color: 'var(--on-chrome)', backgroundColor: 'var(--status-ok)' };
const btnStyle = color => ({ padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: color, marginRight: '6px', marginBottom: '4px' });
const smallStyle = { padding: '1px 6px', fontSize: '11px', border: '1px solid var(--line)', borderRadius: '3px', backgroundColor: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer', marginRight: '4px' };

const newKey = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
const presets = () => Object.fromEntries(ROWS.map(r => [r.key, r.preset || '']));

// a new column: the settings of the one before it (all but the number of
// micrographs), or the template's fixed values and the session's microscope
function newSample(previous, microscope) {
  const values = previous ? { ...previous.values, micrographs: '' } : { ...presets(), microscope: microscope || '' };
  return { key: newKey(), name: '', owner_user_id: null, owner_name: '', group_id: null, group_name: '', paragraph: '', values };
}

const EMPTY = {
  reportId: null, version: 0, dirty: false, project_id: '', moving: false,
  title: '', bag_session: '', microscope: '', start_at: '', end_at: '', people: '', magnification_note: '', notes: '', status: 'draft', samples: []
};
const isDraft = v => v !== null && typeof v === 'object' && Array.isArray(v.samples);

const draftOf = report => ({
  ...EMPTY,
  reportId: report.id,
  version: report.version,
  ...Object.fromEntries(HEADER_KEYS.map(k => [k, report[k] || EMPTY[k]])),
  samples: report.samples.map(s => ({ ...newSample(null, ''), ...s, values: { ...s.values } }))
});

// "30/11/2026 14:05" typed on an older core, as the value the server takes
function typedWhen(text) {
  const found = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*$/.exec(text);
  if (!found) return null;
  const two = n => String(n).padStart(2, '0');
  return `${found[3]}-${two(found[2])}-${two(found[1])}T${two(found[4])}:${found[5]}`;
}

// core's day-and-time box, or a text box in the same format on an older core.
// onBad(true) while what is typed is not a day and a time: it must not be saved as empty
function When({ coreApi, id, value, disabled, onChange, onBad }) {
  const DateTimeInput = coreApi.ui && coreApi.ui.dateInputReportsText ? coreApi.ui.DateTimeInput : null;
  const [typed, setTyped] = useState(null);
  if (DateTimeInput) {
    return (
      <DateTimeInput id={id} value={value} disabled={disabled} style={inputStyle}
        onChange={(next, info) => {
          const bad = !next && !!info && !!String(info.text || '').trim();
          onBad(bad);
          if (!bad) onChange(next);
        }} />
    );
  }
  return (
    <input id={id} style={inputStyle} disabled={disabled} placeholder="dd/mm/yyyy hh:mm"
      value={typed === null ? formatDateTime(value) : typed}
      onChange={e => {
        const text = e.target.value;
        setTyped(text);
        const next = text.trim() ? typedWhen(text) : '';
        onBad(next === null);
        if (next !== null) onChange(next);
      }}
      onBlur={() => { if (typed !== null && (typed.trim() === '' || typedWhen(typed))) setTyped(null); }} />
  );
}

// Choose a dataset of the Raw data tab and put what its files say into the
// sample's empty cells
function FillFromDataset({ api, sample, datasets, onFill }) {
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const label = d => [d.name, d.sample, formatDate(d.date)].filter(Boolean).join(' · ');
  const matching = datasets.filter(d => words.every(w => label(d).toLowerCase().includes(w))).slice(0, 200);

  function fill() {
    setBusy(true);
    setResult(null);
    api.get('/cryoem/report-prefill', { params: { dataset: chosen } })
      .then(res => setResult({ ...onFill(res.data.values), problems: res.data.problems || [] }))
      .catch(err => setResult({ error: err.response?.data?.error || err.message }))
      .finally(() => setBusy(false));
  }

  const rowLabel = key => (ROWS.find(r => r.key === key) || {}).label || key;
  return (
    <div style={{ marginTop: '10px' }}>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
        <input style={{ ...inputStyle, width: '200px' }} type="search" placeholder="Find a dataset…" value={search}
          aria-label={`Find a dataset for ${sample.name || 'this sample'}`} onChange={e => setSearch(e.target.value)} />
        <select style={{ ...inputStyle, width: 'auto', maxWidth: '380px' }} value={chosen} aria-label="Dataset" onChange={e => setChosen(e.target.value)}>
          <option value="">Dataset in Raw data…</option>
          {matching.map(d => <option key={d.id} value={d.id}>{label(d)}</option>)}
        </select>
        <button type="button" style={btnStyle('var(--ink-muted)')} disabled={!chosen || busy} onClick={fill}>{busy ? 'Reading…' : 'Fill empty cells'}</button>
      </div>
      {result && result.error && <div style={warnStyle}>{result.error}</div>}
      {result && !result.error && (
        <div style={hintStyle} role="status">
          {result.filled.length ? `Filled: ${result.filled.map(rowLabel).join(', ')}.` : 'Nothing was filled.'}
          {result.differs.length > 0 && ` Kept what you had, where the files say otherwise: ${result.differs.map(d => `${rowLabel(d.key)} (files: ${d.value})`).join(', ')}.`}
          {result.problems.length > 0 && ` ${result.problems.join(' ')}`}
        </div>
      )}
    </div>
  );
}

function SessionReportEditor({ coreApi, selection, editing, setEditing }) {
  const { api } = coreApi;
  const { UserPicker, GroupPicker } = coreApi.ui || {};
  const scope = pageScope(selection);
  const [stored, setStored, resetStored] = usePageState(coreApi, `report.${scope}.draft`, EMPTY, isDraft);
  const [previewing, setPreviewing] = usePageState(coreApi, `report.${scope}.preview`, false, v => typeof v === 'boolean');
  const [record, setRecord] = useState(null);
  const [images, setImages] = useState([]);
  const [datasets, setDatasets] = useState(null);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [badDates, setBadDates] = useState({});
  const [stamp, setStamp] = useState(0);

  // core's pickers call twice in one tick: each change applies to the newest draft
  const latest = useRef(stored);
  const rendered = useRef(stored);
  if (rendered.current !== stored) {
    rendered.current = stored;
    latest.current = stored;
  }
  const put = next => {
    latest.current = next;
    setStored(next);
  };
  const change = make => {
    setSaved(false);
    put({ ...make(latest.current), dirty: true });
  };
  const draft = { ...EMPTY, ...stored };
  // the draft on the page belongs to the open report
  const ready = editing === 'new' ? draft.reportId === 'new' : draft.reportId === editing && (record !== null);
  const readOnly = isReadOnly(record);
  const newLocked = editing === 'new' && !selection.canCreate;
  const locked = readOnly || newLocked;
  const newer = !!record && draft.dirty && record.version > draft.version;

  const message = err => err.response?.data?.error || err.message;
  const loadImages = id => api.get(`/cryoem/session-reports/${id}/images`).then(res => setImages(res.data)).catch(() => setImages([]));

  function close() {
    resetStored();
    setPreviewing(false);
    setEditing(null);
  }

  // opening a report: a new one starts a draft; a saved one is read again, and
  // an unsaved draft of it is kept
  useEffect(() => {
    let alive = true;
    setError('');
    if (editing === 'new') {
      setRecord(null);
      setImages([]);
      if (latest.current.reportId !== 'new') put({ ...EMPTY, reportId: 'new', samples: [newSample(null, '')] });
      return undefined;
    }
    api.get(`/cryoem/session-reports/${editing}`)
      .then(res => {
        if (!alive) return;
        setRecord(res.data);
        const current = latest.current;
        if (current.reportId !== editing || !current.dirty) put(draftOf(res.data));
        loadImages(editing);
      })
      .catch(err => {
        if (!alive) return;
        // deleted, or no longer shared: back to the list without an error
        if (err.response?.status === 404) close();
        else setError(message(err));
      });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  // "Fill from a dataset" is there for those who may see Raw data
  useEffect(() => {
    api.get('/cryoem/report-prefill/datasets').then(res => setDatasets(res.data)).catch(() => setDatasets(null));
  }, [api]);

  // -> the saved report's id, or null
  async function save() {
    const sent = latest.current;
    if (newLocked) { setError(selection.reason || 'Choose a project you can write to.'); return null; }
    if (Object.values(badDates).some(Boolean)) { setError('Finish the start and end dates (dd/mm/yyyy hh:mm), or empty them.'); return null; }
    const creating = editing === 'new';
    const body = { ...Object.fromEntries(HEADER_KEYS.map(k => [k, sent[k]])), samples: sent.samples, version: sent.version };
    body.project_id = creating ? selection.projectId : (sent.project_id || '');
    setBusy(true);
    setError('');
    setWarning('');
    try {
      const res = creating ? await api.post('/cryoem/session-reports', body) : await api.put(`/cryoem/session-reports/${editing}`, body);
      const moved = !creating && !!sent.project_id && !!record && Number(sent.project_id) !== Number(record.project_id);
      setRecord(res.data);
      setWarning(res.data.project_item_warning || '');
      // typing may have gone on while it saved: then only the version moves on
      put(latest.current === sent ? draftOf(res.data) : { ...latest.current, reportId: res.data.id, version: res.data.version });
      setSaved(true);
      setStamp(n => n + 1);
      if (creating || moved) refreshTabs(selection);
      if (creating) setEditing(res.data.id);
      return res.data.id;
    } catch (err) {
      if (err.response?.data?.code === 'changed') {
        api.get(`/cryoem/session-reports/${editing}`).then(res => setRecord(res.data)).catch(() => {});
      }
      setError(message(err));
      return null;
    } finally {
      setBusy(false);
    }
  }

  const saveIfNeeded = () => (editing !== 'new' && (!latest.current.dirty || readOnly) ? Promise.resolve(editing) : save());

  function exportDocx() {
    saveIfNeeded().then(id => {
      if (!id) return;
      api.get(`/cryoem/session-reports/${id}/export`, { responseType: 'blob' })
        .then(res => downloadBlob(res.data, `${(latest.current.bag_session || 'session').replace(/[^A-Za-z0-9._-]+/g, '_')}_session_report.docx`))
        .catch(err => setError(message(err)));
    });
  }

  function togglePreview() {
    if (previewing) { setPreviewing(false); return; }
    saveIfNeeded().then(id => { if (id) { setStamp(n => n + 1); setPreviewing(true); } });
  }

  function loadSaved() {
    if (!window.confirm('Replace what you have typed with the saved report?')) return;
    api.get(`/cryoem/session-reports/${editing}`)
      .then(res => { setRecord(res.data); put(draftOf(res.data)); setError(''); loadImages(editing); })
      .catch(err => setError(message(err)));
  }

  const setField = (key, value) => change(d => ({ ...d, [key]: value }));
  const setSample = (key, patch) => change(d => ({ ...d, samples: d.samples.map(s => (s.key === key ? { ...s, ...(typeof patch === 'function' ? patch(s) : patch) } : s)) }));
  const setValue = (key, row, value) => setSample(key, s => ({ values: { ...s.values, [row]: value } }));

  // the row's first filled value, for every sample
  function sameForAll(row) {
    const first = latest.current.samples.map(s => s.values[row.key]).find(v => String(v || '').trim());
    if (!first) { setError(`Fill "${row.label}" for one sample first.`); return; }
    const others = latest.current.samples.some(s => String(s.values[row.key] || '').trim() && s.values[row.key] !== first);
    if (others && !window.confirm(`Replace the other values of "${row.label}" with "${first}"?`)) return;
    setError('');
    change(d => ({ ...d, samples: d.samples.map(s => ({ ...s, values: { ...s.values, [row.key]: first } })) }));
  }

  // a column's filled settings into the other columns ("same as dataset 1")
  function copyToOthers(from, index) {
    const rows = ROWS.map(r => r.key).filter(k => k !== 'micrographs' && String(from.values[k] || '').trim());
    if (!rows.length) { setError(`Fill the column of ${from.name || `dataset ${index + 1}`} first.`); return; }
    const differs = latest.current.samples.some(s => s.key !== from.key &&
      rows.some(k => String(s.values[k] || '').trim() && s.values[k] !== from.values[k]));
    if (differs && !window.confirm(`Replace what differs in the other columns with the values of ${from.name || `dataset ${index + 1}`}?`)) return;
    setError('');
    change(d => ({
      ...d,
      samples: d.samples.map(s => (s.key === from.key ? s : { ...s, values: { ...s.values, ...Object.fromEntries(rows.map(k => [k, from.values[k]])) } }))
    }));
  }

  function addSample() {
    change(d => ({ ...d, samples: [...d.samples, newSample(d.samples[d.samples.length - 1], d.microscope)] }));
  }

  function moveSample(index, by) {
    change(d => {
      const samples = [...d.samples];
      const [one] = samples.splice(index, 1);
      samples.splice(index + by, 0, one);
      return { ...d, samples };
    });
  }

  function removeSample(sample, index) {
    const has = images.some(i => i.sample_key === sample.key) || sample.paragraph;
    if (has && !window.confirm(`Remove ${sample.name || `dataset ${index + 1}`}? Its paragraph and pictures go when you save.`)) return;
    change(d => ({ ...d, samples: d.samples.filter(s => s.key !== sample.key) }));
  }

  // the session's microscope fills the samples that have none
  function setMicroscope(value) {
    change(d => ({
      ...d,
      microscope: value,
      samples: d.samples.map(s => (!s.values.microscope || s.values.microscope === d.microscope ? { ...s, values: { ...s.values, microscope: value } } : s))
    }));
  }

  // puts a dataset's values into the empty cells; says which, and where they differ
  function fill(key, values) {
    const sample = latest.current.samples.find(s => s.key === key);
    const filled = [];
    const differs = [];
    const next = { ...sample.values };
    for (const [row, value] of Object.entries(values)) {
      const have = String(next[row] || '').trim();
      // the template's fixed values give way to what the files say
      const preset = (ROWS.find(r => r.key === row) || {}).preset;
      if (!have || (preset && have === preset && value !== have)) { next[row] = value; filled.push(row); } else if (have !== value) differs.push({ key: row, value });
    }
    if (filled.length) setSample(key, { values: next });
    return { filled, differs };
  }

  // ---- pictures: saved at once, so the report and the sample are saved first ----
  async function addImages(sample, files) {
    if (locked) return;
    const list = Array.from(files || []).filter(f => /^image\//.test(f.type));
    if (!list.length) { setError('No image found: choose PNG, JPEG or GIF files, or paste a screenshot.'); return; }
    let id = editing;
    if (id === 'new' || !record || !record.samples.some(s => s.key === sample.key)) {
      id = await save();
      if (!id) return;
    }
    setBusy(true);
    setError('');
    const problems = [];
    for (const file of list) {
      if (file.size > 8 * 1024 * 1024) { problems.push(`${file.name || 'image'}: larger than 8 MB`); continue; }
      const ext = file.type === 'image/jpeg' ? 'jpg' : file.type.replace('image/', '');
      const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${Date.now()}.${ext}`;
      try {
        await api.post(`/cryoem/session-reports/${id}/images`, file, {
          params: { sample: sample.key, name }, headers: { 'Content-Type': file.type || 'application/octet-stream' }
        });
      } catch (err) {
        problems.push(`${name}: ${message(err)}`);
      }
    }
    await loadImages(id);
    setStamp(n => n + 1);
    if (problems.length) setError(problems.join(' / '));
    setBusy(false);
  }

  function changeImage(image, patch) {
    setImages(list => list.map(i => (i.id === image.id ? { ...i, ...patch } : i)));
    api.put(`/cryoem/session-reports/${editing}/images/${image.id}`, patch)
      .then(() => setStamp(n => n + 1))
      .catch(err => { setError(message(err)); loadImages(editing); });
  }

  function removeImage(image) {
    if (!window.confirm(`Remove the picture ${image.filename}?`)) return;
    api.delete(`/cryoem/session-reports/${editing}/images/${image.id}`)
      .then(() => { setImages(list => list.filter(i => i.id !== image.id)); setStamp(n => n + 1); })
      .catch(err => setError(message(err)));
  }

  function moveImage(list, index, by) {
    const ids = list.map(i => i.id);
    ids.splice(index + by, 0, ids.splice(index, 1)[0]);
    api.put(`/cryoem/session-reports/${editing}/image-order`, { sample_key: list[0].sample_key, ids })
      .then(() => setStamp(n => n + 1))
      .catch(err => setError(message(err)))
      .finally(() => loadImages(editing));
  }

  const pictureControls = list => (image, index) => (
    <div style={{ marginTop: '4px', maxWidth: '500px' }}>
      <input key={image.caption} style={cellInputStyle} maxLength={500} defaultValue={image.caption} placeholder="Caption" aria-label={`Caption of ${image.filename}`}
        disabled={locked} onBlur={e => { if (e.target.value !== image.caption) changeImage(image, { caption: e.target.value }); }} />
      <div style={{ marginTop: '4px', display: 'flex', gap: '4px', alignItems: 'center' }}>
        <select style={{ ...cellInputStyle, width: 'auto', minWidth: 0 }} value={image.kind} disabled={locked} aria-label={`What ${image.filename} shows`}
          onChange={e => changeImage(image, { kind: e.target.value })}>
          {KINDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button type="button" style={smallStyle} disabled={locked || index === 0} onClick={() => moveImage(list, index, -1)}>Earlier</button>
        <button type="button" style={smallStyle} disabled={locked || index === list.length - 1} onClick={() => moveImage(list, index, 1)}>Later</button>
      </div>
    </div>
  );

  if (!ready) {
    return (
      <div style={panelStyle}>
        {error ? <div style={errorStyle}>{error}</div> : <div>Loading...</div>}
        <button type="button" style={btnStyle('var(--ink-muted)')} onClick={close}>Close</button>
      </div>
    );
  }

  const field = (key, label, tip, width, extra = {}) => (
    <div style={{ flex: `1 1 ${width}` }}>
      <label style={labelStyle} htmlFor={`report-${key}`}>{tip ? <Tip coreApi={coreApi} tab="forms" tipKey={tip}>{label}</Tip> : label}</label>
      <input id={`report-${key}`} style={inputStyle} value={draft[key]} disabled={locked} onChange={e => setField(key, e.target.value)} {...extra} />
    </div>
  );
  const sampleName = (sample, index) => sample.name || `Dataset ${index + 1}`;

  const form = (
    <div>
      {error && <div style={errorStyle} role="alert">{error}</div>}
      <WarningNote text={warning} />
      <ReadOnlyNote record={record} />
      {newer && (
        <div style={errorStyle} role="alert">
          Someone saved a newer version of this report. <button type="button" style={smallStyle} onClick={loadSaved}>Load the saved report</button>
        </div>
      )}

      <div style={panelStyle}>
        <div style={headingStyle}>eBIC session report <Help coreApi={coreApi} page="forms" anchor="session-report" label="Session report" /></div>
        {editing === 'new' && <NewRecordProject selection={selection} />}
        <MoveField coreApi={coreApi} record={record} selection={selection} rememberAs="cryoem.report.projectMove"
          value={draft.project_id} open={draft.moving} onChange={move => change(d => ({ ...d, ...move }))} />
        <div style={hintStyle}>Printed as the session&apos;s line: start - end. Short description. Magnification note. Led by.</div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {[['start_at', 'Start'], ['end_at', 'End']].map(([key, label]) => (
            <div key={`${editing}-${key}`} style={{ flex: '1 1 190px' }}>
              <label style={labelStyle} htmlFor={`report-${key}`}>{label}</label>
              <When coreApi={coreApi} id={`report-${key}`} value={draft[key]} disabled={locked}
                onChange={value => { if (value !== draft[key]) setField(key, value); }}
                onBad={bad => setBadDates(b => (!!b[key] === bad ? b : { ...b, [key]: bad }))} />
            </div>
          ))}
          {field('title', 'Short description', 'report_title', '320px', { maxLength: 200, placeholder: 'e.g. Long session for several small SPA projects' })}
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {field('magnification_note', 'Magnification note', 'magnification_note', '260px', { maxLength: 200, placeholder: 'e.g. High mag for high resolution' })}
          {field('people', 'Led by', 'people', '220px', { maxLength: 500, placeholder: 'A name' })}
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 140px' }}>
            <label style={labelStyle} htmlFor="report-microscope">Microscope (fills the table)</label>
            <select id="report-microscope" style={inputStyle} value={draft.microscope} disabled={locked} onChange={e => setMicroscope(e.target.value)}>
              <option value="">—</option>
              {[...MICROSCOPES, ...(draft.microscope && !MICROSCOPES.includes(draft.microscope) ? [draft.microscope] : [])].map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          {field('bag_session', 'BAG session ID (optional, not printed)', 'bag_session', '200px', { maxLength: 40, placeholder: 'e.g. BI00000-1' })}
          <div style={{ flex: '0 1 140px' }}>
            <label style={labelStyle} htmlFor="report-status"><Tip coreApi={coreApi} tab="forms" tipKey="status">Status</Tip></label>
            <select id="report-status" style={inputStyle} value={draft.status} disabled={locked} onChange={e => setField('status', e.target.value)}>
              {STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
        </div>
        <label style={labelStyle} htmlFor="report-notes">Notes on the session (printed under the session&apos;s line)</label>
        <textarea id="report-notes" style={{ ...inputStyle, minHeight: '52px' }} value={draft.notes} disabled={locked} onChange={e => setField('notes', e.target.value)} />
      </div>

      <div style={panelStyle}>
        <div style={headingStyle}>Data collection table <Help coreApi={coreApi} page="forms" anchor="data-table" label="Data collection table" /></div>
        {draft.samples.length === 0 ? <div style={hintStyle}>Add a sample to fill the table.</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={gridStyle}>
              <thead>
                <tr>
                  <th style={rowHeadStyle}>Sample / dataset</th>
                  {draft.samples.map((sample, index) => (
                    <th key={sample.key} style={gridCell}>
                      <input style={{ ...cellInputStyle, fontWeight: 'bold' }} value={sample.name} maxLength={200} disabled={locked}
                        placeholder={`Dataset ${index + 1}`} aria-label={`Name of sample ${index + 1}`} onChange={e => setSample(sample.key, { name: e.target.value })} />
                      <div style={{ marginTop: '4px', whiteSpace: 'nowrap' }}>
                        <button type="button" style={smallStyle} disabled={locked || index === 0} onClick={() => moveSample(index, -1)} aria-label={`Move ${sampleName(sample, index)} left`}>←</button>
                        <button type="button" style={smallStyle} disabled={locked || index === draft.samples.length - 1} onClick={() => moveSample(index, 1)} aria-label={`Move ${sampleName(sample, index)} right`}>→</button>
                        <button type="button" style={smallStyle} disabled={locked} onClick={() => removeSample(sample, index)}>Remove</button>
                      </div>
                      {draft.samples.length > 1 && !locked && (
                        <button type="button" style={{ ...smallStyle, marginTop: '4px' }} onClick={() => copyToOthers(sample, index)}>Copy to the others</button>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ROWS.map(row => (
                  <tr key={row.key}>
                    <th scope="row" style={rowHeadStyle}>
                      <div style={{ fontWeight: 'bold' }}>{row.label}</div>
                      <div style={hintStyle}>{row.hint}</div>
                      {draft.samples.length > 1 && !locked && (
                        <button type="button" style={{ ...smallStyle, marginTop: '3px' }} onClick={() => sameForAll(row)}>Same for all</button>
                      )}
                    </th>
                    {draft.samples.map((sample, index) => {
                      const value = sample.values[row.key] || '';
                      const note = warningFor(row, value) || (row.key === 'filter' ? pairWarning(sample.values) : '');
                      return (
                        <td key={sample.key} style={gridCell}>
                          <input style={cellInputStyle} value={value} maxLength={200} disabled={locked} list={SUGGESTIONS[row.key] ? `report-list-${row.key}` : undefined}
                            aria-label={`${row.label}, ${sampleName(sample, index)}`} onChange={e => setValue(sample.key, row.key, e.target.value)} />
                          {note && <div style={warnStyle}>{note}</div>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {Object.entries(SUGGESTIONS).map(([key, list]) => (
          <datalist key={key} id={`report-list-${key}`}>{list.map(v => <option key={v} value={v} />)}</datalist>
        ))}
        <div style={{ marginTop: '8px' }}>
          <button type="button" style={btnStyle('var(--status-ok)')} disabled={locked || draft.samples.length >= MAX_SAMPLES} onClick={addSample}>+ Add sample</button>
          <span style={hintStyle}>A new sample starts with the settings of the one before it.</span>
        </div>
      </div>

      {draft.samples.map((sample, index) => {
        const mine = images.filter(i => i.sample_key === sample.key);
        return (
          <div key={sample.key} style={panelStyle}>
            <div style={headingStyle}>{sampleName(sample, index)}</div>
            {UserPicker && GroupPicker && (
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 260px' }}>
                  <UserPicker mode="single" includeNoLogin allowFreeText showUsername={false} label="Owner" placeholder="Choose a person…" disabled={locked}
                    value={sample.owner_user_id || null} text={sample.owner_user_id ? '' : sample.owner_name}
                    onChange={(id, user) => setSample(sample.key, s => ({
                      owner_user_id: id || null,
                      // cleared: the chosen person's name goes with them, a typed one stays
                      owner_name: id ? ([user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || '') : (s.owner_user_id ? '' : s.owner_name)
                    }))}
                    onTextChange={text => setSample(sample.key, s => (s.owner_user_id && !text ? {} : { owner_name: text }))} />
                </div>
                <div style={{ flex: '1 1 220px' }}>
                  <GroupPicker label="Group" allowEmpty allowFreeText disabled={locked}
                    value={sample.group_id || null} text={sample.group_id ? '' : sample.group_name}
                    onChange={(id, group) => setSample(sample.key, s => ({ group_id: id || null, group_name: id ? (group?.label || '') : (s.group_id ? '' : s.group_name) }))}
                    onTextChange={text => setSample(sample.key, s => (s.group_id && !text ? {} : { group_name: text }))} />
                </div>
              </div>
            )}
            <label style={labelStyle} htmlFor={`report-paragraph-${sample.key}`}><Tip coreApi={coreApi} tab="forms" tipKey="paragraph">What happened (about one paragraph)</Tip></label>
            <textarea id={`report-paragraph-${sample.key}`} style={{ ...inputStyle, minHeight: '96px' }} value={sample.paragraph} maxLength={5000} disabled={locked}
              placeholder="How the collection and first processing went, with a few numbers. No biological interpretation."
              onChange={e => setSample(sample.key, { paragraph: e.target.value })} />
            {datasets && datasets.length > 0 && !locked && (
              <FillFromDataset api={api} sample={sample} datasets={datasets} onFill={values => fill(sample.key, values)} />
            )}
            <ImageBox api={api} label="Pictures (2D classes, FSC, maps, micrographs)" images={mine} busy={busy || locked}
              srcOf={image => `/cryoem/session-reports/${editing}/images/${image.id}`}
              onAdd={files => addImages(sample, files)} onRemove={removeImage} extra={pictureControls(mine)} />
          </div>
        );
      })}

      <div style={{ marginBottom: '12px' }}>
        {!readOnly && <button type="button" style={btnStyle('var(--brand)')} onClick={save} disabled={busy || newLocked}>{busy ? 'Working...' : 'Save'}</button>}
        <button type="button" style={btnStyle('var(--status-ok)')} onClick={togglePreview} disabled={busy || newLocked}>{previewing ? 'Hide preview' : 'Preview'}</button>
        <button type="button" style={btnStyle('var(--status-ok)')} onClick={exportDocx} disabled={busy || newLocked}>{readOnly ? 'Export .docx' : 'Save and export .docx'}</button>
        <button type="button" style={btnStyle('var(--ink-muted)')} disabled={busy}
          onClick={() => { if (!draft.dirty || window.confirm('Close without saving what you changed?')) close(); }}>Close</button>
        {saved && !draft.dirty && <span style={savedChipStyle}>Saved</span>}
        {draft.dirty && <span style={hintStyle}> Not saved yet. What you typed is kept here until you save or close.</span>}
      </div>

      {previewing && typeof editing === 'number' && (
        <div style={panelStyle}>
          <div style={headingStyle}>Preview of what is saved</div>
          <SessionReportPreview api={api} reportId={editing} stamp={stamp} />
        </div>
      )}
    </div>
  );

  if (editing !== 'new') return form;
  return (
    <div>
      <CreateTask coreApi={coreApi} selection={selection}>{form}</CreateTask>
      {newLocked && <button type="button" style={btnStyle('var(--ink-muted)')} onClick={close}>Discard this draft</button>}
    </div>
  );
}

export default SessionReportEditor;
