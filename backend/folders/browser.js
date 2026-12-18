// Core's browser of the server's folders under /home (coreApi.serverFolders,
// core 0.1.244 and later), behind both "Add folder" buttons and the export's
// folder for a new project. Core lists folder names only, follows no link and
// shows nothing outside /home. MFF leaves nothing inside /home out.

const NOTHING_LEFT_OUT = { exclude: [] };

// the route the browser asks, for a user with one of `pages`
function addBrowserRoute(router, coreApi, pages, address = '/server-folders') {
  router.get(address, coreApi.serverFolders.route(pages, NOTHING_LEFT_OUT));
}

// Core's own check of a folder the module's checks have passed: { path } or { problem }
async function coreCheck(coreApi, target) {
  const answer = await coreApi.serverFolders.check(target, NOTHING_LEFT_OUT);
  if (!answer.ok) return { problem: answer.error || 'The folder could not be checked.' };
  // every other check was made on the path as it was
  if (answer.path !== target) return { problem: `Give the folder's real path: ${answer.path}.` };
  return { path: target };
}

module.exports = { addBrowserRoute, coreCheck };
