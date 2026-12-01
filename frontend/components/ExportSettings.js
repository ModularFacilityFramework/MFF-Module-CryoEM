// The export form: where the work goes, what Import Movies is given, the jobs
// after it, and who the project is shared with. Every value starts filled in
// where something says what it should be; only what the person changes is kept
// (../exportForm.js).
import React from 'react';
import { usePageState } from '../usePageState';
import { useTableSort } from '../tableSort';
import { CONFIRM, confirmGain, jobsOn, shareMoment } from '../exportForm';
import { Section, Head, row, column, tick, input, styles, datesInText } from './ExportParts';

const PROJECT_COLUMNS = {
  uid: { value: p => p.uid, type: 'text' },
  title: { value: p => p.title, type: 'text' },
  group: { value: p => p.groupName || '', type: 'text' },
  folder: { value: p => p.dir, type: 'text' }
};
const USER_COLUMNS = {
  name: { value: u => u.name, type: 'text' },
  login: { value: u => u.login, type: 'text' },
  member: { value: u => u.member, type: 'text' },
  access: { value: u => u.access, type: 'text' }
};
const TRUST = {
  filled: { label: 'Filled in', color: '#155724' },
  confirm: { label: 'To be confirmed', color: '#856404' },
  ask: { label: 'Needs your answer', color: '#721c24' }
};
const isText = v => typeof v === 'string';

function Hint({ children }) {
  return children ? <span style={styles.hint}>{children}</span> : null;
}

