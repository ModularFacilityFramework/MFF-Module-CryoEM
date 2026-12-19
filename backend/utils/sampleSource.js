// Where this module reads samples from: Science (backend/samples/science.js), as
// the person asking (callModuleAsUser with their id), so what they may see is Science's rule. One place, so that
// nothing else in the module knows where samples are kept.
const { createScience } = require('../samples/science');

// -> { ok, byId: Map(id => sample), error } for the samples this person may see
async function visible(coreApi, user) {
  const answer = await createScience(coreApi).list(user, { light: 1 });
  if (!answer.ok) return { ok: false, byId: new Map(), error: answer.error };
  return { ok: true, byId: new Map(answer.samples.map(s => [s.id, s])) };
}

// the samples one person may pick, newest first: [{ id, name, owner_id, project_label }]
async function choices(coreApi, user) {
  const seen = await visible(coreApi, user);
  if (!seen.ok) return seen;
  const list = [...seen.byId.values()].sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')) || b.id - a.id);
  return { ok: true, choices: list.map(s => ({ id: s.id, name: s.acronym, owner_id: s.owner_id, owner_label: s.owner_label, project_label: s.project_label, updated_at: s.updated_at })) };
}

// one sample with its components (null where not there or not visible to this person)
async function one(coreApi, user, id) {
  const answer = await createScience(coreApi).one(user, id);
  return answer.ok ? { ok: true, sample: answer.sample } : answer;
}

module.exports = { visible, choices, one };
