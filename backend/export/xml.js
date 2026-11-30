// A small reader for the XML of microscope files (EPU, and the metadata inside
// an EER movie). Namespace prefixes are dropped. A DOCTYPE is skipped and no
// entity is defined or fetched: only the five standard ones and numbers are
// decoded. Pure functions.
const MAX_ELEMENTS = 200000;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
// a comment, CDATA, processing instruction, DOCTYPE or tag, in that order
const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<(\/?)([^\s/<>]+)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const decode = text => text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (all, name) => {
  if (name[0] !== '#') return Object.prototype.hasOwnProperty.call(ENTITIES, name) ? ENTITIES[name] : all;
  const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

const local = name => name.slice(name.indexOf(':') + 1);

// { name, attributes, children, text } of the root element; throws on text that
// is not XML
function parseXml(source) {
  const top = { name: '', attributes: {}, children: [], text: '' };
  const stack = [top];
  let last = 0;
  let count = 0;
  const addText = (text, plain) => {
    if (text) stack[stack.length - 1].text += plain ? text : decode(text);
  };
  for (const found of source.matchAll(TOKEN)) {
    const [all, cdata, closing, tag, rest, selfClosing] = found;
    addText(source.slice(last, found.index), false);
    last = found.index + all.length;
    if (cdata !== undefined) { addText(cdata, true); continue; }
    if (tag === undefined) continue;
    if (closing) {
      if (stack.length === 1 || stack[stack.length - 1].name !== local(tag)) throw new Error('not XML');
      stack.pop();
      continue;
    }
    count += 1;
    if (count > MAX_ELEMENTS) throw new Error('too much XML');
    const attributes = {};
    for (const [, key, double, single] of rest.matchAll(ATTRIBUTE)) {
      attributes[local(key)] = decode(double !== undefined ? double : single);
    }
    const element = { name: local(tag), attributes, children: [], text: '' };
    stack[stack.length - 1].children.push(element);
    if (!selfClosing) stack.push(element);
  }
  if (stack.length !== 1 || !top.children.length) throw new Error('not XML');
  return top.children[0];
}

const child = (element, name) => (element ? element.children.find(c => c.name === name) : undefined);

// the trimmed text at a path below an element, or ''
function textAt(element, path) {
  let at = element;
  for (const name of path.split('/')) at = child(at, name);
  return at ? at.text.trim() : '';
}

// every element with this name, at any depth
function all(element, name, found = []) {
  for (const c of element.children) {
    if (c.name === name) found.push(c);
    all(c, name, found);
  }
  return found;
}

module.exports = { parseXml, child, textAt, all };
