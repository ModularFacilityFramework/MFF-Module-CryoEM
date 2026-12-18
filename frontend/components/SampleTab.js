// Facility sample intake: add-new form + list of every sample submitted so
// far. Composition and nomenclature (homodimer/heterodimer/etc +
// stoichiometry code) are computed here the same way
// backend/utils/nomenclature.js computes them server-side, purely so the
// form can preview them live as components are added - the saved/listed
// values always come from the server response, never from this local copy.
// Styling matches docs/MFF-Core_module-ui-guide.md (table/panel/button patterns).
import React, { useEffect, useState } from 'react';
import {
  CreateTask, InfoNote, MoveField, NewRecordProject, ReadOnlyNote, WarningNote, WriteButton,
  inSelectedProject, isReadOnly, movedMessage, pageScope, refreshTabs, useEarlierDraft
} from '../projects';

const SYMMETRY_OPTIONS = [
  'C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10', 'C11', 'C12',
  'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12',
  'T', 'O', 'I', 'Helical'
];

const COMPONENT_TYPES = [
  { key: 'dna', label: 'DNA', color: 'var(--info)' },
  { key: 'rna', label: 'RNA', color: 'var(--accent)' },
  { key: 'protein', label: 'Protein', color: 'var(--status-ok)' }
];

const LEFTOVER_LABELS = { stored_minus80: 'Stored -80°C', removed_by_user: 'Removed by user' };

// What each column sorts by: raw values, not the formatted cell text
// (an empty value always sorts last).
const SAMPLE_COLUMNS = {
  acronym: { value: s => s.acronym, type: 'text' },
  composition: { value: s => (s.components && s.components.length ? s.composition_summary : ''), type: 'text' },
  nomenclature: { value: s => [s.nomenclature, s.stoichiometry_code].filter(Boolean).join(' '), type: 'text' },
  symmetry: { value: s => s.symmetry, type: 'text' },
  concentration: { value: s => s.concentration_amount, type: 'number' },
  leftover: { value: s => LEFTOVER_LABELS[s.leftover_disposition] || '', type: 'text' },
  created: { value: s => s.created_at, type: 'date' }
};
const SAMPLE_HEADINGS = [
  ['acronym', 'Acronym'], ['composition', 'Composition'], ['nomenclature', 'Nomenclature'], ['symmetry', 'Symmetry'],
  ['concentration', 'Concentration'], ['leftover', 'Leftover'], ['created', 'Created']
];

// column -> its tip in docs/help/cryoem/tips.md, group sample
const SAMPLE_TIPS = { acronym: 'acronym', nomenclature: 'nomenclature', symmetry: 'symmetry', leftover: 'leftover' };

const COUNT_PREFIXES = [
  null, 'mono', 'di', 'tri', 'tetra', 'penta', 'hexa', 'hepta', 'octa', 'nona', 'deca', 'undeca', 'dodeca'
];

