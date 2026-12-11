// The people parts of the export form: where the work goes with who has access
// to it and who it can be shared with, and who is e-mailed when the export ends.
// Both use core's own people pickers and sharing dialog (coreApi.ui), the ones
// the rest of MFF uses.
import React from 'react';
import { errorText } from '../cryosparcFeed';
import {
  ACCESS_WORDS, accessList, canStillBeShared, cryosparcUserOf, destinationOf, grantsOf
} from '../exportForm';
import { styles } from './ExportParts';

// core takes at most 20 addresses; some may be for those given access
const MAX_ADDRESSES = 10;
const LEVELS = [{ value: 'read', label: ACCESS_WORDS.read }, { value: 'full', label: ACCESS_WORDS.full }];

// The destination: the project the export goes into (or is to make), who has
// access to it, who can be given it, and core's sharing panel to add people.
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
  const list = accessList(lists, form, project);
  const more = canStillBeShared(lists, list);
  const levels = lists && !lists.readOnly ? LEVELS.filter(l => l.value !== 'read') : LEVELS;

  // what the panel lists: read afresh, so that what someone else did in cryoSPARC shows
  const loadGrants = async () => {
    let now = lists;
    if (project) {
      const res = await api.get('/cryoem/rawdata/export/cryosparc?fresh=1', { timeout: 2 * 60 * 1000 });
      if (!res.data.problem) {
        now = res.data;
        adopt(res.data);
      }
    }
    return grantsOf(accessList(now, form, destinationOf(now, form)));
  };

  const onGrant = async ({ type, id, level }) => {
    if (type !== 'user') throw new Error('A cryoSPARC project is shared with people. Choose a person.');
    if (project) {
      try {
        await api.post(`/cryoem/rawdata/export/projects/${project.uid}/share`, { mffUserId: id, level }, { timeout: 3 * 60 * 1000 });
        const res = await api.get('/cryoem/rawdata/export/cryosparc?fresh=1', { timeout: 2 * 60 * 1000 });
        if (!res.data.problem) adopt(res.data);
      } catch (err) {
        throw new Error(errorText(err));
      }
      return;
    }
    const person = cryosparcUserOf(lists, id);
    if (!person) throw new Error('That person has no cryoSPARC user MFF can match: it needs the same user name or the same e-mail address.');
    set('share', [...form.share.filter(s => s.userId !== person.id), { userId: person.id, login: person.login, name: person.name, level }]);
  };

  const onRevoke = async ({ id }) => {
    if (project) throw new Error('MFF only adds access to a cryoSPARC project. Remove it in cryoSPARC.');
    const person = cryosparcUserOf(lists, id);
    set('share', form.share.filter(s => !person || s.userId !== person.id));
  };

  // only people who have a cryoSPARC user can be given access
  const candidateFilter = (type, candidate) => type === 'user' && !!cryosparcUserOf(lists, candidate.id);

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
            {project ? 'Shared with, and who it can be shared with' : 'To be shared with when the jobs have finished'}
          </div>
          {!lists.readOnly && <div style={styles.warn}>cryoSPARC cannot share read-only now.</div>}
          <div style={styles.hint} data-can-share>
            {more} {more === 1 ? 'person' : 'people'} with a cryoSPARC user can be added.
          </div>
          {inline
            ? (
              <ShareDialog inline showGroups={false} candidateFilter={candidateFilter}
                title={project ? `Share ${project.uid} "${project.title}"` : 'Share the new project'}
                levels={levels} loadGrants={loadGrants} onGrant={onGrant} onRevoke={onRevoke} onClose={() => {}} />
            )
            : <div style={styles.hint}>Needs MFF-core 0.1.349.</div>}
        </>
      )}
    </div>
  );
}

// Who is told by e-mail when the export ends, as well as whoever clicked Export:
// MFF people from core's picker (no-login accounts too: they still get e-mail),
// and any address typed. The list is kept with the
// export.
export function NotifyWhenDone({ coreApi, notify, set }) {
  const PeopleAndEmails = coreApi.ui && coreApi.ui.PeopleAndEmails;
  if (!PeopleAndEmails) return <div style={styles.hint}>Needs MFF-core 0.1.349.</div>;
  return (
    <div data-notify>
      <PeopleAndEmails includeNoLogin value={{ userIds: notify.users, emails: notify.emails }} maxEmails={MAX_ADDRESSES}
        onChange={v => set('notify', { users: v.userIds || [], emails: v.emails || [] })} />
    </div>
  );
}
