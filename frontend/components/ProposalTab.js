// The "eBIC sample proposal" form of the Forms page (FormsTab.js draws the list
// through `list`). It helps write the Northern cryo-EM BAG form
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
import ImageBox from './ImageBox';
import { downloadBlob } from '../download';
import {
  CreateTask, MoveField, NewRecordProject, ReadOnlyNote, WarningNote, WriteButton,
  isReadOnly, movedMessage, pageScope, refreshTabs, useEarlierDraft
} from '../projects';

// Same sections as backend/utils/proposalDocx.js SECTIONS (key = column name).
// `hint` is the guidance printed on the form itself.
const SECTIONS = [
  { key: 'nature_of_sample', label: 'Nature of sample', rows: 4, fromSample: true },
  { key: 'pixel_size', label: 'Requested pixel size', rows: 1 },
  { key: 'collection_request', label: 'Particles / micrographs (single-particle) or tomograms', rows: 3,
    hint: 'Single-particle: particles per micrograph and number of micrographs. Tomography: number of tomograms.' },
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

// Short values of the "particles / micrographs / tomograms" question
// (the form says "per grids"; the user chose "per micrograph"; the column is still particles_per_grid)
const COLLECTION_FIELDS = [
  { key: 'particles_per_grid', label: 'Number of particles per micrograph' },
  { key: 'micrographs_requested', label: 'Requested number of micrographs' },
  { key: 'tomograms_requested', label: 'Requested number of tomograms' }
];

// Grid type menus (same values as backend/utils/proposalDocx.js GRID_OPTIONS)
const GRID_MENUS = [
  { key: 'grid_foil', label: 'Grid', options: ['Quantifoil', 'UltrAuFoil'] },
  { key: 'grid_metal', label: 'Metal', options: ['Cu', 'Au'] },
  { key: 'grid_mesh', label: 'Mesh', options: ['200', '300'] },
  { key: 'grid_holes', label: 'Holes', options: ['R1.2/1.3', 'R2/2', 'R2/1'] }
];

export const STATUSES = [['draft', 'Draft'], ['ready', 'Ready'], ['submitted', 'Submitted']];

const EMPTY_DRAFT = {
  particles_per_grid: '',
  micrographs_requested: '',
  tomograms_requested: '',
  grid_foil: '',
  grid_metal: '',
  grid_mesh: '',
  grid_holes: '',
  bag_session: '',
  status: 'draft',
  // Applicant, job status and group: each is picked from core (an id) OR typed
  // freely (text, no id) - never both. The id/text pair is what core's pickers
  // (coreApi.ui, with allowFreeText) read and write.
  project_id: '', // only set to move a saved proposal to another project
  moving: false,
  applicant_user_id: '', // core user id (UserPicker)
  applicant_name: '', // a person not in the app, typed by name
  applicant_job_position_id: '', // core job position id (JobPositionPicker)
  applicant_job_position: '', // typed job status
  applicant_group_id: '', // core group id (GroupPicker)
  applicant_group: '', // typed group
  ...SECTIONS.reduce((d, s) => ({ ...d, [s.key]: '' }), { title: '' }),
  ...SAFETY_FIELDS.reduce((d, f) => ({ ...d, [f.key]: '' }), {}),
  particle_size_angstrom: '',
  particle_mass_kda: '',
  symmetry_type: 'C1',
  symmetry_n: ''
};

// What a NEW proposal starts with in the grid type menus. Only new proposals:
// an existing one keeps exactly what it has (including old free text).
const NEW_PROPOSAL_DRAFT = { ...EMPTY_DRAFT, grid_foil: 'Quantifoil', grid_metal: 'Cu', grid_mesh: '300', grid_holes: 'R1.2/1.3' };

function splitSymmetry(sym) {
  const m = /^([CD])(\d+)$/.exec(sym || '');
  if (!m) return ['T', 'O', 'I'].includes(sym) ? { symmetry_type: sym, symmetry_n: '' } : { symmetry_type: 'C1', symmetry_n: '' };
  if (m[1] === 'C' && m[2] === '1') return { symmetry_type: 'C1', symmetry_n: '' };
  return { symmetry_type: `${m[1]}n`, symmetry_n: m[2] };
}

function proposalToDraft(p) {
  const draft = { ...EMPTY_DRAFT, title: p.title || '', ...splitSymmetry(p.symmetry) };
  draft.bag_session = p.bag_session || '';
  draft.status = p.status || 'draft';
  for (const s of SECTIONS) draft[s.key] = p[s.key] || '';
  for (const f of SAFETY_FIELDS) draft[f.key] = p[f.key] || '';
  for (const m of GRID_MENUS) draft[m.key] = p[m.key] || '';
  for (const f of COLLECTION_FIELDS) draft[f.key] = p[f.key] || '';
  // a stored id wins over the stored text (the text is then just core's name for it)
  draft.applicant_user_id = p.applicant_user_id == null ? '' : Number(p.applicant_user_id);
  draft.applicant_name = p.applicant_user_id == null ? (p.applicant_name || '') : '';
  draft.applicant_job_position_id = p.applicant_job_position_id == null ? '' : Number(p.applicant_job_position_id);
  draft.applicant_job_position = p.applicant_job_position_id == null ? (p.applicant_job_position || '') : '';
  draft.applicant_group_id = p.applicant_group_id == null ? '' : Number(p.applicant_group_id);
  draft.applicant_group = p.applicant_group_id == null ? (p.applicant_group || '') : '';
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

function exportFilename(title) {
  const slug = String(title || 'proposal').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'proposal';
  return `BAG_time_request_${slug}.docx`;
}

// styles - values per docs/MFF-Core_module-ui-guide.md (same as SampleTab.js)
const panelStyle = { backgroundColor: 'var(--surface)', padding: '20px', border: '1px solid var(--line)', borderRadius: '4px', marginBottom: '20px' };
const loadingStyle = { textAlign: 'center', padding: '20px' };
const errorStyle = { textAlign: 'center', padding: '20px', color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 10%, var(--surface))', borderRadius: '4px', margin: '10px 0' };
const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px', marginTop: '14px' };
const inputStyle = { width: '100%', padding: '6px 8px', fontSize: '13px', border: '1px solid var(--line)', borderRadius: '4px', boxSizing: 'border-box' };
const hintTextStyle = { fontSize: '11px', color: 'var(--ink-muted)', marginTop: '2px' };
const savedChipStyle = { display: 'inline-block', padding: '2px 6px', margin: '0 0 0 4px', borderRadius: '3px', fontSize: '11px', color: 'var(--on-chrome)', backgroundColor: 'var(--status-ok)' };
const shortWidth = '150px';

function btnStyle(color) {
  return { padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: color, marginRight: '6px' };
}

const isDraft = v => v !== null && typeof v === 'object' && typeof v.title === 'string';

// `only`: a proposal opened inside an experiment (`onClose` when it is closed),
// with its own `stateScope` for the draft kept there
function ProposalTab({ coreApi, selection, list, stateScope, only, onClose }) {
  const { api } = coreApi;
  const [proposals, setProposals] = useState(null);
  const [samples, setSamples] = useState([]);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [sampleChoice, setSampleChoice] = useState('');
  // core's shared pickers (coreApi.ui, core v0.1.213+) and the logged-in user
  const { UserPicker, GroupPicker, JobPositionPicker } = coreApi.ui || {};
  const { userData } = coreApi.useAuth();
  const myId = userData && userData.user ? Number(userData.user.id) : null;
  const [images, setImages] = useState([]); // server-side pictures of the open proposal
  const imageLoadSeq = useRef(0);
  const [warning, setWarning] = useState('');
  const [notice, setNotice] = useState('');

  // Kept across leaving the tab and reloading, per user and per project tab:
  // which proposal is open (null | 'new' | proposal id) and the form draft.
  const scope = stateScope || pageScope(selection);
  const [editing, setEditing, resetEditing] = coreApi.usePageState(`cryoem.proposal.${scope}.editing`, null, v => v === null || v === 'new' || typeof v === 'number'
  );
  const [storedDraft, setStoredDraft, resetStoredDraft] = coreApi.usePageState(`cryoem.proposal.${scope}.draft`, EMPTY_DRAFT, isDraft
  );
  // Several updates can arrive in the same tick (core's pickers call onChange and
  // onTextChange back to back). Each one is applied to the newest draft, kept in
  // a ref, instead of to the last rendered one, so none of them overwrites another
  // (a typed applicant name must not be undone by the id change that comes with it).
  const latestDraft = useRef(storedDraft);
  const renderedDraft = useRef(storedDraft);
  if (renderedDraft.current !== storedDraft) {
    renderedDraft.current = storedDraft;
    latestDraft.current = storedDraft;
  }
  function setDraft(next) {
    const resolved = typeof next === 'function' ? next(latestDraft.current) : next;
    latestDraft.current = resolved;
    setStoredDraft(resolved);
  }
  function resetDraft() {
    latestDraft.current = EMPTY_DRAFT;
    resetStoredDraft();
  }
  // a draft saved by an older version of this page lacks the newer fields
  const draft = { ...EMPTY_DRAFT, ...storedDraft };
  useEarlierDraft(coreApi, {
    editingKey: 'proposal.editing', draftKey: 'proposal.draft', emptyDraft: EMPTY_DRAFT, isDraft,
    records: only ? null : proposals, selection, editing, setEditing, setDraft
  });
  // a new proposal's draft, in a project where nothing can be created
  const newLocked = editing === 'new' && !selection.canCreate;
  // the saved proposal being edited (null for a new one)
  const record = typeof editing === 'number' && proposals ? proposals.find(p => p.id === editing) || null : null;
  const readOnly = isReadOnly(record);

  function fetchProposals() {
    return api.get('/cryoem/proposals').then(res => res.data);
  }

  useEffect(() => {
    fetchProposals().then(setProposals).catch(err => setError(err.message));
    // the Sample tab's samples, for "fill from a sample" (not essential - ignore failures)
    api.get('/cryoem/samples')
      .then(res => setSamples(coreApi.naturalCompare
        ? [...res.data].sort((a, b) => coreApi.naturalCompare(a.acronym, b.acronym, { direction: 'asc', type: 'text' }))
        : res.data))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  // A new proposal starts with the logged-in user as the applicant.
  useEffect(() => {
    if (editing !== 'new' || storedDraft.applicant_user_id || storedDraft.applicant_name || !myId) return;
    pickApplicant(myId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, myId]);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposals, editing]);

  function startNew() {
    setDraft(NEW_PROPOSAL_DRAFT);
    setFormError('');
    setSavedNote(false);
    setNotice('');
    setEditing('new');
  }
  function startEdit(p) {
    setDraft(proposalToDraft(p));
    setFormError('');
    setSavedNote(false);
    setNotice('');
    setEditing(p.id);
  }
  function closeEditor() {
    resetEditing();
    resetDraft();
    setSampleChoice('');
    if (only) onClose();
  }

  // inside an experiment: open that one proposal, keeping what was typed in it
  useEffect(() => {
    if (!only || !proposals || editing === only) return;
    const wanted = proposals.find(p => p.id === only);
    if (wanted) startEdit(wanted); else onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [only, proposals]);

  // Saves the draft; resolves to the saved proposal's id. The list is
  // refreshed before `editing` changes so the stale-selection check above
  // never sees an id that is not in the list yet.
  function save() {
    if (!draft.title.trim()) {
      setFormError('A title is required (it is only for finding this draft again - it is not printed on the form).');
      return Promise.resolve(null);
    }
    const creating = editing === 'new';
    if (newLocked) {
      setFormError(selection.reason || 'Choose a project you can write to.');
      return Promise.resolve(null);
    }
    const moveTo = !creating && draft.project_id ? Number(draft.project_id) : null;
    const moving = moveTo !== null && !!record && moveTo !== Number(record.project_id);
    const body = draftToBody(draft);
    if (!body) {
      setFormError('Enter n for the Cn / Dn symmetry (a whole number from 2 to 99), or choose C1.');
      return Promise.resolve(null);
    }
    delete body.moving;
    body.project_id = creating ? selection.projectId : (moveTo || '');
    setBusy(true);
    setFormError('');
    setWarning('');
    setNotice('');
    const request = creating ? api.post('/cryoem/proposals', body) : api.put(`/cryoem/proposals/${editing}`, body);
    return request
      .then(res => fetchProposals().then(list => {
        setProposals(list);
        setWarning(res.data.project_item_warning || '');
        if (moving) {
          // it now belongs to another project tab
          setNotice(movedMessage(res.data));
          closeEditor();
        } else {
          setEditing(res.data.id);
          setSavedNote(true);
        }
        if (creating || moving) refreshTabs(selection);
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
    if (!window.confirm(`Delete the proposal "${p.title}"?`)) return;
    setWarning('');
    api.delete(`/cryoem/proposals/${p.id}`)
      .then(res => { setWarning((res.data && res.data.project_item_warning) || ''); refreshTabs(selection); return fetchProposals(); })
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
    if (readOnly || newLocked) return;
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

  // Picking a person from the app fills job status and group from core's record
  // of that person (they stay editable: pick another value or type one). Picking
  // nobody (the picker switching to typed text) leaves them as they are.
  function pickApplicant(id) {
    setSavedNote(false);
    if (!id) {
      setDraft(d => ({ ...d, applicant_user_id: '' }));
      return;
    }
    setDraft(d => ({ ...d, applicant_user_id: id, applicant_name: '', applicant_job_position_id: '', applicant_job_position: '', applicant_group_id: '', applicant_group: '' }));
    api.get(`/cryoem/applicants/${id}`)
      .then(res => {
        const rec = (res && res.data) || {};
        setDraft(d => (d.applicant_user_id !== id ? d : {
          ...d,
          applicant_job_position_id: rec.job_position_id != null ? rec.job_position_id : '',
          applicant_job_position: rec.job_position_id == null && rec.job_position ? rec.job_position : '',
          applicant_group_id: rec.group_id != null ? rec.group_id : '',
          applicant_group: rec.group_id == null && rec.group ? rec.group : ''
        }));
      })
      .catch(() => {}); // no record: the user picks or types them
  }

  // UltrAuFoil grids are gold only, so choosing it fixes Metal to Au.
  function setGridMenu(key, value) {
    setDraft(d => ({ ...d, [key]: value, ...(key === 'grid_foil' && value === 'UltrAuFoil' ? { grid_metal: 'Au' } : {}) }));
    setSavedNote(false);
  }

  function setField(key, value) {
    setDraft(d => ({ ...d, [key]: value }));
    setSavedNote(false);
  }

  // a short single-line value (about 15 characters wide)
  function shortField(key, label) {
    return (
      <div key={key}>
        <label style={labelStyle}>{label}</label>
        <input style={{ ...inputStyle, width: shortWidth }} maxLength={20} value={draft[key]} onChange={e => setField(key, e.target.value)} />
      </div>
    );
  }

  // a heading over picture areas, with its help
  function sectionHeading(title) {
    return (
      <div style={{ marginTop: '18px', display: 'flex', alignItems: 'center', gap: '6px' }}>
        <div style={{ fontSize: '13px', fontWeight: 'bold' }}>{title}</div>
        <coreApi.ui.HelpTip module="cryoem" tab="forms" tipKey="pictures" anchor="proposal-pictures" />
        <coreApi.ui.HelpIcon module="cryoem" page="forms" anchor="proposal-pictures" label={title} />
      </div>
    );
  }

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
            <button type="button" style={btnStyle('var(--ink-muted)')} onClick={insertSample} disabled={!sampleChoice}>Insert</button>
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
        srcOf={image => `/cryoem/proposals/${editing}/images/${image.id}`}
        label={IMAGE_BOXES[section].label}
        hint={IMAGE_BOXES[section].hint}
        images={images.filter(i => i.section === section)}
        onAdd={files => addImages(section, files)}
        onRemove={removeImage}
        busy={busy || readOnly || newLocked}
      />
    );
  }

  if (error) return <div style={errorStyle}>{error}</div>;
  if (proposals === null) return <div style={loadingStyle}>Loading...</div>;

  if (editing !== null) {
    const editor = (
      <div style={panelStyle}>
        {formError && <div style={errorStyle}>{formError}</div>}
        <WarningNote text={warning} />
        <ReadOnlyNote record={record} />

        {editing === 'new' && <NewRecordProject selection={selection} />}
        <MoveField coreApi={coreApi} record={record} selection={selection} rememberAs="cryoem.proposal.projectMove"
          value={draft.project_id} open={draft.moving}
          onChange={move => { setDraft(d => ({ ...d, ...move })); setSavedNote(false); }} />

        <label style={labelStyle}><coreApi.ui.HelpTip module="cryoem" tab="forms" tipKey="title">Proposal title (for your own reference)</coreApi.ui.HelpTip></label>
        <input style={inputStyle} value={draft.title} onChange={e => setField('title', e.target.value)} />

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <div>
            <label style={labelStyle}><coreApi.ui.HelpTip module="cryoem" tab="forms" tipKey="bag_session">BAG / session</coreApi.ui.HelpTip></label>
            <input style={{ ...inputStyle, width: '200px' }} maxLength={40} value={draft.bag_session} aria-label="BAG / session"
              onChange={e => setField('bag_session', e.target.value)} />
          </div>
          <div>
            <label style={labelStyle}><coreApi.ui.HelpTip module="cryoem" tab="forms" tipKey="status">Status</coreApi.ui.HelpTip></label>
            <select style={{ ...inputStyle, width: '160px' }} value={draft.status} aria-label="Status" onChange={e => setField('status', e.target.value)}>
              {STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
        </div>

        <div style={{ ...hintTextStyle, marginTop: '14px', marginBottom: 0 }}>
          Applicant
        </div>
        {!UserPicker || !JobPositionPicker || !GroupPicker ? (
          <div style={errorStyle}>The applicant pickers need a newer MFF-core (v0.1.213 or later).</div>
        ) : (
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <div style={{ flex: '2 1 260px' }}>
              <UserPicker mode="single" includeNoLogin allowFreeText showUsername={false} label="Applicant" placeholder="Choose a person…"
                value={draft.applicant_user_id || null} text={draft.applicant_name}
                onChange={id => pickApplicant(id)} onTextChange={t => setField('applicant_name', t)} />
            </div>
            <div style={{ flex: '1 1 160px' }}>
              <JobPositionPicker label="Job status" allowEmpty allowFreeText
                value={draft.applicant_job_position_id || null} text={draft.applicant_job_position}
                onChange={id => setField('applicant_job_position_id', id || '')} onTextChange={t => setField('applicant_job_position', t)} />
            </div>
            <div style={{ flex: '1 1 200px' }}>
              <GroupPicker label="Group" allowEmpty allowFreeText
                value={draft.applicant_group_id || null} text={draft.applicant_group}
                onChange={id => setField('applicant_group_id', id || '')} onTextChange={t => setField('applicant_group', t)} />
            </div>
          </div>
        )}

        <div style={{ ...hintTextStyle, marginTop: '14px', marginBottom: 0 }}>
          Safety declaration (eBIC / Diamond) - printed under "Nature of sample"
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {SAFETY_FIELDS.map(f => (
            <div key={f.key} style={{ flex: f.key === 'protein_function' ? '1 1 300px' : '0 1 200px' }}>
              <label style={{ ...labelStyle, marginTop: '4px' }}>{f.label}</label>
              <input style={inputStyle} value={draft[f.key]} onChange={e => setField(f.key, e.target.value)} />
            </div>
          ))}
        </div>

        {textSection('nature_of_sample')}

        {sectionHeading('Atlas and screening micrograph')}
        {imageBox('atlas')}
        {imageBox('micrograph')}

        {sectionHeading('Preliminary processed data')}
        {imageBox('class2d')}

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <label style={labelStyle}>Particle size (Å)</label>
            <input style={{ ...inputStyle, width: shortWidth }} inputMode="decimal" value={draft.particle_size_angstrom} onChange={e => setField('particle_size_angstrom', e.target.value)} />
          </div>
          <div>
            <label style={labelStyle}>Particle mass (kDa)</label>
            <input style={{ ...inputStyle, width: shortWidth }} inputMode="decimal" value={draft.particle_mass_kda} onChange={e => setField('particle_mass_kda', e.target.value)} />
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

        {shortField('pixel_size', <coreApi.ui.HelpTip module="cryoem" tab="forms" tipKey="pixel_size">Requested pixel size</coreApi.ui.HelpTip>)}

        <label style={labelStyle}>Particles per micrograph and requested micrographs, or tomograms</label>
        <div style={{ ...hintTextStyle, marginBottom: '4px' }}>
          Single-particle: particles per micrograph and number of micrographs. Tomography: number of tomograms.
        </div>
        <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
          {COLLECTION_FIELDS.map(f => (
            <div key={f.key}>
              <div style={hintTextStyle}>{f.label}</div>
              <input style={{ ...inputStyle, width: shortWidth }} maxLength={20} value={draft[f.key]} aria-label={f.label} onChange={e => setField(f.key, e.target.value)} />
            </div>
          ))}
        </div>
        {draft.collection_request && !COLLECTION_FIELDS.some(f => draft[f.key]) && (
          <div style={{ ...hintTextStyle, marginTop: '6px' }}>
            Entered earlier as text (read-only): <strong>{draft.collection_request}</strong> - fill in the fields above to replace it.
          </div>
        )}

        {shortField('number_of_samples', 'Number of samples')}

        <label style={labelStyle}><coreApi.ui.HelpTip module="cryoem" tab="forms" tipKey="grid">Grid type</coreApi.ui.HelpTip></label>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {GRID_MENUS.map(m => {
            const goldOnly = m.key === 'grid_metal' && draft.grid_foil === 'UltrAuFoil';
            return (
              <div key={m.key} style={{ flex: '1 1 120px' }}>
                <div style={hintTextStyle}>{m.label}</div>
                <select style={inputStyle} value={draft[m.key]} disabled={goldOnly}
                  title={goldOnly ? 'UltrAuFoil grids are gold only' : undefined}
                  aria-label={`Grid type - ${m.label}`}
                  onChange={e => setGridMenu(m.key, e.target.value)}>
                  <option value="">—</option>
                  {m.options.map(o => <option key={o} value={o}>{m.key === 'grid_mesh' ? `${o} mesh` : o}</option>)}
                </select>
              </div>
            );
          })}
        </div>
        {draft.grid_type && !GRID_MENUS.some(m => draft[m.key]) && (
          <div style={{ ...hintTextStyle, marginTop: '6px' }}>
            Entered earlier as text (read-only): <strong>{draft.grid_type}</strong> - choose from the menus above to replace it.
          </div>
        )}

        <div style={{ marginTop: '16px' }}>
          <WriteButton record={record} style={btnStyle('var(--brand)')} onClick={save} disabled={busy}>{busy ? 'Working...' : 'Save draft'}</WriteButton>
          <WriteButton record={record} style={btnStyle('var(--status-ok)')} onClick={saveAndExport} disabled={busy}>Save and export .docx</WriteButton>
          {readOnly && (
            <button type="button" style={btnStyle('var(--status-ok)')} onClick={() => exportDocx(record.id, record.title)} disabled={busy}>Export .docx</button>
          )}
          <button type="button" style={btnStyle('var(--ink-muted)')} onClick={closeEditor} disabled={busy}>Close</button>
          {savedNote && <span style={savedChipStyle}>Saved</span>}
        </div>
      </div>
    );
    if (editing !== 'new') return editor;
    return (
      <div>
        <CreateTask coreApi={coreApi} selection={selection}>{editor}</CreateTask>
        {newLocked && (
          // outside the greyed form, so an old draft can still be thrown away
          <button type="button" style={btnStyle('var(--ink-muted)')} onClick={closeEditor}>Discard this draft</button>
        )}
      </div>
    );
  }

  // nothing of a proposal is open: the Forms list
  return list({ proposals, busy, warning, notice, formError, startNew, startEdit, remove, exportDocx });
}

export default ProposalTab;
