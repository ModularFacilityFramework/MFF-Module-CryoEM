// The export form: where the work goes, what Import Movies is given, the jobs
// after it, and who the project is shared with. Every value starts filled in
// where something says what it should be; only what the person changes is kept
// (../exportForm.js).
import React from 'react';
import { jobsOn } from '../exportForm';
import { Picking } from './ExportPicking';
import { Section, Head, row, column, tick, datesInText, exportHelp } from './ExportParts';
import { Destination, NotifyWhenDone } from './ExportPeople';

const PROJECT_COLUMNS = {
  uid: { value: p => p.uid, type: 'text' },
  title: { value: p => p.title, type: 'text' },
  group: { value: p => p.groupName || '', type: 'text' },
  folder: { value: p => p.dir, type: 'text' }
};
const isText = v => typeof v === 'string';

function Field({ label, unit, value, onChange, basis, inputMode = 'decimal' }) {
  return (
    <label style={{ ...column(basis), maxWidth: '300px' }}>
      <span style={{ whiteSpace: 'nowrap' }}>{label}{unit ? ` (${unit})` : ''}</span>
      <input type="text" inputMode={inputMode} value={value} onChange={e => onChange(e.target.value)} className="mff-input mff-input-block"
        maxLength={40} />
    </label>
  );
}

