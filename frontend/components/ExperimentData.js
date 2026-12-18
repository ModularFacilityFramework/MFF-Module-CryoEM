// The Data sub-tab of an experiment: one line per dataset, with when it was
// downloaded, copied to the data store and sent to cryoSPARC, and its data
// collection values. What MFF recorded fills it; a person can type what it did
// not record.
import React, { useCallback, useEffect, useState } from 'react';
import { Day } from './When';
import { timeOf } from '../dates';
import { KINDS, wordOf, isStale, messageOf } from '../experimentFormat';
import { styles } from '../cryosparcFormat';

const TYPED = [['downloaded_on', 'Downloaded'], ['copied_on', 'Copied to the data store'], ['exported_on', 'Sent to cryoSPARC']];
const when = (d, key, auto) => d[key] || d.dates[auto] || '';
const COLUMNS = {
  label: { value: d => d.label, type: 'text' },
  sample: { value: d => d.sample, type: 'text' },
  kind: { value: d => wordOf(KINDS, d.kind), type: 'text' },
  // a typed day and one MFF recorded (a time) in one column: both as the moment they stand for
  downloaded: { value: d => timeOf(when(d, 'downloaded_on', 'downloaded')), type: 'date' },
  copied: { value: d => timeOf(when(d, 'copied_on', 'copied')), type: 'date' },
  exported: { value: d => timeOf(when(d, 'exported_on', 'exported')), type: 'date' }
};
const HEADS = [['label', 'Dataset'], ['sample', 'Sample'], ['kind', 'Kind'], ['downloaded', 'Downloaded'], ['copied', 'Copied'], ['exported', 'In cryoSPARC']];
const TIPS = { downloaded: 'downloaded' };
const EMPTY = { line_id: '', kind: 'spa', label: '', session: '', dataset: '' };
const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNew = v => v === null || (isMap(v) && Object.keys(EMPTY).every(k => v[k] !== undefined));
const labelStyle = { display: 'block', fontSize: '11px', fontWeight: 'bold', marginBottom: '2px' };
const inputStyle = { ...styles.input, width: '100%', fontSize: '12px', padding: '4px 6px' };
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px 12px', margin: '8px 0' };
const pathStyle = { overflowWrap: 'anywhere' };

// what is edited of a dataset; the links start as "leave as it is"
const draftOf = d => ({
  version: d.version, label: d.label, line_id: d.line_id || '', kind: d.kind,
  downloaded_on: d.downloaded_on, copied_on: d.copied_on, exported_on: d.exported_on,
  session: '', dataset: '',
  values: Object.fromEntries(Object.entries(d.values || {}).filter(([, v]) => v.status === 'entered').map(([k, v]) => [k, v.value]))
});
// the choice of a link as the server takes it: '' keeps, 'none' unlinks
const linkOf = (key, value) => (value === '' ? {} : { [key]: value === 'none' ? null : Number(value) });
const bodyOf = draft => {
  const { session, dataset, ...rest } = draft;
  return { ...rest, ...linkOf('session_id', session), ...linkOf('dataset_id', dataset) };
};

function Choice({ coreApi, id, label, list, value, onChange, first, unlink }) {
  const option = c => <option key={c.id} value={c.id}>{c.name}{c.date ? ` (${coreApi.dates.formatDate(c.date)})` : ''}</option>;
  const suggested = list.filter(c => c.suggested);
  const others = list.filter(c => !c.suggested);
  return (
    <div>
      <label style={labelStyle} htmlFor={id}>{label}</label>
      <select id={id} style={inputStyle} value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{first}</option>
        {unlink && <option value="none">None (remove the link)</option>}
        {suggested.length > 0 && <optgroup label="Dated from the visit's start on">{suggested.map(option)}</optgroup>}
        {others.length > 0 && <optgroup label="Others">{others.map(option)}</optgroup>}
      </select>
    </div>
  );
}

