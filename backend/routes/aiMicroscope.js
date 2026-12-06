// What the AI chat may ask to tell which microscope data came from. Read only,
// behind the same guard as the other AI routes (aiExport.js).
//
//   GET /external/microscope-evidence?dataset=<id>
//   GET /external/microscope-evidence?project=P67&workspace=W2[&job=J1]
//
// The answer lists the facility's known microscopes (a module setting; empty
// unless set) and plain facts from the files and records: where each came from,
// the file's name (never a path), the field, the value and its unit. Nothing is
// decided or guessed here, and no server path or host name leaves.
const path = require('path').posix;
const { readConfig } = require('../cryosparc/config');
const evidenceOf = require('../export/microscopeEvidence');

const PROJECT_UID = /^P\d{1,9}$/;
const WORKSPACE_UID = /^W\d{1,9}$/;
const JOB_UID = /^J\d{1,9}$/;
const MAX_IMPORTS = 5;
const MAX_UPSTREAM = 40;
const IMPORT = 'import_movies';

//   guard        the AI routes' guard for the export page
//   mayView      async (user) -> whether the person has a Raw data page
//   mayExport    async (user) -> whether the person has the export page
//   cryosparcFor async (req, res, uid) -> { client, uid } or null (the answer is sent)
//   datasets     async () -> [{ id, path }]: the datasets MFF lists
function addMicroscopeRoutes(router, { coreApi, guard, handle, mayView, mayExport, cryosparcFor, datasets, datasetEvidence, toId }) {
  const answer = (res, parts) => {
    const config = readConfig(coreApi);
    const problems = [...(parts.problems || [])];
    if (config.microscopesProblem) problems.push(config.microscopesProblem);
    else if (!config.microscopes.length) problems.push('MFF holds no list of the facility\'s microscopes.');
    return res.json(evidenceOf.scrub({
      microscopes: config.microscopes,
      ...(parts.dataset ? { dataset: parts.dataset } : {}),
      ...(parts.imports ? { imports: parts.imports, datasets: parts.datasets || [] } : {}),
      evidence: parts.evidence || [],
      problems: problems.map(evidenceOf.hideServer)
    }));
  };

  async function fromDataset(req, res, id) {
    if (!(await mayView(req.user))) {
      return res.status(403).json({ error: 'You do not have the right to look at raw data.', code: 'no_page_right' });
    }
    const found = await datasetEvidence(id);
    if (found.status !== 200) return res.status(found.status).json(found.json);
    return answer(res, found.json);
  }

  // the Import Movies job a job came from: itself, or the first one found going up its inputs
  async function importsOf(client, uid, starts) {
    const seen = new Set();
    const found = [];
    let queue = starts;
    while (queue.length && seen.size < MAX_UPSTREAM && found.length < MAX_IMPORTS) {
      const next = [];
      for (const job of queue) {
        if (seen.has(job.uid) || job.deleted) continue;
        seen.add(job.uid);
        if (job.type === IMPORT) {
          found.push(job);
          continue;
        }
        const from = [...new Set(Object.values(job.connections || {}).flat().map(c => c.job))].filter(u => JOB_UID.test(u) && !seen.has(u));
        for (const source of from) {
          if (seen.size + next.length >= MAX_UPSTREAM) break;
          const one = await client.job(uid, source);
          if (one) next.push(one);
        }
      }
      queue = next;
    }
    return found;
  }

  router.get('/external/microscope-evidence', guard, handle('ai microscope evidence', async (req, res) => {
    const { dataset, project, workspace, job } = req.query;
    if (dataset !== undefined) {
      if (typeof dataset !== 'string' || !/^\d{1,12}$/.test(dataset) || project !== undefined || workspace !== undefined || job !== undefined) {
        return res.status(400).json({ error: 'Give either dataset, or project and workspace (and job).' });
      }
      return fromDataset(req, res, toId(dataset));
    }
    if (typeof project !== 'string' || !PROJECT_UID.test(project) || typeof workspace !== 'string' || !WORKSPACE_UID.test(workspace)
      || (job !== undefined && (typeof job !== 'string' || !JOB_UID.test(job)))) {
      return res.status(400).json({ error: 'Give either dataset, or project (P…) and workspace (W…) and optionally job (J…).' });
    }
    if (!(await mayExport(req.user))) {
      return res.status(403).json({ error: 'You do not have the right to use that.', code: 'no_page_right' });
    }
    const found = await cryosparcFor(req, res, project);
    if (!found) return null;
    const { client, uid } = found;
    let start;
    if (job) {
      const one = await client.job(uid, job);
      if (!one || one.deleted) return res.status(404).json({ error: 'That job is not in cryoSPARC.' });
      start = [one];
    } else {
      const listed = await client.jobsIn(uid, workspace);
      start = listed.filter(j => !j.deleted && j.type === IMPORT).slice(0, MAX_IMPORTS);
      if (!start.length) {
        return answer(res, { problems: [`Workspace ${workspace} of project ${uid} has no Import Movies job.`], imports: [], evidence: [] });
      }
    }
    const imports = await importsOf(client, uid, start);
    return answer(res, await fromImports({ req, imports, workspace, job }));
  }));

  async function fromImports({ req, imports, job, workspace }) {
    const evidence = [];
    const problems = [];
    const shown = [];
    if (!imports.length) {
      problems.push(job ? `No Import Movies job was found above job ${job}.` : `Workspace ${workspace} has no Import Movies job.`);
    }
    const all = imports.length ? await datasets() : [];
    const ids = new Map();
    for (const one of imports) {
      evidence.push(...evidenceOf.ofImport(one.uid, one.params));
      const blob = typeof (one.params || {}).blob_paths === 'string' ? path.normalize(one.params.blob_paths) : '';
      let best = null;
      for (const d of all) {
        if (blob.startsWith(`${path.normalize(d.path)}/`) && (!best || d.path.length > best.path.length)) best = d;
      }
      shown.push({ job: one.uid, datasetId: best ? best.id : null });
      if (best) ids.set(best.id, best);
      else problems.push(`The movies of Import Movies ${one.uid} are not in a dataset MFF lists.`);
    }
    if (ids.size && !(await mayView(req.user))) {
      problems.push('You do not have the right to look at raw data, so the dataset\'s own files were not read.');
      return { evidence, problems, imports: shown };
    }
    const datasetsRead = [];
    for (const [id] of [...ids].slice(0, 2)) {
      const found = await datasetEvidence(id);
      if (found.status === 200) {
        evidence.push(...found.json.evidence);
        problems.push(...found.json.problems.map(p => `Dataset ${found.json.dataset.name}: ${p}`));
        datasetsRead.push(found.json.dataset);
      } else problems.push(`Dataset ${id}: ${found.json.error}`);
    }
    return { evidence, problems, imports: shown, datasets: datasetsRead };
  }
}

module.exports = { addMicroscopeRoutes };
