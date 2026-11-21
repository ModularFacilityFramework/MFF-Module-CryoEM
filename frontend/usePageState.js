// Per-user page-state persistence (selected tab, open item, form drafts, ...)
// so a page comes back exactly as the user left it after leaving or reloading.
//
// Every page in this module goes through this one wrapper:
//   const [value, setValue, reset] = usePageState(coreApi, 'page.what', initial, validate?)
// It uses core's shared coreApi.usePageState (saved in the browser and on the
// server, per user, survives reload and logout) and prefixes the key with this
// module's id. Only if core is older and has no coreApi.usePageState does it
// fall back to a browser-localStorage copy with the same signature, so
// nothing in the module has to care which one is running.
import { useCallback, useEffect, useRef, useState } from 'react';
import manifest from '../module.manifest.json';

function localKey(userId, key) {
  return `mff:${key}:${userId ?? 'anon'}`;
}

function readLocal(fullKey, initial, isValid) {
  try {
    const raw = window.localStorage.getItem(fullKey);
    if (raw === null) return initial;
    const value = JSON.parse(raw);
    return isValid(value) ? value : initial;
  } catch (e) {
    return initial; // storage blocked or value unreadable - use the default
  }
}

function writeLocal(fullKey, value) {
  try {
    window.localStorage.setItem(fullKey, JSON.stringify(value));
  } catch (e) {
    // storage full or blocked - the page still works, it just won't be restored
  }
}

function toValidator(validate) {
  if (Array.isArray(validate)) return v => validate.includes(v);
  if (typeof validate === 'function') return validate;
  if (validate && typeof validate.validate === 'function') return validate.validate;
  return () => true;
}

// Fallback for a core without coreApi.usePageState.
function useLocalPageState(coreApi, key, initial, validate) {
  const { userData } = coreApi.useAuth();
  const fullKey = localKey(userData?.user?.id, key);
  const initialRef = useRef(initial);
  const isValid = toValidator(validate);
  const [value, setValue] = useState(() => readLocal(fullKey, initial, isValid));
  const keyRef = useRef(fullKey);

  // Logged-in user changed (or became known) after first render: load that user's state.
  useEffect(() => {
    if (keyRef.current !== fullKey) {
      keyRef.current = fullKey;
      setValue(readLocal(fullKey, initialRef.current, isValid));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullKey]);

  const set = useCallback(next => {
    setValue(prev => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      writeLocal(keyRef.current, resolved);
      return resolved;
    });
  }, []);

  const reset = useCallback(() => {
    setValue(initialRef.current);
    try { window.localStorage.removeItem(keyRef.current); } catch (e) { /* ignore */ }
  }, []);

  return [value, set, reset];
}

export function usePageState(coreApi, key, initial, validate) {
  const fullKey = `${manifest.id}.${key}`;
  // Which implementation runs is fixed for the whole session (it depends only
  // on the core version), so the hook order never changes between renders.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  if (coreApi.usePageState) return useCorePageState(coreApi, fullKey, initial, validate);
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useLocalPageState(coreApi, fullKey, initial, validate);
}

function useCorePageState(coreApi, key, initial, validate) {
  return coreApi.usePageState(key, initial, validate);
}

export default usePageState;
