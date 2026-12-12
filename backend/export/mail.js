// The e-mails an export sends, through core's notify(). Every one is written
// down first (cryoem_cs_export_mails) with what became of it, and logged.
//
// The "finished" one goes once, when the last job is finished and, for a new
// project that was to be shared, the sharing is done: ONE e-mail, to whoever
// clicked Export and everyone the project was shared with, with every access
// that was granted (the owner, the account MFF signs in with, is not listed).
// Whoever clicked has a row that waits as "pending" from the start of the
// export, so a restart loses nothing. All other e-mails go to them alone. Every
// e-mail has the MFF account named in the settings (copyTo) in Cc, if it is not in To, and
// everybody sees every address: core's notify() does that with `cc`.
// Who an e-mail is for is written down with it (cryoem_cs_export_mail_people).
//
// notify() says ok even when the mail server took nothing: only `emailed` tells.
// An e-mail that did not go is tried again, later and later, from the text that
// was written down. And notify() can take minutes on a bad mail server, so
// nothing waits for it. It cuts a message at 4000 characters without saying so.
const { labelOf, shareDue, sharePeopleOf, unsharedBy } = require('./plan');
const { datesInText } = require('../utils/dates');
const { accountFinder } = require('../cryosparc/groupLinks');

// a plain e-mail address, as cryoSPARC holds it
const ADDRESS = /^[^\s@<>,;"]{1,64}@[^\s@<>,;"]{1,190}\.[^\s@<>,;"]{2,60}$/;
const FINISHED = 'finished';
// the finished e-mail sent again by hand: 'finished again <time>'
const AGAIN = 'finished again ';
const AGAIN_EVERY_MS = 60 * 1000;
const MINUTE = 60 * 1000;
// how long after each try that did not go the next one may follow
const WAITS_MS = [5, 15, 60, 3 * 60, 6 * 60, 12 * 60, 24 * 60].map(m => m * MINUTE);
const TRIES = WAITS_MS.length + 1;
const MAX_MESSAGE = 3900;
const MAX_ERROR = 400;
const NOT_TAKEN = 'The mail server did not take it, or the MFF account cannot be e-mailed.';
const NO_ADDRESS = 'No MFF account matches this cryoSPARC user, and cryoSPARC has no e-mail address for them.';
// what an e-mail to a person with no account was told before addresses were looked for
const OLD_NO_ACCOUNT = 'No MFF account matches this cryoSPARC user.';
const MAX_EXTRA = 20;
const NOT_SENT_TO_ADDRESS = 'This MFF-core cannot e-mail an address that has no account or cannot sign in.';
const TOO_MANY_ADDRESSES = 'An e-mail can go to at most 20 addresses of people who have no account or cannot sign in.';
// the row of someone who was given access: "access <cryoSPARC user name>"
const ACCESS = 'access ';
const accessMark = login => `${ACCESS}${login}`.slice(0, 60);
const NOTIFY_MARK = 'addresses named by the person who asked';

// the people named for the end of the export: { users: [{ id, name, email? }],
// emails: [plain addresses] } (`email`: a no-login account, kept with its address)
function namedOf(row) {
  const named = ((row.request || {}).settings || {}).notify || {};
  return {
    users: (Array.isArray(named.users) ? named.users : []).filter(u => u && Number(u.id)),
    emails: (Array.isArray(named.emails) ? named.emails : []).filter(e => typeof e === 'string' && ADDRESS.test(e))
  };
}

// the rows the person who asked unticked in "Who gets the e-mail when the export
// ends": "user:<MFF id>" and addresses, in lower case. They get no e-mail of this
// export; who has access is not touched
function offOf(row) {
  const off = (((row.request || {}).settings || {}).notify || {}).off;
  return Array.isArray(off) ? off : [];
}

const accountName = a => `${[a.first_name, a.last_name].filter(Boolean).join(' ') || a.username} (${a.username})`;
const LEVEL_WORDS = { full: 'full access', read: 'read-only' };

// Who ONE e-mail goes to, all of them in To together. Pure: the e-mail itself
// and the form's list of who will get it (exportRoutes.js) both use it.
//   accounts    core's listUsers()
//   clickerId   the MFF user who asked for the export
//   copyName    the user name of the account copied on every export e-mail, or ''
//   people      those the project is (to be) shared with: [{ login, name, level,
//               mffUser?, email? }] (`email`: the address cryoSPARC holds)
//   named       { users, emails } named for the end of the export (namedOf)
//   canExtra    whether core can send to an address that has no account
//   off         the unticked rows (offOf): left out
// Every active MFF account with an address is sent to by its id, whatever its
// account type (core >= 0.1.351 e-mails no-login accounts too); a person with no
// MFF account, at the address cryoSPARC holds. Each address once.
// { ids, extra, shown: [{ name, address, as }], keys: what unticks each of
//   shown, in its order, missing: [{ login, name, why }], unticked: how many
//   were left out }
function recipientsOf({
  accounts = [], clickerId = 0, copyName = '', people = [], named = { users: [], emails: [] }, canExtra = true, off = []
}) {
  const live = accounts.filter(a => !a.registration_pending && a.status !== 'inactive');
  const byId = id => live.find(a => Number(a.id) === Number(id)) || null;
  const find = accountFinder(accounts);
  const ids = [];
  const extra = [];
  const shown = [];
  const missing = [];
  const keys = [];
  const no = new Set(off.map(k => String(k).toLowerCase()));
  let unticked = 0;
  const seen = new Set();
  const addressOf = value => (typeof value === 'string' && ADDRESS.test(value.trim()) ? value.trim() : '');
  const put = (name, address, as, id = null) => {
    const key = address ? address.toLowerCase() : `id ${id}`;
    if (id && ids.includes(Number(id))) return;
    if (seen.has(key)) return;
    seen.add(key);
    const mine = [...(id ? [`user:${Number(id)}`] : []), ...(address ? [address.toLowerCase()] : [])];
    if (mine.some(k => no.has(k))) {
      unticked += 1;
      return;
    }
    if (id) ids.push(Number(id));
    else if (!canExtra) {
      missing.push({ name, why: NOT_SENT_TO_ADDRESS });
      return;
    } else if (extra.length >= MAX_EXTRA) {
      missing.push({ name, why: TOO_MANY_ADDRESSES });
      return;
    } else extra.push(address);
    shown.push({ name, address, as });
    keys.push(mine);
  };
  // true when the account was used: it has an address to send to
  const byAccount = (account, as) => {
    const address = account ? addressOf(account.email) : '';
    if (!address) return false;
    put(accountName(account), address, as, account.id);
    return true;
  };
  byAccount(byId(clickerId), 'Asked for the export');
  if (copyName) {
    byAccount(live.find(a => String(a.username || '').toLowerCase() === String(copyName).toLowerCase()), 'Copy of every export e-mail');
  }
  for (const person of people) {
    const as = `Shared with, ${LEVEL_WORDS[person.level] || 'access'}`;
    const found = person.mffUser ? byId(person.mffUser) : ((find({ login: person.login, emails: person.email ? [person.email] : [] }) || {}).user || null);
    const usable = found && !found.registration_pending && found.status !== 'inactive' ? found : null;
    if (byAccount(usable, as)) continue;
    const address = addressOf(person.email);
    if (address) put(person.name && person.name !== person.login ? `${person.name} (${person.login})` : person.login, address, as);
    else missing.push({ login: person.login, name: person.name || person.login, why: NO_ADDRESS });
  }
  for (const user of named.users) {
    if (byAccount(byId(user.id), 'Named for the e-mail')) continue;
    const address = addressOf(user.email);
    if (address) put(user.name || '', address, 'Named for the e-mail');
  }
  for (const address of named.emails) put('', address.trim(), 'Address named for the e-mail');
  return { ids, extra, shown, keys, missing, unticked };
}

// the address cryoSPARC's web pages are at ('' when it is not known): the e-mail
// links to the project or workspace there
let webBase = () => '';
const webLink = row => {
  const base = webBase();
  const project = (row.progress || {}).project;
  if (!base || !project) return '';
  const workspace = (row.progress || {}).workspace;
  // cryoSPARC's own links: a project lists its workspaces, a workspace its jobs
  return !project.made && workspace ? `${base}/browse/${project.uid}-${workspace.uid}-J*` : `${base}/browse/${project.uid}-W*`;
};

const ITEMS = {
  imported_movies: 'movies imported', micrographs: 'micrographs', micrographs_incomplete: 'incomplete',
  exposures: 'exposures', exposures_incomplete: 'incomplete', exposures_accepted: 'accepted',
  exposures_rejected: 'rejected'
};
const STATUS = { gone: 'not in cryoSPARC any more', waiting: 'waiting for you' };

const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

// one line for each job: its number, what it is, how it ended and what it made
//   found   what was seen in cryoSPARC (runs.js), for an export that ended early
function jobLines(jobs, found = null) {
  return jobs.map(job => {
    if (!job.uid) return `- ${labelOf(job.key)}: not made`;
    if (found && !found.failed && !found.jobs.includes(job.uid)) return `- ${labelOf(job.key)}: ${job.uid} is not in cryoSPARC`;
    const made = Object.entries(job.items || {}).filter(([key]) => ITEMS[key])
      .map(([key, n]) => `${n} ${ITEMS[key]}`).join(', ');
    return [
      `- ${job.uid} ${labelOf(job.key)}: ${STATUS[job.status] || job.status || 'made'}`,
      made ? ` (${made})` : '',
      job.error ? `. ${cut(datesInText(job.error), MAX_ERROR)}` : ''
    ].join('');
  });
}

const projectOf = row => (row.progress || {}).project || null;
const workspaceOf = row => (row.progress || {}).workspace || null;
const where = row => [(projectOf(row) || {}).uid, (workspaceOf(row) || {}).uid].filter(Boolean).join(' ');

// the project or workspace, in words
function placeLines(row) {
  const project = projectOf(row);
  if (!project) return [];
  const settings = (row.request || {}).settings || {};
  const named = (uid, title) => (title ? `${uid} "${title}"` : uid);
  const lines = [`${project.made ? 'New project' : 'Project'}: ${named(project.uid, project.title)}`];
  if (project.dir) lines.push(`Project folder: ${project.dir}`);
  const workspace = workspaceOf(row);
  const found = (row.progress || {}).found;
  if (workspace && found && !found.failed && !found.workspace) lines.push(`Workspace: ${workspace.uid} is not in cryoSPARC`);
  else if (workspace) {
    lines.push(`${project.made ? 'Workspace' : 'New workspace'}: ${named(workspace.uid, settings.workspaceTitle)}`);
  }
  if ((row.progress || {}).note) lines.push(row.progress.note);
  if (found && found.failed) lines.push('MFF could not check cryoSPARC: the numbers here are what it asked for.');
  return lines;
}

// those the export gave access to: never the owner, the account MFF signs in with
const given = (row, share) => ((share && share.results) || [])
  .filter(r => r.result !== 'owns it' && r.login !== (row.progress || {}).account);

// every access that was granted, as it now is
function accessLines(row, share) {
  const list = given(row, share);
  if (!list.length) return [];
  return ['Access granted:', ...list.map(r => {
    // somebody who had more than was asked keeps it
    const full = r.level === 'full' || /^had full access already/.test(r.result);
    return `- ${r.name && r.name !== r.login ? `${r.name} (${r.login})` : r.login}: ${full ? 'full access' : 'read-only'}`;
  })];
}

function body(row, first, more = []) {
  const jobs = (row.progress || {}).jobs || [];
  const link = webLink(row);
  const found = (row.progress || {}).found || null;
  return cut([
    cut(first, 2000), '', `Exported by: ${row.createdByName || 'an MFF user'}`, `Dataset: ${row.datasetPath}`, ...placeLines(row),
    ...(link ? [`Open in cryoSPARC: ${link}`] : []),
    // the jobs come before what may be long, so that a cut never loses them
    ...(jobs.length ? ['', 'Jobs:', ...jobLines(jobs, found)] : []),
    ...(more.length ? ['', ...more] : [])
  ].join('\n'), MAX_MESSAGE);
}

const title = (what, row) => `cryoSPARC export ${what}${where(row) ? `: ${where(row)}` : ''}`;

const mails = {
  // for whoever clicked Export and everyone who was given access
  finished(row, share) {
    const access = accessLines(row, share);
    const shared = access.length > 0;
    // a project that was there already had nobody on it while the export ran
    const again = unsharedBy(row);
    const first = shared ? `The export to cryoSPARC is finished and the project is shared${again ? ' again' : ''}.`
      : 'The export to cryoSPARC is finished.';
    const project = projectOf(row);
    const none = project && project.made && !shared ? ['Access granted: none.'] : [];
    return {
      title: title(shared ? `finished and shared${again ? ' again' : ''}` : 'finished', row),
      message: body(row, first, shared ? access : none)
    };
  },
  // a job has failed: the chain cannot go on. (Nothing is sent while jobs are going
  // or waiting: the one e-mail is the "finished" one)
  jobs(row, total, share) {
    const at = total.job ? ` at ${labelOf(total.job)}` : '';
    let unshared = [];
    if (share && share.state !== 'shared') {
      if (!unsharedBy(row)) unshared = ['The project is not shared. "Share now" is in the export\'s history.'];
      else if (share.state === 'held') unshared = ['Access to the project was not given back. "Share now" is in the export\'s history.'];
      else unshared = ['Access to the project is being given back to those who had it.'];
    }
    return {
      title: title('failed', row),
      message: body(row, `A job of your export to cryoSPARC failed${at}.`, [...unshared, ...accessLines(row, share)])
    };
  },
  // the export itself ended while it was being made: `at`, the step it was at, and
  // `todo`, what to do about it (runs.js, whatToDo)
  ended(row, detail, at = '', todo = '') {
    const how = row.status === 'stopped' || row.status === 'unknown' ? 'stopped' : 'failed';
    const first = [`Your export to cryoSPARC ${how}${at ? ` at ${at}` : ''}.`, detail, ...(todo ? ['', `What to do: ${todo}`] : [])];
    return { title: title(how, row), message: body(row, first.join('\n')) };
  },
  notShared(row, why, finished, share) {
    return {
      title: title(finished ? 'finished, project not shared' : 'project not shared', row),
      message: body(row, `${finished ? 'The jobs of your export to cryoSPARC are finished, but' : 'Your export to cryoSPARC:'} ` +
        `MFF has not shared the project. ${why}`, accessLines(row, share))
    };
  }
};

//   notifyCc   whether core's notify() takes `cc`; without it each person is sent their own
//   notifyExtra whether it takes `extraTo` (addresses with no account), with cc: a flag or a function that says
//   webBase    () => the address cryoSPARC's web pages are at, or ''
function createExportMail({
  store, notify = null, listUsers = null, now = Date.now, log = console, curationAt, notifyCc = false,
  copyTo = '', webBase: base = null, notifyExtra = false
}) {
  if (base) webBase = base;
  // "export mark" of those being sent, and what resolves when each is recorded
  const flying = new Map();
  const keyOf = (exportId, mark) => `${exportId} ${mark}`;

  async function send(kept, text, tries) {
    const { exportId, mark, toUser } = kept;
    const people = await store().mailPeople(exportId, mark);
    const to = people.to.length || people.extra.length ? people.to : [toUser];
    let answer;
    try {
      // with `cc` (even empty) core sends ONE e-mail, everyone in To
      answer = notifyCc
        ? await notify(to, { ...text, cc: people.cc, ...(people.extra.length ? { extraTo: people.extra } : {}) })
        : await notify([...to, ...people.cc], text);
    } catch (err) {
      answer = { ok: false, error: err.message };
    }
    const { ok, notified = 0, emailed = 0, error } = answer || {};
    const sent = !!ok && emailed > 0;
    const again = !sent && tries < TRIES;
    let state = 'failed';
    if (sent) state = 'sent';
    else if (again) state = 'pending';
    const why = sent ? '' : String(error || NOT_TAKEN).slice(0, 500);
    await store().moveMail(exportId, mark, 'sending', { state, notified, emailed, error: why, updatedAt: now() });
    const listed = (kept.recipients || []).map(r => (r.name ? `${r.name} <${r.address}>` : r.address)).join(', ');
    const who = listed || `user ${to.join(', ')}${people.extra.length ? ` and ${people.extra.length} address${people.extra.length > 1 ? 'es' : ''}` : ''}`;
    if (sent) log.log(`[cryoem] export ${exportId}: e-mail "${mark}" sent, all in To, to: ${who}`);
    else {
      log.log(`[cryoem] export ${exportId}: e-mail "${mark}" to ${who} not sent ` +
        `(try ${tries}${again ? ', to be tried again' : ''}): ${why}`);
    }
  }

  // sends one whose row says "pending", with `text` or with what was written
  // down. Resolves once it is on its way, not once it has gone
  async function deliver(exportId, mark, text = null) {
    const key = keyOf(exportId, mark);
    if (flying.has(key)) return;
    let done;
    flying.set(key, new Promise(resolve => { done = resolve; }));
    const end = () => {
      flying.delete(key);
      done();
    };
    let sending = false;
    try {
      const kept = await store().mailOf(exportId, mark);
      if (!kept || kept.state !== 'pending') return;
      const wanted = text || { title: kept.title, message: kept.message };
      const asSent = { title: wanted.title.slice(0, 200), message: wanted.message };
      const tries = kept.tries + 1;
      if (!(await store().moveMail(exportId, mark, 'pending',
        { state: 'sending', ...asSent, tries, updatedAt: now() }))) return;
      sending = true;
      send(kept, asSent, tries)
        .catch(err => log.error(`[cryoem] export ${exportId} e-mail: ${err.message}`))
        .finally(end);
    } finally {
      if (!sending) end();
    }
  }

  const expect = (exportId, toUser) => store().addMail({ exportId, mark: FINISHED, toUser, at: now() });

  const copyName = () => String((typeof copyTo === 'function' ? copyTo() : copyTo) || '').trim();
  const canExtra = () => notifyCc && (typeof notifyExtra === 'function' ? notifyExtra() : notifyExtra);
  const accounts = async () => {
    try {
      return listUsers ? await listUsers() : [];
    } catch (err) {
      log.error(`[cryoem] listUsers: ${err.message}`);
      return [];
    }
  };

  // Who one e-mail of an export goes to, all in To (recipientsOf):
  //   share      the sharing row: those given access (its results)
  //   withShare  also those the project is to be shared with who are not in it
  //   withNamed  also those named for the end of the export
  async function recipientsFor(row, { share = null, withShare = false, withNamed = false } = {}) {
    const given2 = given(row, share);
    const people = [...given2];
    if (withShare) {
      for (const p of sharePeopleOf(row)) {
        if (!people.some(g => g.login === p.login)) people.push(p);
      }
    }
    return recipientsOf({
      accounts: await accounts(), clickerId: row.createdBy, copyName: copyName(), people,
      named: withNamed ? namedOf(row) : { users: [], emails: [] }, canExtra: canExtra(), off: offOf(row)
    });
  }

  // every box unticked: nothing goes, and the sender must not fall back to
  // whoever asked
  const nobody = (row, rec) => !rec.ids.length && !rec.extra.length &&
    (rec.unticked > 0 || offOf(row).includes(`user:${row.createdBy}`));

  // who it is for, written down before it is sent; those who cannot be e-mailed
  // are written down as not sent, with why
  async function writePeople(row, mark, text, rec) {
    await store().setMailPeople(row.id, mark, { to: rec.ids, cc: [], extra: rec.extra });
    await store().setMailRecipients(row.id, mark, rec.shown);
    for (const gone of rec.missing) {
      const own = gone.login ? accessMark(gone.login) : NOTIFY_MARK;
      await store().addMail({ exportId: row.id, mark: own, toUser: 0, at: now() });
      if (await store().moveMail(row.id, own, 'pending', {
        state: 'failed', title: text.title.slice(0, 200), message: text.message, error: gone.why, updatedAt: now()
      })) log.log(`[cryoem] export ${row.id}: e-mail "${own}" not sent: ${gone.why}`);
    }
    if (nobody(row, rec) && await store().moveMail(row.id, mark, 'pending', {
      state: 'none', title: text.title.slice(0, 200), message: text.message, updatedAt: now()
    })) log.log(`[cryoem] export ${row.id}: e-mail "${mark}" not sent: every E-mail box was unticked`);
  }

  return {
    // the finished e-mail is owed from the start of the export
    expect,
    // no longer owed: the export made nothing, or was left unfinished
    forget: exportId => store().dropMail(exportId, FINISHED),

    // one of the others: written down and sent. `mark` says which, so that the
    // same one is not sent twice
    // `withNamed`: also to the people named for the end of the export (a failure)
    async tell(row, mark, text, withNamed = false) {
      if (!notify) return;
      try {
        await store().addMail({ exportId: row.id, mark, toUser: row.createdBy, at: now() });
        // an end: also everyone on the project's sharing, as it is or is to be
        const share = withNamed ? await store().shareOf(row.id) : null;
        await writePeople(row, mark, text, await recipientsFor(row, { share, withShare: withNamed, withNamed }));
        await deliver(row.id, mark, text);
      } catch (err) {
        log.error(`[cryoem] export ${row.id} e-mail: ${err.message}`);
      }
    },

    // the jobs as just read, and the sharing as it is now: if everything is done,
    // the finished e-mail goes, once
    // `withAddresses`: given the sharing row, answers it with the address of each
    // person who has no account, where it was not kept
    async finishIfDue(row, withAddresses = null) {
      if (!notify || row.status !== 'created') return;
      try {
        if (!shareDue((row.progress || {}).jobs || [], curationAt).due) return;
        let share = await store().shareOf(row.id);
        if (share && share.state !== 'shared') return;
        await expect(row.id, row.createdBy);
        const kept = await store().mailOf(row.id, FINISHED);
        // one that was tried already waits for retry()
        if (kept.state !== 'pending' || kept.tries) return;
        // who it is for is written down first: while this one is untouched, all
        // of it is looked at again after a restart
        if (withAddresses && share) share = await withAddresses(share);
        const text = mails.finished(row, share);
        await writePeople(row, FINISHED, text, await recipientsFor(row, { share, withShare: true, withNamed: true }));
        await deliver(row.id, FINISHED, text);
      } catch (err) {
        log.error(`[cryoem] export ${row.id} e-mail: ${err.message}`);
      }
    },

    // exports whose finished e-mail went without someone given access who has no MFF
    // account ("not sent: No MFF account matches this cryoSPARC user", the old
    // rules), and that were not sent again yet: they are owed it once, by MFF
    async owedAgain() {
      const all = await store().mails();
      const again = new Set(all.filter(m => m.mark.startsWith(AGAIN)).map(m => m.exportId));
      return new Set(all.filter(m => m.mark.startsWith(ACCESS) && m.state === 'failed' && m.error === OLD_NO_ACCOUNT &&
        !again.has(m.exportId)).map(m => m.exportId));
    },

    // that one send, if the export is finished and shared and the first e-mail was
    // dealt with. Resolves true when it was sent
    async resendOwed(row, share, withAddresses) {
      if (!notify || row.status !== 'created' || !share || share.state !== 'shared') return false;
      if (!shareDue((row.progress || {}).jobs || [], curationAt).due) return false;
      const kept = await store().mailOf(row.id, FINISHED);
      if (!kept || kept.state !== 'sent') return false;
      try {
        const done = await this.resend(row, await withAddresses(share));
        if (done.problem) return false;
        log.log(`[cryoem] export ${row.id}: finished e-mail sent again: people given access with no MFF account had not been told`);
        return true;
      } catch (err) {
        log.error(`[cryoem] export ${row.id} e-mail: ${err.message}`);
        return false;
      }
    },

    // The finished e-mail again, by hand, with the rules of now: everyone given
    // access who has an MFF account, and the address cryoSPARC holds for each who
    // has none (`share` carries it). Written down like any e-mail. Resolves
    // { problem } or { mark }
    async resend(row, share) {
      if (!notify) return { problem: 'This MFF-core cannot send e-mail.' };
      const recent = (await store().mails()).some(m => m.exportId === row.id && m.mark.startsWith(AGAIN) &&
        now() - m.createdAt < AGAIN_EVERY_MS);
      if (recent) return { problem: 'It was sent again a moment ago. Wait a minute.' };
      const text = mails.finished(row, share);
      const rec = await recipientsFor(row, { share, withShare: true, withNamed: true });
      if (nobody(row, rec)) return { problem: 'Nobody is to be e-mailed: every E-mail box was unticked for this export.' };
      // the earlier "no account / no address" notes are looked at afresh
      for (const kept of await store().mails()) {
        if (kept.exportId === row.id && kept.mark.startsWith(ACCESS)) await store().dropMail(row.id, kept.mark);
      }
      const mark = `${AGAIN}${now()}`;
      await store().addMail({ exportId: row.id, mark, toUser: row.createdBy, at: now() });
      await writePeople(row, mark, text, rec);
      await deliver(row.id, mark, text);
      return { mark };
    },

    // every so often: those that did not go are tried again when their time has
    // come. One cut short by a restart is not: it may have gone
    async retry() {
      for (const kept of await store().mails()) {
        if (kept.state === 'sending' && !flying.has(keyOf(kept.exportId, kept.mark))) {
          const error = 'MFF was restarted while sending it: it is not known whether it went.';
          if (await store().moveMail(kept.exportId, kept.mark, 'sending', { state: 'failed', error, updatedAt: now() })) {
            log.log(`[cryoem] export ${kept.exportId}: e-mail "${kept.mark}": ${error}`);
          }
        } else if (notify && kept.state === 'pending' && kept.tries &&
          now() - kept.updatedAt >= WAITS_MS[Math.min(kept.tries, WAITS_MS.length) - 1]) {
          await deliver(kept.exportId, kept.mark);
        }
      }
    },

    // for the tests: resolves when nothing is on its way
    async idle() {
      while (flying.size) await Promise.all([...flying.values()]);
    }
  };
}

module.exports = { createExportMail, recipientsOf, namedOf, mails, jobLines, FINISHED, AGAIN, ADDRESS, ACCESS, TRIES, WAITS_MS, MAX_MESSAGE };
