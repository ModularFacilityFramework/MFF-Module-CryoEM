// MFF projects made from the names typed in the Classification view (the
// user's order, 12/12/2026). A name that is not the title (or number) of an MFF
// project becomes a real MFF project, owned by the row's MFF owner, made
// through core: coreApi.projects.createFor, served by the module that owns MFF
// projects. The same name, capitals aside, is one project: the project made
// first is linked again. Names saved before this, kept as "new names", are made
// into projects the same way by convertSaved(): rows with the same name share
// one project, owned by the owner of the row whose name was saved first.
//
// A refusal throws an Error with .status (4xx when the person can do something
// about it) and a message that can be shown as it is.

const NAME_MAX = 120;
const lower = s => String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
const refused = (message, status = 400) => Object.assign(new Error(message), { status });
const uidNumber = uid => Number(String(uid).slice(1)) || 0;
const numberOr = (value, other) => (value === null || value === undefined ? other : Number(value));
const RETRY_MS = 60 * 1000;

function createProjectMaker(coreApi, { pool, now = Date.now, log = console } = {}) {
  const projects = () => coreApi.projects || {};
  const canMake = () => typeof projects().createFor === 'function';
  const titleOf = p => String(p.title || p.number || `project ${p.id}`).slice(0, NAME_MAX);

  // one at a time, so two saves of one name never make two projects
  let line = Promise.resolve();
  const inTurn = job => {
    const run = line.then(job);
    line = run.catch(() => {});
    return run;
  };

  async function readable(actor, id) {
    if (typeof projects().get !== 'function') return null;
    const found = await projects().get(actor, id).catch(() => null);
    return found && !found.is_template ? found : null;
  }

  // the MFF project that name already is, or null: one already linked to a row
  // under that name, else one with that title or number (not archived first)
  async function existing(actor, name) {
    const want = lower(name);
    const rows = await pool.query('SELECT * FROM cryoem_cs_project_fixes');
    const linked = [...new Set(rows.filter(r => r.mff_project_id !== null && r.mff_project_id !== undefined && lower(r.project_name) === want)
      .map(r => Number(r.mff_project_id)))];
    for (const id of linked) {
      const found = await readable(actor, id);
      if (found) return found;
    }
    if (typeof projects().list !== 'function') return null;
    const list = (await projects().list(actor, { scope: 'all', includeArchived: true }).catch(() => [])) || [];
    const same = list.filter(p => !p.is_template && (lower(p.title) === want || (p.number && lower(p.number) === want)));
    return same.find(p => !p.archived) || same[0] || null;
  }

  // { id, number, title, made } for a typed name: the MFF project with that
  // name, or a new one owned by ownerId. actor: the person (or user id) acting.
  function projectFor(actor, name, ownerId, uids = []) {
    return inTurn(async () => {
      const found = await existing(actor, name);
      if (found) return { id: Number(found.id), number: found.number || '', title: titleOf(found), made: false };
      if (!canMake()) {
        throw refused('This MFF cannot create MFF projects yet: MFF-core needs an update (coreApi.projects.createFor). Pick an existing MFF project for now.', 501);
      }
      if (!ownerId) throw refused('Set or accept the MFF owner first, then the MFF project.');
      let made;
      try {
        made = await projects().createFor(actor, ownerId, {
          title: name,
          description: `Made in cryoEM's cryoSPARC Classification view for cryoSPARC project${uids.length === 1 ? '' : 's'} ${uids.join(', ')}.`
        }, { via: 'cryoEM' });
      } catch (err) {
        const status = Number(err && err.status);
        throw refused(`MFF did not create the project "${name}": ${(err && err.message) || 'no reason given'}`,
          status >= 400 && status < 500 ? status : 502);
      }
      if (!made || !made.id) throw refused(`MFF did not create the project "${name}": no project came back.`, 502);
      log.log(`[cryoem] MFF project ${made.number || made.id} "${name}" made for account ${ownerId} (cryoSPARC ${uids.join(', ')})`);
      return { id: Number(made.id), number: made.number || '', title: titleOf(made) || name, made: true };
    });
  }

  // Saved names with no MFF project yet: why each could not be made one, by
  // cryoSPARC project uid
  const problems = new Map();
  let running = null;
  let lastTry = 0;
  let lastFailed = false;

  // Makes every saved name with no MFF project into one. actor: who acts, or
  // undefined for the person who saved each name. Answers
  // { made: [], linked: [], mixed: [], failed: [] } (see below), or null when
  // tried less than a minute ago and it failed then (unless force).
  async function convertSaved(actor, { force = false } = {}) {
    if (running) return running;
    if (!force && lastFailed && now() - lastTry < RETRY_MS) return null;
    running = (async () => {
      lastTry = now();
      const report = { made: [], linked: [], mixed: [], failed: [] };
      const rows = (await pool.query('SELECT * FROM cryoem_cs_project_fixes'))
        .filter(r => r.project_name && (r.mff_project_id === null || r.mff_project_id === undefined));
      for (const uid of [...problems.keys()]) if (!rows.some(r => r.project_uid === uid)) problems.delete(uid);
      // the name saved first leads; then the lowest cryoSPARC number
      rows.sort((a, b) => numberOr(a.project_name_at, numberOr(a.updated_at, 0)) - numberOr(b.project_name_at, numberOr(b.updated_at, 0))
        || uidNumber(a.project_uid) - uidNumber(b.project_uid));
      const groups = new Map();
      for (const r of rows) {
        const key = lower(r.project_name);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
      }
      for (const group of groups.values()) {
        const first = group[0];
        const uids = group.map(r => r.project_uid);
        const owner = numberOr(first.owner_user_id, null);
        try {
          const p = await projectFor(actor || numberOr(first.updated_by, null), first.project_name, owner, uids);
          for (const r of group) {
            await pool.query('UPDATE cryoem_cs_project_fixes SET mff_project_id = ?, project_name = ? WHERE project_uid = ? AND mff_project_id IS NULL',
              [p.id, p.title, r.project_uid]);
            problems.delete(r.project_uid);
          }
          const entry = { name: first.project_name, id: p.id, number: p.number, title: p.title, owner, uids };
          (p.made ? report.made : report.linked).push(entry);
          const others = group.filter(r => numberOr(r.owner_user_id, null) !== owner)
            .map(r => ({ uid: r.project_uid, owner: numberOr(r.owner_user_id, null) }));
          if (others.length) report.mixed.push({ ...entry, others });
        } catch (err) {
          for (const uid of uids) problems.set(uid, err.message);
          report.failed.push({ name: first.project_name, uids, why: err.message });
        }
      }
      lastFailed = report.failed.length > 0;
      const said = [
        report.made.length ? `${report.made.length} MFF project(s) made` : '',
        report.linked.length ? `${report.linked.length} name(s) linked to an existing MFF project` : '',
        report.mixed.length ? `different owners on one name: ${report.mixed.map(m => `"${m.name}" (owner ${m.owner}; ${m.others.map(o => `${o.uid} owner ${o.owner}`).join(', ')})`).join('; ')}` : '',
        report.failed.length ? `not made: ${report.failed.map(f => `"${f.name}" (${f.why})`).join('; ')}` : ''
      ].filter(Boolean);
      if (said.length) log.log(`[cryoem] saved MFF project names: ${said.join('; ')}`);
      return report;
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  }

  return { projectFor, convertSaved, problems: () => Object.fromEntries(problems), canMake };
}

module.exports = { createProjectMaker };