function ExperimentData({ coreApi, data, canManage }) {
  const { experiment, lines } = data;
  const base = `/cryoem/experiments/${experiment.id}`;
  const [shown, setShown] = useState(null);
  const [choices, setChoices] = useState(null);
  const [openId, setOpenId] = coreApi.usePageState(`cryoem.experiments.openDataset.${experiment.id}`, null, v => v === null || Number.isInteger(v));
  const [drafts, setDrafts] = coreApi.usePageState(`cryoem.experiments.datasetDrafts.${experiment.id}`, {}, isMap);
  const [adding, setAdding] = coreApi.usePageState(`cryoem.experiments.newDataset.${experiment.id}`, null, isNew);
  const [bad, setBad] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const table = coreApi.useSortedRows((shown && shown.datasets) || [], COLUMNS, { rememberAs: 'cryoem.experiments.data', defaultSort: null });

  const load = useCallback(() => coreApi.api.get(`${base}/data`)
    .then(res => { setShown(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api, base]);
  useEffect(() => { load(); }, [load]);

  // the folders and datasets to link, asked for once a form needs them
  const needChoices = canManage && (adding !== null || openId !== null);
  useEffect(() => {
    if (!needChoices || choices) return;
    coreApi.api.get(`${base}/data-choices`).then(res => setChoices(res.data)).catch(err => setError(messageOf(err)));
  }, [coreApi.api, base, needChoices, choices]);

  const act = (sent, done) => {
    setError('');
    setBusy(true);
    sent.then(res => { setShown(res.data); if (done) done(res.data); })
      .catch(err => { setError(messageOf(err)); if (isStale(err)) load(); })
      .finally(() => setBusy(false));
  };
  const drop = id => setDrafts(all => { const rest = { ...all }; delete rest[id]; return rest; });
  const add = () => act(coreApi.api.post(`${base}/datasets`, bodyOf(adding)), res => {
    setAdding(null);
    setOpenId(res.datasets[res.datasets.length - 1].id);
  });

  if (!shown) return error ? <div style={styles.error} role="alert">{error}</div> : <div style={styles.hint}>Loading…</div>;
  const { may, fields } = shown;
  const sampleSelect = (id, value, onChange) => (
    <div>
      <label style={labelStyle} htmlFor={id}>Sample</label>
      <select id={id} style={inputStyle} value={value} onChange={e => onChange(e.target.value ? Number(e.target.value) : '')}>
        <option value="">Not of one sample</option>
        {lines.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
    </div>
  );
  const kindSelect = (id, value, onChange, disabled) => (
    <div>
      <label style={labelStyle} htmlFor={id}>Kind</label>
      <select id={id} style={inputStyle} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
        {KINDS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
  );

  function addForm() {
    const change = patch => setAdding({ ...adding, ...patch });
    return (
      <div style={styles.section}>
        <h4 style={styles.heading}>New dataset</h4>
        <div style={gridStyle}>
          {may.sessions && <Choice coreApi={coreApi} id="new-session" label="Incoming session folder" list={(choices && choices.sessions) || []}
            value={adding.session} first="None" onChange={v => change({ session: v })} />}
          {may.datasets && <Choice coreApi={coreApi} id="new-raw" label="Raw data dataset" list={(choices && choices.datasets) || []}
            value={adding.dataset} first="None, or found from the folder" onChange={v => change({ dataset: v })} />}
          {sampleSelect('new-sample', adding.line_id, v => change({ line_id: v }))}
          {kindSelect('new-kind', adding.kind, v => change({ kind: v }))}
          <div>
            <label style={labelStyle} htmlFor="new-label">Name</label>
            <input id="new-label" style={inputStyle} value={adding.label} placeholder="the folder's name" onChange={e => change({ label: e.target.value })} />
          </div>
        </div>
        {!may.sessions && !may.datasets && <div style={styles.hint}>Linking folders needs the EPU import or the Raw data right. You can still add a dataset by name and type its dates and values.</div>}
        <div style={styles.toolbar}>
          <button type="button" style={styles.button} disabled={busy} onClick={add}>{busy ? 'Working…' : 'Add'}</button>
          <button type="button" style={styles.smallButton} onClick={() => setAdding(null)}>Cancel</button>
        </div>
      </div>
    );
  }

  // what MFF's other records say
  function records(d) {
    const rows = [];
    if (d.session) rows.push(['Incoming folder', <span style={pathStyle}>{d.session.path}</span>]);
    if (d.dates.downloaded) rows.push(['First seen by MFF', coreApi.dates.formatDateTime(d.dates.downloaded)]);
    if (d.dates.newest) rows.push(['Newest file', coreApi.dates.formatDateTime(d.dates.newest)]);
    if (d.copy) rows.push(['Copied', `${[d.copy.started, d.copy.ended].filter(Boolean).map(d => coreApi.dates.formatDateTime(d)).join(' to ')}${d.copy.by ? ` by ${d.copy.by}` : ''}`]);
    if (d.raw) rows.push(['Raw data', <span style={pathStyle}>{d.raw.path}</span>]);
    d.exports.forEach((e, i) => rows.push([i ? '' : 'cryoSPARC', `${coreApi.dates.formatDateTime(e.at)}${e.by ? ` by ${e.by}` : ''}${e.project ? ` · ${[e.project, e.workspace].filter(Boolean).join(' ')}` : ''}`]));
    if (!rows.length) return <div style={styles.hint}>MFF has no record of this data. Type the dates below.</div>;
    return (
      <div>
        <table style={{ fontSize: '12px', borderSpacing: '0 2px' }}>
          <tbody>{rows.map(([label, value], i) => <tr key={i}><td style={{ paddingRight: '10px', verticalAlign: 'top', fontWeight: 'bold' }}>{label}</td><td>{value}</td></tr>)}</tbody>
        </table>
        {d.gone.length > 0 && <div style={styles.hint}>Part of this is no longer in MFF&apos;s records: it is shown as last read, on {coreApi.dates.formatDate(d.kept_at)}.</div>}
      </div>
    );
  }

  function panel(d) {
    const draft = (canManage && drafts[d.id]) || draftOf(d);
    const change = patch => setDrafts(all => ({ ...all, [d.id]: { ...draftOf(d), ...all[d.id], ...patch } }));
    const newer = !!drafts[d.id] && drafts[d.id].version !== d.version;
    const save = () => {
      if (Object.values(bad).some(Boolean)) { setError('A date is not complete.'); return; }
      act(coreApi.api.put(`${base}/datasets/${d.id}`, bodyOf(draft)), () => drop(d.id));
    };
    const remove = () => {
      if (!window.confirm(`Remove "${d.label}" from this experiment? What was typed of it is lost. The data themselves are not touched.`)) return;
      act(coreApi.api.delete(`${base}/datasets/${d.id}`), () => { drop(d.id); setOpenId(null); });
    };
    return (
      <div>
        {records(d)}
        <div style={gridStyle}>
          <div>
            <label style={labelStyle} htmlFor={`ds-${d.id}-label`}>Name</label>
            <input id={`ds-${d.id}-label`} style={inputStyle} value={draft.label} disabled={!canManage} onChange={e => change({ label: e.target.value })} />
          </div>
          {canManage ? sampleSelect(`ds-${d.id}-sample`, draft.line_id, v => change({ line_id: v })) : null}
          {kindSelect(`ds-${d.id}-kind`, draft.kind, v => change({ kind: v }), !canManage)}
          {canManage && may.sessions && <Choice coreApi={coreApi} id={`ds-${d.id}-session`} label="Incoming session folder" list={(choices && choices.sessions) || []}
            value={draft.session} first={d.linked.session ? 'As it is' : 'None'} unlink={d.linked.session} onChange={v => change({ session: v })} />}
          {canManage && may.datasets && <Choice coreApi={coreApi} id={`ds-${d.id}-raw`} label="Raw data dataset" list={(choices && choices.datasets) || []}
            value={draft.dataset} first={d.linked.dataset ? 'As it is' : 'Found from the folder'} unlink={d.linked.dataset} onChange={v => change({ dataset: v })} />}
        </div>
        <div style={styles.hint}><coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="typed_dates">Dates typed over what MFF recorded</coreApi.ui.HelpTip></div>
        <div style={gridStyle}>
          {TYPED.map(([key, label]) => (
            <div key={key}>
              <label style={labelStyle} htmlFor={`ds-${d.id}-${key}`}>{label}</label>
              <Day coreApi={coreApi} id={`ds-${d.id}-${key}`} value={draft[key]} disabled={!canManage} style={inputStyle}
                onChange={value => change({ [key]: value })} onBad={value => setBad(all => ({ ...all, [key]: value }))} />
            </div>
          ))}
        </div>
        <h4 style={styles.heading}>Data collection</h4>
        <div style={styles.toolbar}>
          {canManage && may.datasets && d.raw && (
            <button type="button" style={styles.smallButton} disabled={busy} onClick={() => act(coreApi.api.post(`${base}/datasets/${d.id}/read`))}>Read values from the files</button>
          )}
          {d.read_at && <span style={styles.hint}>Read from the files on {coreApi.dates.formatDateTime(d.read_at)}.</span>}
        </div>
        {d.read_problems.length > 0 && <div style={styles.hint}>Not read: {d.read_problems.join(' ')}</div>}
        <div style={gridStyle}>
          {fields.filter(f => !f.tomo || draft.kind === 'tomo').map(f => {
            const value = d.values[f.key] || { read: '', source: '' };
            const typed = draft.values[f.key] || '';
            return (
              <div key={f.key}>
                <label style={labelStyle} htmlFor={`ds-${d.id}-${f.key}`}>{f.label}{f.unit ? ` (${f.unit})` : ''}</label>
                <input id={`ds-${d.id}-${f.key}`} style={inputStyle} value={canManage ? typed : value.value || ''} placeholder={value.read || ''}
                  disabled={!canManage} onChange={e => change({ values: { ...draft.values, [f.key]: e.target.value } })} />
                {value.read && !typed && <div style={styles.hint}>{canManage ? `${value.read}, ` : ''}from {value.status === 'recorded' ? value.source : 'the files'}</div>}
                {value.read && typed && typed !== value.read && <div style={styles.hint}>The files say {value.read}.</div>}
              </div>
            );
          })}
        </div>
        {canManage && (
          <div style={styles.toolbar}>
            <button type="button" style={styles.button} disabled={busy || !drafts[d.id]} onClick={save}>Save</button>
            {drafts[d.id] && <button type="button" style={styles.smallButton} onClick={() => { drop(d.id); setBad({}); }}>{newer ? 'Load the saved one' : 'Undo changes'}</button>}
            <span style={{ flex: 1 }} />
            <button type="button" style={{ ...styles.smallButton, color: 'var(--danger)' }} onClick={remove}>Remove dataset</button>
          </div>
        )}
      </div>
    );
  }

  const cell = (d, typed, auto) => (d[typed]
    ? <span>{coreApi.dates.formatDate(d[typed])} <span style={styles.hint}>typed</span></span>
    : coreApi.dates.formatDateTime(d.dates[auto]));

  return (
    <div>
      <div style={styles.toolbar}>
        {canManage && adding === null && <button type="button" style={styles.button} onClick={() => setAdding(EMPTY)}>+ Add dataset</button>}
      </div>
      {error && <div style={styles.error} role="alert">{error}</div>}
      {canManage && adding !== null && addForm()}
      {!shown.datasets.length ? <div style={styles.hint}>No dataset yet.</div> : (
        <div style={styles.scroll}>
          <table style={styles.table} aria-label="Datasets">
            <thead>
              <tr>
                {HEADS.map(([column, label]) => (
                  <coreApi.ui.SortHeader key={column} table={table} column={column} label={label} style={styles.th}>
                    {TIPS[column] ? <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey={TIPS[column]}>{label}</coreApi.ui.HelpTip> : label}
                  </coreApi.ui.SortHeader>
                ))}
                <th style={styles.th}></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(d => (
                <React.Fragment key={d.id}>
                  <tr>
                    <td style={styles.td}>{d.can_see ? d.label : 'A dataset'}</td>
                    <td style={styles.td}>{d.sample}</td>
                    <td style={styles.td}>{wordOf(KINDS, d.kind)}</td>
                    <td style={styles.td}>{cell(d, 'downloaded_on', 'downloaded')}</td>
                    <td style={styles.td}>{cell(d, 'copied_on', 'copied')}</td>
                    <td style={styles.td}>{cell(d, 'exported_on', 'exported')}</td>
                    <td style={styles.td}>
                      {d.can_see && (
                        <button type="button" style={styles.smallButton} aria-expanded={openId === d.id}
                          onClick={() => { setOpenId(openId === d.id ? null : d.id); setBad({}); }}>
                          {openId === d.id ? 'Close' : 'Details'}
                        </button>
                      )}
                      {drafts[d.id] && <span style={styles.hint}> not saved</span>}
                    </td>
                  </tr>
                  {openId === d.id && d.can_see && <tr><td style={{ ...styles.td, backgroundColor: 'var(--surface-alt)' }} colSpan={HEADS.length + 1}>{panel(d)}</td></tr>}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default ExperimentData;