function Tick({ label, checked, onChange, disabled }) {
  return (
    <label style={tick}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function Projects({ coreApi, projects, others = [], chosen, choose }) {
  const [search, setSearch] = coreApi.usePageState('cryoem.rawdata.export.projectSearch', '', isText);
  const words = search.trim().toLowerCase();
  const rows = projects.filter(p => !words ||
    [p.uid, p.title, p.dir, p.groupName || ''].some(t => t.toLowerCase().includes(words)));
  const table = coreApi.useSortedRows(rows, PROJECT_COLUMNS, { rememberAs: 'cryoem.rawdata.export.projects', defaultSort: null });
  return (
    <div>
      <input type="search" aria-label="Search projects" placeholder="Search number, title, group, folder" value={search}
        onChange={e => setSearch(e.target.value)} className="mff-input" style={{ maxWidth: '320px', marginBottom: '6px' }} />
      <div className="mff-table-wrap" style={{ maxHeight: '240px', overflowY: 'auto' }}>
        <table className="mff-table" style={{ minWidth: '640px' }}>
          <thead>
            <tr>
              <th />
              <Head coreApi={coreApi} table={table}
                heads={[['uid', 'Number'], ['title', 'Title'], ['group', 'Group'], ['folder', 'Folder']]} />
            </tr>
          </thead>
          <tbody>
            {table.rows.map(p => (
              <tr key={p.id} data-project={p.uid}>
                <td>
                  <input type="radio" name="cryoem-export-project" aria-label={`Add to ${p.uid}`}
                    checked={chosen === p.id} onChange={() => choose(p.id)} />
                </td>
                <td>{p.uid}</td>
                <td style={{ overflowWrap: 'anywhere' }}>{p.title}</td>
                <td>{p.groupName}</td>
                <td style={{ minWidth: '220px' }}><span className="mff-mono mff-meta">{p.dir}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <div className="mff-hint">No project matches.</div>}
      {others.length > 0 && (
        <p className="mff-hint" data-projects-unavailable>
          Made by earlier exports, but not offered now:{' '}
          {others.map(o => `${o.uid}${o.title ? ` (${o.title})` : ''} ${o.state === 'deleted' ? 'deleted in cryoSPARC' : o.state}`).join('; ')}.
        </p>
      )}
    </div>
  );
}

//   form      as shown (formOf)
//   set       set(key, value) or set(key, value, part)
//   values    what was read from the files
//   lists     cryoSPARC's, or null while unread
//   gain      the gain file, '' for none, null while not chosen
//   folder    the control that chooses a new project's parent folder
//   group     the MFF group the work goes to, or null
//   parent    the folder a new project is made in
//   adopt     takes a list read afresh from cryoSPARC
//   ownProject  the project that is this dataset's already
//   earlier    { found, problem } of earlier diameters, or null while unread
//   gpu       the server's { gpus } or { problem }, or undefined while unread
function ExportSettings({
  coreApi, form, set, values, lists, eer, gain, folder, folded, toggle, group, ownProject, gpu, parent, adopt, earlier
}) {
  const read = key => values.find(v => v.key === key);
  const tip = (tipKey, words) => <coreApi.ui.HelpTip module="cryoem" tab="cryosparc_export" tipKey={tipKey}>{words}</coreApi.ui.HelpTip>;
  const field = (key, label, unit, basis) => (
    <Field label={label} unit={unit} basis={basis} value={form.import[key]}
      onChange={v => set(key, v, 'import')} />
  );
  const on = jobsOn(form);
  const defect = read('defect_path');
  const small = (part, key, label, basis = '120px') => (
    <label style={column(basis)}>
      {label}
      <input type="text" inputMode="decimal" value={form[part][key] || ''} className="mff-input mff-input-block" maxLength={12}
        onChange={e => set(key, e.target.value, part)} />
    </label>
  );

  return (
    <>
      <Section name="where" title="Where: project and workspace" folded={folded} toggle={toggle}
        help={exportHelp(coreApi, 'export-steps', 'Where')}>
        <div style={{ ...row, marginBottom: '8px' }} role="radiogroup" aria-label="Project">
          {[['new', 'A new project'], ['existing', 'A new workspace in an existing project']].map(([key, label]) => (
            <label key={key} style={tick}>
              <input type="radio" name="cryoem-export-mode" checked={form.mode === key} onChange={() => set('mode', key)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        {ownProject && !(form.mode === 'existing' && form.projectId === ownProject.id) && (
          <div className="mff-note" data-own-project>
            {ownProject.uid} &quot;{ownProject.title}&quot;{' '}
            <button type="button" className="mff-btn mff-btn-small"
              onClick={() => { set('mode', 'existing'); set('projectId', ownProject.id); }}>
              Add a workspace to it instead
            </button>
          </div>
        )}
        {form.mode === 'new' ? (
          <>
            <label style={{ ...column('auto'), maxWidth: '520px' }}>
              Project title
              <input type="text" value={form.projectTitle} maxLength={200} className="mff-input mff-input-block"
                onChange={e => set('projectTitle', e.target.value)} />
            </label>
            {folder}
          </>
        ) : (
          <>
            {lists ? <Projects coreApi={coreApi} projects={lists.projects} others={lists.others} chosen={form.projectId}
              choose={id => set('projectId', id)} /> : <div className="mff-hint">Projects not read yet.</div>}
          </>
        )}
        <label style={{ ...column('auto'), maxWidth: '520px', marginTop: '8px' }}>
          Workspace title
          <input type="text" value={form.workspaceTitle} maxLength={200} className="mff-input mff-input-block"
            onChange={e => set('workspaceTitle', e.target.value)} />
        </label>
      </Section>

      <Section name="import" title="Import Movies" folded={folded} toggle={toggle}
        help={exportHelp(coreApi, 'export-values', 'Import Movies')}>
        {/* one row on a wide window: short labels, one line each, the boxes level */}
        <div style={{ ...row, alignItems: 'flex-end' }} data-import-values>
          {field('psize_A', tip('psize', 'Pixel size'), 'Å', '140px')}
          {field('total_dose_e_per_A2', tip('dose', 'Total dose'), 'e⁻/Å²', '140px')}
          {field('accel_kv', 'Voltage', 'kV', '140px')}
          {field('cs_mm', tip('cs', 'Cs'), 'mm', '140px')}
          {eer && field('eer_num_fractions', 'EER fractions', '', '140px')}
          {eer && (
            <label style={{ ...column('140px'), maxWidth: '300px' }}>
              <span style={{ whiteSpace: 'nowrap' }}>EER upsampling</span>
              <select value={form.import.eer_upsamp_factor} className="mff-input mff-input-block"
                onChange={e => set('eer_upsamp_factor', e.target.value, 'import')}>
                {!['1', '2', '4'].includes(form.import.eer_upsamp_factor) && <option value="">Choose…</option>}
                {['1', '2', '4'].map(v => <option key={v} value={v}>{v}</option>)}
              </select>
            </label>
          )}
        </div>
        <div style={{ ...row, marginTop: '10px', alignItems: 'center' }}>
          {gain && <Tick label={tip('flip', 'Flip the gain in X')} checked={form.import.gainref_flip_x}
            onChange={v => set('gainref_flip_x', v, 'import')} />}
          {gain && <Tick label="Flip the gain in Y" checked={form.import.gainref_flip_y}
            onChange={v => set('gainref_flip_y', v, 'import')} />}
          {gain && (
            <label style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
              Gain rotations
              <select value={form.import.gainref_rotate_num} className="mff-input" style={{ fontSize: '12px' }}
                onChange={e => set('gainref_rotate_num', e.target.value, 'import')}>
                {['0', '1', '2', '3'].map(v => <option key={v} value={v}>{v}</option>)}
              </select>
            </label>
          )}
          <Tick label="Phase plate data" checked={form.import.phase_plate_data}
            onChange={v => set('phase_plate_data', v, 'import')} />
          {defect && <Tick label={`Use the defect file ${defect.value}`} checked={form.import.defect}
            onChange={v => set('defect', v, 'import')} />}
        </div>
      </Section>

      <Section name="processing" title="Processing" folded={folded} toggle={toggle}
        help={exportHelp(coreApi, 'export-jobs', 'Processing')}>
        {on.motion && gpu && gpu.problem && <div className="mff-warning" data-gpu="problem">{datesInText(gpu.problem)}</div>}
        {on.motion && gpu && gpu.gpus && (
          <p className="mff-hint" style={{ marginTop: 0 }} data-gpu={gpu.gpus}>GPUs per GPU job: {gpu.gpus}</p>
        )}
        <div style={{ ...row, alignItems: 'flex-end' }} data-job="motion">
          <div style={column('220px')}>
            <Tick label="Patch Motion Correction" checked={on.motion} onChange={v => set('on', v, 'motion')} />
          </div>
          {on.motion && small('motion', 'trial', tip('trial', 'Only this many movies (empty: all)'), '190px')}
        </div>
        <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="ctf">
          <div style={column('220px')}>
            <Tick label="Patch CTF Estimation" checked={on.ctf} disabled={!on.motion}
              onChange={v => set('on', v, 'ctf')} />
          </div>
          {on.ctf && small('ctf', 'amp_contrast', 'Amplitude contrast')}
          {on.ctf && small('ctf', 'trial', tip('trial', 'Only this many (empty: all)'), '190px')}
        </div>
        <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="curate">
          <div style={column('220px')}>
            <Tick label="Curate Exposures" checked={on.curate} disabled={!on.ctf} onChange={v => set('on', v, 'curate')} />
          </div>
          {on.curate && small('curate', 'ctf_fit_max', tip('cutoff', 'CTF fit resolution cut-off (Å)'), '240px')}
        </div>
        <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="denoise">
          <div style={column('220px')}>
            <Tick label="Micrograph Denoiser" checked={on.denoise} disabled={!on.curate} onChange={v => set('on', v, 'denoise')} />
          </div>
        </div>
        <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="junk">
          <div style={column('220px')}>
            <Tick label="Micrograph Junk Detector" checked={on.junk} disabled={!on.curate} onChange={v => set('on', v, 'junk')} />
          </div>
        </div>
        <Picking coreApi={coreApi} form={form} set={set} eer={eer} earlier={earlier} />
        <div style={{ ...row, marginTop: '10px', alignItems: 'center' }}>
          <Tick label="Queue the jobs at once" checked={form.queue} onChange={v => set('queue', v)} />
          <label style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
            {tip('lane', 'Cluster lane')}
            <select value={form.lane} className="mff-input" style={{ fontSize: '12px' }} disabled={!lists}
              onChange={e => set('lane', e.target.value)}>
              {!form.lane && <option value="">{lists ? 'No fit lane' : 'Not read yet'}</option>}
              {(lists ? lists.lanes : []).map(lane => <option key={lane} value={lane}>{lane}</option>)}
            </select>
          </label>
        </div>
      </Section>

      <Section name="sharing" title="Destination and sharing" folded={folded} toggle={toggle}
        help={<>
          <coreApi.ui.HelpTip module="cryoem" tab="cryosparc_export" tipKey="sharing" anchor="export-sharing" />{' '}
          {exportHelp(coreApi, 'export-sharing', 'Destination and sharing')}
        </>}>
        <Destination coreApi={coreApi} lists={lists} form={form} set={set} group={group} parent={parent} adopt={adopt} />
      </Section>

      <Section name="notify" title="E-mail when it ends" folded={folded} toggle={toggle}
        help={exportHelp(coreApi, 'export-notify', 'E-mail when it ends')}>
        <NotifyWhenDone coreApi={coreApi} form={form} set={set} />
      </Section>
    </>
  );
}

export default ExportSettings;
