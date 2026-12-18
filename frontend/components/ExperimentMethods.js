// The Methods sub-tab of an experiment: the data collection table (from the
// datasets) and the Materials and methods text, of the whole experiment or of one
// sample. The AI module writes a draft on request; it arrives here by itself and
// never replaces text that is there without being told to.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isStale, messageOf } from '../experimentFormat';
import { styles } from '../cryosparcFormat';

const POLL_MS = 5000;
const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const textStyle = { ...styles.input, width: '100%', minHeight: '320px', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 };
const waitingStyle = { whiteSpace: 'pre-wrap', fontSize: '13px', lineHeight: 1.5, maxHeight: '320px', overflowY: 'auto', overflowWrap: 'anywhere', margin: '8px 0' };

// the table for the paper: one row per value, one column per dataset
function CollectionTable({ coreApi, table: { fields, datasets } }) {
  const tomo = datasets.some(d => d.kind === 'tomo');
  const rows = fields.filter(f => !f.tomo || tomo).map(f => ({
    key: f.key,
    label: f.unit ? `${f.label} (${f.unit})` : f.label,
    values: Object.fromEntries(datasets.map(d => [d.id, (d.values[f.key] && d.values[f.key].value) || '']))
  }));
  const columns = { label: { value: r => r.label, type: 'text' } };
  datasets.forEach(d => { columns[`d${d.id}`] = { value: r => r.values[d.id], type: 'auto' }; });
  const table = coreApi.useSortedRows(rows, columns, { rememberAs: 'cryoem.experiments.methods', defaultSort: null });
  if (!datasets.length) return <div className="mff-hint">No dataset to show yet: add the datasets on the Data sub-tab.</div>;
  const nameOf = d => (d.sample ? `${d.label} (${d.sample})` : d.label);
  return (
    <div className="mff-table-wrap">
      <table className="mff-table" aria-label="Data collection">
        <thead>
          <tr>
            <coreApi.ui.SortHeader table={table} column="label" label="Value">Value</coreApi.ui.SortHeader>
            {datasets.map(d => (
              <coreApi.ui.SortHeader key={d.id} table={table} column={`d${d.id}`} label={nameOf(d)}>{nameOf(d)}</coreApi.ui.SortHeader>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(r => (
            <tr key={r.key}>
              <td>{r.label}</td>
              {datasets.map(d => <td key={d.id}>{r.values[d.id] || <span className="mff-hint">missing</span>}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExperimentMethods({ coreApi, data }) {
  const { experiment, lines } = data;
  const base = `/cryoem/experiments/${experiment.id}/methods`;
  const [line, setLine] = coreApi.usePageState(`cryoem.experiments.methodsLine.${experiment.id}`, 0, v => Number.isInteger(v));
  const lineId = lines.some(l => l.id === line) ? line : 0;
  const [drafts, setDrafts] = coreApi.usePageState(`cryoem.experiments.methodsDrafts.${experiment.id}`, {}, isMap);
  const [shown, setShown] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [missed, setMissed] = useState(0);

  // an answer for a sample no longer chosen is dropped
  const wanted = useRef(lineId);
  wanted.current = lineId;
  const put = useCallback(res => { if (res.data.line_id === wanted.current) setShown(res.data); }, []);

  const load = useCallback(() => coreApi.api.get(lineId ? `${base}?line=${lineId}` : base)
    .then(res => { put(res); setError(''); })
    .catch(err => { setError(messageOf(err)); setMissed(n => n + 1); }), [coreApi.api, base, lineId, put]);
  useEffect(() => { load(); }, [load]);

  const current = shown && shown.line_id === lineId ? shown : null;
  const waiting = !!(current && current.writing && current.writing_is_mine);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(load, POLL_MS);
    return () => clearTimeout(timer);
  }, [waiting, shown, missed, load]);

  const drop = () => setDrafts(all => { const rest = { ...all }; delete rest[lineId]; return rest; });
  const act = (sent, done) => {
    setError('');
    setBusy(true);
    sent.then(res => { put(res); if (done) done(); })
      .catch(err => {
        if (isStale(err)) load().then(() => setError(messageOf(err)));
        else setError(messageOf(err));
      })
      .finally(() => setBusy(false));
  };

  const picker = (
    <div className="mff-toolbar">
      <label htmlFor="methods-line"><strong>Text of</strong></label>
      <select id="methods-line" className="mff-input" style={{ fontSize: '12px' }} value={lineId} onChange={e => { setError(''); setLine(Number(e.target.value)); }}>
        <option value={0}>The whole experiment</option>
        {lines.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
    </div>
  );
  if (!current) {
    return (
      <div>
        {picker}
        {error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>}
      </div>
    );
  }

  const draft = current.may_write ? drafts[lineId] : undefined;
  const text = draft ? draft.text : current.text;
  const newer = !!draft && draft.version !== current.version;
  const type = value => setDrafts(all => ({ ...all, [lineId]: { version: all[lineId] ? all[lineId].version : current.version, text: value } }));
  const save = () => act(coreApi.api.put(base, { line_id: lineId, text: draft.text, version: draft.version }), drop);
  const askAi = () => act(coreApi.api.post(`${base}/draft`, { line_id: lineId }, { timeout: 60000 }));
  const useDraft = () => {
    act(coreApi.api.post(`${base}/take`, { line_id: lineId, version: current.version }), drop);
  };
  const discard = () => {
    act(coreApi.api.post(`${base}/discard`, { line_id: lineId }));
  };

  return (
    <div>
      {picker}
      <h4 style={styles.heading}>Data collection</h4>
      <CollectionTable coreApi={coreApi} table={current.table} />
      <h4 style={{ ...styles.heading, marginTop: '16px' }}>Materials and methods</h4>
      {error && <div className="mff-error" role="alert">{error}</div>}
      {!current.may_read ? <div className="mff-hint">This text is about a project you cannot see.</div> : (
        <div>
          {current.problem && <div className="mff-warning" role="status">{current.problem}</div>}
          {current.writing && (
            <div className="mff-note" role="status">
              {current.writing_is_mine
                ? 'The AI is writing. It usually takes a few minutes, longer when it is busy. You can leave this page: the draft arrives here.'
                : 'A draft someone else asked for is being written. Asking for your own replaces theirs.'}
            </div>
          )}
          {current.may_write && current.ai_available && (
            <div className="mff-toolbar">
              <button type="button" className="mff-btn mff-btn-primary" disabled={busy || waiting} onClick={askAi}>{waiting ? 'Writing…' : 'Write with AI'}</button>
              <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="write_ai">Check every sentence of an AI draft.</coreApi.ui.HelpTip>
            </div>
          )}
          {current.may_write && current.ai_draft && (
            <div className="mff-box" aria-label="New AI draft">
              <strong style={{ fontSize: '13px' }}>A new AI draft is waiting</strong>
              <div style={waitingStyle}>{current.ai_draft}</div>
              <div className="mff-toolbar">
                <button type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={useDraft}>Use this draft</button>
                <button type="button" className="mff-btn mff-btn-small" disabled={busy} onClick={discard}>Discard draft</button>
              </div>
            </div>
          )}
          {newer && (
            <div className="mff-warning">
              <div>The saved text has changed since you started typing. Yours is in the box below. The saved one:</div>
              <div style={waitingStyle}>{current.text || '(empty)'}</div>
              <div className="mff-toolbar">
                <button type="button" className="mff-btn mff-btn-small" onClick={drop}>Use the saved one</button>
                <button type="button" className="mff-btn mff-btn-small" onClick={() => setDrafts(all => ({ ...all, [lineId]: { ...all[lineId], version: current.version } }))}>Keep mine</button>
              </div>
            </div>
          )}
          <textarea aria-label="Materials and methods" style={textStyle} value={text} readOnly={!current.may_write}
            placeholder={current.may_write ? 'Type the text here, or ask for a draft.' : 'No text yet.'} onChange={e => type(e.target.value)} />
          {current.edited_at && <div className="mff-hint">Last saved {coreApi.dates.formatDateTime(current.edited_at)}{current.edited_by ? ` · ${current.edited_by}` : ''}.</div>}
          {current.may_write && (
            <div className="mff-toolbar">
              <button type="button" className="mff-btn mff-btn-primary" disabled={busy || !draft || newer} onClick={save}>Save</button>
              {draft && !newer && <button type="button" className="mff-btn mff-btn-small" onClick={drop}>Undo changes</button>}
              {draft && <span className="mff-hint">not saved</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default ExperimentMethods;
