// Core's browser of the server's folders under /home (coreApi.serverFolders,
// core 0.1.244 and later), behind both "Add folder" buttons and the export's
// folder for a new project. Core lists folder names only, follows no link and
// shows nothing outside /home. MFF leaves nothing inside /home out.

const has = (coreApi, name) => !!coreApi.serverFolders && typeof coreApi.serverFolders[name] === 'function';
const NOTHING_LEFT_OUT = { exclude: [] };

// the route the browser asks, for a user with one of `pages`. On a core without
// the browser there is none
function addBrowserRoute(router, coreApi, pages, address = '/server-folders') {
  if (!has(coreApi, 'route')) return;
  router.get(address, coreApi.serverFolders.route(pages, NOTHING_LEFT_OUT));
}

// Core's own check of a folder the module's checks have passed, where core has
// one: { path } or { problem }
async function coreCheck(coreApi, target) {
  if (!has(coreApi, 'check')) return { path: target };
  const answer = await coreApi.serverFolders.check(target, NOTHING_LEFT_OUT);
  if (!answer.ok) return { problem: answer.error || 'The folder could not be checked.' };
  // every other check was made on the path as it was
  if (answer.path !== target) return { problem: `Give the folder's real path: ${answer.path}.` };
  return { path: target };
}

module.exports = { addBrowserRoute, coreCheck };
