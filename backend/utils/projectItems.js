// Lists our samples and proposals on their project's page in Science, through
// Science's /external item routes (needs "requires": ["science"] in
// module.manifest.json; see docs/MFF-Module-Science_projects.md). The calls
// are made with the user's own token.
//
// Records made before projects existed go into Science's "Project template"
// project, which has its own routes (they need no write access). Everyone can
// read that project's item titles, so a proposal - private to its owner until
// then - is listed there under a neutral title.
//
// Each of our rows remembers where it is listed (item_project_id, and
// item_in_template for the template). A failed call never loses the user's
// save: the reason is returned as a warning and the next save tries again.

const TABLES = { sample: 'cryoem_samples', proposal: 'cryoem_proposals', session_report: 'cryoem_session_reports' };
// the kinds that existed before projects did, and may have records without one
const OLD_KINDS = ['sample', 'proposal'];
const ITEM_LINK = '/dashboard?tab=cryoem';
const BATCH = 200; // Science accepts at most this many template items per call

function itemTitle(type, row) {
  if (type === 'proposal' && row.in_template) return `CryoEM proposal ${Number(row.id)}`;
  // a report may have no title of its own
  const title = type === 'sample' ? row.acronym : (row.title || (type === 'session_report' ? `Session report ${row.bag_session || Number(row.id)}` : ''));
  return String(title).slice(0, 255);
}

function templateItem(type, row) {
  const item = {
    item_type: type, item_id: String(row.id), title: itemTitle(type, row),
    link: ITEM_LINK, created_by: Number(row.owner_id)
  };
  if (row.created_at) item.created_at = new Date(row.created_at).toISOString();
  return item;
}

function sendTemplateItems(coreApi, token, items) {
  return coreApi.callModule(token, 'science', 'POST', '/external/template/items', { body: { items } });
}

// The template project's id, or null when Science cannot say right now.
async function templateProjectId(coreApi, token) {
  const result = await coreApi.callModule(token, 'science', 'GET', '/external/template');
  return result.ok && result.data && result.data.id ? Number(result.data.id) : null;
}

// Takes the row off the project page it is listed on. Resolves to a failure
// reason or null (including when it was not listed).
async function removeItem(coreApi, token, type, row) {
  if (!row.item_project_id) return null;
  const path = row.item_in_template
    ? `/external/template/items/${type}/${Number(row.id)}`
    : `/external/projects/${Number(row.item_project_id)}/items/${type}/${Number(row.id)}`;
  const result = await coreApi.callModule(token, 'science', 'DELETE', path);
  // 404: already gone
  return result.ok || result.status === 404 ? null : result.error || `Science answered ${result.status}`;
}

function setListed(conn, type, id, projectId, inTemplate) {
  return conn.query(
    `UPDATE ${TABLES[type]} SET item_project_id = ?, item_in_template = ?, updated_at = updated_at WHERE id = ?`,
    [projectId, inTemplate ? 1 : null, id]
  );
}

// Lists (or updates) a saved row in its project, first removing it from where
// it was listed before. Resolves to a warning text or null.
async function syncItem(coreApi, conn, token, type, row) {
  if (!row.project_id) return null; // saved before projects and not moved yet
  const warn = why => `Saved, but the project's item list in Science could not be updated (${why}). Saving again will retry.`;
  try {
    const inTemplate = !!row.in_template;
    const moved = row.item_project_id &&
      (Number(row.item_project_id) !== Number(row.project_id) || !!row.item_in_template !== inTemplate);
    if (moved) {
      const failed = await removeItem(coreApi, token, type, row);
      if (failed) return warn(failed);
      await setListed(conn, type, row.id, null, false);
    }
    const result = inTemplate
      ? await sendTemplateItems(coreApi, token, [templateItem(type, row)])
      : await coreApi.callModule(token, 'science', 'POST', `/external/projects/${Number(row.project_id)}/items`, {
        body: { item_type: type, item_id: String(row.id), title: itemTitle(type, row), link: ITEM_LINK }
      });
    if (!result.ok) return warn(result.error || `Science answered ${result.status}`);
    const skipped = inTemplate && result.data && (result.data.skipped || [])[0];
    if (skipped) return warn(skipped.error || skipped.reason);
    await setListed(conn, type, row.id, row.project_id, inTemplate);
    return null;
  } catch (err) {
    return warn(err.message);
  }
}

// Puts records saved before projects existed into the template project. Run
// before a list is shown; it costs two small queries once nothing is left.
// It never throws: while Science cannot take them the rows stay as they were
// (same access rules) and the next request tries again.
async function moveOldRecords(coreApi, conn, token) {
  try {
    if (!coreApi.callModule) return;
    const pending = [];
    for (const type of OLD_KINDS) {
      const table = TABLES[type];
      if (pending.length >= BATCH) break;
      const name = type === 'sample' ? 'acronym' : 'title';
      const rows = await conn.query(
        `SELECT id, ${name}, owner_id, created_at FROM ${table} WHERE project_id IS NULL ORDER BY id LIMIT ${BATCH - pending.length}`
      );
      for (const row of rows) pending.push({ type, row: { ...row, in_template: 1 } });
    }
    if (!pending.length) return;
    const result = await sendTemplateItems(coreApi, token, pending.map(p => templateItem(p.type, p.row)));
    if (!result.ok || !result.data || !result.data.project) {
      console.warn(`[cryoem] old records not moved to the template project yet: ${result.error || result.status}`);
      return;
    }
    const projectId = Number(result.data.project.id);
    const skipped = new Set((result.data.skipped || []).map(s => `${s.item_type}:${s.item_id}`));
    for (const { type, row } of pending) {
      if (skipped.has(`${type}:${row.id}`)) {
        console.warn(`[cryoem] Science did not take ${type} ${row.id} into the template project`);
        continue;
      }
      await conn.query(
        `UPDATE ${TABLES[type]} SET project_id = ?, in_template = 1, item_project_id = ?, item_in_template = 1, updated_at = updated_at
         WHERE id = ? AND project_id IS NULL`,
        [projectId, projectId, row.id]
      );
    }
  } catch (err) {
    console.warn(`[cryoem] moving old records to the template project failed: ${err.message}`);
  }
}

module.exports = { syncItem, removeItem, moveOldRecords, templateProjectId };
