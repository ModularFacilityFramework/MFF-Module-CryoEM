// How many GPUs each GPU job of a person's export asks for: as many as SLURM
// allows that person at all, and never more than cryoSPARC's lane takes. The
// slurm module is asked each time with the person's own sign-in, because limits
// change. A limit that cannot be read is never guessed: it stops the GPU jobs,
// with the reason.
//
// slurm's GET /external/my-gpu-limit answers for the caller only:
//   { slurmUser, account, gpuLimit }  gpuLimit a whole number, or null for no
//                                     limit anywhere; 0 for no GPUs
// It is what one job may ask for at most, not what is free just then.
const MAX_GPUS = 4;
const ROUTE = '/external/my-gpu-limit';
// the export's pop-up waits for this answer
const TIMEOUT_MS = 8000;
const NO_SLURM_USER = ['not_slurm_user', 'no_association'];

const unread = why => ({ problem: `Your GPU limit could not be read from SLURM: ${why}` });
const sentence = text => `${String(text).trim().slice(0, 300).replace(/\.$/, '')}.`;

// { gpus } or { problem }
// `who` is the person's own token, or { userId } for a call that has no token
// of theirs to pass on (one made for them by the AI module): core then makes it
// for that person, whose limit is the one read
async function readGpuLimit(coreApi, who) {
  const asUser = !!who && typeof who === 'object';
  if (typeof (asUser ? coreApi.callModuleAsUser : coreApi.callModule) !== 'function') {
    return unread('this MFF-core cannot ask the SLURM module.');
  }
  let answer;
  try {
    answer = asUser
      ? await coreApi.callModuleAsUser(who.userId, 'slurm', 'GET', ROUTE, { timeoutMs: TIMEOUT_MS })
      : await coreApi.callModule(who, 'slurm', 'GET', ROUTE, { timeoutMs: TIMEOUT_MS });
  } catch (err) {
    console.error(`[cryoem] export GPU limit: ${err.stack || err.message}`);
    return unread('asking failed on the server.');
  }
  const data = answer && answer.data && typeof answer.data === 'object' ? answer.data : {};
  if (answer && answer.ok) {
    const limit = data.gpuLimit;
    if (limit === 0) return { problem: 'SLURM allows you no GPUs.' };
    if (limit === null) return { gpus: MAX_GPUS };
    if (Number.isInteger(limit) && limit > 0) return { gpus: Math.min(limit, MAX_GPUS) };
    return unread('its answer holds no usable limit.');
  }
  const status = answer ? answer.status : 0;
  if (status === 403 && NO_SLURM_USER.includes(data.reason)) {
    return unread(sentence(data.message || 'you are not set up as a SLURM user'));
  }
  if (status === 404) {
    return unread('the SLURM module has no answer for this. It may need a newer version.');
  }
  return unread(sentence(data.message || data.error || (answer && answer.error) ||
    `the request failed (${status || 'no answer'})`));
}

module.exports = { readGpuLimit, MAX_GPUS, ROUTE };
