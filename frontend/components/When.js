// A day and time in a form, as 'YYYY-MM-DDTHH:mm' for the server and
// dd/mm/yyyy hh:mm for the person; `Day` the same for a day alone ('YYYY-MM-DD')
import React, { useState } from 'react';
import { formatDate, formatDateTime, typedDate } from '../dates';

// "30/11/2026 14:05" typed on an older core, as the value the server takes
function typedWhen(text) {
  const found = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*$/.exec(text);
  if (!found) return null;
  const two = n => String(n).padStart(2, '0');
  return `${found[3]}-${two(found[2])}-${two(found[1])}T${two(found[4])}:${found[5]}`;
}

// core's day-and-time box, or a text box in the same format on an older core.
// onBad(true) while what is typed is not a day and a time: it must not be saved as empty
function When({ coreApi, id, value, disabled, onChange, onBad, style }) {
  const DateTimeInput = coreApi.ui && coreApi.ui.dateInputReportsText ? coreApi.ui.DateTimeInput : null;
  const [typed, setTyped] = useState(null);
  if (DateTimeInput) {
    return (
      <DateTimeInput id={id} value={value} disabled={disabled} style={style}
        onChange={(next, info) => {
          const bad = !next && !!info && !!String(info.text || '').trim();
          onBad(bad);
          if (!bad) onChange(next);
        }} />
    );
  }
  return (
    <input id={id} style={style} disabled={disabled} placeholder="dd/mm/yyyy hh:mm"
      value={typed === null ? formatDateTime(value) : typed}
      onChange={e => {
        const text = e.target.value;
        setTyped(text);
        const next = text.trim() ? typedWhen(text) : '';
        onBad(next === null);
        if (next !== null) onChange(next);
      }}
      onBlur={() => { if (typed !== null && (typed.trim() === '' || typedWhen(typed))) setTyped(null); }} />
  );
}

export function Day({ coreApi, id, value, disabled, onChange, onBad, style }) {
  const DateInput = coreApi.ui && coreApi.ui.dateInputReportsText ? coreApi.ui.DateInput : null;
  const [typed, setTyped] = useState(null);
  if (DateInput) {
    return (
      <DateInput id={id} value={value} disabled={disabled} style={style}
        onChange={(next, info) => {
          const bad = !next && !!info && !!String(info.text || '').trim();
          onBad(bad);
          if (!bad) onChange(next);
        }} />
    );
  }
  return (
    <input id={id} style={style} disabled={disabled} placeholder="dd/mm/yyyy" maxLength={10}
      value={typed === null ? formatDate(value) : typed}
      onChange={e => {
        const text = e.target.value;
        setTyped(text);
        const next = typedDate(text);
        onBad(next === null);
        if (next !== null) onChange(next);
      }}
      onBlur={() => { if (typed !== null && typedDate(typed) !== null) setTyped(null); }} />
  );
}

export default When;
