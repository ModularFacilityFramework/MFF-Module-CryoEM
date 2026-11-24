// Fills the Northern cryo-EM BAG time request form
// (backend/templates/bag-form.docx) with a proposal's answers.
//
// The template is a plain Word document: a bold heading paragraph per
// question, followed by empty paragraphs to type the answer into. We keep
// the file exactly as it is and only replace the first empty paragraph after
// each heading with the answer (one Arial paragraph per line), so the
// result is the official form, filled in. If the facility updates the form,
// replace the template file; headings are matched by their text, so the
// only thing to keep in step is SECTIONS below.
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');

const TEMPLATE_PATH = path.join(__dirname, '..', 'templates', 'bag-form.docx');

// key = cryoem_proposals column and the key used in the request body;
// heading = the heading's text in the template, whitespace-normalised.
// (frontend/components/ProposalTab.js lists the same sections with labels
// and hints - keep the two in step.)
const SECTIONS = [
  { key: 'nature_of_sample', heading: 'Nature of sample' },
  { key: 'atlas_screening', heading: 'Atlas and screening micrograph' },
  { key: 'preliminary_data', heading: 'Preliminary processed data' },
  { key: 'pixel_size', heading: 'Requested pixel size' },
  {
    key: 'collection_request',
    heading: 'If doing single-particle analysis provide number of particles per grids and requested number of micrographs OR if doing tomography provide requested number of tomograms'
  },
  { key: 'number_of_samples', heading: 'Number of samples' },
  { key: 'grid_type', heading: 'Grid type' }
];

const PARAGRAPH_RE = /<w:p[ >][\s\S]*?<\/w:p>/g;

function paragraphText(xml) {
  return (xml.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/g) || [])
    .map(t => t.replace(/<[^>]+>/g, ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeXml(text) {
  return String(text)
    // characters that are not allowed in XML 1.0 at all
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const ARIAL = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>';

function answerParagraph(line) {
  const ppr = `<w:pPr><w:rPr>${ARIAL}</w:rPr></w:pPr>`;
  if (line === '') return `<w:p>${ppr}</w:p>`;
  return `<w:p>${ppr}<w:r><w:rPr>${ARIAL}</w:rPr><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
}

function answerParagraphs(answer) {
  const text = String(answer || '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  if (!text) return null; // leave the template's own blank paragraph alone
  return text.split('\n').map(answerParagraph).join('');
}

// answers: { [section.key]: string }. Returns the .docx as a Buffer.
async function buildProposalDocx(answers) {
  const zip = await JSZip.loadAsync(fs.readFileSync(TEMPLATE_PATH), { createFolders: false });
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('BAG form template has no word/document.xml');
  const xml = await docFile.async('string');

  const paragraphs = [];
  let m;
  PARAGRAPH_RE.lastIndex = 0;
  while ((m = PARAGRAPH_RE.exec(xml)) !== null) {
    paragraphs.push({ start: m.index, end: m.index + m[0].length, text: paragraphText(m[0]) });
  }

  const edits = [];
  for (const section of SECTIONS) {
    const idx = paragraphs.findIndex(p => p.text === section.heading);
    if (idx === -1) throw new Error(`BAG form template changed: heading not found - "${section.heading}"`);
    const target = paragraphs[idx + 1];
    if (!target || target.text !== '') throw new Error(`BAG form template changed: no empty answer paragraph after "${section.heading}"`);
    const replacement = answerParagraphs(answers[section.key]);
    if (replacement) edits.push({ start: target.start, end: target.end, replacement });
  }

  let out = xml;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
  }
  zip.file('word/document.xml', out, { createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { SECTIONS, buildProposalDocx };
