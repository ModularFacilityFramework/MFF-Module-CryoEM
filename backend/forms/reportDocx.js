// A session report as a .docx, laid out as the eBIC report document is: the
// session's line (a heading), the data table (parameters down, one column per
// sample), then each sample's "name: paragraph" and its pictures with their
// captions under them. Made from scratch, so that it can be pasted
// into the shared document. A4 with 2.54 cm margins; Arial.
const JSZip = require('jszip');

const TEXT_WIDTH = 9029; // dxa
const LABEL_WIDTH = 3195; // as in the shared document's table
const MAX_COLUMNS = 6; // samples side by side in one table
const EMU_PER_PX = 9525; // 96 dpi
const MAX_WIDTH_EMU = 15.5 * 360000;
const MAX_HEIGHT_EMU = 10 * 360000;
const EXTENSIONS = { 'image/png': 'png', 'image/gif': 'gif', 'image/jpeg': 'jpeg' };

const escapeXml = text => String(text)
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const FONT = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>';

const runProps = ({ bold, underline, size }) => `<w:rPr>${FONT}${bold ? '<w:b/><w:bCs/>' : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>${underline ? '<w:u w:val="single"/>' : ''}</w:rPr>`;
const run = (text, props) => `<w:r>${runProps(props)}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;

// `lead` is put underlined in front: "lead: text"
function paragraph(text, { bold = false, size = 22, after = 120, keep = false, lead = '' } = {}) {
  const props = `<w:pPr>${keep ? '<w:keepNext/>' : ''}<w:spacing w:before="0" w:after="${after}" w:line="240" w:lineRule="auto"/>${runProps({ bold, size })}</w:pPr>`;
  const rest = lead ? `:${text ? ` ${text}` : ''}` : text;
  return `<w:p>${props}${lead ? run(lead, { bold, underline: true, size }) : ''}${rest ? run(rest, { bold, size }) : ''}</w:p>`;
}

// the session's line is a "heading 3", as in the shared document: it takes that
// document's own style when pasted there
const heading = text => `<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>'
  + '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="160"/><w:outlineLvl w:val="2"/></w:pPr>'
  + '<w:rPr><w:rFonts w:ascii="Montserrat Medium" w:hAnsi="Montserrat Medium" w:cs="Montserrat Medium"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>'
  + '</w:styles>';

function table({ head, rows }) {
  const samples = head.length - 1;
  const each = Math.floor((TEXT_WIDTH - LABEL_WIDTH) / samples);
  // many samples: a narrower label column and smaller letters keep it on the page
  const crowded = samples > 4;
  const label = crowded ? 2200 : LABEL_WIDTH;
  const column = crowded ? Math.floor((TEXT_WIDTH - label) / samples) : each;
  const widths = [label, ...Array(samples).fill(column)];
  const size = crowded ? 14 : 18;
  const cell = (text, width, bold) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${paragraph(text, { bold, size, after: 0 })}</w:tc>`;
  const row = (cells, bold, header) => `<w:tr><w:trPr><w:cantSplit/>${header ? '<w:tblHeader/>' : ''}</w:trPr>${cells.map((text, i) => cell(text, widths[i], bold && i > 0)).join('')}</w:tr>`;
  const edge = side => `<w:${side} w:val="single" w:sz="8" w:space="0" w:color="000000"/>`;
  return '<w:tbl><w:tblPr>'
    + `<w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/>`
    + `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(edge).join('')}</w:tblBorders>`
    + '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>'
    + `<w:tblGrid>${widths.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`
    + row(head, true, true) + rows.map(cells => row(cells, false, false)).join('') + '</w:tbl>';
}

// a session of many samples: several tables, each with the labels and at most
// MAX_COLUMNS samples, so that the columns stay readable on an A4 page
function pagesOf({ head, rows }) {
  const parts = [];
  for (let from = 1; from < head.length; from += MAX_COLUMNS) {
    const cut = cells => [cells[0], ...cells.slice(from, from + MAX_COLUMNS)];
    parts.push({ head: cut(head), rows: rows.map(cut) });
  }
  return parts;
}

function picture(image, relId, number) {
  let cx = Math.max(1, image.width_px) * EMU_PER_PX;
  let cy = Math.max(1, image.height_px) * EMU_PER_PX;
  const scale = Math.min(1, MAX_WIDTH_EMU / cx, MAX_HEIGHT_EMU / cy);
  cx = Math.max(1, Math.round(cx * scale));
  cy = Math.max(1, Math.round(cy * scale));
  const name = escapeXml(image.filename || `image ${number}`);
  return '<w:p><w:pPr><w:keepNext/><w:spacing w:before="0" w:after="40"/></w:pPr><w:r><w:drawing>'
    + '<wp:inline distT="0" distB="0" distL="0" distR="0">'
    + `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${number}" name="Picture ${number}" descr="${escapeXml(image.caption || name)}"/>`
    + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
    + '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + `<pic:nvPicPr><pic:cNvPr id="${number}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
    + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

// shown: sessionReport.layout(), its images carrying data (Buffer), mime_type,
// width_px, height_px and filename
async function buildReportDocx(shown) {
  const zip = new JSZip();
  const media = [];
  const body = [heading(shown.title)];
  for (const text of shown.notes) body.push(paragraph(text));
  // Word needs a paragraph between a table and what follows it
  if (shown.table) {
    for (const part of pagesOf(shown.table)) body.push(table(part), paragraph('', { after: 0 }));
  }
  for (const sample of shown.samples) {
    if (!sample.paragraphs.length && !sample.images.length) continue;
    body.push(paragraph(sample.paragraphs[0] || '', { lead: sample.name, keep: !sample.paragraphs.length }));
    for (const text of sample.paragraphs.slice(1)) body.push(paragraph(text));
    for (const image of sample.images) {
      const number = media.length + 1;
      const ext = EXTENSIONS[image.mime_type] || 'png';
      media.push({ relId: `rId${number}`, target: `media/image${number}.${ext}`, ext, data: image.data });
      body.push(picture(image, `rId${number}`, number));
      if (image.caption) body.push(paragraph(image.caption, { after: 200 }));
    }
  }

  const types = [...new Set(media.map(m => m.ext))]
    .map(ext => `<Default Extension="${ext}" ContentType="image/${ext}"/>`).join('');
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + `<Default Extension="xml" ContentType="application/xml"/>${types}`
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '</Types>', { createFolders: false });
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>', { createFolders: false });
  zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    + ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
    + `<w:body>${body.join('')}`
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'
    + '</w:body></w:document>', { createFolders: false });
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + media.map(m => `<Relationship Id="${m.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${m.target}"/>`).join('')
    + '</Relationships>', { createFolders: false });
  zip.file('word/styles.xml', STYLES, { createFolders: false });
  for (const m of media) zip.file(`word/${m.target}`, m.data, { createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { buildReportDocx };
