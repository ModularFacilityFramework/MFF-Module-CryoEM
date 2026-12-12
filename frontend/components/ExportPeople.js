// The people parts of the export form: where the work goes with who has access
// to it and who it can be shared with, and who is e-mailed when the export ends.
// Both use core's own people pickers and sharing dialog (coreApi.ui), the ones
// the rest of MFF uses.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../cryosparcFeed';
import {
  ACCESS_WORDS, accessList, canStillBeShared, cryosparcUserOf, destinationOf, grantsOf
} from '../exportForm';
import { useTableSort, SortTh } from '../tableSort';
import { Head, styles } from './ExportParts';
import { Tip } from '../help';

// core takes at most 20 addresses; some may be for those given access
const MAX_ADDRESSES = 10;
const LEVELS = [{ value: 'read', label: ACCESS_WORDS.read }, { value: 'full', label: ACCESS_WORDS.full }];
const FULL_ONLY = LEVELS.filter(l => l.value !== 'read');
const nothing = () => {};

// The destination: the project the export goes into (or is to make), and who it is
// shared with when the export ends. A project that is there already is shared
// with nobody while the export runs in it, then again with this list: who has
// access now, as the person may change it here. Nothing is changed in cryoSPARC
// from the form itself.
//   lists      cryoSPARC's, with each project's `shared` and each user's `mffUserId`
//   form, set  the export form
//   group      the MFF group the work goes to, or null
//   parent     the folder a new project is made in
//   adopt      takes a list of cryoSPARC's that was just read
export function Destination({ coreApi, lists, form, set, group, parent, adopt }) {
  const { api } = coreApi;
  const ShareDialog = coreApi.ui && coreApi.ui.ShareDialog;
  // core 0.1.349 has the panel inside the page and takes who is offered
  const inline = !!ShareDialog && typeof coreApi.ui.PeopleAndEmails === 'function';
  const project = destinationOf(lists, form);
  // the panel may ask again before the page has the change: what was just changed
  // here, until another project is chosen
  const edited = useRef(null);
  const editedFor = useRef('');
  const target = project ? project.id : 'new';
  if (editedFor.current !== target) {
    edited.current = null;
    editedFor.current = target;
  }
  const now = useRef({ lists, form });
  now.current = { lists, form };
  const list = accessList(lists, form, project, edited.current);
  const more = canStillBeShared(lists, list);
  const levels = lists && !lists.readOnly ? FULL_ONLY : LEVELS;
  // the project whose list was last read afresh from cryoSPARC
  const readFor = useRef('');

  // what the panel lists: for a project whose list is not changed, read afresh,
  // so that what someone else did in cryoSPARC shows
  const loadGrants = async () => {
    let { lists: at } = now.current;
    const { form: f } = now.current;
    if (edited.current) return grantsOf(accessList(at, f, destinationOf(at, f), edited.current));
    const chosen = destinationOf(at, f);
    // once for each project: what is read goes to the page, and the panel asking
    // again must not read again, or the two go round for ever
    if (chosen && !f.shareChanged && readFor.current !== chosen.id) {
      readFor.current = chosen.id;
      const res = await api.get('/cryoem/rawdata/export/cryosparc?fresh=1', { timeout: 2 * 60 * 1000 });
      if (!res.data.problem) {
        at = res.data;
        adopt(res.data);
      }
    }
    return grantsOf(accessList(at, f, destinationOf(at, f)));
  };

  const change = next => {
    edited.current = next;
    set('share', next);
  };
  const current = () => {
    const { lists: at, form: f } = now.current;
    return (edited.current || accessList(at, f, destinationOf(at, f)))
      .map(({ userId, login, name, level }) => ({ userId, login, name, level }));
  };

  const onGrant = async ({ type, id, level }) => {
    if (type !== 'user') throw new Error('A cryoSPARC project is shared with people. Choose a person.');
    const person = cryosparcUserOf(now.current.lists, id);
    if (!person) throw new Error('That person has no cryoSPARC user MFF can match: it needs the same user name or the same e-mail address.');
    change([...current().filter(s => s.userId !== person.id), { userId: person.id, login: person.login, name: person.name, level }]);
  };

  const onRevoke = async ({ id }) => {
    const text = String(id);
    const person = text.startsWith('cryosparc:') ? { id: text.slice('cryosparc:'.length) } : cryosparcUserOf(now.current.lists, id);
    if (!person) return;
    change(current().filter(s => s.userId !== person.id));
  };

  // only people who have a cryoSPARC user can be given access
  const candidateFilter = (type, candidate) => type === 'user' && !!cryosparcUserOf(lists, candidate.id);

  // the panel loads its list again when what it is handed changes, so it is
  // handed the same functions for as long as the project is the same one
  const latest = useRef(null);
  latest.current = { loadGrants, onGrant, onRevoke, candidateFilter };
  const panel = useMemo(() => ({
    loadGrants: (...args) => latest.current.loadGrants(...args),
    onGrant: (...args) => latest.current.onGrant(...args),
    onRevoke: (...args) => latest.current.onRevoke(...args),
    candidateFilter: (...args) => latest.current.candidateFilter(...args)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [target, form.shareChanged, JSON.stringify((project && project.shared) || [])]);

  return (
    <div data-destination>
      <div style={{ marginBottom: '6px' }}>
        {project ? (
          <>
            <b data-destination-project>{project.uid} &quot;{project.title}&quot;</b>, a project that is there already
            <div style={styles.path}>{project.dir}</div>
          </>
        ) : (
          <>
            <b data-destination-project>A new project{form.projectTitle ? ` "${form.projectTitle}"` : ''}</b>, made by this export
            <div style={styles.path}>{parent || 'No folder chosen yet'}</div>
          </>
        )}
        {group && <div style={styles.hint}>Group: {group.name}</div>}
      </div>
      {!lists && <div style={styles.hint}>cryoSPARC has not been read.</div>}
      {lists && (
        <>
          <div style={{ fontWeight: 'bold', marginTop: '8px' }}>
            {project ? 'Shared with: nobody while the export runs, then again with these people'
              : 'To be shared with when the jobs have finished'}
          </div>
          {!lists.readOnly && <div style={styles.warn}>cryoSPARC cannot share read-only now.</div>}
          <div style={styles.hint} data-can-share>
            {more} {more === 1 ? 'person' : 'people'} with a cryoSPARC user can be added.
          </div>
          {inline
            ? (
              <ShareDialog inline showGroups={false} candidateFilter={panel.candidateFilter}
                title={project ? `Share ${project.uid} "${project.title}"` : 'Share the new project'}
                levels={levels} loadGrants={panel.loadGrants} onGrant={panel.onGrant} onRevoke={panel.onRevoke}
                onClose={nothing} />
            )
            : <div style={styles.hint}>Needs MFF-core 0.1.349.</div>}
        </>
      )}
    </div>
  );
}

const RECIPIENT_COLUMNS = {
  email: { value: r => (r.on ? 1 : 0), type: 'number' },
  name: { value: r => r.name, type: 'text' },
  address: { value: r => r.address, type: 'text' },
  as: { value: r => r.as, type: 'text' }
};

// Who will get the e-mail when the export ends: ONE e-mail, everyone in To. The
// server works it out with the rule the e-mail itself follows
function Recipients({ coreApi, form, set }) {
  const [answer, setAnswer] = useState(null);
  const [problem, setProblem] = useState('');
  const asked = JSON.stringify({
    mode: form.mode, projectId: form.projectId, share: form.share, shareChanged: !!form.shareChanged,
    // not `off`: a tick changes nothing in who is on the list
    notify: { users: form.notify.users, emails: form.notify.emails }
  });
  useEffect(() => {
    let stopped = false;
    const timer = setTimeout(() => {
      coreApi.api.post('/cryoem/rawdata/export/recipients', { form: JSON.parse(asked) }, { timeout: 2 * 60 * 1000 })
        .then(res => { if (!stopped) { setAnswer(res.data); setProblem(''); } })
        .catch(err => { if (!stopped) setProblem(errorText(err)); });
    }, 400);
    return () => { stopped = true; clearTimeout(timer); };
  }, [coreApi.api, asked]);
  const off = new Set(form.notify.off);
  const rows = ((answer && answer.recipients) || []).map(r => ({ ...r, on: !(r.keys || []).some(k => off.has(k)) }));
  const tickRow = (r, on) => {
    const rest = form.notify.off.filter(k => !(r.keys || []).includes(k));
    set('notify', { ...form.notify, off: on ? rest : [...rest, ...(r.keys || [])] });
  };
  const table = useTableSort(coreApi, rows, RECIPIENT_COLUMNS, 'cryoem.rawdata.export.recipients');
  return (
    <div data-recipients style={{ marginTop: '8px' }}>
      <div style={{ fontWeight: 'bold' }}>Who gets the e-mail when the export ends: one e-mail, everyone ticked in To</div>
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      {!answer && !problem && <div style={styles.hint}>Working out who gets it…</div>}
      {answer && (
        <div style={styles.scroll}>
          <table style={{ ...styles.table, minWidth: '420px' }}>
            <thead>
              <tr>
                <SortTh coreApi={coreApi} table={table} column="email" label="E-mail" style={styles.th}>
                  <Tip coreApi={coreApi} tab="cryosparc_export" tipKey="mailtick">E-mail</Tip>
                </SortTh>
                <Head coreApi={coreApi} table={table} heads={[['name', 'Name'], ['address', 'Address'], ['as', 'Why']]} />
              </tr>
            </thead>
            <tbody>
              {table.rows.map(r => (
                <tr key={r.address} data-recipient={r.address}>
                  <td style={styles.td}>
                    <input type="checkbox" aria-label={`E-mail ${r.name || r.address}`} checked={r.on}
                      onChange={e => tickRow(r, e.target.checked)} />
                  </td>
                  <td style={styles.td}>{r.name}</td>
                  <td style={{ ...styles.td, overflowWrap: 'anywhere' }}>{r.address}</td>
                  <td style={styles.td}>{r.as}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {answer && (answer.missing || []).map(m => (
        <div key={`${m.name} ${m.why}`} style={styles.warn} data-not-emailed>Not e-mailed: {m.name}. {m.why}</div>
      ))}
    </div>
  );
}

// Who is told by e-mail when the export ends, as well as whoever clicked Export:
// MFF people from core's picker (every active account with an address, no-login
// ones included, core >= 0.1.351), and any address typed. The list is kept with the export. Below it, everyone
// who will get that e-mail.
export function NotifyWhenDone({ coreApi, form, set }) {
  const PeopleAndEmails = coreApi.ui && coreApi.ui.PeopleAndEmails;
  const { notify } = form;
  return (
    <div data-notify>
      {PeopleAndEmails
        ? (
          <PeopleAndEmails value={{ userIds: notify.users, emails: notify.emails }} maxEmails={MAX_ADDRESSES}
            onChange={v => set('notify', { ...notify, users: v.userIds || [], emails: v.emails || [] })} />
        )
        : <div style={styles.hint}>Needs MFF-core 0.1.349.</div>}
      <Recipients coreApi={coreApi} form={form} set={set} />
    </div>
  );
}
