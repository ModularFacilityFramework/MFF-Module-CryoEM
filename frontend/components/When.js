// A day and time in a form, as 'YYYY-MM-DDTHH:mm' for the server and
// dd/mm/yyyy hh:mm for the person; `Day` the same for a day alone ('YYYY-MM-DD').
// Both are core's boxes; onBad(true) while what is typed is not a whole date
// (and time): it must not be saved as empty.
import React from 'react';

function When({ coreApi, id, value, disabled, onChange, onBad, style }) {
  const { DateTimeInput } = coreApi.ui;
  return (
    <DateTimeInput id={id} value={value} disabled={disabled} style={style}
      onChange={(next, info) => {
        const bad = !next && !!info && !!String(info.text || '').trim();
        onBad(bad);
        if (!bad) onChange(next);
      }} />
  );
}

export function Day({ coreApi, id, value, disabled, onChange, onBad, style }) {
  const { DateInput } = coreApi.ui;
  return (
    <DateInput id={id} value={value} disabled={disabled} style={style}
      onChange={(next, info) => {
        const bad = !next && !!info && !!String(info.text || '').trim();
        onBad(bad);
        if (!bad) onChange(next);
      }} />
  );
}

export default When;
