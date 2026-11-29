// The Raw data tab's list, from this module's backend
// (backend/routes/rawdataRoutes.js): fetched every few seconds while folders
// are being listed or scanned, and when the tab comes into focus. Looking at
// the tab never starts a scan.
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './cryosparcFeed';

const BUSY_EVERY_MS = 3000;
const QUIET_EVERY_MS = 30000;

const isBusy = data => !!data && (data.scan.finding || data.scan.running + data.scan.waiting > 0);

export function useRawdata(api) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const askNow = useRef(null);

  useEffect(() => {
    let stopped = false;
    let timer = null;
    let latest = 0;
    let busy = false;
    const hidden = () => document.visibilityState === 'hidden';

    async function ask() {
      clearTimeout(timer);
      latest += 1;
      const mine = latest;
      try {
        const answer = (await api.get('/cryoem/rawdata/state', { timeout: 60000 })).data;
        if (stopped || mine !== latest) return;
        busy = isBusy(answer);
        setData(answer);
        setProblem('');
      } catch (err) {
        if (stopped || mine !== latest) return;
        busy = false;
        setProblem(err.response && err.response.status === 403
          ? 'You do not have access to the Raw data tab.'
          : `The list could not be fetched: ${errorText(err)}`);
      }
      clearTimeout(timer);
      if (!hidden()) timer = setTimeout(ask, busy ? BUSY_EVERY_MS : QUIET_EVERY_MS);
    }

    const focused = () => { if (!hidden()) ask(); };

    askNow.current = ask;
    ask();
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
