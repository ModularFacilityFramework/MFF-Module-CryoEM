// Text that leaves for the AI module: no server path, address, e-mail address or
// token. A path of the server is replaced by "(a path)"; so is a Windows path.
// Pure functions.
const PATH_IN_TEXT = /(^|[\s"'(=:])(\/[^\s/"')]+(\/[^\s"')]*)+|[A-Za-z]:\\[^\s"')]+)/g;
const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]{1,10}:\/\/[^\s"')]+/gi;
const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d{1,2})(?:\.(?:25[0-5]|2[0-4]\d|1?\d{1,2})){3}(?::\d{2,5})?\b/g;
const HOST_PORT = /\b[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+:\d{2,5}\b/gi;
const EMAIL = /[^\s@"'<>]+@[^\s@"'<>]+/g;
const BEARER = /\bBearer\s+\S+/gi;
// a long run of letters and digits with no spaces: a token or a hash, not a word
const LONG_TOKEN = /\b[A-Za-z0-9_-]{40,}\b/g;

const hideServer = value => String(value)
  .replace(URL_IN_TEXT, '(an address)')
  .replace(BEARER, '(a token)')
  .replace(EMAIL, '(an e-mail address)')
  .replace(PATH_IN_TEXT, (all, before) => `${before}(a path)`)
  .replace(IPV4, '(an address)')
  .replace(HOST_PORT, '(an address)')
  .replace(LONG_TOKEN, '(a token)');

const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
function scrub(value) {
  if (typeof value === 'string') return hideServer(value);
  if (Array.isArray(value)) return value.map(scrub);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
  return value;
}

module.exports = { hideServer, scrub };
