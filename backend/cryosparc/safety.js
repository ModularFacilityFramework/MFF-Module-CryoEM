// The extra checks before cryoSPARC is asked to remove files ("Delete" of an
// attached project and "Remove intermediate files"). cryoSPARC does not look at
// whether anything else uses what it removes. Each check that cannot be made
// counts as failed. Not seen by any of them: paths written inside cryoSPARC's
// own result files, and anything outside the searched project folders.
const path = require('path');
const { cleanPath, isWithin, isStrictlyWithin, withinAny } = require('./paths');
const { settingIn } = require('./config');

const SHOWN = 5;
const WILD = /[*?[\]{}]/;

// "a, b, c and 4 more"
const some = list => `${list.slice(0, SHOWN).join('; ')}${list.length > SHOWN ? `; and ${list.length - SHOWN} more` : ''}`;

// where the folder is: really a project folder of its own, in a searched place
function placeProblems({ row, rows, layout, config, look, figures }) {
  const problems = [];
  const target = row.path;
  if (!config.roots.some(root => isStrictlyWithin(target, root))) {
    // the configured ones only: a folder added in MFF does not count
    problems.push(`The folder is not inside one of the folders listed in ${settingIn('CRYOSPARC_ROOTS')}; ` +
      'files are removed only there.');
  }
  if (config.mounts.includes(target) || layout.points.includes(target)) problems.push('The folder is a whole disc.');
  if (withinAny(target, config.exclude)) problems.push('The folder is in a place MFF must not touch.');
  const held = config.exclude.filter(place => isStrictlyWithin(place, target));
  if (held.length) problems.push(`An excluded place lies inside it: ${some(held)}.`);
  if (!row.record || row.record.dir !== target || !look.checked || look.realPath !== target) {
    problems.push('The path cryoSPARC records could not be confirmed to be the folder\'s real path.');
  }
  const inside = rows.filter(r => r.id !== row.id && isStrictlyWithin(r.path, target)).map(r => r.path);
  const nested = [...new Set([...inside, ...((figures && figures.nested) || [])])];
  if (nested.length) problems.push(`Other project folders or records lie inside it: ${some(nested)}.`);
  const around = rows.filter(r => r.id !== row.id && r.hasFolder && isStrictlyWithin(target, r.path)).map(r => r.path);
  if (around.length) problems.push(`It lies inside another project folder: ${some(around)}.`);
  const discs = [...new Set([
    ...[...layout.points, ...config.mounts].filter(p => isStrictlyWithin(p, target)),
    ...((figures && figures.mountsInside) || [])
  ])];
  if (discs.length) problems.push(`A disc is mounted inside it: ${some(discs)}.`);
  return problems;
}

// no link in another project folder leads in, and the counts that say so are
// complete and recent
function linkProblems({ row, rows, folder, gaps, inward, now, maxAge }) {
  const problems = [];
  if (!folder || folder.countedAt === null || !folder.linksComplete || now - folder.countedAt > maxAge) {
    problems.push('Run the link check first ("Recount all"): this folder has no complete count from the last 24 hours.');
  }
  if (gaps.length) {
    problems.push(`The link check is not complete, so it cannot say that no other folder links into this one: ${
      some(gaps.map(g => `${g.path} (${g.why})`))}. Run "Recount all" once the cause is dealt with.`);
  }
  // only folders that are listed now: what has gone cannot use anything
  const here = new Map(rows.filter(r => r.id !== row.id && r.hasFolder).map(r => [r.id, r]));
  const users = inward.filter(l => here.has(l.folderId));
  if (users.length) {
    const names = [...new Set(users.map(l => `${here.get(l.folderId).uid || 'no record'} ${l.path}, for example ${l.example}`))];
    problems.push(`Links in other project folders lead into this one: ${some(names)}.`);
  }
  return problems;
}

// What has to be looked up for one path written in a job's settings: the part
// before any wildcard, and what follows it.
function splitSetting(value, projectDir) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || !value.includes('/')) return null;
  if (!value.startsWith('/') && !projectDir) return { unusable: true };
  const full = value.startsWith('/') ? value : `${projectDir}/${value}`;
  const parts = full.split('/').filter(Boolean);
  const first = parts.findIndex(part => WILD.test(part));
  const base = cleanPath(`/${(first < 0 ? parts : parts.slice(0, first)).join('/')}`);
  if (!base) return { unusable: true };
  return { base, rest: first < 0 ? [] : parts.slice(first), literal: path.posix.normalize(full) };
}

// A project can use another's files with no link, by naming their path.
//   entries   [{ uid, job, value, dir }] from every other project's job settings
//   resolve   paths -> { [path]: { status, path, via } } (worker task "resolve")
//   searched  the searched folders; known: the project folders that are there
// Returns { hits, unfollowed, gone }: unfollowed paths lead through places MFF
// does not look at, or cannot be read as a path. gone: paths into the searched
// folders to something that is not there and in no known project folder, such
// as a project's place before it was moved. What they meant cannot be told.
async function pathsInto(entries, target, resolve, { searched = [], known = [] } = {}) {
  const split = entries.map(e => ({ ...e, parts: splitSetting(e.value, e.dir) })).filter(e => e.parts);
  const bases = [...new Set(split.filter(e => !e.parts.unusable).map(e => e.parts.base))];
  const resolved = bases.length ? await resolve(bases) : {};
  const hits = [];
  let unfollowed = 0;
  const gone = new Set();
  for (const entry of split) {
    const { parts } = entry;
    const found = !parts.unusable && resolved[parts.base];
    // as written, before anything is followed
    let hit = !parts.unusable && isWithin(parts.literal, target);
    if (found) {
      const places = [found.path, ...(found.via || [])];
      if (places.some(p => isWithin(p, target))) hit = true;
      // a wildcard in a folder name, above the target, can match inside it
      else if (parts.rest.length > 1 && isStrictlyWithin(target, found.path)) hit = true;
    }
    if (hit) hits.push({ uid: entry.uid, job: entry.job, value: entry.value });
    else if (!found || found.status === 'unchecked') unfollowed += 1;
    else if (found.status !== 'ok' && withinAny(parts.base, searched) && !withinAny(parts.base, known)) {
      gone.add(parts.literal);
    }
  }
  return { hits, unfollowed, gone: [...gone] };
}

// Every other project's job settings, read now. Returns
// { problems, unfollowed, gone }.
async function settingProblems({ client, service, uid, target, rows, searched }) {
  const failed = problem => ({ problems: [problem], unfollowed: 0, gone: [] });
  let entries;
  try {
    // for the folder a relative path starts from
    const dirs = new Map((await client.allProjects()).map(r => [r.uid, r.project_dir]));
    entries = (await client.jobSettings(uid)).filter(e => e.uid !== uid)
      .map(e => ({ ...e, dir: dirs.get(e.uid) || null }));
  } catch (err) {
    return failed(`The job settings of the other projects could not all be read: ${err.message}`);
  }
  try {
    const known = rows.filter(r => r.hasFolder).map(r => r.path);
    const { hits, unfollowed, gone } = await pathsInto(entries, target, service.resolvePaths, { searched, known });
    const names = hits.map(h => `${h.uid} ${h.job}: ${h.value}`);
    return {
      problems: hits.length ? [`Jobs of other projects name files in this folder: ${some(names)}.`] : [],
      unfollowed,
      gone
    };
  } catch (err) {
    return failed(`The paths in other projects' job settings could not be checked: ${err.message}`);
  }
}

module.exports = { placeProblems, linkProblems, pathsInto, splitSetting, settingProblems };
