// Core's browser of the server's folders under /home (coreApi.serverFolders,
// core 0.1.244 and later), behind both "Add folder" buttons. Core lists folder
// names only, follows no link and shows nothing outside /home; this module
// gives it the excluded places on every request, so that those are neither
// listed nor looked at.

const has = (coreApi, name) => !!coreApi.serverFolders && typeof coreApi.serverFolders[name] === 'function';

// the excluded places as they are now. It throws while the lists cannot be
// relied on, and core then shows nothing
async function excludedNow(rules) {
  await rules.load();
  if (rules.unsafe()) throw new Error(rules.problems().join(' '));
  return rules.exclude();
}

// the route the browser asks, for a user who may add folders on either tab. On a
// core without the browser there is none
function addBrowserRoute(router, coreApi, rules, pages, address = '/server-folders') {
  if (!has(coreApi, 'route')) return;
  router.get(address, coreApi.serverFolders.route(pages, { exclude: () => excludedNow(rules) }));
}

// Core's own check of a folder the module's checks have passed, where core has
// one: { path } or { problem }
async function coreCheck(coreApi, target, exclude) {
  if (!has(coreApi, 'check')) return { path: target };
  const answer = await coreApi.serverFolders.check(target, { exclude });
  if (!answer.ok) return { problem: answer.error || 'The folder could not be checked.' };
  // every other check was made on the path as it was
  if (answer.path !== target) return { problem: `Give the folder's real path: ${answer.path}.` };
  return { path: target };
}

module.exports = { addBrowserRoute, coreCheck, excludedNow };
