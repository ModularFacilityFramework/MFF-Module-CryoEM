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
import { useTableSort, SortTh } from '../tableSort';
import { formatDateTime } from '../dates';
import {
  CreateTask, InfoNote, MoveField, NewRecordProject, ReadOnlyNote, WarningNote, WriteButton,
  inSelectedProject, isReadOnly, movedMessage, pageScope, refreshTabs, useEarlierDraft
} from '../projects';

// Same sections as backend/utils/proposalDocx.js SECTIONS (key = column name).
// `hint` is the guidance printed on the form itself.
const SECTIONS = [
  { key: 'nature_of_sample', label: 'Nature of sample', rows: 4, fromSample: true },
  { key: 'pixel_size', label: 'Requested pixel size', rows: 1 },
  { key: 'collection_request', label: 'Particles / micrographs (single-particle) or tomograms', rows: 3,
    hint: 'If doing single-particle analysis provide number of particles per micrograph and requested number of micrographs OR if doing tomography provide requested number of tomograms.' },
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

const EMPTY_DRAFT = {
  particles_per_grid: '',
  micrographs_requested: '',
  tomograms_requested: '',
  grid_foil: '',
  grid_metal: '',
  grid_mesh: '',
  grid_holes: '',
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

// What each column of the proposal list sorts by (raw values)
const PROPOSAL_COLUMNS = {
  title: { value: p => p.title, type: 'text' },
  edited: { value: p => p.updated_at, type: 'date' }
};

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

// ---- picture sections ----
// Each section is one outlined area that shows its pictures and is the paste
// and drop target: clicking it only focuses it (nothing opens), then Ctrl+V
// pastes an image from the clipboard (also while the pointer hovers over it),
// and image files can be dropped on it. A separate "Upload files…" button
// below it is the only thing that opens the file picker.
const zoneStyle = {
  // longhand border properties (not the `border` shorthand): the focus and drag
  // states override them, and React cannot restore a shorthand cleanly
  borderWidth: '2px', borderStyle: 'dashed', borderColor: '#adb5bd', borderRadius: '6px', padding: '10px', backgroundColor: '#f8f9fa',
  minHeight: '130px', cursor: 'default', outline: 'none', display: 'flex', flexWrap: 'wrap', alignContent: 'flex-start',
  gap: '10px', boxSizing: 'border-box', position: 'relative', transition: 'background-color 0.1s, border-color 0.1s'
};
const zoneReadyStyle = { borderColor: '#007bff', borderStyle: 'solid', backgroundColor: '#eef6ff', boxShadow: '0 0 0 3px rgba(0,123,255,0.25)' };
const zoneDragStyle = { borderColor: '#28a745', borderStyle: 'solid', backgroundColor: '#e9f7ec', boxShadow: '0 0 0 3px rgba(40,167,69,0.25)' };
const zonePromptStyle = { flex: '1 1 100%', alignSelf: 'center', textAlign: 'center', color: '#6c757d', fontSize: '12px', padding: '8px' };
const shortWidth = '150px';
// Pictures are shown 500 px wide (smaller only when the area is narrower), height in
// proportion, wrapping onto the next line; a click opens one at 100% (its
// natural resolution, scrollable when larger than the window). (They used to be
// thumbnails of at most 160 x 120 px.)
const THUMB_WIDTH = 500;
const thumbStyle = { position: 'relative', border: '1px solid #ccc', borderRadius: '4px', padding: '4px', backgroundColor: '#fff', maxWidth: '100%', boxSizing: 'border-box' };
const thumbButtonStyle = { display: 'block', padding: 0, margin: 0, border: 'none', background: 'none', cursor: 'zoom-in', maxWidth: '100%' };
const thumbImgStyle = { display: 'block', width: `${THUMB_WIDTH}px`, maxWidth: '100%', height: 'auto' };
const lightboxStyle = {
  position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, zIndex: 10000, backgroundColor: 'rgba(0,0,0,0.8)',
  display: 'flex', overflow: 'auto', cursor: 'zoom-out', padding: '16px', boxSizing: 'border-box'
};
// natural size, no cap; margin:auto centres it while it fits and lets the overlay scroll when it does not
const lightboxImgStyle = { display: 'block', flexShrink: 0, margin: 'auto', maxWidth: 'none', backgroundColor: '#fff', boxShadow: '0 4px 24px rgba(0,0,0,0.5)' };
const thumbRemoveStyle = {
  position: 'absolute', top: '-8px', right: '-8px', width: '20px', height: '20px', lineHeight: '16px', padding: 0,
  borderRadius: '50%', border: '1px solid #fff', backgroundColor: '#dc3545', color: '#fff', cursor: 'pointer', fontSize: '14px', textAlign: 'center'
};
const readyChipStyle = { position: 'absolute', top: '6px', right: '8px', fontSize: '11px', color: '#fff', backgroundColor: '#007bff', borderRadius: '3px', padding: '1px 6px' };

function PictureIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#adb5bd" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M21 16l-5-5-8 9" />
    </svg>
  );
}

