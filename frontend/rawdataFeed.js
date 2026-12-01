// The Raw data tab's list, from this module's backend
// (backend/routes/rawdataRoutes.js): fetched more often while a scan job is
// unfinished, the scanner says it is scanning or an export is under way, and when
// the tab comes into focus. MFF itself does not scan.
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './cryosparcFeed';

const BUSY_EVERY_MS = 10000;
const QUIET_EVERY_MS = 30000;

// Where there is a job, it says whether anything is going on: a killed job can
// leave the scanner's own "running" behind
const folderBusy = f => (f.job ? !f.job.finished && !f.job.stale : f.scanState === 'running');
const isBusy = data => !!data && (data.folders.some(folderBusy) ||
  data.datasets.some(d => d.state === 'scanning' || d.state === 'rescan_waiting') ||
  Object.values(data.exports || {}).some(e => e.state.tone === 'busy'));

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
