// Per-user page-state persistence (selected tab, open item, form drafts, ...)
// so a page comes back exactly as the user left it after leaving or reloading.
//
// Every page in this module goes through this one hook, so swapping the
// storage for mff-core's shared page-state helper (once it is documented in
// docs/MFF-Core_module-core-api.md) is a change to this file only - the call
// sites (usePageState(coreApi, key, initial)) stay as they are.
//
// Stopgap storage: browser localStorage, keyed by module id + user id + key.
// That is per user and survives reload and logout (nothing here clears it),
// but it is per browser, not per account across devices - which is the gap
// core's helper is expected to close.
import { useCallback, useEffect, useRef, useState } from 'react';
import manifest from '../module.manifest.json';

function storageKey(userId, key) {
  return `mff:${manifest.id}:${userId ?? 'anon'}:${key}`;
}

function readStored(fullKey, initial) {
  try {
    const raw = window.localStorage.getItem(fullKey);
    return raw === null ? initial : JSON.parse(raw);
  } catch (e) {
    return initial; // storage blocked or value unreadable - fall back to the default
  }
}

function writeStored(fullKey, value) {
  try {
    window.localStorage.setItem(fullKey, JSON.stringify(value));
  } catch (e) {
    // storage full or blocked - the page still works, it just won't be restored
  }
}

export function usePageState(coreApi, key, initial) {
  const { userData } = coreApi.useAuth();
  const fullKey = storageKey(userData?.user?.id, key);
  const initialRef = useRef(initial);
  const [value, setValue] = useState(() => readStored(fullKey, initial));
  const keyRef = useRef(fullKey);

  // Logged-in user changed (or became known) after first render: load that user's state.
  useEffect(() => {
    if (keyRef.current !== fullKey) {
      keyRef.current = fullKey;
      setValue(readStored(fullKey, initialRef.current));
    }
  }, [fullKey]);

  const set = useCallback(next => {
    setValue(prev => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      writeStored(keyRef.current, resolved);
      return resolved;
    });
  }, []);

  return [value, set];
}

export default usePageState;