function computeNomenclaturePreview(components) {
  const ordered = [...components].filter(c => c.name);
  const typesPresent = [...new Set(ordered.map(c => c.component_type))];
  const typeLabels = { dna: 'DNA', rna: 'RNA', protein: 'Protein' };
  const compositionSummary = typesPresent.length
    ? typesPresent.map(t => typeLabels[t] || t).join(' + ')
    : 'No components yet';
  if (ordered.length === 0) return { compositionSummary, stoichiometryCode: null, term: null };

  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const stoichiometryCode = ordered.map((c, i) => `${letters[i] || `#${i + 1}`}${c.copies || 1}`).join('');
  const totalCopies = ordered.reduce((sum, c) => sum + (Number(c.copies) || 1), 0);
  const prefix = ordered.length <= 1 ? 'homo' : 'hetero';
  const countTerm = COUNT_PREFIXES[totalCopies] || `${totalCopies}-`;
  const term = totalCopies === 1 ? 'Monomer' : `${prefix}${countTerm}mer`.replace(/^./, c => c.toUpperCase());
  return { compositionSummary, stoichiometryCode, term };
}

const EMPTY_FORM = {
  acronym: '',
  project_id: '', // only set to move a saved sample to another project
  moving: false,
  components: [],
  assembly_size_angstrom: '',
  symmetry: '',
  symmetryOther: '',
  nomenclature_override: '',
  buffer_description: '',
  ph: '',
  quantity_amount: '',
  quantity_unit: 'µL',
  concentration_amount: '',
  concentration_unit: 'mg/mL',
  leftover_disposition: '',
  leftover_notes: '',
  scientific_question: '',
  tundra_expectation: ''
};

function sampleToForm(sample) {
  const isPreset = SYMMETRY_OPTIONS.includes(sample.symmetry);
  return {
    ...EMPTY_FORM,
    ...sample,
    project_id: '',
    moving: false,
    components: (sample.components || []).map(c => ({ ...c, copies: c.copies || 1 })),
    symmetry: sample.symmetry ? (isPreset ? sample.symmetry : 'Other') : '',
    symmetryOther: sample.symmetry && !isPreset ? sample.symmetry : '',
    nomenclature_override: sample.nomenclature_override || '',
    assembly_size_angstrom: sample.assembly_size_angstrom ?? '',
    ph: sample.ph ?? '',
    quantity_amount: sample.quantity_amount ?? '',
    concentration_amount: sample.concentration_amount ?? ''
  };
}

// styles - values per docs/MFF-Core_module-ui-guide.md
const panelStyle = { backgroundColor: 'var(--surface)', padding: '20px', border: '1px solid var(--line)', borderRadius: '4px', marginBottom: '20px' };
const wrapperStyle = { border: '1px solid var(--line)', borderRadius: '4px', overflow: 'auto' };
const tableStyle = { width: '100%', borderCollapse: 'collapse' };
const theadStyle = { backgroundColor: 'var(--surface-alt)' };
const thStyle = { padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '13px' };
const tdStyle = { padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '13px' };
const loadingStyle = { textAlign: 'center', padding: '20px' };
const errorStyle = { textAlign: 'center', padding: '20px', color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 10%, var(--surface))', borderRadius: '4px', margin: '10px 0' };
const emptyStyle = { padding: '20px', color: 'var(--ink-muted)', fontStyle: 'italic', border: '1px solid var(--line)', borderRadius: '4px' };
const readOnlyRowStyle = { color: 'var(--ink-muted)', backgroundColor: 'var(--surface-alt)' };
const reasonCellStyle = { padding: '0 12px 10px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '11px' };
const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px', marginTop: '14px' };
const inputStyle = { width: '100%', padding: '6px 8px', fontSize: '13px', border: '1px solid var(--line)', borderRadius: '4px', boxSizing: 'border-box' };
const rowStyle = { display: 'flex', gap: '12px' };
const fieldStyle = { flex: 1 };
const hintTextStyle = { fontSize: '11px', color: 'var(--ink-muted)', marginTop: '2px' };

const isForm = v => v !== null && typeof v === 'object' && Array.isArray(v.components);

function btnStyle(color) {
  return { padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: color, marginRight: '6px' };
}

function chipStyle(color) {
  return { display: 'inline-block', padding: '2px 6px', margin: '1px 3px 1px 0', borderRadius: '3px', fontSize: '11px', color: 'var(--on-chrome)', backgroundColor: color };
}

function Field({ label, children, hint }) {
  return (
    <div style={fieldStyle}>
      <label style={labelStyle}>{label}</label>
      {children}
      {hint && <div style={hintTextStyle}>{hint}</div>}
    </div>
  );
}

function ComponentRow({ coreApi, component, onChange, onRemove }) {
  const typeInfo = COMPONENT_TYPES.find(t => t.key === component.component_type) || COMPONENT_TYPES[0];
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: '4px', padding: '12px', marginBottom: '10px', backgroundColor: 'var(--surface-alt)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
        <span style={chipStyle(typeInfo.color)}>{typeInfo.label}</span>
        <button type="button" style={{ ...btnStyle('var(--danger)'), marginRight: 0 }} onClick={onRemove}>Remove</button>
      </div>
      <div style={rowStyle}>
        <Field label="Name">
          <input style={inputStyle} value={component.name} onChange={e => onChange({ ...component, name: e.target.value })} />
        </Field>
        <Field label={<coreApi.ui.HelpTip module="cryoem" tab="sample" tipKey="kda">kDa</coreApi.ui.HelpTip>}>
          <input type="number" style={inputStyle} value={component.kda} onChange={e => onChange({ ...component, kda: e.target.value })} />
        </Field>
        <Field label={<coreApi.ui.HelpTip module="cryoem" tab="sample" tipKey="copies">Copies</coreApi.ui.HelpTip>} hint="identical copies of this component in the assembly">
          <input type="number" min="1" style={inputStyle} value={component.copies} onChange={e => onChange({ ...component, copies: e.target.value })} />
        </Field>
      </div>
      <Field label="Function">
        <input style={inputStyle} value={component.function_description} onChange={e => onChange({ ...component, function_description: e.target.value })} />
      </Field>
      <Field label="Sequence">
        <textarea style={{ ...inputStyle, fontFamily: 'monospace', minHeight: '60px' }} value={component.sequence} onChange={e => onChange({ ...component, sequence: e.target.value })} />
      </Field>
    </div>
  );
}

function SampleForm({ coreApi, selection, record, form, setForm, onSave, onCancel, saving, error }) {
  const preview = computeNomenclaturePreview(form.components);

  function addComponent(type) {
    setForm(f => ({ ...f, components: [...f.components, { component_type: type, name: '', function_description: '', kda: '', sequence: '', copies: 1 }] }));
  }
  function updateComponent(index, updated) {
    setForm(f => ({ ...f, components: f.components.map((c, i) => (i === index ? updated : c)) }));
  }
  function removeComponent(index) {
    setForm(f => ({ ...f, components: f.components.filter((_, i) => i !== index) }));
  }

  return (
    <div style={panelStyle}>
      {error && <div style={errorStyle}>{error}</div>}
      <ReadOnlyNote record={record} />

      {!record && <NewRecordProject selection={selection} />}
      <MoveField coreApi={coreApi} record={record} selection={selection} rememberAs="cryoem.sample.projectMove"
        value={form.project_id} open={form.moving} onChange={move => setForm(f => ({ ...f, ...move }))} />

      <Field label={<coreApi.ui.HelpTip module="cryoem" tab="sample" tipKey="acronym">Acronym</coreApi.ui.HelpTip>}>
        <input style={inputStyle} value={form.acronym} onChange={e => setForm(f => ({ ...f, acronym: e.target.value }))} />
      </Field>

      <label style={labelStyle}>Components (DNA / RNA / Protein)</label>
      {COMPONENT_TYPES.map(t => (
        <button key={t.key} type="button" style={btnStyle(t.color)} onClick={() => addComponent(t.key)}>+ {t.label}</button>
      ))}
      <div style={{ marginTop: '10px' }}>
        {form.components.length === 0
          ? <div style={emptyStyle}>No components added yet.</div>
          : form.components.map((c, i) => (
            <ComponentRow key={i} coreApi={coreApi} component={c} onChange={updated => updateComponent(i, updated)} onRemove={() => removeComponent(i)} />
          ))}
      </div>

      <div style={rowStyle}>
        <Field label="Assembly size (Å)">
          <input type="number" style={inputStyle} value={form.assembly_size_angstrom} onChange={e => setForm(f => ({ ...f, assembly_size_angstrom: e.target.value }))} />
        </Field>
        <Field label={<coreApi.ui.HelpTip module="cryoem" tab="sample" tipKey="symmetry">Symmetry</coreApi.ui.HelpTip>}>
          <select style={inputStyle} value={form.symmetry} onChange={e => setForm(f => ({ ...f, symmetry: e.target.value }))}>
            <option value="">None / not applicable</option>
            {SYMMETRY_OPTIONS.map(s => <option key={s} value={s}>{s === 'C1' ? 'C1 (asymmetric)' : s}</option>)}
            <option value="Other">Other…</option>
          </select>
          {form.symmetry === 'Other' && (
            <input style={{ ...inputStyle, marginTop: '6px' }} placeholder="Describe symmetry"
              value={form.symmetryOther} onChange={e => setForm(f => ({ ...f, symmetryOther: e.target.value }))} />
          )}
        </Field>
      </div>

      <Field label={<coreApi.ui.HelpTip module="cryoem" tab="sample" tipKey="nomenclature">Nomenclature</coreApi.ui.HelpTip>}>
        <div style={{ fontSize: '13px', padding: '6px 0' }}>
          {preview.term ? `${preview.term} — ${preview.stoichiometryCode} (${preview.compositionSummary})` : preview.compositionSummary}
        </div>
        <input style={inputStyle} placeholder="Override (optional)" value={form.nomenclature_override}
          onChange={e => setForm(f => ({ ...f, nomenclature_override: e.target.value }))} />
      </Field>

      <div style={rowStyle}>
        <Field label="Buffer">
          <input style={inputStyle} value={form.buffer_description} onChange={e => setForm(f => ({ ...f, buffer_description: e.target.value }))} />
        </Field>
        <Field label="pH">
          <input type="number" step="0.1" style={inputStyle} value={form.ph} onChange={e => setForm(f => ({ ...f, ph: e.target.value }))} />
        </Field>
      </div>

      <div style={rowStyle}>
        <Field label="Quantity brought to facility">
          <input type="number" style={inputStyle} value={form.quantity_amount} onChange={e => setForm(f => ({ ...f, quantity_amount: e.target.value }))} />
        </Field>
        <Field label="Quantity unit">
          <input style={inputStyle} value={form.quantity_unit} onChange={e => setForm(f => ({ ...f, quantity_unit: e.target.value }))} />
        </Field>
      </div>

      <div style={rowStyle}>
        <Field label="Concentration">
          <input type="number" style={inputStyle} value={form.concentration_amount} onChange={e => setForm(f => ({ ...f, concentration_amount: e.target.value }))} />
        </Field>
        <Field label="Concentration unit">
          <input style={inputStyle} value={form.concentration_unit} onChange={e => setForm(f => ({ ...f, concentration_unit: e.target.value }))} />
        </Field>
      </div>

      <Field label={<coreApi.ui.HelpTip module="cryoem" tab="sample" tipKey="leftover">Leftover sample</coreApi.ui.HelpTip>}>
        <select style={inputStyle} value={form.leftover_disposition} onChange={e => setForm(f => ({ ...f, leftover_disposition: e.target.value }))}>
          <option value="">Not decided yet</option>
          <option value="removed_by_user">Removed by user</option>
          <option value="stored_minus80">Stored at -80°C by facility</option>
        </select>
        <input style={{ ...inputStyle, marginTop: '6px' }} placeholder="Notes (optional)"
          value={form.leftover_notes} onChange={e => setForm(f => ({ ...f, leftover_notes: e.target.value }))} />
      </Field>

      <Field label="Scientific question">
        <textarea style={{ ...inputStyle, minHeight: '60px' }} value={form.scientific_question}
          onChange={e => setForm(f => ({ ...f, scientific_question: e.target.value }))} />
      </Field>

      <Field label="Expectation on the Tundra">
        <textarea style={{ ...inputStyle, minHeight: '60px' }} value={form.tundra_expectation}
          onChange={e => setForm(f => ({ ...f, tundra_expectation: e.target.value }))} />
      </Field>

      <div style={{ marginTop: '16px' }}>
        <WriteButton record={record} style={btnStyle('var(--brand)')} onClick={onSave} disabled={saving}>{saving ? 'Saving...' : 'Save'}</WriteButton>
        <button type="button" style={btnStyle('var(--ink-muted)')} onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </div>
  );
}

function SampleTab({ coreApi, selection }) {
  const { api } = coreApi;
  const [samples, setSamples] = useState(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  // Kept across leaving the tab and reloading, per user and per project tab:
  // which sample is open (null | 'new' | sample id) and the unsaved form draft.
  const scope = pageScope(selection);
  const [editing, setEditing, resetEditing] = coreApi.usePageState(`cryoem.sample.${scope}.editing`, null, v => v === null || v === 'new' || typeof v === 'number'
  );
  const [form, setForm, resetForm] = coreApi.usePageState(`cryoem.sample.${scope}.form`, EMPTY_FORM, isForm);
  useEarlierDraft(coreApi, {
    editingKey: 'sample.editing', draftKey: 'sample.form', emptyDraft: EMPTY_FORM, isDraft: isForm,
    records: samples, selection, editing, setEditing, setDraft: setForm
  });
  const [saving, setSaving] = useState(false);
  const [warning, setWarning] = useState('');
  const [notice, setNotice] = useState('');
  // the saved sample being edited (null for a new one)
  const record = typeof editing === 'number' && samples ? samples.find(s => s.id === editing) || null : null;
  const visible = (samples || []).filter(s => inSelectedProject(s, selection));
  const table = coreApi.useSortedRows(visible, SAMPLE_COLUMNS, { rememberAs: 'cryoem.sample.samples', defaultSort: null });

  function loadSamples() {
    api.get('/cryoem/samples')
      .then(res => setSamples(res.data))
      .catch(err => setError(err.message));
  }

  useEffect(loadSamples, [api]);

  // A restored edit of a sample that has since been deleted: drop it quietly.
  useEffect(() => {
    if (samples && editing !== null && editing !== 'new' && !samples.some(s => s.id === editing)) {
      resetEditing();
      resetForm();
    }
  }, [samples, editing, resetEditing, resetForm]);

  function startNew() {
    setForm(EMPTY_FORM);
    setFormError('');
    setNotice('');
    setEditing('new');
  }
  function startEdit(sample) {
    setForm(sampleToForm(sample));
    setFormError('');
    setNotice('');
    setEditing(sample.id);
  }
  function cancelEdit() {
    resetEditing();
    resetForm(); // discard the stored draft too
  }

  function handleSave() {
    if (!form.acronym) return setFormError('Acronym is required.');
    const creating = editing === 'new';
    if (creating && !selection.canCreate) return setFormError(selection.reason || 'Choose a project you can write to.');
    const moveTo = !creating && form.project_id ? Number(form.project_id) : null;
    const moving = moveTo !== null && !!record && moveTo !== Number(record.project_id);
    setSaving(true);
    setFormError('');
    setWarning('');
    setNotice('');
    const fields = { ...form };
    delete fields.moving; // page state only
    const payload = {
      ...fields,
      project_id: creating ? selection.projectId : (moveTo || ''),
      symmetry: form.symmetry === 'Other' ? form.symmetryOther : form.symmetry
    };
    const request = creating
      ? api.post('/cryoem/samples', payload)
      : api.put(`/cryoem/samples/${editing}`, payload);
    request
      .then(res => {
        setWarning((res.data && res.data.project_item_warning) || '');
        setNotice(moving ? movedMessage(res.data) : '');
        resetEditing();
        resetForm();
        loadSamples();
        if (creating || moving) refreshTabs(selection);
      })
      .catch(err => setFormError(err.response?.data?.error || err.message))
      .finally(() => setSaving(false));
  }

  if (error) return <div style={errorStyle}>{error}</div>;
  if (samples === null) return <div style={loadingStyle}>Loading...</div>;

  return (
    <div>
      <WarningNote text={warning} />
      <InfoNote text={notice} />
      {editing === null && (
        <div style={{ marginBottom: '16px' }}>
          <CreateTask coreApi={coreApi} selection={selection}>
            <button type="button" style={btnStyle('var(--status-ok)')} onClick={startNew}>+ New Sample</button>
          </CreateTask>
        </div>
      )}

      {editing === 'new' && (
        <div>
          <CreateTask coreApi={coreApi} selection={selection}>
            <SampleForm coreApi={coreApi} selection={selection} record={null} form={form} setForm={setForm} onSave={handleSave} onCancel={cancelEdit} saving={saving} error={formError} />
          </CreateTask>
          {!selection.canCreate && (
            // outside the greyed form, so an old draft can still be thrown away
            <div style={{ marginBottom: '16px' }}><button type="button" style={btnStyle('var(--ink-muted)')} onClick={cancelEdit}>Discard this draft</button></div>
          )}
        </div>
      )}
      {typeof editing === 'number' && (
        <SampleForm coreApi={coreApi} selection={selection} record={record} form={form} setForm={setForm} onSave={handleSave} onCancel={cancelEdit} saving={saving} error={formError} />
      )}

      {visible.length === 0 ? (
        <div style={emptyStyle}>{selection.isTemplate ? 'No samples from before projects.' : 'No samples in this project yet.'}</div>
      ) : (
        <div style={wrapperStyle}>
          <table style={tableStyle}>
            <thead style={theadStyle}>
              <tr>
                {SAMPLE_HEADINGS.map(([column, label]) => (
                  <coreApi.ui.SortHeader key={column} table={table} column={column} label={label} style={thStyle}>{SAMPLE_TIPS[column] ? <coreApi.ui.HelpTip module="cryoem" tab="sample" tipKey={SAMPLE_TIPS[column]}>{label}</coreApi.ui.HelpTip> : label}</coreApi.ui.SortHeader>
                ))}
                <th style={thStyle}></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(s => {
                // A read-only sample gets its reason on a line of its own below,
                // so the reason never widens a column of this wide table.
                const cell = isReadOnly(s) ? { ...tdStyle, borderBottom: 'none' } : tdStyle;
                return (
                  <React.Fragment key={s.id}>
                    <tr style={isReadOnly(s) ? readOnlyRowStyle : undefined}>
                      <td style={cell}>{s.acronym}</td>
                      <td style={cell}>{s.composition_summary}</td>
                      <td style={cell}>{s.nomenclature}{s.stoichiometry_code ? ` (${s.stoichiometry_code})` : ''}</td>
                      <td style={cell}>{s.symmetry || '—'}</td>
                      <td style={cell}>{s.concentration_amount ? `${s.concentration_amount} ${s.concentration_unit}` : '—'}</td>
                      <td style={cell}>
                        {s.leftover_disposition === 'stored_minus80' && <span style={chipStyle('var(--info)')}>{LEFTOVER_LABELS.stored_minus80}</span>}
                        {s.leftover_disposition === 'removed_by_user' && <span style={chipStyle('var(--ink-muted)')}>{LEFTOVER_LABELS.removed_by_user}</span>}
                        {!s.leftover_disposition && '—'}
                      </td>
                      <td style={cell}>{coreApi.dates.formatDate(s.created_at)}</td>
                      <td style={cell}>
                        <WriteButton record={s} style={btnStyle('var(--brand)')} onClick={() => startEdit(s)}>Edit</WriteButton>
                      </td>
                    </tr>
                    {isReadOnly(s) && (
                      <tr style={readOnlyRowStyle}>
                        <td style={reasonCellStyle} colSpan={SAMPLE_HEADINGS.length + 1}>{s.read_only_reason}</td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default SampleTab;
