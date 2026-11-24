// BAG time-request proposals: helps write the Northern cryo-EM BAG form
// (the template is backend/templates/bag-form.docx). A user keeps drafts of
// their own proposals, fills in the form's questions, saves, and exports the
// filled form as .docx. Experimental: plain text answers, plus pictures (atlas,
// screening micrographs, 2D classes, 3D maps) added by choosing files, dropping
// them, or pasting from the clipboard (Ctrl+V).
//
// Page state (kept per user across leaving and reloading, via
// usePageState): which proposal is open and the unsaved form draft (text
// only). The pictures are NOT page state: they are stored on the server with
// the proposal the moment they are added, and listed again from there.
import React, { useEffect, useRef, useState } from 'react';
import { usePageState } from '../usePageState';

// Same sections as backend/utils/proposalDocx.js SECTIONS (key = column name).
// `hint` is the guidance printed on the form itself.
const SECTIONS = [
  { key: 'nature_of_sample', label: 'Nature of sample', rows: 4, fromSample: true },
  { key: 'atlas_screening', label: 'Atlas and screening micrograph', rows: 3,
    hint: 'The bare minimum to request time is an atlas and a screening micrograph showing particles/cells. Describe them here; add the pictures below.' },
  { key: 'preliminary_data', label: 'Preliminary processed data', rows: 4,
    hint: 'Ideally 2D classes/tomograms, Rosenthal-Henderson plots or maps - routinely generated during sample optimisation. Add the pictures in the boxes below.' },
  { key: 'pixel_size', label: 'Requested pixel size', rows: 1 },
  { key: 'collection_request', label: 'Particles / micrographs (single-particle) or tomograms', rows: 3,
    hint: 'If doing single-particle analysis provide number of particles per grids and requested number of micrographs OR if doing tomography provide requested number of tomograms.' },
  { key: 'number_of_samples', label: 'Number of samples', rows: 1 },
  { key: 'grid_type', label: 'Grid type', rows: 1 }
];

// Safety declaration (eBIC / Diamond) and the particle details - saved with the proposal
const SAFETY_FIELDS = [
  { key: 'protein_acronym', label: 'Protein acronym' },
  { key: 'protein_function', label: 'Function' },
  { key: 'expression_organism', label: 'Expression organism' }
];

// Point groups RELION / cryoSPARC accept: C1 (default), Cn, Dn (n chosen), T, O, I
const SYMMETRY_TYPES = [
  { value: 'C1', label: 'C1 (no symmetry)' },
  { value: 'Cn', label: 'Cn (cyclic, n-fold)' },
  { value: 'Dn', label: 'Dn (dihedral)' },
  { value: 'T', label: 'T (tetrahedral)' },
  { value: 'O', label: 'O (octahedral)' },
  { value: 'I', label: 'I (icosahedral)' }
];

// Picture sections: key = server-side section name
const IMAGE_BOXES = {
  atlas: { label: 'Atlas', hint: 'Optional if you add screening micrographs, 2D classes or 3D maps.' },
  micrograph: { label: 'Screening micrographs' },
  class2d: { label: '2D classes' },
  map3d: { label: '3D maps' }
};

const EMPTY_DRAFT = {
  applicant_user_id: '', // core user id; job status and group are prefilled from core, editable
  applicant_job_position: '',
  applicant_group: '',
  ...SECTIONS.reduce((d, s) => ({ ...d, [s.key]: '' }), { title: '' }),
  ...SAFETY_FIELDS.reduce((d, f) => ({ ...d, [f.key]: '' }), {}),
  particle_size_angstrom: '',
  particle_mass_kda: '',
  symmetry_type: 'C1',
  symmetry_n: ''
};

function splitSymmetry(sym) {
  const m = /^([CD])(\d+)$/.exec(sym || '');
  if (!m) return ['T', 'O', 'I'].includes(sym) ? { symmetry_type: sym, symmetry_n: '' } : { symmetry_type: 'C1', symmetry_n: '' };
  if (m[1] === 'C' && m[2] === '1') return { symmetry_type: 'C1', symmetry_n: '' };
  return { symmetry_type: `${m[1]}n`, symmetry_n: m[2] };
}

function proposalToDraft(p) {
  const draft = { ...EMPTY_DRAFT, title: p.title || '', ...splitSymmetry(p.symmetry) };
  for (const s of SECTIONS) draft[s.key] = p[s.key] || '';
  for (const f of SAFETY_FIELDS) draft[f.key] = p[f.key] || '';
  draft.applicant_user_id = p.applicant_user_id == null ? '' : Number(p.applicant_user_id);
  draft.applicant_job_position = p.applicant_job_position || '';
  draft.applicant_group = p.applicant_group || '';
  draft.particle_size_angstrom = p.particle_size_angstrom == null ? '' : String(p.particle_size_angstrom);
  draft.particle_mass_kda = p.particle_mass_kda == null ? '' : String(p.particle_mass_kda);
  return draft;
}

