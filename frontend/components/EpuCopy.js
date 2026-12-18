// "Copy from EPU" for one incoming folder: the atlases and collections its import
// found, where to copy them to (a new folder inside a Raw data folder) and
// CREMP's few settings. The choices are page state, kept per folder, until the
// copy is asked for.
import React, { useEffect, useState } from 'react';
import { errorText } from '../cryosparcFeed';
import { styles } from '../cryosparcFormat';

const EMPTY = { place: '', name: '', atlases: [], collections: [], threads: 6, doseFloor: 30, doseKLo: 4, doseKHi: 2.5, dryRun: false };
const NONE = [];

const toggle = (list, value) => (list.includes(value) ? list.filter(v => v !== value) : [...list, value]);
const number = text => (text === '' ? '' : Number(text));

function Checklist({ title, options, chosen, onChange }) {
  if (!options.length) return null;
  return (
    <div style={{ marginBottom: '8px' }}>
      <div style={{ fontWeight: 'bold', fontSize: '12px', marginBottom: '4px' }}>{title}</div>
      <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--line)', borderRadius: '4px', padding: '4px 8px' }}>
        {options.map(o => (
          <label key={o.value} style={{ display: 'block', fontSize: '12px' }}>
            <input type="checkbox" checked={chosen.includes(o.value)} onChange={() => onChange(toggle(chosen, o.value))} /> {o.label}
          </label>
        ))}
      </div>
    </div>
  );
}

//   folder   the incoming folder (EpuTab's row)
//   source   the import job (a record) the copy is of
//   draft, patch   what was chosen so far, kept as page state
function EpuCopy({ coreApi, folder, source, destinations, draft, patch, onClose, onAsked }) {
  const form = { ...EMPTY, ...draft };
  const [options, setOptions] = useState(null);
  const [problem, setProblem] = useState('');
  const [working, setWorking] = useState(false);
  const [more, setMore] = useState(false);

  useEffect(() => {
    let stopped = false;
    setOptions(null);
    coreApi.api.get(`/cryoem/epu/imports/${source.id}/options`, { timeout: 60000 })
      .then(res => { if (!stopped) { setOptions(res.data); setProblem(res.data.problem || ''); } })
      .catch(err => { if (!stopped) { setOptions({ atlases: NONE, collections: NONE }); setProblem(errorText(err)); } });
    return () => { stopped = true; };
  }, [coreApi, source.id]);

  const dest = form.place && form.name.trim() ? `${form.place}/${form.name.trim()}` : '';
  const nothing = !form.atlases.length && !form.collections.length;

  const send = () => {
    setWorking(true);
    setProblem('');
    coreApi.api.post('/cryoem/epu/copy', {
      importId: source.id, dest, atlases: form.atlases, collections: form.collections, threads: form.threads,
      doseFloor: form.doseFloor, doseKLo: form.doseKLo, doseKHi: form.doseKHi, dryRun: form.dryRun
    }, { timeout: 2 * 60 * 1000 })
      .then(() => onAsked(folder))
      .catch(err => setProblem(errorText(err)))
      .finally(() => setWorking(false));
  };

  return (
    <div className="mff-box" style={{ backgroundColor: 'var(--surface-alt)' }} role="group" aria-label={`Copy ${folder.name}`}>
      <h4 style={styles.heading}>Copy from EPU: {folder.name} <coreApi.ui.HelpIcon module="cryoem" page="epu" anchor="what-to-do" label="Copy from EPU" /></h4>
      {problem && <div className="mff-error" role="alert">{problem}</div>}
      {!options && <div className="mff-hint">Looking up what the import found…</div>}
      {options && (
        <>
          <Checklist title="Atlases" options={options.atlases} chosen={form.atlases} onChange={atlases => patch({ atlases })} />
          <Checklist title="Collections" options={options.collections} chosen={form.collections} onChange={collections => patch({ collections })} />
          {!options.atlases.length && !options.collections.length && !problem && (
            <div className="mff-warning">The import found no atlas or collection to copy.</div>
          )}
        </>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '8px', fontSize: '12px' }}>
        <label>Into{' '}
          <select className="mff-input" value={form.place} onChange={e => patch({ place: e.target.value })}>
            <option value="">Choose a Raw data folder…</option>
            {destinations.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label>Folder name{' '}
          <input className="mff-input" style={{ width: '260px' }} value={form.name} maxLength={200}
            placeholder={folder.name} onChange={e => patch({ name: e.target.value })} />
        </label>
      </div>
      {dest && <div className="mff-mono mff-meta" style={{ marginBottom: '8px' }}>Destination: {dest}</div>}
      <button type="button" className="mff-btn mff-btn-small" onClick={() => setMore(!more)} aria-expanded={more}>
        {more ? '▾' : '▸'} CREMP settings
      </button>
      {more && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', margin: '8px 0', fontSize: '12px' }}>
          <label>Copy threads <input type="number" min="1" max="32" className="mff-input" style={{ width: '70px' }} value={form.threads}
            onChange={e => patch({ threads: number(e.target.value) })} /></label>
          <label>Dose floor <input type="number" min="0" max="75" className="mff-input" style={{ width: '70px' }} value={form.doseFloor}
            onChange={e => patch({ doseFloor: number(e.target.value) })} /></label>
          <label>Dose k low <input type="number" min="1" max="10" step="0.1" className="mff-input" style={{ width: '70px' }} value={form.doseKLo}
            onChange={e => patch({ doseKLo: number(e.target.value) })} /></label>
          <label>Dose k high <input type="number" min="1" max="10" step="0.1" className="mff-input" style={{ width: '70px' }} value={form.doseKHi}
            onChange={e => patch({ doseKHi: number(e.target.value) })} /></label>
          <label><input type="checkbox" checked={form.dryRun} onChange={e => patch({ dryRun: e.target.checked })} /> <coreApi.ui.HelpTip module="cryoem" tab="epu" tipKey="dry_run">Dry run (copies nothing)</coreApi.ui.HelpTip></label>
        </div>
      )}
      <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
        <button type="button" className="mff-btn mff-btn-primary" disabled={working || !dest || nothing} onClick={send}>Copy</button>
        <button type="button" className="mff-btn mff-btn-small" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

export default EpuCopy;
