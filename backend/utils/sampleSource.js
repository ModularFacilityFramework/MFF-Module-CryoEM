// Where this module reads samples from. One place, so that moving the samples
// into Science changes this file and nothing that uses it. Today: this module's
// own cryoem_samples.

// -> id => name, for the samples that are there
async function namesOf(conn, ids) {
  const wanted = [...new Set(ids.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!wanted.length) return new Map();
  const rows = await conn.query(`SELECT id, acronym FROM cryoem_samples WHERE id IN (${wanted.map(() => '?').join(', ')})`, wanted);
  return new Map(rows.map(r => [Number(r.id), r.acronym]));
}

// the samples one person may pick, newest first: [{ id, name, owner_id, project_id, in_template }]
// `canRead(row)` is the caller's own rights check
async function choices(conn, canRead) {
  const rows = await conn.query('SELECT id, acronym, owner_id, project_id, in_template, updated_at FROM cryoem_samples ORDER BY updated_at DESC, id DESC');
  const out = [];
  for (const row of rows) {
    const r = await canRead(row);
    if (r.canRead) out.push({ id: Number(row.id), name: row.acronym, owner_id: Number(row.owner_id), project_label: r.label || '' });
  }
  return out;
}

module.exports = { namesOf, choices };
