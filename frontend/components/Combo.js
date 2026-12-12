// A type-to-search box: what is typed narrows a list of choices shown under it.
// Up and Down move in the list, Enter or Tab takes the marked choice (or, when
// free text is allowed, what is typed), Escape gives up. The list is never a
// box of its own to scroll: it shows the first matches and says how many more
// there are, so typing more narrows it.
import React, { useEffect, useRef, useState } from 'react';

const SHOWN = 8;

const listStyle = {
  position: 'absolute', zIndex: 20, left: 0, top: '100%', minWidth: '100%', width: 'max-content', maxWidth: '440px',
  margin: '2px 0 0', padding: '4px 0', listStyle: 'none', backgroundColor: 'var(--surface)',
  border: '1px solid var(--line)', borderRadius: '6px', boxShadow: '0 6px 18px rgba(0, 0, 0, 0.18)', fontSize: '13px'
};
const optionStyle = marked => ({
  padding: '5px 10px', cursor: 'pointer', overflowWrap: 'anywhere',
  backgroundColor: marked ? 'color-mix(in srgb, var(--brand) 16%, var(--surface))' : 'transparent'
});
const inputStyle = {
  width: '100%', boxSizing: 'border-box', padding: '5px 8px', fontSize: '13px',
  border: '2px solid var(--brand)', borderRadius: '4px', backgroundColor: 'var(--surface)', color: 'var(--ink)'
};

// every typed word somewhere in the choice
export const matches = (choice, words) => {
  const text = `${choice.label} ${choice.search || ''}`.toLowerCase();
  return words.every(w => text.includes(w));
};

// choices: [{ key, label, hint?, search?, action? }]. onPick(choice, how) with
// how 'enter', 'tab' or 'shiftTab'; a free text comes as { free: text }.
// onCancel() on Escape, or on leaving the box when nothing is taken.
// commitOnBlur: leaving the box with a changed free text takes it.
function Combo({ id, choices, initial = '', allowFree = false, commitOnBlur = false, placeholder, label, onPick, onCancel,
  autoFocus = true, keepOpen = false, disabled = false, note }) {
  const [text, setText] = useState(initial);
  const [open, setOpen] = useState(autoFocus);
  // nothing is marked until something is typed, so Enter alone never takes a
  // choice nobody looked at
  const firstMark = typed => (!allowFree && typed.trim() ? 0 : -1);
  const [mark, setMark] = useState(firstMark(initial));
  const box = useRef(null);
  const done = useRef(false);

  useEffect(() => {
    if (autoFocus && box.current) {
      box.current.focus();
      const end = box.current.value.length;
      box.current.setSelectionRange(end, end);
    }
  }, [autoFocus]);

  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = choices.filter(c => c.action || matches(c, words));
  const shown = found.slice(0, SHOWN);
  const more = found.length - shown.length;
  const real = found.filter(c => !c.action);
  const freeText = text.trim();

  const take = (choice, how) => {
    done.current = true;
    onPick(choice, how);
    if (keepOpen) { done.current = false; setText(''); setMark(-1); }
  };
  const takeTyped = how => {
    if (mark >= 0 && shown[mark]) return take(shown[mark], how);
    if (allowFree && freeText) return take({ free: freeText }, how);
    return false;
  };

  const onKeyDown = e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setMark(m => Math.min(m + 1, shown.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setMark(m => Math.max(m - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (takeTyped('enter') === false && onCancel && !(allowFree && freeText)) { done.current = true; onCancel('enter'); }
    } else if (e.key === 'Tab') {
      const how = e.shiftKey ? 'shiftTab' : 'tab';
      if (takeTyped(how) !== false) { e.preventDefault(); return; }
      if (onCancel) { e.preventDefault(); done.current = true; onCancel(how); }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      done.current = true;
      if (onCancel) onCancel('escape');
      else { setOpen(false); setText(''); }
    }
  };

  const onBlur = () => {
    if (done.current || keepOpen) { setOpen(false); return; }
    done.current = true;
    if (commitOnBlur && allowFree && freeText && freeText !== initial.trim()) onPick({ free: freeText }, 'blur');
    else if (onCancel) onCancel('blur');
  };

  const listId = `${id}-list`;
  return (
    <div style={{ position: 'relative' }} data-combo={id}>
      <input ref={box} id={id} type="text" style={inputStyle} value={text} placeholder={placeholder} aria-label={label}
        role="combobox" aria-expanded={open && shown.length > 0} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={mark >= 0 && shown[mark] ? `${id}-${mark}` : undefined} disabled={disabled}
        autoComplete="off" maxLength={allowFree ? 120 : undefined}
        onChange={e => { setText(e.target.value); setOpen(true); setMark(firstMark(e.target.value)); }}
        onFocus={() => setOpen(true)} onKeyDown={onKeyDown} onBlur={onBlur} />
      {note && <div style={{ fontSize: '11px', color: 'var(--ink-muted)', marginTop: '2px' }}>{note}</div>}
      {open && (shown.length > 0 || words.length > 0) && (
        <ul id={listId} role="listbox" style={listStyle}>
          {shown.map((c, i) => (
            <li key={c.key} id={`${id}-${i}`} role="option" aria-selected={i === mark} style={optionStyle(i === mark)}
              onMouseDown={e => e.preventDefault()} onMouseEnter={() => setMark(i)} onClick={() => take(c, 'enter')}>
              {c.label}
              {c.hint && <span style={{ color: 'var(--ink-muted)', fontSize: '11px' }}> · {c.hint}</span>}
            </li>
          ))}
          {more > 0 && (
            <li style={{ padding: '4px 10px', color: 'var(--ink-muted)', fontSize: '11px' }}>
              {more} more: type more of the name to narrow the list
            </li>
          )}
          {words.length > 0 && !real.length && (
            <li style={{ padding: '4px 10px', color: 'var(--ink-muted)', fontSize: '11px' }}>
              {allowFree ? 'A new name: Enter saves it' : 'Nothing matches what is typed'}
            </li>
          )}
          {allowFree && freeText && real.length > 0 && mark === -1 && (
            <li style={{ padding: '4px 10px', color: 'var(--ink-muted)', fontSize: '11px' }}>
              Enter saves “{freeText}” as typed; Down picks one of these
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export default Combo;
