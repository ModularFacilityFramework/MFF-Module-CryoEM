// The Screening sub-tab of an experiment: Tundra screening, usually the first
// experiment but not always, and not always fully documented. One record per
// grid screened: which grid, the atlas screenshot, square and hole images, and
// the magnification for acquiring particles, kept for documentation. They are
// added by hand; TemControl will send them through Nucleo later.
import React, { useCallback, useEffect, useState } from 'react';
import ImageBox from './ImageBox';
import { Day } from './When';
import { isStale, messageOf } from '../experimentFormat';

const OUTCOMES = [['', 'Not said'], ['suitable', 'Suitable for collection'], ['unclear', 'Unclear'], ['not_suitable', 'Not suitable']];
const KINDS = [['atlas', 'Atlas screenshot', 'The atlas of the grid.'], ['square', 'Square images', 'Grid squares chosen for a closer look.'],
  ['hole', 'Hole images', 'Hole images, showing the ice and the particles.'], ['other', 'Other pictures', 'Anything else kept of the screening.']];
const wordOf = (list, key) => (list.find(item => item[0] === key) || list[0])[1];
const COLUMNS = {
  sample: { value: s => s.sample_name, type: 'text' },
  grid: { value: s => s.box_label, type: 'text' },
  day: { value: s => s.screened_on, type: 'date' },
  magnification: { value: s => s.magnification, type: 'text' },
  outcome: { value: s => wordOf(OUTCOMES, s.outcome), type: 'text' },
  pictures: { value: s => s.images.length, type: 'number' }
};
const HEADS = [['sample', 'Sample'], ['grid', 'Grid'], ['day', 'Screened on'], ['magnification', 'Magnification'], ['outcome', 'Outcome'], ['pictures', 'Pictures']];
const EMPTY = { id: null, version: 1, line_id: null, box_id: null, grid_position: null, dataset_id: null, screened_on: '', magnification: '', outcome: '', notes: '' };
const isDraft = v => v === null || (typeof v === 'object' && typeof v.magnification === 'string');
const gridText = s => [s.box_label ? `Box ${s.box_label}` : '', s.grid_position ? `position ${s.grid_position}` : ''].filter(Boolean).join(', ');

