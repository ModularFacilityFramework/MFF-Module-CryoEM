// Remote control of an instrument is a lease from Nucleo, and the person at the
// instrument comes first: the program there can take control back at any time.
//
// Every MFF user reaches Nucleo as the same Unix user, so the holder of a lease
// is that user plus `on_behalf_of`, the MFF user (senderName below, always made
// here from the sign-in). Renew, release and control commands carry both the
// lease id and that name. This module looks the id up itself for the signed-in
// user: the browser has no use for a lease id and nothing it sends is used as one.
// "force" (release somebody else's lease) is never sent.
const { NucleoError, callNucleo } = require('./nucleo');

// How long a lease lasts without being renewed. The page renews it well within
// this, so it only runs out when the page is gone or no longer used.
const LEASE_TTL_S = 120;

// Who a lease or a command is for, as Nucleo takes it: at most 128 printable
// ASCII characters. It always ends in the user's id, so two users never match.
function senderName(user) {
  const name = String(user.username || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '?');
  const id = ` (user ${user.id})`;
  return `${name.slice(0, 128 - id.length)}${id}`.trim();
}

// Nucleo's lease state, {remote, local}. null when this Nucleo has no leases yet.
async function readLease(settings, { timeoutMs = 5000, signal } = {}) {
  try {
    return await callNucleo(settings, 'GET', '/lease', { timeoutMs, signal });
  } catch (err) {
    if (err instanceof NucleoError && err.status === 404) return null;
    throw err;
  }
}

function isMine(state, user) {
  return !!(state && state.remote && state.remote.on_behalf_of === senderName(user));
}

// What the browser is told.
function leaseView(state, user) {
  if (!state) return null;
  const local = state.local || {};
  const remote = state.remote || null;
  return {
    local: { taken: !!local.taken, by: local.by || '', since: local.since || null },
    remote: remote && {
      holder: String(remote.on_behalf_of || remote.by || 'someone').replace(/ \(user \d+\)$/, ''),
      granted: remote.granted || null,
      expires: remote.expires || null,
      mine: isMine(state, user)
    }
  };
}

module.exports = { LEASE_TTL_S, senderName, readLease, isMine, leaseView };
