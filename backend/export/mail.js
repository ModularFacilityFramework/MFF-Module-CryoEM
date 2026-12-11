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
const { STEPS, shareDue } = require('./plan');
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
const TOO_MANY = 'No MFF account matches this cryoSPARC user, and an e-mail can go to at most 20 addresses of people with no account.';
const NOT_SENT_TO_ADDRESSES = 'This MFF-core cannot e-mail an address that has no account, so the addresses named for the end of the export were not e-mailed.';
const NO_SENDING = 'No MFF account matches this cryoSPARC user, and this MFF-core cannot e-mail an address that has no account.';
// the row of someone who was given access: "access <cryoSPARC user name>"
const ACCESS = 'access ';
const accessMark = login => `${ACCESS}${login}`.slice(0, 60);
const NOTIFY_MARK = 'addresses named by the person who asked';

// whom the person who asked named to be e-mailed when the export ends: their
// MFF accounts and plain addresses. Core's notify() e-mails only accounts that
// can log in, so a no-login account (one kept with its `email`) is sent to by address
function namedFor(row) {
  const named = ((row.request || {}).settings || {}).notify || {};
  const users = Array.isArray(named.users) ? named.users : [];
  const isAddress = e => typeof e === 'string' && ADDRESS.test(e);
  const typed = (Array.isArray(named.emails) ? named.emails : []).filter(isAddress);
  const emails = [];
  for (const e of [...typed, ...users.map(u => u && u.email).filter(isAddress)]) {
    if (!emails.some(k => k.toLowerCase() === e.toLowerCase())) emails.push(e);
  }
  return {
    ids: users.filter(u => u && !isAddress(u.email)).map(u => Number(u.id)).filter(Boolean),
    emails
  };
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

const labelOf = key => (STEPS.find(s => s.key === key) || {}).label || key;
const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

// one line for each job: its number, what it is, how it ended and what it made
function jobLines(jobs) {
  return jobs.map(job => {
    if (!job.uid) return `- ${labelOf(job.key)}: not made`;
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
  if (workspace) {
    lines.push(`${project.made ? 'Workspace' : 'New workspace'}: ${named(workspace.uid, settings.workspaceTitle)}`);
  }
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
  return cut([
    cut(first, 1000), '', `Exported by: ${row.createdByName || 'an MFF user'}`, `Dataset: ${row.datasetPath}`, ...placeLines(row),
    ...(link ? [`Open in cryoSPARC: ${link}`] : []),
    // the jobs come before what may be long, so that a cut never loses them
    ...(jobs.length ? ['', 'Jobs:', ...jobLines(jobs)] : []),
    ...(more.length ? ['', ...more] : [])
  ].join('\n'), MAX_MESSAGE);
}

const title = (what, row) => `cryoSPARC export ${what}${where(row) ? `: ${where(row)}` : ''}`;

const mails = {
  // for whoever clicked Export and everyone who was given access
  finished(row, share) {
    const access = accessLines(row, share);
    const shared = access.length > 0;
    const first = shared ? 'The export to cryoSPARC is finished and the project is shared.'
      : 'The export to cryoSPARC is finished.';
    const project = projectOf(row);
    const none = project && project.made && !shared ? ['Access granted: none.'] : [];
    return {
      title: title(shared ? 'finished and shared' : 'finished', row),
      message: body(row, first, shared ? access : none)
    };
  },
  // a job has failed: the chain cannot go on. (Nothing is sent while jobs are going
  // or waiting: the one e-mail is the "finished" one)
  jobs(row, total, share) {
    const at = total.job ? ` at ${labelOf(total.job)}` : '';
    const unshared = share && share.state !== 'shared'
      ? ['The project is not shared. "Share now" is in the export\'s history.'] : [];
    return {
      title: title('failed', row),
      message: body(row, `A job of your export to cryoSPARC failed${at}.`, [...unshared, ...accessLines(row, share)])
    };
  },
  // the export itself ended while it was being made
  ended(row, detail) {
    return { title: title('failed', row), message: body(row, `Your export to cryoSPARC failed. ${detail}`) };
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
    const to = people.to.length ? people.to : [toUser];
    let answer;
    try {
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
    const who = `user ${to.join(', ')}${people.extra.length ? ` and ${people.extra.length} address${people.extra.length > 1 ? 'es' : ''} of people with no MFF account` : ''}` +
      `${people.cc.length ? `, copy to user ${people.cc.join(', ')}` : ''}`;
    if (sent) log.log(`[cryoem] export ${exportId}: e-mail "${mark}" sent to ${who}`);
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

  // the MFF account that is copied on every e-mail, or 0. copyTo: its user name,
  // or what gives it (the setting is read again each time)
  async function copyUser() {
    try {
      const name = String((typeof copyTo === 'function' ? copyTo() : copyTo) || '').toLowerCase();
      if (!listUsers || !name) return 0;
      const found = (await listUsers()).find(u => String(u.username || '').toLowerCase() === name);
      return found ? Number(found.id) : 0;
    } catch (err) {
      return 0;
    }
  }

  // the people named for the end of the export: { ids, emails }. Addresses are
  // used only where core can send to them; otherwise that is written down
  async function namedPeople(row, text) {
    const named = namedFor(row);
    const canSend = notifyCc && (typeof notifyExtra === 'function' ? notifyExtra() : notifyExtra);
    if (named.emails.length && !canSend) {
      await store().addMail({ exportId: row.id, mark: NOTIFY_MARK, toUser: 0, at: now() });
      if (await store().moveMail(row.id, NOTIFY_MARK, 'pending', {
        state: 'failed', title: text.title.slice(0, 200), message: text.message, error: NOT_SENT_TO_ADDRESSES, updatedAt: now()
      })) log.log(`[cryoem] export ${row.id}: e-mail to the addresses named not sent: ${NOT_SENT_TO_ADDRESSES}`);
      named.emails = [];
    }
    return named;
  }

  // who an e-mail is for: whoever clicked, `others`, and the copy
  async function writePeople(exportId, mark, clicked, others = [], extra = []) {
    const to = [...new Set([Number(clicked), ...others.map(Number)])].filter(Boolean);
    const copy = await copyUser();
    const cc = copy && !to.includes(copy) ? [copy] : [];
    await store().setMailPeople(exportId, mark, { to, cc, extra });
  }

  // those who were given access, besides whoever clicked: { ids: their MFF accounts,
  // extra: the e-mail addresses of those with no account }. Their account was found
  // when the project was shared; failing that, it is looked for by user name. One
  // with no account is e-mailed at the address cryoSPARC holds for them; with no
  // address either (or no way to send to one), it is recorded as not mailed, and
  // says why
  async function accessUsers(row, share) {
    const people = given(row, share);
    if (!people.length) return { ids: [], extra: [] };
    const find = people.every(p => p.mffUser) ? null : accountFinder(listUsers ? await listUsers() : []);
    const text = mails.finished(row, share);
    const ids = [];
    const extra = [];
    for (const person of people) {
      const found = person.mffUser ? null : find({ login: person.login });
      const toUser = Number(person.mffUser || (found && found.user.id) || 0);
      if (toUser === Number(row.createdBy)) continue;
      if (toUser) {
        ids.push(toUser);
        continue;
      }
      const address = typeof person.email === 'string' ? person.email : '';
      // core refuses the whole e-mail when there are more than MAX_EXTRA addresses
      if (address && notifyCc && extra.length < MAX_EXTRA && (typeof notifyExtra === 'function' ? notifyExtra() : notifyExtra)) {
        extra.push(address);
        continue;
      }
      const why = address ? (extra.length >= MAX_EXTRA ? TOO_MANY : NO_SENDING) : NO_ADDRESS;
      const mark = accessMark(person.login);
      await store().addMail({ exportId: row.id, mark, toUser: 0, at: now() });
      if (await store().moveMail(row.id, mark, 'pending', {
        state: 'failed', title: text.title.slice(0, 200), message: text.message, error: why, updatedAt: now()
      })) log.log(`[cryoem] export ${row.id}: e-mail "${mark}" not sent: ${why}`);
    }
    return { ids, extra: [...new Set(extra)] };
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
        const named = withNamed ? await namedPeople(row, text) : { ids: [], emails: [] };
        await writePeople(row.id, mark, row.createdBy, named.ids, named.emails.slice(0, MAX_EXTRA));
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
        const access = await accessUsers(row, share);
        const text = mails.finished(row, share);
        const named = await namedPeople(row, text);
        await writePeople(row.id, FINISHED, row.createdBy, [...access.ids, ...named.ids],
          [...new Set([...access.extra, ...named.emails])].slice(0, MAX_EXTRA));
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
      // the earlier "no account / no address" notes are looked at afresh
      for (const kept of await store().mails()) {
        if (kept.exportId === row.id && kept.mark.startsWith(ACCESS)) await store().dropMail(row.id, kept.mark);
      }
      const mark = `${AGAIN}${now()}`;
      await store().addMail({ exportId: row.id, mark, toUser: row.createdBy, at: now() });
      const access = await accessUsers(row, share);
      const text = mails.finished(row, share);
      const named = await namedPeople(row, text);
      await writePeople(row.id, mark, row.createdBy, [...access.ids, ...named.ids],
        [...new Set([...access.extra, ...named.emails])].slice(0, MAX_EXTRA));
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

module.exports = { createExportMail, mails, jobLines, FINISHED, AGAIN, ADDRESS, ACCESS, TRIES, WAITS_MS, MAX_MESSAGE };
