// The TemControl page's live data, read from the module's own backend
// (backend/routes/temcontrolRoutes.js - the browser never talks to Nucleo):
// the connection status every few seconds, and the stream of replies and events
// by long-poll. Everything stops when the page is left.
import { useCallback, useEffect, useRef, useState } from 'react';
import { datesInText } from './dates';

const STATUS_EVERY_MS = 3000;
const WAIT_S = 20;
const HIDDEN_PAUSE_MS = 5000;
const ERROR_PAUSE_MS = 4000;
const KEEP_ENTRIES = 500;
// the instrument sends a full state snapshot every few seconds: only the latest
// ones are kept, so that they do not push the replies and events out
const KEEP_STATES = 20;

export function errorText(err) {
  const data = err && err.response && err.response.data;
  return datesInText((data && data.error) || (err && err.message) || 'Request failed');
}

// A pause that ends early when the page is left.
function pause(ms, signal) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

// null until the first answer. `link` is the backend's word for how far the
// connection gets, plus "no_server" (this server did not answer) and "denied".
export function useStatus(api) {
  const [state, setState] = useState(null);
  const askNow = useRef(null);

  useEffect(() => {
    const stop = new AbortController();
    let timer = null;
    async function ask() {
      clearTimeout(timer);
      let next;
      try {
        next = (await api.get('/cryoem/temcontrol/status', { signal: stop.signal, timeout: 15000 })).data;
      } catch (err) {
        const denied = err.response && err.response.status === 403;
        next = { link: denied ? 'denied' : 'no_server', message: errorText(err), status: null };
      }
      if (stop.signal.aborted) return;
      setState(next);
      clearTimeout(timer);
      timer = setTimeout(ask, STATUS_EVERY_MS);
    }
    askNow.current = ask;
    ask();
    return () => { stop.abort(); clearTimeout(timer); };
  }, [api]);

  const refresh = useCallback(() => { if (askNow.current) askNow.current(); }, []);
  return [state, refresh];
}

function trim(entries) {
  let states = 0;
  let others = 0;
  const kept = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const isState = entries[i].type === 'state';
    if (isState ? ++states <= KEEP_STATES : ++others <= KEEP_ENTRIES) kept.push(entries[i]);
  }
  return kept.reverse();
}

const EMPTY_FEED = { instrument: null, epoch: null, entries: [], missed: false, restarted: false, error: '', loaded: false };

// The latest entries, oldest first, and then whatever arrives. A new epoch (or
// another instrument) starts the list again, so no entry is skipped unnoticed.
export function useStream(api) {
  const [feed, setFeed] = useState(EMPTY_FEED);

  useEffect(() => {
    const stop = new AbortController();
    let cursor = null;
    let instrument = null;
    let epoch = null;

    async function run() {
      while (!stop.signal.aborted) {
        const hidden = typeof document !== 'undefined' && document.hidden;
        // a page in the background does not hold a connection open
        const params = cursor === null ? {} : { after: cursor, wait: hidden ? 0 : WAIT_S };
        const started = Date.now();
        let data;
        try {
          data = (await api.get('/cryoem/temcontrol/stream', { params, signal: stop.signal, timeout: (WAIT_S + 15) * 1000 })).data;
        } catch (err) {
          if (stop.signal.aborted) return;
          setFeed(prev => ({ ...prev, error: errorText(err) }));
          if (err.response && err.response.status === 403) return;
          await pause(ERROR_PAUSE_MS, stop.signal);
          continue;
        }
        if (stop.signal.aborted) return;

        const entries = Array.isArray(data.entries) ? data.entries : [];
        const reset = cursor !== null &&
          (data.instrument !== instrument || data.epoch !== epoch || Number(data.last_seq) < cursor);
        if (reset) {
          cursor = null;
          setFeed({ ...EMPTY_FEED, restarted: true });
          continue; // read the latest entries of the new stream
        }
        const first = cursor === null;
        instrument = data.instrument;
        epoch = data.epoch;
        cursor = entries.length ? entries[entries.length - 1].seq : data.after;
        const stream = { instrument, epoch, missed: !first && !!data.gap };

        setFeed(prev => {
          const have = prev.entries;
          const lastHave = have.length ? have[have.length - 1].seq : -1;
          const fresh = entries.filter(entry => entry.seq > lastHave);
          return {
            instrument: stream.instrument,
            epoch: stream.epoch,
            entries: fresh.length ? trim(have.concat(fresh)) : have,
            missed: prev.missed || stream.missed,
            restarted: prev.restarted,
            error: '',
            loaded: true
          };
        });
        if (hidden) await pause(HIDDEN_PAUSE_MS, stop.signal);
        // never a tight loop, should an empty answer come back without waiting
        else if (!entries.length && Date.now() - started < 1000) await pause(1000, stop.signal);
      }
    }

    run();
    return () => stop.abort();
  }, [api]);

  return feed;
}