// Draft -> request body (symmetry as one string, e.g. "D7"); null when Cn/Dn has no valid n
function draftToBody(draft) {
  const { symmetry_type: type, symmetry_n: n, ...rest } = draft;
  let symmetry = type;
  if (type === 'Cn' || type === 'Dn') {
    const num = Number(n);
    if (!Number.isInteger(num) || num < 2 || num > 99) return null;
    symmetry = `${type[0]}${num}`;
  }
  return { ...rest, symmetry };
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

const thumbStyle = { position: 'relative', display: 'inline-block', margin: '0 8px 8px 0', border: '1px solid #ddd', borderRadius: '4px', padding: '4px', backgroundColor: '#fff', verticalAlign: 'top' };
const thumbImgStyle = { display: 'block', maxWidth: '160px', maxHeight: '120px' };
const dropZoneStyle = { border: '2px dashed #bbb', borderRadius: '4px', padding: '10px', fontSize: '12px', color: '#555', backgroundColor: '#fafafa', outlineColor: '#007bff' };
const warnStyle = { fontSize: '12px', color: '#856404', backgroundColor: '#fff3cd', border: '1px solid #ffeeba', borderRadius: '4px', padding: '6px 10px', marginBottom: '6px' };

// One stored picture. The server only serves pictures to the signed-in owner,
// so it is fetched through coreApi.api and shown from a blob URL.
function ImageThumb({ api, proposalId, image, onRemove, disabled }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let alive = true;
    let objectUrl = null;
    api.get(`/cryoem/proposals/${proposalId}/images/${image.id}`, { responseType: 'blob' })
      .then(res => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(res.data);
        setUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, proposalId, image.id]);

  return (
    <div style={thumbStyle}>
      {url ? <img src={url} alt={image.filename} title={image.filename} style={thumbImgStyle} />
        : <div style={{ ...thumbImgStyle, width: '120px', height: '80px', color: '#999', fontSize: '11px' }}>Loading...</div>}
      <div style={{ fontSize: '10px', color: '#777', maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {image.filename} ({image.width_px}x{image.height_px})
      </div>
      <button type="button" style={{ ...btnStyle('#dc3545'), marginTop: '4px', marginRight: 0 }} onClick={() => onRemove(image)} disabled={disabled}>Remove</button>
    </div>
  );
}

// A picture section: its stored pictures, plus one box that takes pictures by
// choosing files, dropping them, or Ctrl+V after clicking the box.
function ImageBox({ api, proposalId, label, hint, images, onAdd, onRemove, busy }) {
  const [over, setOver] = useState(false);

  function onPaste(e) {
    const files = [];
    for (const item of Array.from(e.clipboardData?.items || [])) {
      if (item.kind === 'file' && /^image\//.test(item.type)) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      onAdd(files);
    }
  }

  return (
    <div>
      <label style={labelStyle}>{label}</label>
      {hint && <div style={{ ...hintTextStyle, marginBottom: '4px' }}>{hint}</div>}
      {images.length > 0 && (
        <div style={{ marginBottom: '4px' }}>
          {images.map(img => <ImageThumb key={img.id} api={api} proposalId={proposalId} image={img} onRemove={onRemove} disabled={busy} />)}
        </div>
      )}
      <div
        tabIndex={0}
        style={{ ...dropZoneStyle, ...(over ? { borderColor: '#007bff', backgroundColor: '#eef6ff' } : {}) }}
        onPaste={onPaste}
        onDragOver={e => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); onAdd(e.dataTransfer.files); }}
      >
        <div style={{ marginBottom: '6px' }}>Click here and press Ctrl+V to paste an image, drop image files here, or choose files:</div>
        <input
          type="file"
          accept="image/png,image/jpeg,image/gif"
          multiple
          disabled={busy}
          onChange={e => { const files = Array.from(e.target.files); e.target.value = ''; if (files.length) onAdd(files); }}
        />
      </div>
    </div>
  );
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
  const [applicants, setApplicants] = useState(null); // { currentUserId, users, jobPositions, groups } from core
  const [images, setImages] = useState([]); // server-side pictures of the open proposal
  const imageLoadSeq = useRef(0);

  // Kept across leaving the tab and reloading, per user: which proposal is
  // open (null | 'new' | proposal id) and the form draft being typed.
  const [editing, setEditing, resetEditing] = usePageState(
    coreApi, 'proposal.editing', null, v => v === null || v === 'new' || typeof v === 'number'
  );
  const [storedDraft, setDraft, resetDraft] = usePageState(
    coreApi, 'proposal.draft', EMPTY_DRAFT, v => v !== null && typeof v === 'object' && typeof v.title === 'string'
  );
  // a draft saved by an older version of this page lacks the newer fields
  const draft = { ...EMPTY_DRAFT, ...storedDraft };

  function fetchProposals() {
    return api.get('/cryoem/proposals').then(res => res.data);
  }

  useEffect(() => {
    fetchProposals().then(setProposals).catch(err => setError(err.message));
    // who can be the applicant, with job position and group (from core) - not essential
    api.get('/cryoem/applicants').then(res => setApplicants(res.data)).catch(() => setApplicants({ currentUserId: null, users: [], jobPositions: [], groups: [] }));
    // the Sample tab's samples, for "fill from a sample" (not essential - ignore failures)
    api.get('/cryoem/samples')
      .then(res => setSamples([...res.data].sort((a, b) => String(a.acronym).localeCompare(String(b.acronym), undefined, { sensitivity: 'base' }))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  // A new proposal starts with the logged-in user as the applicant.
  useEffect(() => {
    if (!applicants || editing !== 'new' || storedDraft.applicant_user_id) return;
    const me = applicants.users.find(u => u.id === applicants.currentUserId);
    if (me) setDraft(d => ({ ...d, applicant_user_id: me.id, applicant_job_position: me.job_position || '', applicant_group: me.group || '' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicants, editing]);

  // The open proposal's pictures live on the server: list them again whenever
  // another proposal is opened (or the page is reloaded with one open).
  function loadImages(id) {
    const seq = ++imageLoadSeq.current;
    return api.get(`/cryoem/proposals/${id}/images`)
      .then(res => { if (seq === imageLoadSeq.current) setImages(res.data); })
      .catch(() => { if (seq === imageLoadSeq.current) setImages([]); });
  }
  useEffect(() => {
    if (typeof editing === 'number') loadImages(editing);
    else { imageLoadSeq.current += 1; setImages([]); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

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
    const body = draftToBody(draft);
    if (!body) {
      setFormError('Enter n for the Cn / Dn symmetry (a whole number from 2 to 99), or choose C1.');
      return Promise.resolve(null);
    }
    setBusy(true);
    setFormError('');
    const request = editing === 'new' ? api.post('/cryoem/proposals', body) : api.put(`/cryoem/proposals/${editing}`, body);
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

  // Pictures: stored on the server straight away. A proposal that has not
  // been saved yet is saved first (the pictures belong to it).
  async function addImages(section, files) {
    const list = Array.from(files || []).filter(f => /^image\//.test(f.type));
    if (!list.length) { setFormError('No image found - choose PNG, JPEG or GIF files, or paste a screenshot.'); return; }
    let id = editing;
    if (id === 'new') {
      id = await save();
      if (!id) return;
    }
    setBusy(true);
    setFormError('');
    const problems = [];
    for (const file of list) {
      if (file.size > 8 * 1024 * 1024) { problems.push(`${file.name || 'image'}: larger than 8 MB`); continue; }
      const ext = file.type === 'image/jpeg' ? 'jpg' : file.type.replace('image/', '');
      const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${Date.now()}.${ext}`;
      try {
        await api.post(`/cryoem/proposals/${id}/images`, file, {
          params: { section, name },
          headers: { 'Content-Type': file.type || 'application/octet-stream' }
        });
      } catch (err) {
        problems.push(`${name}: ${err.response?.data?.error || err.message}`);
      }
    }
    await loadImages(id);
    if (problems.length) setFormError(problems.join(' / '));
    setBusy(false);
  }

  function removeImage(image) {
    api.delete(`/cryoem/proposals/${editing}/images/${image.id}`)
      .then(() => setImages(list => list.filter(i => i.id !== image.id)))
      .catch(err => setFormError(err.response?.data?.error || err.message));
  }

  // Picking an applicant fills job status and group from core (editable afterwards).
  function pickApplicant(value) {
    const user = applicants && applicants.users.find(u => String(u.id) === value);
    setDraft(d => ({
      ...d,
      applicant_user_id: user ? user.id : '',
      applicant_job_position: user ? user.job_position || '' : '',
      applicant_group: user ? user.group || '' : ''
    }));
    setSavedNote(false);
  }

  function setField(key, value) {
    setDraft(d => ({ ...d, [key]: value }));
    setSavedNote(false);
  }

  const noPictures = images.length === 0;

  function textSection(key) {
    const s = SECTIONS.find(sec => sec.key === key);
    return (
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
    );
  }

  function imageBox(section) {
    return (
      <ImageBox
        key={section}
        api={api}
        proposalId={editing}
        label={IMAGE_BOXES[section].label}
        hint={IMAGE_BOXES[section].hint}
        images={images.filter(i => i.section === section)}
        onAdd={files => addImages(section, files)}
        onRemove={removeImage}
        busy={busy}
      />
    );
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

        <div style={{ ...hintTextStyle, marginTop: '14px', marginBottom: 0 }}>
          Applicant - printed under "Nature of sample". Job status and group are filled in from the user's record; change them if they are missing or out of date.
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <div style={{ flex: '2 1 260px' }}>
            <label style={{ ...labelStyle, marginTop: '4px' }}>Applicant</label>
            <select style={inputStyle} value={draft.applicant_user_id} onChange={e => pickApplicant(e.target.value)} disabled={!applicants}>
              <option value="">{applicants ? 'Choose a person…' : 'Loading…'}</option>
              {applicants && applicants.users.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}
            </select>
          </div>
          <div style={{ flex: '1 1 160px' }}>
            <label style={{ ...labelStyle, marginTop: '4px' }}>Job status</label>
            <input style={inputStyle} list="cryoem-job-positions" value={draft.applicant_job_position} onChange={e => setField('applicant_job_position', e.target.value)} placeholder="PI, PhD, postdoc…" />
            <datalist id="cryoem-job-positions">{applicants && applicants.jobPositions.map(j => <option key={j} value={j} />)}</datalist>
          </div>
          <div style={{ flex: '1 1 200px' }}>
            <label style={{ ...labelStyle, marginTop: '4px' }}>Group</label>
            <input style={inputStyle} list="cryoem-groups" value={draft.applicant_group} onChange={e => setField('applicant_group', e.target.value)} />
            <datalist id="cryoem-groups">{applicants && applicants.groups.map(g => <option key={g} value={g} />)}</datalist>
          </div>
        </div>

        <div style={{ ...hintTextStyle, marginTop: '14px', marginBottom: 0 }}>
          Safety declaration (eBIC / Diamond) - printed under "Nature of sample"
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {SAFETY_FIELDS.map(f => (
            <div key={f.key} style={{ flex: f.key === 'protein_function' ? '2 1 260px' : '1 1 160px' }}>
              <label style={{ ...labelStyle, marginTop: '4px' }}>{f.label}</label>
              <input style={inputStyle} value={draft[f.key]} onChange={e => setField(f.key, e.target.value)} />
            </div>
          ))}
        </div>

        {textSection('nature_of_sample')}

        {textSection('atlas_screening')}
        {noPictures && (
          <div style={{ ...warnStyle, marginTop: '6px' }}>
            No pictures yet. The facility asks for at least an atlas and a screening micrograph (the atlas is optional
            when you provide micrographs, 2D classes or 3D maps).
          </div>
        )}
        {imageBox('atlas')}
        {imageBox('micrograph')}

        {textSection('preliminary_data')}
        {imageBox('class2d')}

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 140px' }}>
            <label style={labelStyle}>Particle size (Å)</label>
            <input style={inputStyle} inputMode="decimal" value={draft.particle_size_angstrom} onChange={e => setField('particle_size_angstrom', e.target.value)} />
          </div>
          <div style={{ flex: '1 1 140px' }}>
            <label style={labelStyle}>Particle mass (kDa)</label>
            <input style={inputStyle} inputMode="decimal" value={draft.particle_mass_kda} onChange={e => setField('particle_mass_kda', e.target.value)} />
          </div>
          <div style={{ flex: '1 1 180px' }}>
            <label style={labelStyle}>Symmetry</label>
            <select style={inputStyle} value={draft.symmetry_type} onChange={e => setField('symmetry_type', e.target.value)}>
              {SYMMETRY_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
          {(draft.symmetry_type === 'Cn' || draft.symmetry_type === 'Dn') && (
            <div style={{ flex: '0 1 90px' }}>
              <label style={labelStyle}>n</label>
              <input style={inputStyle} type="number" min="2" max="99" step="1" value={draft.symmetry_n} onChange={e => setField('symmetry_n', e.target.value)} />
            </div>
          )}
        </div>

        {imageBox('map3d')}

        {['pixel_size', 'collection_request', 'number_of_samples', 'grid_type'].map(textSection)}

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