// a box of the form, with where its value came from, and the suggestion again
// once the person has typed something else
function Field({ label, unit, value, onChange, read, basis, inputMode = 'decimal' }) {
  const suggested = read ? read.value : '';
  const trust = read && TRUST[read.trust];
  return (
    <div style={{ ...column(basis), maxWidth: '300px' }}>
      <label style={column('auto')}>
        <span>{label}{unit ? ` (${unit})` : ''}</span>
        <input type="text" inputMode={inputMode} value={value} onChange={e => onChange(e.target.value)} style={input}
          maxLength={40} />
      </label>
      {trust && (
        <span style={{ ...styles.hint, color: trust.color }}>
          {trust.label}: {read.source}
        </span>
      )}
      {suggested !== '' && value !== suggested && (
        <span style={styles.hint}>
          Suggested: {suggested}{' '}
          <button type="button" style={styles.smallButton} onClick={() => onChange(suggested)}>Use it</button>
        </span>
      )}
      <Hint>{read && read.note ? datesInText(read.note) : ''}</Hint>
    </div>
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

function Projects({ coreApi, projects, chosen, choose }) {
  const [search, setSearch] = usePageState(coreApi, 'rawdata.export.projectSearch', '', isText);
  const words = search.trim().toLowerCase();
  const rows = projects.filter(p => !words ||
    [p.uid, p.title, p.dir, p.groupName || ''].some(t => t.toLowerCase().includes(words)));
  const table = useTableSort(coreApi, rows, PROJECT_COLUMNS, 'cryoem.rawdata.export.projects');
  return (
    <div>
      <input type="search" aria-label="Search projects" placeholder="Search number, title, group, folder" value={search}
        onChange={e => setSearch(e.target.value)} style={{ ...input, maxWidth: '320px', marginBottom: '6px' }} />
      <div style={{ ...styles.scroll, maxHeight: '240px', overflowY: 'auto' }}>
        <table style={{ ...styles.table, minWidth: '640px' }}>
          <thead>
            <tr>
              <th style={styles.th} />
              <Head coreApi={coreApi} table={table}
                heads={[['uid', 'Number'], ['title', 'Title'], ['group', 'Group'], ['folder', 'Folder']]} />
            </tr>
          </thead>
          <tbody>
            {table.rows.map(p => (
              <tr key={p.id} data-project={p.uid}>
                <td style={styles.td}>
                  <input type="radio" name="cryoem-export-project" aria-label={`Add to ${p.uid}`}
                    checked={chosen === p.id} onChange={() => choose(p.id)} />
                </td>
                <td style={styles.td}>{p.uid}</td>
                <td style={{ ...styles.td, overflowWrap: 'anywhere' }}>{p.title}</td>
                <td style={styles.td}>{p.groupName}</td>
                <td style={{ ...styles.td, minWidth: '220px' }}><span style={styles.path}>{p.dir}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <div style={styles.hint}>No project matches.</div>}
    </div>
  );
}

// what was proposed for sharing, and why
function proposalText({ lists, group, proposal }) {
  if (lists.groupsProblem) return `MFF's groups could not be read, so nobody is proposed: ${lists.groupsProblem}`;
  if (!group) return 'No MFF group is known for this folder, so nobody is proposed.';
  if (!lists.readOnly) return `Nobody is proposed: this cryoSPARC cannot share read-only, and full access is never proposed.`;
  if (!proposal.length) return `Nobody is proposed: no cryoSPARC user is a member of ${group.name} in MFF.`;
  const members = proposal.length === 1 ? 'the 1 cryoSPARC user' : `the ${proposal.length} cryoSPARC users`;
  return `Proposed, read-only: ${members} who ${proposal.length === 1 ? 'is a member' : 'are members'} of ` +
    `${group.name} in MFF.`;
}

// only for a new project: one that is there already is set up and shared
function Sharing({ coreApi, lists, form, set, last, group, proposal, shareChanged, proposeAgain, moment }) {
  const [search, setSearch] = usePageState(coreApi, 'rawdata.export.userSearch', '', isText);
  const [onlyChosen, setOnlyChosen] = usePageState(coreApi, 'rawdata.export.onlyChosen', false, [true, false]);
  const levelOf = id => (form.share.find(s => s.userId === id) || {}).level || '';
  const words = search.trim().toLowerCase();
  const memberOf = u => (group ? ((u.groups || []).includes(group.id) ? 'Yes' : 'No') : '');
  const rows = lists.users.map(u => ({ ...u, access: levelOf(u.id), member: memberOf(u) })).filter(u =>
    (!onlyChosen || u.access) && (!words || [u.name, u.login].some(t => t.toLowerCase().includes(words))));
  const table = useTableSort(coreApi, rows, USER_COLUMNS, 'cryoem.rawdata.export.users');
  const choose = (userId, level) => set('share', [
    ...form.share.filter(s => s.userId !== userId), ...(level ? [{ userId, level }] : [])
  ]);
  // "same as last time", for those still there
  const before = last.filter(s => lists.users.some(u => u.id === s.userId));
  const full = form.share.some(s => s.level === 'full');
  const outsiders = group ? form.share.map(s => lists.users.find(u => u.id === s.userId))
    .filter(u => u && memberOf(u) === 'No').map(u => u.login) : [];
  const heads = [['access', 'Access to give'], ['name', 'Name'], ['login', 'cryoSPARC user'],
    ...(group ? [['member', `In ${group.name}`]] : [])];
  return (
    <div>
      <p style={{ ...styles.hint, marginTop: 0 }}>
        Owner: <strong>{lists.me.name}</strong>, the account MFF signs in with. Sharing is of the whole project, not of
        one workspace. An export only adds access: it never lowers or removes it.
      </p>
      <p style={styles.hint} data-share-moment>
        The project is not shared when it is made. MFF asks cryoSPARC about the jobs every minute and shares it{' '}
        {moment}{form.queue ? '' : ' (they are not queued, so that is after somebody has queued them in cryoSPARC)'}. If a
        job fails or is killed, MFF does not share it: the export then offers &quot;Share now&quot;.
      </p>
      <p style={styles.hint} data-proposal>{proposalText({ lists, group, proposal })}</p>
      {outsiders.length > 0 && (
        <div style={styles.warn} data-chosen-outside>
          Chosen here, but not a member of {group.name} in MFF: {outsiders.join(', ')}.
        </div>
      )}
      {!lists.readOnly && (
        <div style={styles.warn}>
          This cryoSPARC cannot share read-only at the moment, so only full access can be given.
        </div>
      )}
      {full && (
        <div style={styles.warn}>
          Full access lets that person queue, clear and delete in the project, share it, change its owner and delete it.
        </div>
      )}
      <div style={{ ...row, alignItems: 'center', marginBottom: '6px' }}>
        <input type="search" aria-label="Search cryoSPARC users" placeholder="Search name or login" value={search}
          onChange={e => setSearch(e.target.value)} style={{ ...input, flex: '1 1 180px', width: 'auto' }} />
        <Tick label="Only those chosen" checked={onlyChosen} onChange={setOnlyChosen} />
        {form.share.some(s => s.level === 'read') && (
          <button type="button" style={styles.smallButton}
            onClick={() => set('share', form.share.map(s => ({ ...s, level: 'full' })))}>
            Give all chosen full access
          </button>
        )}
        {shareChanged && (
          <button type="button" style={styles.smallButton} onClick={proposeAgain}>Back to the proposal</button>
        )}
        {before.length > 0 && (
          <button type="button" style={styles.smallButton} onClick={() => set('share', before)}>Same as last time</button>
        )}
        {form.share.length > 0 && (
          <button type="button" style={styles.smallButton} onClick={() => set('share', [])}>Share with nobody</button>
        )}
      </div>
      <div style={{ ...styles.scroll, maxHeight: '260px', overflowY: 'auto' }}>
        <table style={{ ...styles.table, minWidth: '320px' }}>
          <thead>
            <tr>
              <Head coreApi={coreApi} table={table} heads={heads} />
            </tr>
          </thead>
          <tbody>
            {table.rows.map(u => (
              <tr key={u.id} data-user={u.login}>
                <td style={styles.td}>
                  <select aria-label={`Access for ${u.login}`} value={u.access} style={{ ...styles.input, fontSize: '12px' }}
                    onChange={e => choose(u.id, e.target.value)}>
                    <option value="">None</option>
                    <option value="read" disabled={!lists.readOnly}>Read-only</option>
                    <option value="full">Full</option>
                  </select>
                </td>
                <td style={styles.td}>{u.name}</td>
                <td style={styles.td}>{u.login}</td>
                {group && <td style={styles.td}>{u.member}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <div style={styles.hint}>Nobody matches.</div>}
    </div>
  );
}

//   form      as shown (formOf)
//   set       set(key, value) or set(key, value, part)
//   values    what was read from the files
//   lists     cryoSPARC's, or null while unread
//   gain      the gain file, '' for none, null while not chosen
//   confirmed / confirm   the ticks, which are never saved
//   folder    the control that chooses a new project's parent folder
//   group     the MFF group the work goes to, or null; proposal: who is proposed
//             for sharing; ownProject: the project that is this dataset's already
//   curationAt  when a new project is shared where Curate Exposures is last
//   gpu       the server's { gpus } or { problem }, or undefined while unread
function ExportSettings({
  coreApi, form, set, values, lists, eer, gain, defects, thresholds, confirmed, confirm, folder, last, folded, toggle,
  group, proposal, ownProject, shareChanged, proposeAgain, curationAt, gpu
}) {
  const read = key => values.find(v => v.key === key);
  const field = (key, label, unit, basis) => (
    <Field label={label} unit={unit} basis={basis} value={form.import[key]} read={read(key)}
      onChange={v => set(key, v, 'import')} />
  );
  const sure = (key, label) => (
    <Tick label={label} checked={confirmed.includes(key)} onChange={on => confirm(key, on)} />
  );
  const on = jobsOn(form);
  const defect = read('defect_path');
  const orientation = read('gain_orientation');
  const small = (part, key, label, basis = '120px') => (
    <label style={column(basis)}>
      {label}
      <input type="text" inputMode="decimal" value={form[part][key]} style={input} maxLength={12}
        onChange={e => set(key, e.target.value, part)} />
    </label>
  );

  return (
    <>
      <Section name="where" title="Where: project and workspace" folded={folded} toggle={toggle}>
        <div style={{ ...row, marginBottom: '8px' }} role="radiogroup" aria-label="Project">
          {[['new', 'A new project'], ['existing', 'A new workspace in an existing project']].map(([key, label]) => (
            <label key={key} style={tick}>
              <input type="radio" name="cryoem-export-mode" checked={form.mode === key} onChange={() => set('mode', key)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        {ownProject && !(form.mode === 'existing' && form.projectId === ownProject.id) && (
          <div style={styles.info} data-own-project>
            {ownProject.uid} &quot;{ownProject.title}&quot; looks like this dataset&apos;s project already.{' '}
            <button type="button" style={styles.smallButton}
              onClick={() => { set('mode', 'existing'); set('projectId', ownProject.id); }}>
              Add a workspace to it instead
            </button>
          </div>
        )}
        {form.mode === 'new' ? (
          <>
            <label style={{ ...column('auto'), maxWidth: '520px' }}>
              Project title
              <input type="text" value={form.projectTitle} maxLength={200} style={input}
                onChange={e => set('projectTitle', e.target.value)} />
            </label>
            {folder}
          </>
        ) : (
          <>
            <p style={{ ...styles.hint, marginTop: 0 }}>
              {lists ? `${lists.projects.length} project(s): ` : ''}those of the cryoSPARC page that are attached and that{' '}
              {lists ? lists.me.name : 'the account MFF signs in with'} owns.
            </p>
            {lists ? <Projects coreApi={coreApi} projects={lists.projects} chosen={form.projectId}
              choose={id => set('projectId', id)} /> : <div style={styles.hint}>cryoSPARC&apos;s projects are not read yet.</div>}
          </>
        )}
        <label style={{ ...column('auto'), maxWidth: '520px', marginTop: '8px' }}>
          Workspace title
          <input type="text" value={form.workspaceTitle} maxLength={200} style={input}
            onChange={e => set('workspaceTitle', e.target.value)} />
        </label>
      </Section>

      <Section name="import" title="Import Movies" folded={folded} toggle={toggle}>
        <div style={row}>
          <div style={column('210px')}>
            {field('psize_A', 'Pixel size', 'Å', 'auto')}
            {sure('psize_A', CONFIRM.psize_A)}
          </div>
          <div style={column('210px')}>
            {field('total_dose_e_per_A2', 'Total dose', 'e⁻/Å²', 'auto')}
            {sure('total_dose_e_per_A2', CONFIRM.total_dose_e_per_A2)}
          </div>
          {field('accel_kv', 'Voltage', 'kV', '150px')}
          {field('cs_mm', 'Spherical aberration (Cs)', 'mm', '150px')}
          {eer && field('eer_num_fractions', 'EER fractions', '', '130px')}
          {eer && (
            <label style={{ ...column('130px'), maxWidth: '300px' }}>
              EER upsampling
              <select value={form.import.eer_upsamp_factor} style={input}
                onChange={e => set('eer_upsamp_factor', e.target.value, 'import')}>
                {!['1', '2', '4'].includes(form.import.eer_upsamp_factor) && <option value="">Choose…</option>}
                {['1', '2', '4'].map(v => <option key={v} value={v}>{v}</option>)}
              </select>
              <Hint>Always sent: cryoSPARC&apos;s own default is 2.</Hint>
            </label>
          )}
        </div>
        <div style={{ ...row, marginTop: '10px', alignItems: 'center' }}>
          {gain && <Tick label="Flip the gain in X" checked={form.import.gainref_flip_x}
            onChange={v => set('gainref_flip_x', v, 'import')} />}
          {gain && <Tick label="Flip the gain in Y" checked={form.import.gainref_flip_y}
            onChange={v => set('gainref_flip_y', v, 'import')} />}
          {gain && (
            <label style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
              Gain rotations
              <select value={form.import.gainref_rotate_num} style={{ ...styles.input, fontSize: '12px' }}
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
        {gain && orientation && orientation.note && <p style={styles.hint}>{orientation.note}</p>}
        {!defect && defects > 1 && (
          <p style={styles.hint}>Several defect files are recorded, so none is used.</p>
        )}
        {gain === null
          ? <p style={styles.hint}>Choose the gain reference, or None, above.</p>
          : <div style={{ marginTop: '8px' }}>{sure('gain', confirmGain(gain))}</div>}
        <p style={{ ...styles.hint, marginBottom: 0 }}>
          Import Movies looks for the files once and makes links to them: export only a finished transfer, and moving the
          raw data later breaks the project.
        </p>
      </Section>

      <Section name="processing" title="Processing" folded={folded} toggle={toggle}>
        {on.motion && gpu && gpu.problem && <div style={styles.warn} data-gpu="problem">{datesInText(gpu.problem)}</div>}
        {on.motion && gpu && gpu.gpus && (
          <p style={{ ...styles.hint, marginTop: 0 }} data-gpu={gpu.gpus}>
            Each GPU job asks for {gpu.gpus} GPU{gpu.gpus === 1 ? '' : 's'}: the most SLURM allows you, and never more
            than 4. It waits while your or your group&apos;s other jobs hold them.
          </p>
        )}
        <div style={{ ...row, alignItems: 'flex-end' }} data-job="motion">
          <div style={column('220px')}>
            <Tick label="Patch Motion Correction" checked={on.motion} onChange={v => set('on', v, 'motion')} />
          </div>
          {on.motion && small('motion', 'trial', 'Only this many movies (empty: all)', '190px')}
        </div>
        <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="ctf">
          <div style={column('220px')}>
            <Tick label="Patch CTF Estimation" checked={on.ctf} disabled={!on.motion}
              onChange={v => set('on', v, 'ctf')} />
          </div>
          {on.ctf && small('ctf', 'amp_contrast', 'Amplitude contrast')}
          {on.ctf && small('ctf', 'trial', 'Only this many (empty: all)', '190px')}
        </div>
        <div style={{ marginTop: '8px' }} data-job="curate">
          <Tick label="Curate Exposures" checked={on.curate} disabled={!on.ctf} onChange={v => set('on', v, 'curate')} />
          {on.curate && (
            <>
              <p style={styles.hint}>
                With every box empty it waits for a person with full access to the project, who sets the limits in
                cryoSPARC and presses Done. With any box filled (lowest, highest) it applies them and finishes by itself.
              </p>
              <div style={row}>
                {Object.entries(thresholds).map(([key, label]) => (
                  <label key={key} style={column('170px')}>
                    {label}
                    <input type="text" value={form.curate.thresholds[key] || ''} placeholder="lowest, highest" style={input}
                      maxLength={40}
                      onChange={e => set('thresholds', { ...form.curate.thresholds, [key]: e.target.value }, 'curate')} />
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
        <div style={{ ...row, marginTop: '10px', alignItems: 'center' }}>
          <Tick label="Queue the jobs at once" checked={form.queue} onChange={v => set('queue', v)} />
          <label style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
            Cluster lane
            <select value={form.lane} style={{ ...styles.input, fontSize: '12px' }} disabled={!lists}
              onChange={e => set('lane', e.target.value)}>
              {!form.lane && <option value="">{lists ? 'No fit lane' : 'Not read yet'}</option>}
              {(lists ? lists.lanes : []).map(lane => <option key={lane} value={lane}>{lane}</option>)}
            </select>
          </label>
        </div>
      </Section>

      {form.mode === 'new' && (
        <Section name="sharing" title="Sharing" folded={folded} toggle={toggle}>
          {lists ? <Sharing coreApi={coreApi} lists={lists} form={form} set={set} last={last} group={group}
            proposal={proposal} shareChanged={shareChanged} proposeAgain={proposeAgain}
            moment={shareMoment(form, curationAt)} />
            : <div style={styles.hint}>cryoSPARC&apos;s users are not read yet.</div>}
        </Section>
      )}
    </>
  );
}

export default ExportSettings;
