// The EPU tab's list, from this module's backend (backend/routes/epuRoutes.js):
// fetched often while a job is unfinished, otherwise now and then, and when the
// tab comes into focus.
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './cryosparcFeed';

const BUSY_EVERY_MS = 5000;
const QUIET_EVERY_MS = 30000;

const UNFINISHED = ['queued', 'running'];
export const isUnfinished = record => UNFINISHED.includes(record.state);
const scanning = f => (f.job ? !f.job.finished && !f.job.stale : f.scanState === 'running');
const isBusy = data => !!data && (data.places.some(scanning) ||
  data.folders.some(f => f.records.some(r => r.origin === 'job' && isUnfinished(r))));

export function useEpu(api) {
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
        const answer = (await api.get('/cryoem/epu/state', { timeout: 60000 })).data;
        if (stopped || mine !== latest) return;
        busy = isBusy(answer);
        setData(answer);
        setProblem('');
      } catch (err) {
        if (stopped || mine !== latest) return;
        busy = false;
        setProblem(err.response && err.response.status === 403
          ? 'You do not have access to the EPU tab.'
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
