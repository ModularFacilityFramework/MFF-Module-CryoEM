// The search box above a long list: filters as you type, kept per user.
// Stand-in until core has its own search box: when it does, only this file
// changes. Every word typed has to be found in the row's text.
import React from 'react';

export const wordsOf = text => text.trim().toLowerCase().split(/\s+/).filter(Boolean);
export const hasWords = (words, ...texts) => {
  if (!words.length) return true;
  const text = texts.join(' ').toLowerCase();
  return words.every(w => text.includes(w));
};

// key: the page-state key; placeholder and label say what is searched.
// Returns { words, box }: filter rows with hasWords(words, ...), show `box`.
export function useListSearch(coreApi, key, placeholder, label) {
  const [text, setText] = coreApi.usePageState(key, '', v => typeof v === 'string');
  const box = (
    <input className="mff-input" style={{ width: '240px' }} type="search" value={text} placeholder={placeholder}
      aria-label={label || placeholder} onChange={e => setText(e.target.value)} />
  );
  return { words: wordsOf(text), box, active: text.trim() !== '' };
}
