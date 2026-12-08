// Core's page levels (v0.1.328): read shows a page, write changes it.
// requirePage already asks for write on anything but a GET; these are for the
// places that decide something else. An older core has no levels: it ignores the
// option, so a page held is a page to use, as before.
const READ_ONLY = 'You can only read this page.';

const writes = async (coreApi, user, page) =>
  !!coreApi.hasPage && (await coreApi.hasPage(user, page, { level: 'write' })) === true;

// record rights, for someone who may only read the page: they change none
function onlyReading(coreApi, user, page, rights) {
  let may = null;
  return async row => {
    const r = await rights(row);
    if (coreApi.pageLevels !== true || !r.canWrite) return r;
    if (!may) may = writes(coreApi, user, page);
    return (await may) ? r : { ...r, canWrite: false, reason: READ_ONLY };
  };
}

// a route anyone holding one of the pages may use, read being enough, whatever
// its method
const holding = (coreApi, pages) => async (req, res, next) => {
  try {
    for (const page of [].concat(pages)) {
      if ((await coreApi.hasPage(req.user, page)) === true) return next();
    }
  } catch (err) {
    console.error(`[cryoem] page rights not checked: ${err.message}`);
  }
  return res.status(403).json({ error: 'You do not have the right to use that.' });
};

module.exports = { writes, onlyReading, holding, READ_ONLY };
