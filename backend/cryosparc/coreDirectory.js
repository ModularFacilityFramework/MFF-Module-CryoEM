// Core's groups, their PIs and its users, read for linking cryoSPARC projects to
// groups. `problem` says what could not be had: sharing is then not judged.
async function coreDirectory(coreApi) {
  const out = { groups: [], pis: {}, users: [], problem: '' };
  const ask = async (name, into) => {
    if (typeof coreApi[name] !== 'function') return `This MFF-core has no ${name}.`;
    try {
      out[into] = await coreApi[name]();
      return '';
    } catch (err) {
      console.error(`[cryoem] ${name}: ${err.message}`);
      return `MFF's ${into === 'pis' ? 'group PIs' : into} could not be read.`;
    }
  };
  const problems = [await ask('listGroups', 'groups'), await ask('listGroupPis', 'pis'), await ask('listUsers', 'users')];
  out.problem = problems.filter(Boolean).join(' ');
  return out;
}

module.exports = { coreDirectory };
