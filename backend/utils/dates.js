// Every date a person reads is day month year, dd/MM/yyyy (HH:mm), made with
// core's coreApi.dates. This is for text the server sends away itself, such as a
// notice or e-mail that quotes another program, which core's functions do not
// read: year-first dates inside it are turned round; what is part of a path or a
// longer name is left as it is.
const IN_TEXT = /(?<![\w/.-])(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?(?![\w/-])/g;
const two = n => String(n).padStart(2, '0');

function datesInText(text) {
  if (typeof text !== 'string') return text;
  return text.replace(IN_TEXT, (all, year, month, day, hour, minute, second, zone) => {
    if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return all;
    // with a time zone: in the server's own time
    const at = zone ? new Date(all) : null;
    if (at && !Number.isNaN(at.getTime())) {
      return `${two(at.getDate())}/${two(at.getMonth() + 1)}/${at.getFullYear()} ${two(at.getHours())}:${two(at.getMinutes())}` +
        (second ? `:${two(at.getSeconds())}` : '');
    }
    const time = hour ? ` ${hour}:${minute}${second ? `:${second}` : ''}` : '';
    return `${day}/${month}/${year}${time}`;
  });
}

module.exports = { datesInText };
