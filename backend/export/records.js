// What a dataset's records (tables cryoem_rd_*) offer an export: movie patterns,
// gain and defect files and an EPU XML. Only the database is read here.
const { candidatesOf, isLeftOut, extensionOf } = require('./pattern');
const { GAIN_EXTENSIONS } = require('./gainFiles');

const SLOW_S = 60;
const MAX_GROUPS = 20000;
const MAX_REFERENCES = 200;
const MOVIE = 1;
const REFERENCE = 3;
const LINK = 10;

const text = value => (Buffer.isBuffer(value) ? value.toString('utf8') : String(value));
const reversedText = value => [...text(value)].reverse().join('');
const slow = sql => `SET STATEMENT max_statement_time = ${SLOW_S} FOR ${sql}`;
const likeText = value => String(value).replace(/[\\%_]/g, c => `\\${c}`);

const PRESENT = 'f.gone_since IS NULL AND d.gone_since IS NULL AND d.dataset_id = ?';
const FILES = 'FROM cryoem_rd_dirs d JOIN cryoem_rd_files f ON f.dir_id = d.id';
// names are bytes: this reads them as text to compare without regard to case
const NAME = 'LOWER(CONVERT(f.name USING utf8mb4))';
const DOC_ENDING = '\'\\\\.(docx|txt)$\'';
const ENDING = '\'\\\\.(eer|tiff?|mrcs?)$\'';

const leftOut = rel => rel.split('/').some(isLeftOut);

function createExportRecords(pool) {
  return {
    // movie files, and links named like movies, by folder, kind and extension
    async movies(datasetId) {
      const rows = await pool.query(slow(
        `SELECT d.rel, f.kind, SUBSTRING_INDEX(f.name, '.', -1) AS ext, COUNT(*) AS files, SUM(f.size) AS bytes,
           MAX(f.mtime) AS newest, MIN(f.name) AS first, MAX(f.name) AS last,
           MIN(REVERSE(f.name)) AS first_back, MAX(REVERSE(f.name)) AS last_back
         ${FILES} WHERE ${PRESENT} AND (f.kind = ${MOVIE} OR (f.kind = ${LINK} AND ${NAME} REGEXP ${ENDING}))
         GROUP BY d.id, d.rel, f.kind, ext LIMIT ${MAX_GROUPS + 1}`
      ), [datasetId]);
      const groups = rows.slice(0, MAX_GROUPS).map(r => ({
        rel: r.rel,
        links: Number(r.kind) === LINK,
        ext: text(r.ext),
        files: Number(r.files),
        bytes: Number(r.bytes),
        newest: r.newest === null ? null : Number(r.newest),
        // reversed byte by byte, which is right for the plain names cameras write
        names: [text(r.first), text(r.last), reversedText(r.first_back), reversedText(r.last_back)]
      }));
      return { ...candidatesOf(groups), capped: rows.length > MAX_GROUPS };
    },

    // gain and defect files: those the scanner took for one, and what is in a
    // folder named "gain"
    async references(datasetId) {
      const rows = await pool.query(slow(
        `SELECT d.rel, f.name, f.size, f.kind ${FILES} WHERE ${PRESENT} AND (f.kind = ${REFERENCE}
           OR (f.kind <> ${MOVIE} AND CONCAT('/', LOWER(d.rel), '/') LIKE '%/gain/%'))
         ORDER BY d.path_key, f.name_key LIMIT ${MAX_REFERENCES}`
      ), [datasetId]);
      const gains = [];
      const defects = [];
      for (const r of rows) {
        const name = text(r.name);
        if (leftOut(r.rel) || name.includes('�') || /\p{Cc}/u.test(r.rel + name)) continue;
        const link = Number(r.kind) === LINK;
        const entry = { path: [r.rel, name].filter(Boolean).join('/'), folder: r.rel, name, size: link ? null : Number(r.size), link };
        if (/defect/i.test(name)) defects.push(entry);
        else if (GAIN_EXTENSIONS.includes(extensionOf(name))) gains.push(entry);
      }
      return { gains, defects };
    },

    // the first of EPU's image XMLs under a sample's folder, or null
    async epuXml(datasetId, sampleRoot) {
      const under = sampleRoot ? ' AND (d.rel = ? OR d.rel LIKE ?)' : '';
      const rows = await pool.query(slow(
        `SELECT d.rel, f.name ${FILES} WHERE ${PRESENT} AND f.name LIKE 'FoilHole\\_%\\_Data\\_%.xml'${under}
         ORDER BY d.path_key, f.name_key LIMIT 50`
      ), sampleRoot ? [datasetId, sampleRoot, `${likeText(sampleRoot)}/%`] : [datasetId]);
      const found = rows.map(r => ({ rel: r.rel, name: text(r.name) })).find(r => !leftOut(r.rel));
      return found ? [found.rel, found.name].filter(Boolean).join('/') : null;
    },

    // collection-parameters documents (.docx, .txt) near the top of the dataset, .docx first; not gain or defect files
    async documents(datasetId) {
      const rows = await pool.query(slow(
        `SELECT d.rel, f.name ${FILES} WHERE ${PRESENT} AND ${NAME} REGEXP ${DOC_ENDING}
           AND ${NAME} NOT LIKE '%gain%' AND ${NAME} NOT LIKE '%defect%'
           AND CHAR_LENGTH(d.rel) - CHAR_LENGTH(REPLACE(d.rel, '/', '')) <= 2
         ORDER BY CHAR_LENGTH(d.rel) - CHAR_LENGTH(REPLACE(d.rel, '/', '')), ${NAME} NOT LIKE '%.docx', d.path_key, f.name_key LIMIT 30`
      ), [datasetId]);
      return rows.map(r => ({ rel: r.rel, name: text(r.name) })).filter(r => !leftOut(r.rel))
        .map(r => [r.rel, r.name].filter(Boolean).join('/')).slice(0, 3);
    },

    // EPU's session file (EpuSession.dm) nearest the top of a sample's folder, or null
    async epuSession(datasetId, sampleRoot) {
      const under = sampleRoot ? ' AND (d.rel = ? OR d.rel LIKE ?)' : '';
      const rows = await pool.query(slow(
        `SELECT d.rel, f.name ${FILES} WHERE ${PRESENT} AND ${NAME} = 'epusession.dm'${under}
         ORDER BY LENGTH(d.rel), d.path_key LIMIT 50`
      ), sampleRoot ? [datasetId, sampleRoot, `${likeText(sampleRoot)}/%`] : [datasetId]);
      const found = rows.map(r => ({ rel: r.rel, name: text(r.name) })).find(r => !leftOut(r.rel));
      return found ? [found.rel, found.name].filter(Boolean).join('/') : null;
    }
  };
}

module.exports = { createExportRecords };