function ExperimentScreening({ coreApi, data, canManage }) {
  const experimentId = data.experiment.id;
  const base = `/cryoem/experiments/${experimentId}`;
  const [draft, setDraft] = coreApi.usePageState(`cryoem.experiments.screeningDraft.${experimentId}`, null, isDraft);
  const [list, setList] = useState(null);
  const [boxes, setBoxes] = useState([]);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => coreApi.api.get(`${base}/screenings`)
    .then(res => { setList(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api, base]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    coreApi.api.get(`${base}/box-choices`).then(res => setBoxes(res.data.filter(b => !b.archived))).catch(() => setBoxes([]));
  }, [coreApi.api, base]);

  const rows = (list && list.screenings) || [];
  const search = coreApi.useSearchedRows(rows, { rememberAs: `cryoem.experiments.screeningSearch.${experimentId}`,
    text: s => [s.sample_name, gridText(s), s.magnification, wordOf(OUTCOMES, s.outcome), s.notes].join(' ') });
  const table = coreApi.useSortedRows(search.rows, COLUMNS, { rememberAs: 'cryoem.experiments.screenings', defaultSort: null });

  if (!list) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;

  const change = patch => setDraft({ ...draft, ...patch });
  const cancel = () => { setDraft(null); setFormError(''); load(); };
  const edit = s => { setFormError(''); setDraft({ ...EMPTY, ...s }); };
  const current = draft && draft.id ? rows.find(s => s.id === draft.id) : null;
  const numberOrNull = v => (v === '' || v === null ? null : Number(v));

  // saves; where it is a new one that is kept open, it carries on as that record
  async function save(keepOpen) {
    if (bad) { setFormError('The date is not complete.'); return null; }
    setBusy(true);
    try {
      const res = draft.id
        ? await coreApi.api.put(`${base}/screenings/${draft.id}`, draft)
        : await coreApi.api.post(`${base}/screenings`, draft);
      setList(res.data.screenings ? res.data : { ...list, ...res.data });
      setFormError('');
      const saved = (res.data.screenings || []).find(s => s.id === (draft.id || res.data.id));
      if (keepOpen && saved) setDraft({ ...EMPTY, ...saved });
      else setDraft(null);
      return saved || null;
    } catch (err) {
      setFormError(messageOf(err));
      if (isStale(err)) load();
      return null;
    } finally {
      setBusy(false);
    }
  }

  function remove() {
    if (!window.confirm('Delete this screening and its pictures for good?')) return;
    coreApi.api.delete(`${base}/screenings/${draft.id}`)
      .then(res => { setList(res.data); setDraft(null); setFormError(''); })
      .catch(err => setFormError(messageOf(err)));
  }

  async function addImages(kind, files) {
    const pictures = Array.from(files || []).filter(f => /^image\//.test(f.type));
    if (!pictures.length) { setFormError('No image found: choose PNG, JPEG or GIF files, or paste a screenshot.'); return; }
    let id = draft.id;
    if (!id) {
      const saved = await save(true);
      if (!saved) return;
      id = saved.id;
    }
    setBusy(true);
    const problems = [];
    for (const file of pictures) {
      if (file.size > 8 * 1024 * 1024) { problems.push(`${file.name || 'image'}: larger than 8 MB`); continue; }
      const ext = file.type === 'image/jpeg' ? 'jpg' : file.type.replace('image/', '');
      const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${Date.now()}.${ext}`;
      try {
        await coreApi.api.post(`${base}/screenings/${id}/images`, file, { params: { kind, name }, headers: { 'Content-Type': file.type || 'application/octet-stream' } });
      } catch (err) {
        problems.push(`${name}: ${messageOf(err)}`);
      }
    }
    await load();
    setBusy(false);
    setFormError(problems.join('; '));
  }

  function removeImage(image) {
    coreApi.api.delete(`${base}/screenings/${draft.id}/images/${image.id}`).then(load).catch(err => setFormError(messageOf(err)));
  }

  const lineName = id => (list.lines.find(l => l.id === id) || {}).name || '';

  return (
    <div>
      <div className="mff-toolbar">
        {canManage && <button type="button" className="mff-btn mff-btn-primary" onClick={() => { setFormError(''); setDraft({ ...EMPTY }); }}>+ Add screening</button>}
        <coreApi.ui.SearchBox search={search} placeholder="Search sample, grid, magnification…" />
        <coreApi.ui.HelpIcon module="cryoem" page="experiments" anchor="screening" label="Screening" />
      </div>
      {error && <div className="mff-error" role="alert">{error}</div>}
      {!rows.length ? <div className="mff-hint">No grid has been entered as screened. A screening is optional: add one for each grid that was looked at.</div> : (
        <div className="mff-table-wrap">
          <table className="mff-table">
            <thead>
              <tr>
                {HEADS.map(([column, label]) => <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>)}
                <th>Processed</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(s => (
                <tr key={s.id}>
                  <td>{s.sample_name}</td>
                  <td>{gridText(s)}</td>
                  <td>{coreApi.dates.formatDate(s.screened_on)}</td>
                  <td>{s.magnification}</td>
                  <td>{wordOf(OUTCOMES, s.outcome)}</td>
                  <td className="mff-num">{s.images.length}</td>
                  <td>{s.result ? `${s.result.job_uid} ${s.result.job_title || s.result.job_type}` : ''}</td>
                  <td><button type="button" className="mff-btn mff-btn-small" onClick={() => edit(s)}>{canManage ? 'Edit' : 'Details'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {draft && (
        <coreApi.ui.Dialog title={draft.id ? 'Screening' : 'Add screening'} width={900} onClose={cancel}
          actions={[
            ...(canManage && draft.id ? [<button key="delete" type="button" className="mff-btn mff-btn-danger" onClick={remove}>Delete</button>] : []),
            ...(current && current.version !== draft.version
              ? [<button key="load" type="button" className="mff-btn" onClick={() => edit(current)}>Load the saved one</button>] : []),
            <button key="cancel" type="button" className="mff-btn" onClick={cancel}>{canManage ? 'Cancel' : 'Close'}</button>,
            ...(canManage ? [<button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={() => save(false)}>Save</button>] : [])
          ]}>
          <fieldset disabled={!canManage} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <div className="mff-form-grid">
              <div className="mff-field">
                <label className="mff-label" htmlFor="screening-line">Sample</label>
                <select id="screening-line" className="mff-input mff-input-block" value={draft.line_id || ''} onChange={e => change({ line_id: numberOrNull(e.target.value) })}>
                  <option value="">Not said</option>
                  {list.lines.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="screening-box">Grid box</label>
                <select id="screening-box" className="mff-input mff-input-block" value={draft.box_id || ''} onChange={e => change({ box_id: numberOrNull(e.target.value), grid_position: null })}>
                  <option value="">Not said</option>
                  {boxes.map(b => <option key={b.id} value={b.id}>{[`Box ${b.number}`, b.sample_name, b.user_name].filter(Boolean).join(', ')}</option>)}
                </select>
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="screening-position">Grid position in the box</label>
                <select id="screening-position" className="mff-input mff-input-block" value={draft.grid_position || ''} disabled={!draft.box_id}
                  onChange={e => change({ grid_position: numberOrNull(e.target.value) })}>
                  <option value="">Not said</option>
                  {[1, 2, 3, 4].map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="screening-day">Screened on</label>
                <Day coreApi={coreApi} id="screening-day" value={draft.screened_on} onChange={v => change({ screened_on: v })} onBad={setBad} />
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="screening-mag">
                  <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="screening_magnification">Magnification for acquiring particles</coreApi.ui.HelpTip>
                </label>
                <input id="screening-mag" className="mff-input mff-input-block" value={draft.magnification} onChange={e => change({ magnification: e.target.value })} />
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="screening-outcome">How the grid looked</label>
                <select id="screening-outcome" className="mff-input mff-input-block" value={draft.outcome} onChange={e => change({ outcome: e.target.value })}>
                  {OUTCOMES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="screening-dataset">Screening dataset that was processed</label>
                <select id="screening-dataset" className="mff-input mff-input-block" value={draft.dataset_id || ''} onChange={e => change({ dataset_id: numberOrNull(e.target.value) })}>
                  <option value="">None</option>
                  {list.datasets.map(d => <option key={d.id} value={d.id}>{d.label || `Dataset ${d.id}`}{d.line_id ? `, ${lineName(d.line_id)}` : ''}</option>)}
                </select>
              </div>
            </div>
            <div className="mff-field">
              <label className="mff-label" htmlFor="screening-notes">Notes</label>
              <textarea id="screening-notes" className="mff-input mff-input-block" style={{ minHeight: '60px' }} value={draft.notes} onChange={e => change({ notes: e.target.value })} />
            </div>
            {canManage && KINDS.map(([kind, label, hint]) => (
              <ImageBox key={kind} api={coreApi.api} srcOf={image => `${base}/screenings/${draft.id}/images/${image.id}`} label={label} hint={hint}
                images={(current ? current.images : []).filter(i => i.kind === kind)} onAdd={files => addImages(kind, files)}
                onRemove={removeImage} busy={busy} />
            ))}
            {!canManage && current && KINDS.map(([kind, label, hint]) => (
              <ImageBox key={kind} api={coreApi.api} srcOf={image => `${base}/screenings/${draft.id}/images/${image.id}`} label={label} hint={hint}
                images={current.images.filter(i => i.kind === kind)} onAdd={() => {}} onRemove={() => {}} busy />
            ))}
          </fieldset>
          {formError && <div className="mff-error" role="alert">{formError}</div>}
        </coreApi.ui.Dialog>
      )}
    </div>
  );
}

export default ExperimentScreening;
