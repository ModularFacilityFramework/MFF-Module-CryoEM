// The cryoSPARC page's data, from this module's backend
// (backend/routes/cryosparcRoutes.js). When the tab comes into focus it asks
// the server to read the records again and recount what is out of date; while
// that goes on the figures are fetched every few seconds.
import { useCallback, useEffect, useRef, useState } from 'react';
import { datesInText } from './dates';

const BUSY_EVERY_MS = 4000;
const QUIET_EVERY_MS = 30000;
const FOCUS_GAP_MS = 5000;

export function errorText(err) {
  const data = err && err.response && err.response.data;
  return datesInText((data && data.error) || (err && err.message) || 'Request failed');
}

const isBusy = data => !!data && (data.refreshing || data.scan.running + data.scan.waiting > 0 ||
  data.rows.some(r => r.busy) || (data.unresolved || []).some(a => a.status !== 'unknown'));

// data is null until the first answer. `problem` says why the latest request
// failed; the figures shown then are the earlier ones.
export function useCryosparc(api) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const askNow = useRef(null);

  useEffect(() => {
    let stopped = false;
    let timer = null;
    let latest = 0;
    let busy = true;
    let focusedAt = 0;
    const hidden = () => document.visibilityState === 'hidden';

    async function ask() {
      clearTimeout(timer);
      latest += 1;
      const mine = latest;
      try {
        const answer = (await api.get('/cryoem/cryosparc/state', { timeout: 60000 })).data;
        if (stopped || mine !== latest) return;
        busy = isBusy(answer);
        setData(answer);
        setProblem('');
      } catch (err) {
        if (stopped || mine !== latest) return;
        busy = false;
        setProblem(err.response && err.response.status === 403
          ? 'You do not have access to the cryoSPARC page.'
          : `The figures could not be fetched: ${errorText(err)}`);
      }
      clearTimeout(timer);
      if (!hidden()) timer = setTimeout(ask, busy ? BUSY_EVERY_MS : QUIET_EVERY_MS);
    }

    async function focused() {
      if (hidden() || Date.now() - focusedAt < FOCUS_GAP_MS) return;
      focusedAt = Date.now();
      try {
        await api.post('/cryoem/cryosparc/refresh', {}, { timeout: 30000 });
      } catch (err) {
        // the state request below says what is wrong
      }
      if (!stopped) ask();
    }

    askNow.current = ask;
    ask().then(() => { if (!stopped) focused(); });
    window.addEventListener('focus', focused);
    document.addEventListener('visibilitychange', focused);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('focus', focused);
      document.removeEventListener('visibilitychange', focused);
    };
  }, [api]);

  const reload = useCallback(() => (askNow.current ? askNow.current() : Promise.resolve()), []);
  return { data, problem, reload };
}
