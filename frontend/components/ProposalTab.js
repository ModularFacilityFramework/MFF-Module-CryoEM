// BAG time-request proposals: helps write the Northern cryo-EM BAG form
// (the template is backend/templates/bag-form.docx). A user keeps drafts of
// their own proposals, fills in the form's questions, saves, and exports the
// filled form as .docx. Experimental first step - plain text answers only
// (no images yet; attach the atlas / micrographs to the exported file).
//
// Page state (kept per user across leaving and reloading, via
// usePageState): which proposal is open and the unsaved form draft.
import React, { useEffect, useState } from 'react';
import { usePageState } from '../usePageState';

// Same sections as backend/utils/proposalDocx.js SECTIONS (key = column name).
// `hint` is the guidance printed on the form itself.
const SECTIONS = [
  { key: 'nature_of_sample', label: 'Nature of sample', rows: 4, fromSample: true },
  { key: 'atlas_screening', label: 'Atlas and screening micrograph', rows: 3,
    hint: 'The bare minimum to request time is an atlas and a screening micrograph showing particles/cells. Describe them here and attach the images to the exported form.' },
  { key: 'preliminary_data', label: 'Preliminary processed data', rows: 4,
    hint: 'Ideally 2D classes/tomograms, Rosenthal-Henderson plots or maps - routinely generated during sample optimisation.' },
  { key: 'pixel_size', label: 'Requested pixel size', rows: 1 },
  { key: 'collection_request', label: 'Particles / micrographs (single-particle) or tomograms', rows: 3,
    hint: 'If doing single-particle analysis provide number of particles per grids and requested number of micrographs OR if doing tomography provide requested number of tomograms.' },
  { key: 'number_of_samples', label: 'Number of samples', rows: 1 },
  { key: 'grid_type', label: 'Grid type', rows: 1 }
];

const EMPTY_DRAFT = SECTIONS.reduce((d, s) => ({ ...d, [s.key]: '' }), { title: '' });

function proposalToDraft(p) {
  return SECTIONS.reduce((d, s) => ({ ...d, [s.key]: p[s.key] || '' }), { title: p.title || '' });
}

