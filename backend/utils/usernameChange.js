// A changed MFF user name (core v0.1.327). The tables keep user ids; the names
// beside them are what the person was called when they did something. One name
// is used to find an account: the EXPORT_MAIL_COPY setting. A module cannot
// rewrite a setting, so renaming that user is refused until it is cleared.
const { readConfig } = require('../cryosparc/config');

const REFUSAL = 'CryoEM copies its export e-mails to this user name (setting EXPORT_MAIL_COPY). ' +
  'Clear that setting, change the user name, then set the new one.';

function usernameChange(coreApi) {
  return ({ from, dryRun }) => {
    const copied = readConfig(coreApi).mailCopy;
    return dryRun && copied && String(from || '').trim().toLowerCase() === copied ? { refuse: REFUSAL } : undefined;
  };
}

module.exports = { usernameChange, REFUSAL };