// One stored picture. The server only serves pictures to the signed-in owner,
// so it is fetched through coreApi.api and shown from a blob URL.
function ImageThumb({ api, proposalId, image, onRemove, disabled }) {
  const [url, setUrl] = useState(null);
  const [open, setOpen] = useState(false);

  // Esc closes the full-size view
  useEffect(() => {
    if (!open) return undefined;
    const onKey = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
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
      {url ? (
        <button type="button" style={thumbButtonStyle} onClick={() => setOpen(true)} aria-label={`View ${image.filename} full size`} title="Click to view full size">
          <img src={url} alt={image.filename} style={thumbImgStyle} />
        </button>
      ) : <div style={{ width: '120px', height: '80px', color: '#999', fontSize: '11px' }}>Loading...</div>}
      <div style={{ fontSize: '11px', color: '#777', maxWidth: `${THUMB_WIDTH}px`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {image.filename} ({image.width_px}x{image.height_px})
      </div>
      {open && url && (
        <div style={lightboxStyle} role="dialog" aria-modal="true" aria-label={image.filename} onClick={() => setOpen(false)}>
          <img src={url} alt={image.filename} style={lightboxImgStyle} />
        </div>
      )}
      <button type="button" style={thumbRemoveStyle} onClick={() => onRemove(image)} disabled={disabled}
        aria-label={`Remove ${image.filename}`} title="Remove">×</button>
    </div>
  );
}

function imageFilesFrom(clipboardData) {
  const files = [];
  for (const item of Array.from(clipboardData?.items || [])) {
    if (item.kind === 'file' && /^image\//.test(item.type)) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  return files;
}

function isEditable(el) {
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

function ImageBox({ api, proposalId, label, hint, images, onAdd, onRemove, busy }) {
  const zoneRef = useRef(null);
  const fileRef = useRef(null);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const onAddRef = useRef(onAdd);
  onAddRef.current = onAdd;

  // Ctrl+V while this area is focused, or while the pointer is over it (and
  // the keyboard focus is not in a text field, where a paste means text).
  useEffect(() => {
    if (!focused && !hovered) return undefined;
    function onPaste(e) {
      if (!focused && isEditable(document.activeElement)) return;
      const files = imageFilesFrom(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      onAddRef.current(files);
    }
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [focused, hovered]);

  const style = { ...zoneStyle, ...(dragging ? zoneDragStyle : focused ? zoneReadyStyle : {}) };

  return (
    <div>
      <label style={labelStyle}>{label}</label>
      {hint && <div style={{ ...hintTextStyle, marginBottom: '4px' }}>{hint}</div>}
      <div
        ref={zoneRef}
        tabIndex={0}
        role="group"
        aria-label={`${label}: pictures. Click to focus, then paste an image with Ctrl+V or drop image files here.`}
        style={style}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
        onDrop={e => { e.preventDefault(); setDragging(false); onAdd(e.dataTransfer.files); }}
      >
        {focused && <span style={readyChipStyle}>Ready to paste (Ctrl+V)</span>}
        {images.map(img => <ImageThumb key={img.id} api={api} proposalId={proposalId} image={img} onRemove={onRemove} disabled={busy} />)}
        <div style={{ ...zonePromptStyle, ...(images.length ? { padding: '2px', fontSize: '11px' } : {}) }}>
          {images.length === 0 && <div><PictureIcon /></div>}
          Click here, then paste (Ctrl+V), or drop images here
        </div>
      </div>
      <div style={{ marginTop: '6px' }}>
        <button type="button" style={btnStyle('#6c757d')} onClick={() => fileRef.current && fileRef.current.click()} disabled={busy}>Upload files…</button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif"
          multiple
          style={{ display: 'none' }}
          aria-label={`Upload ${label} image files`}
          onChange={e => { const files = Array.from(e.target.files); e.target.value = ''; if (files.length) onAdd(files); }}
        />
      </div>
    </div>
  );
}

const isDraft = v => v !== null && typeof v === 'object' && typeof v.title === 'string';

function ProposalTab({ coreApi, selection }) {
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
  const visible = (proposals || []).filter(p => inSelectedProject(p, selection));
  const table = useTableSort(coreApi, visible, PROPOSAL_COLUMNS, 'cryoem.proposal.proposals');

  // Kept across leaving the tab and reloading, per user and per project tab:
  // which proposal is open (null | 'new' | proposal id) and the form draft.
  const scope = pageScope(selection);
  const [editing, setEditing, resetEditing] = usePageState(
    coreApi, `proposal.${scope}.editing`, null, v => v === null || v === 'new' || typeof v === 'number'
  );
  const [storedDraft, setStoredDraft, resetStoredDraft] = usePageState(
    coreApi, `proposal.${scope}.draft`, EMPTY_DRAFT, isDraft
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
    records: proposals, selection, editing, setEditing, setDraft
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
  }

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
    if (!window.confirm(`Delete the proposal "${p.title}"? This cannot be undone.`)) return;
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

  function sectionHeading(title, hint) {
    return (
      <div style={{ marginTop: '18px' }}>
        <div style={{ fontSize: '13px', fontWeight: 'bold' }}>{title}</div>
        <div style={hintTextStyle}>{hint}</div>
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
        busy={busy || readOnly || newLocked}
      />
    );
  }

  if (error) return <div style={errorStyle}>{error}</div>;
  if (proposals === null) return <div style={loadingStyle}>Loading...</div>;

  if (editing !== null) {
    const editor = (
      <div style={panelStyle}>
        <div style={introStyle}>
          Northern cryo-EM BAG time request. Time at eBIC is to be used for samples that have been optimised on the
          feeder microscopes in the BAG. Priority goes to those who have reported on previously allocated time, whose
          samples are demonstrably excellent, and who have not requested time recently. Your answers are saved as a
          draft you can come back to; "Save and export" produces the filled form as a Word file.
        </div>
        {formError && <div style={errorStyle}>{formError}</div>}
        <WarningNote text={warning} />
        <ReadOnlyNote record={record} />

        {editing === 'new' && <NewRecordProject selection={selection} />}
        <MoveField coreApi={coreApi} record={record} selection={selection} rememberAs="cryoem.proposal.projectMove"
          value={draft.project_id} open={draft.moving}
          onChange={move => { setDraft(d => ({ ...d, ...move })); setSavedNote(false); }} />

        <label style={labelStyle}>Proposal title (for your own reference)</label>
        <input style={inputStyle} value={draft.title} onChange={e => setField('title', e.target.value)} />

        <div style={{ ...hintTextStyle, marginTop: '14px', marginBottom: 0 }}>
          Applicant - printed under "Nature of sample". Pick the person from the app, or type a name for someone who is not in it. Job status and group are filled in from the app's record of the person; change them by picking another value or typing one.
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

        {sectionHeading('Atlas and screening micrograph', 'The bare minimum to request time is an atlas and a screening micrograph showing particles/cells.')}
        {imageBox('atlas')}
        {imageBox('micrograph')}

        {sectionHeading('Preliminary processed data', 'Ideally 2D classes/tomograms, Rosenthal-Henderson plots or maps - routinely generated during sample optimisation.')}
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

        {shortField('pixel_size', 'Requested pixel size')}

        <label style={labelStyle}>Particles per micrograph and requested micrographs, or tomograms</label>
        <div style={{ ...hintTextStyle, marginBottom: '4px' }}>
          If doing single-particle analysis provide number of particles per micrograph and requested number of micrographs OR if doing tomography provide requested number of tomograms.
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

        <label style={labelStyle}>Grid type</label>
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
          <WriteButton record={record} style={btnStyle('#007bff')} onClick={save} disabled={busy}>{busy ? 'Working...' : 'Save draft'}</WriteButton>
          <WriteButton record={record} style={btnStyle('#28a745')} onClick={saveAndExport} disabled={busy}>Save and export .docx</WriteButton>
          {readOnly && (
            <button type="button" style={btnStyle('#28a745')} onClick={() => exportDocx(record.id, record.title)} disabled={busy}>Export .docx</button>
          )}
          <button type="button" style={btnStyle('#6c757d')} onClick={closeEditor} disabled={busy}>Close</button>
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
          <button type="button" style={btnStyle('#6c757d')} onClick={closeEditor}>Discard this draft</button>
        )}
      </div>
    );
  }

  return (
    <div>
      <WarningNote text={warning} />
      <InfoNote text={notice} />
      <div style={{ marginBottom: '16px' }}>
        <CreateTask coreApi={coreApi} selection={selection}>
          <button type="button" style={btnStyle('#28a745')} onClick={startNew}>+ New proposal</button>
        </CreateTask>
      </div>
      {visible.length === 0 ? (
        <div style={emptyStyle}>
          {selection.isTemplate ? 'No proposals from before projects.' : 'No proposals in this project yet.'} A proposal follows the Northern cryo-EM BAG time request form.
        </div>
      ) : (
        <div style={wrapperStyle}>
          <table style={tableStyle}>
            <thead style={theadStyle}>
              <tr>
                <SortTh coreApi={coreApi} table={table} column="title" label="Title" style={thStyle}>Title</SortTh>
                <SortTh coreApi={coreApi} table={table} column="edited" label="Last edited" style={thStyle}>Last edited</SortTh>
                <th style={thStyle}></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(p => (
                <tr key={p.id} style={isReadOnly(p) ? { color: '#888', backgroundColor: '#f8f9fa' } : undefined}>
                  <td style={tdStyle}>{p.title}</td>
                  <td style={tdStyle}>{formatDateTime(p.updated_at)}</td>
                  <td style={tdStyle}>
                    <button type="button" style={btnStyle('#007bff')} onClick={() => startEdit(p)}>{isReadOnly(p) ? 'View' : 'Edit'}</button>
                    <button type="button" style={btnStyle('#28a745')} onClick={() => exportDocx(p.id, p.title)} disabled={busy}>Export .docx</button>
                    <WriteButton record={p} style={btnStyle('#dc3545')} onClick={() => remove(p)}>Delete</WriteButton>
                    {isReadOnly(p) && <div style={hintTextStyle}>{p.read_only_reason}</div>}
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
