// Who may use the Forms page: the "Forms" right on core's Access page, closed
// until it is given. What a person then sees of the forms is decided by their
// projects (../utils/projects.js).
const PAGE = 'forms';

// the middlewares of every Forms call
const formsGuard = coreApi => [
  coreApi.authenticateToken,
  coreApi.requirePage
    ? coreApi.requirePage([PAGE])
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for the Forms page.' })
];

// -> user id => "First Last", for the list's owner column ('' when core does not say)
async function namesOf(coreApi) {
  let users = [];
  try {
    users = coreApi.listUsers ? await coreApi.listUsers() : [];
  } catch (err) {
    console.warn(`[cryoem] user names not read: ${err.message}`);
  }
  const byId = new Map(users.map(u => [Number(u.id), [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || '']));
  return id => byId.get(Number(id)) || '';
}

module.exports = { formsGuard, namesOf, PAGE };
