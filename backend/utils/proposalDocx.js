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
//
// Beyond the form's own seven questions, the answer under a heading can also
// carry what the module collects separately (see sectionBlocks): the applicant
// and the safety declaration under "Nature of sample"; the atlas and screening micrographs
// (pictures) under "Atlas and screening micrograph"; the 2D classes, the
// particle size / mass / symmetry line and the 3D maps under "Preliminary
// processed data". Pictures are embedded in the .docx (word/media).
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
  // pictureOnly: the page offers no text box here, only pictures (and, under
  // "Preliminary processed data", the particle line); the columns remain for
  // proposals saved before that and are not exported.
  { key: 'atlas_screening', heading: 'Atlas and screening micrograph', pictureOnly: true },
  { key: 'preliminary_data', heading: 'Preliminary processed data', pictureOnly: true },
  { key: 'pixel_size', heading: 'Requested pixel size' },
  {
    key: 'collection_request',
    heading: 'If doing single-particle analysis provide number of particles per micrograph and requested number of micrographs OR if doing tomography provide requested number of tomograms',
    // the form's original wording, accepted too in case the template file is ever swapped back
    alsoMatches: ['If doing single-particle analysis provide number of particles per grids and requested number of micrographs OR if doing tomography provide requested number of tomograms']
  },
  { key: 'number_of_samples', heading: 'Number of samples' },
  { key: 'grid_type', heading: 'Grid type' }
];

// Picture sections. key = cryoem_proposal_images.section.
const IMAGE_SECTIONS = ['atlas', 'micrograph', 'class2d', 'map3d'];

// Layout of embedded pictures: the page text width of the template is 15.9 cm.
const EMU_PER_PX = 9525; // 96 dpi
const MAX_WIDTH_EMU = 15.5 * 360000;
const MAX_HEIGHT_EMU = 10 * 360000;

// Grid type menus (one line on the form, e.g. "Quantifoil Au 300 mesh R1.2/1.3").
const GRID_OPTIONS = {
  grid_foil: ['Quantifoil', 'UltrAuFoil'],
  grid_metal: ['Cu', 'Au'],
  grid_mesh: ['200', '300'],
  grid_holes: ['R1.2/1.3', 'R2/2', 'R2/1']
};

// The "particles / micrographs OR tomograms" question: short values. The form
// says "particles per grids"; the user chose "per micrograph" (the column keeps
// its original name particles_per_grid - schema changes only ever add columns).
// Empty -> null.
function collectionLines(a) {
  return [
    ['Number of particles per micrograph', a.particles_per_grid],
    ['Requested number of micrographs', a.micrographs_requested],
    ['Requested number of tomograms', a.tomograms_requested]
  ].filter(([, v]) => has(v)).map(([label, v]) => ({ text: `${label}: ${String(v).trim()}` }));
}

function gridLine(a) {
  return [a.grid_foil, a.grid_metal, a.grid_mesh ? `${a.grid_mesh} mesh` : '', a.grid_holes]
    .filter(has).map(v => String(v).trim()).join(' ');
}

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
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ARIAL = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>';