function sampleSummary(s) {
  const parts = [s.acronym];
  if (s.composition_summary) parts.push(s.composition_summary);
  if (s.nomenclature) parts.push(s.nomenclature + (s.stoichiometry_code ? ` (${s.stoichiometry_code})` : ''));
  if (s.symmetry) parts.push(`symmetry ${s.symmetry}`);
  if (s.assembly_size_angstrom) parts.push(`${s.assembly_size_angstrom} Å`);
  if (s.concentration_amount) parts.push(`${s.concentration_amount} ${s.concentration_unit}`);
  if (s.buffer_description) parts.push(`buffer: ${s.buffer_description}${s.ph ? `, pH ${s.ph}` : ''}`);
  return parts.join(' - ');
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportFilename(title) {
  const slug = String(title || 'proposal').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'proposal';
  return `BAG_time_request_${slug}.docx`;
}

// styles - values per docs/MFF-Core_module-ui-guide.md (same as SampleTab.js)
const panelStyle = { backgroundColor: '#ffffff', padding: '20px', border: '1px solid #dee2e6', borderRadius: '4px', marginBottom: '20px' };
const wrapperStyle = { border: '1px solid #ddd', borderRadius: '4px', overflow: 'auto' };
const tableStyle = { width: '100%', borderCollapse: 'collapse' };
const theadStyle = { backgroundColor: '#f8f9fa' };
const thStyle = { padding: '12px', textAlign: 'left', borderBottom: '1px solid #ddd', fontSize: '13px' };
const tdStyle = { padding: '12px', textAlign: 'left', borderBottom: '1px solid #eee', fontSize: '13px' };
const loadingStyle = { textAlign: 'center', padding: '20px' };
const errorStyle = { textAlign: 'center', padding: '20px', color: 'red', backgroundColor: '#ffeeee', borderRadius: '4px', margin: '10px 0' };
const emptyStyle = { padding: '20px', color: '#999', fontStyle: 'italic', border: '1px solid #ddd', borderRadius: '4px' };
const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px', marginTop: '14px' };
const inputStyle = { width: '100%', padding: '6px 8px', fontSize: '13px', border: '1px solid #ddd', borderRadius: '4px', boxSizing: 'border-box' };
const hintTextStyle = { fontSize: '11px', color: '#999', marginTop: '2px' };
const introStyle = { fontSize: '12px', color: '#555', backgroundColor: '#f8f9fa', border: '1px solid #dee2e6', borderRadius: '4px', padding: '10px 12px', marginBottom: '16px' };
const savedChipStyle = { display: 'inline-block', padding: '2px 6px', margin: '0 0 0 4px', borderRadius: '3px', fontSize: '11px', color: 'white', backgroundColor: '#28a745' };

function btnStyle(color) {
  return { padding: '5px 10px', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: color, marginRight: '6px' };
}

function ProposalTab({ coreApi }) {
  const { api } = coreApi;
  const [proposals, setProposals] = useState(null);
  const [samples, setSamples] = useState([]);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [sampleChoice, setSampleChoice] = useState('');

  // Kept across leaving the tab and reloading, per user: which proposal is
  // open (null | 'new' | proposal id) and the form draft being typed.
  const [editing, setEditing, resetEditing] = usePageState(
    coreApi, 'proposal.editing', null, v => v === null || v === 'new' || typeof v === 'number'
  );
  const [draft, setDraft, resetDraft] = usePageState(
    coreApi, 'proposal.draft', EMPTY_DRAFT, v => v !== null && typeof v === 'object' && typeof v.title === 'string'
  );

  function fetchProposals() {
    return api.get('/cryoem/proposals').then(res => res.data);
  }

  useEffect(() => {
    fetchProposals().then(setProposals).catch(err => setError(err.message));
    // the Sample tab's samples, for "fill from a sample" (not essential - ignore failures)
    api.get('/cryoem/samples')
      .then(res => setSamples([...res.data].sort((a, b) => String(a.acronym).localeCompare(String(b.acronym), undefined, { sensitivity: 'base' }))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  // A restored edit of a proposal that has since been deleted: drop it quietly.
  useEffect(() => {
    if (proposals && editing !== null && editing !== 'new' && !proposals.some(p => p.id === editing)) {
      resetEditing();
      resetDraft();
    }
  }, [proposals, editing, resetEditing, resetDraft]);

  function startNew() {
    resetDraft();
    setFormError('');
    setSavedNote(false);
    setEditing('new');
  }
  function startEdit(p) {
    setDraft(proposalToDraft(p));
    setFormError('');
    setSavedNote(false);
    setEditing(p.id);
  }
  function closeEditor() {
    resetEditing();
    resetDraft();
    setSampleChoice('');
  }

  // Saves the draft; resolves to the saved proposal's id. The list is
  // refreshed before `editing` changes so the stale-selection check above
  // never sees an id that is not in the list yet.
  function save() {
    if (!draft.title.trim()) {
      setFormError('A title is required (it is only for finding this draft again - it is not printed on the form).');
      return Promise.resolve(null);
    }
    setBusy(true);
    setFormError('');
    const request = editing === 'new' ? api.post('/cryoem/proposals', draft) : api.put(`/cryoem/proposals/${editing}`, draft);
    return request
      .then(res => fetchProposals().then(list => {
        setProposals(list);
        setEditing(res.data.id);
        setSavedNote(true);
        return res.data.id;
      }))
      .catch(err => { setFormError(err.response?.data?.error || err.message); return null; })
      .finally(() => setBusy(false));
  }

  function exportDocx(id, title) {
    setBusy(true);
    setFormError('');
    return api.get(`/cryoem/proposals/${id}/export`, { responseType: 'blob' })
      .then(res => downloadBlob(res.data, exportFilename(title)))
      .catch(err => setFormError(err.response?.data?.error || err.message || 'Export failed'))
      .finally(() => setBusy(false));
  }

  function saveAndExport() {
    save().then(id => { if (id) exportDocx(id, draft.title); });
  }

  function remove(p) {
    if (!window.confirm(`Delete the proposal "${p.title}"? This cannot be undone.`)) return;
    api.delete(`/cryoem/proposals/${p.id}`)
      .then(() => fetchProposals())
      .then(setProposals)
      .catch(err => setError(err.response?.data?.error || err.message));
  }

  function insertSample() {
    const sample = samples.find(s => String(s.id) === sampleChoice);
    if (!sample) return;
    setDraft(d => ({ ...d, nature_of_sample: d.nature_of_sample ? `${d.nature_of_sample}\n${sampleSummary(sample)}` : sampleSummary(sample) }));
    setSavedNote(false);
  }

  function setField(key, value) {
    setDraft(d => ({ ...d, [key]: value }));
    setSavedNote(false);
  }

  if (error) return <div style={errorStyle}>{error}</div>;
  if (proposals === null) return <div style={loadingStyle}>Loading...</div>;

  if (editing !== null) {
    return (
      <div style={panelStyle}>
        <div style={introStyle}>
          Northern cryo-EM BAG time request. Time at eBIC is to be used for samples that have been optimised on the
          feeder microscopes in the BAG. Priority goes to those who have reported on previously allocated time, whose
          samples are demonstrably excellent, and who have not requested time recently. Your answers are saved as a
          draft you can come back to; "Save and export" produces the filled form as a Word file.
        </div>
        {formError && <div style={errorStyle}>{formError}</div>}

        <label style={{ ...labelStyle, marginTop: 0 }}>Proposal title (for your own reference)</label>
        <input style={inputStyle} value={draft.title} onChange={e => setField('title', e.target.value)} />

        {SECTIONS.map(s => (
          <div key={s.key}>
            <label style={labelStyle}>{s.label}</label>
            {s.hint && <div style={{ ...hintTextStyle, marginBottom: '4px' }}>{s.hint}</div>}
            {s.fromSample && samples.length > 0 && (
              <div style={{ marginBottom: '6px' }}>
                <select style={{ ...inputStyle, width: 'auto', maxWidth: '70%', marginRight: '6px' }} value={sampleChoice} onChange={e => setSampleChoice(e.target.value)}>
                  <option value="">Add details from a sample in the Sample tab…</option>
                  {samples.map(sm => <option key={sm.id} value={sm.id}>{sm.acronym}</option>)}
                </select>
                <button type="button" style={btnStyle('#6c757d')} onClick={insertSample} disabled={!sampleChoice}>Insert</button>
              </div>
            )}
            <textarea style={{ ...inputStyle, minHeight: `${Math.max(1, s.rows) * 22 + 14}px` }} value={draft[s.key]}
              onChange={e => setField(s.key, e.target.value)} />
          </div>
        ))}

        <div style={{ marginTop: '16px' }}>
          <button type="button" style={btnStyle('#007bff')} onClick={save} disabled={busy}>{busy ? 'Working...' : 'Save draft'}</button>
          <button type="button" style={btnStyle('#28a745')} onClick={saveAndExport} disabled={busy}>Save and export .docx</button>
          <button type="button" style={btnStyle('#6c757d')} onClick={closeEditor} disabled={busy}>Close</button>
          {savedNote && <span style={savedChipStyle}>Saved</span>}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ marginBottom: '16px' }}>
        <button type="button" style={btnStyle('#28a745')} onClick={startNew}>+ New proposal</button>
      </div>
      {proposals.length === 0 ? (
        <div style={emptyStyle}>No proposals yet. A proposal follows the Northern cryo-EM BAG time request form.</div>
      ) : (
        <div style={wrapperStyle}>
          <table style={tableStyle}>
            <thead style={theadStyle}>
              <tr>
                <th style={thStyle}>Title</th>
                <th style={thStyle}>Last edited</th>
                <th style={thStyle}></th>
              </tr>
            </thead>
            <tbody>
              {proposals.map(p => (
                <tr key={p.id}>
                  <td style={tdStyle}>{p.title}</td>
                  <td style={tdStyle}>{new Date(p.updated_at).toLocaleString()}</td>
                  <td style={tdStyle}>
                    <button type="button" style={btnStyle('#007bff')} onClick={() => startEdit(p)}>Edit</button>
                    <button type="button" style={btnStyle('#28a745')} onClick={() => exportDocx(p.id, p.title)} disabled={busy}>Export .docx</button>
                    <button type="button" style={btnStyle('#dc3545')} onClick={() => remove(p)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default ProposalTab;
