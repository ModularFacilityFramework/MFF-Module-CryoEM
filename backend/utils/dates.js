// Every date a person reads is day month year, made with core's coreApi.dates.
// This is the way to core's formatDatesInText for text the server sends away
// itself (a notice, an e-mail, a stored message) that quotes another program:
// its year-first dates are turned round. Set once, when the module is registered.
let core = null;

function setCoreDates(dates) {
  core = dates;
}

const datesInText = text => (core && typeof text === 'string' ? core.formatDatesInText(text) : text);

module.exports = { datesInText, setCoreDates };