function has(v) {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

function textParagraph(line, bold) {
  const rpr = `<w:rPr>${ARIAL}${bold ? '<w:b/><w:bCs/>' : ''}</w:rPr>`;
  const ppr = `<w:pPr>${rpr}</w:pPr>`;
  if (line === '') return `<w:p>${ppr}</w:p>`;
  return `<w:p>${ppr}<w:r>${rpr}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
}

function textLines(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  return t ? t.split('\n') : [];
}

function pictureParagraph(img, relId, docPrId) {
  let cx = img.width_px * EMU_PER_PX;
  let cy = img.height_px * EMU_PER_PX;
  const scale = Math.min(1, MAX_WIDTH_EMU / cx, MAX_HEIGHT_EMU / cy);
  cx = Math.max(1, Math.round(cx * scale));
  cy = Math.max(1, Math.round(cy * scale));
  const name = escapeXml(img.filename || 'image');
  return '<w:p><w:r><w:drawing>'
    + `<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">`
    + `<wp:extent cx="${cx}" cy="${cy}"/>`
    + `<wp:docPr id="${docPrId}" name="Picture ${docPrId}" descr="${name}"/>`
    + '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>'
    + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
    + '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
    + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}


// What goes under one heading, as blocks:
//   { text, bold } | { image }
// An empty list means: leave the template's own blank paragraph alone.
function sectionBlocks(section, answers, imagesBy) {
  let blocks = section.pictureOnly ? [] : textLines(answers[section.key]).map(text => ({ text }));
  if (section.key === 'collection_request') {
    // the short fields win; free text from before they existed is only a fallback
    const lines = collectionLines(answers);
    if (lines.length) blocks = lines;
  }
  if (section.key === 'grid_type') {
    // the menu choices win; free text from before the menus existed is only a fallback
    const line = gridLine(answers);
    if (line) blocks = [{ text: line }];
  }
  const pictures = (kind, label) => {
    const list = imagesBy[kind] || [];
    if (!list.length) return;
    blocks.push({ text: label, bold: true });
    for (const image of list) blocks.push({ image });
  };

  if (section.key === 'nature_of_sample') {
    const applicant = [
      ['Name', answers.applicant_name],
      ['Job status', answers.applicant_job_position],
      ['Group', answers.applicant_group]
    ].filter(([, v]) => has(v));
    if (applicant.length) {
      if (blocks.length) blocks.push({ text: '' });
      blocks.push({ text: 'Applicant', bold: true });
      for (const [label, v] of applicant) blocks.push({ text: `${label}: ${String(v).trim()}` });
    }
    const safety = [
      ['Protein acronym', answers.protein_acronym],
      ['Function', answers.protein_function],
      ['Expression organism', answers.expression_organism]
    ].filter(([, v]) => has(v));
    if (safety.length) {
      if (blocks.length) blocks.push({ text: '' });
      blocks.push({ text: 'Safety declaration (eBIC / Diamond)', bold: true });
      for (const [label, v] of safety) blocks.push({ text: `${label}: ${String(v).trim()}` });
    }
  } else if (section.key === 'atlas_screening') {
    pictures('atlas', 'Atlas');
    pictures('micrograph', 'Screening micrographs');
  } else if (section.key === 'preliminary_data') {
    pictures('class2d', '2D classes');
    const bits = [];
    if (has(answers.particle_size_angstrom)) bits.push(`Particle size: ${Number(answers.particle_size_angstrom)} Å`);
    if (has(answers.particle_mass_kda)) bits.push(`Particle mass: ${Number(answers.particle_mass_kda)} kDa`);
    const hasData = blocks.length || bits.length || (imagesBy.class2d || []).length || (imagesBy.map3d || []).length;
    if (has(answers.symmetry) && hasData) bits.push(`Symmetry: ${String(answers.symmetry).trim()}`);
    if (bits.length) blocks.push({ text: bits.join('; ') });
    pictures('map3d', '3D map');
  }
  return blocks;
}

// answers: { [section.key]: string, protein_acronym, ..., symmetry }
// images:  [{ section, filename, mime_type, width_px, height_px, data: Buffer }]
//          (cryoem_proposal_images rows, oldest first)
// Returns the .docx as a Buffer.
async function buildProposalDocx(answers, images = []) {
  const zip = await JSZip.loadAsync(fs.readFileSync(TEMPLATE_PATH), { createFolders: false });
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('BAG form template has no word/document.xml');
  const xml = await docFile.async('string');

  const imagesBy = {};
  for (const img of images) (imagesBy[img.section] = imagesBy[img.section] || []).push(img);

  const paragraphs = [];
  let m;
  PARAGRAPH_RE.lastIndex = 0;
  while ((m = PARAGRAPH_RE.exec(xml)) !== null) {
    paragraphs.push({ start: m.index, end: m.index + m[0].length, text: paragraphText(m[0]) });
  }

  // pictures are numbered across the whole document
  const rels = [];
  const extsUsed = new Set();
  const embed = image => {
    const n = rels.length + 1;
    const ext = image.mime_type === 'image/png' ? 'png' : image.mime_type === 'image/gif' ? 'gif' : 'jpeg';
    const relId = `rIdProposalImage${n}`;
    rels.push({ relId, target: `media/proposal_image${n}.${ext}`, data: image.data });
    extsUsed.add(ext);
    return pictureParagraph(image, relId, 100 + n);
  };

  const edits = [];
  for (const section of SECTIONS) {
    const idx = paragraphs.findIndex(p => p.text === section.heading || (section.alsoMatches || []).includes(p.text));
    if (idx === -1) throw new Error(`BAG form template changed: heading not found - "${section.heading}"`);
    const target = paragraphs[idx + 1];
    if (!target || target.text !== '') throw new Error(`BAG form template changed: no empty answer paragraph after "${section.heading}"`);
    const blocks = sectionBlocks(section, answers, imagesBy);
    if (blocks.length) {
      const replacement = blocks.map(b => (b.image ? embed(b.image) : textParagraph(b.text, b.bold))).join('');
      edits.push({ start: target.start, end: target.end, replacement });
    }
  }

  let out = xml;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
  }
  zip.file('word/document.xml', out, { createFolders: false });

  if (rels.length) {
    for (const r of rels) zip.file(`word/${r.target}`, r.data, { createFolders: false });

    const relsFile = zip.file('word/_rels/document.xml.rels');
    const typesFile = zip.file('[Content_Types].xml');
    if (!relsFile || !typesFile) throw new Error('BAG form template has no relationships or content types part');
    const relsXml = await relsFile.async('string');
    const relsAdd = rels.map(r =>
      `<Relationship Id="${r.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${r.target}"/>`
    ).join('');
    zip.file('word/_rels/document.xml.rels', relsXml.replace('</Relationships>', `${relsAdd}</Relationships>`), { createFolders: false });

    let typesXml = await typesFile.async('string');
    const mimeOf = { png: 'image/png', gif: 'image/gif', jpeg: 'image/jpeg' };
    for (const ext of extsUsed) {
      if (!new RegExp(`<Default[^>]*Extension="${ext}"`, 'i').test(typesXml)) {
        typesXml = typesXml.replace(/(<Types[^>]*>)/, `$1<Default Extension="${ext}" ContentType="${mimeOf[ext]}"/>`);
      }
    }
    zip.file('[Content_Types].xml', typesXml, { createFolders: false });
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { SECTIONS, IMAGE_SECTIONS, GRID_OPTIONS, buildProposalDocx };
