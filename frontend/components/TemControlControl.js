// Remote control of the instrument: a lease from Nucleo, which the person at the
// instrument can take back at any time. The user takes it here; it is renewed
// while the page is in use and given up when the page is left. The server keeps
// the lease id: this page only asks to take, renew or release.
//
// A reload or a closed tab does not release it: after a reload the page finds
// its own lease and carries on, and otherwise it runs out within two minutes.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../temcontrolFeed';
import { formatClock } from '../dates';
import { Help, Tip } from '../help';

const RENEW_EVERY_MS = 30000;
// "in use": mouse, keyboard or touch within this time
const IDLE_AFTER_MS = 10 * 60 * 1000;
const USE_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];

const boxStyle = { border: '1px solid var(--line)', borderRadius: '4px', padding: '12px 16px', marginBottom: '16px' };
const headingStyle = { margin: '0 0 10px', fontSize: '14px' };
const hintStyle = { fontSize: '11px', color: 'var(--ink-muted)', margin: '6px 0 0' };
const noteStyle = { fontSize: '12px', borderRadius: '4px', padding: '8px 12px', margin: '8px 0 0', border: '1px solid' };
const warnStyle = { ...noteStyle, color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', borderColor: 'var(--status-warn)' };
const errorStyle = { ...noteStyle, color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 14%, var(--surface))', borderColor: 'var(--danger)' };
const buttonStyle = { padding: '6px 18px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', backgroundColor: 'var(--brand)' };
const offButtonStyle = { ...buttonStyle, backgroundColor: 'var(--ink-muted)', cursor: 'not-allowed' };

const COLOURS = { mine: 'var(--status-ok)', local: 'var(--danger)', other: 'var(--status-warn)', free: 'var(--ink-muted)', unknown: 'var(--ink-muted)' };

// mine, local (the operator at the instrument), other, free, or unknown.
export function controlOf(state) {
  const lease = state && state.link === 'ok' ? state.lease : null;
  if (!lease) return 'unknown';
  if (lease.local.taken) return 'local';
  if (!lease.remote) return 'free';
  return lease.remote.mine ? 'mine' : 'other';
}

// Why a command that needs control cannot be sent now ('' when it can). A Nucleo
// without leases, or a lease state that cannot be read, is left to Nucleo.
export function controlBlock(state) {
  const control = controlOf(state);
  if (control === 'local') return 'Local operator has control.';
  if (control === 'other') return `${state.lease.remote.holder} has control.`;
  if (control === 'free') return 'Take control first.';
  return '';
}

// Takes, renews and releases the lease. `refresh` reads the status again.
export function useControl(api, state, refresh) {
  const control = controlOf(state);
  const holding = control === 'mine';
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [ended, setEnded] = useState('');
  const [paused, setPaused] = useState(false);
  // true while a lease may be this page's to release when it is left
  const mayHold = useRef(false);
  const held = useRef(false);
  const letGo = useRef(false);
  const lastUse = useRef(Date.now());
  const wake = useRef(null);

  const post = useCallback(path =>
    api.post(`/cryoem/temcontrol/lease${path}`, {}, { timeout: 30000 }), [api]);

  // leaving the page gives control up
  useEffect(() => () => {
    if (mayHold.current) post('/release').catch(() => {});
  }, [post]);

  // use of the page, followed the whole time it is open: opening it counts, and
  // an interruption in the status does not start the 10 minutes again
  useEffect(() => {
    function used() {
      lastUse.current = Date.now();
      if (wake.current) wake.current();
    }
    USE_EVENTS.forEach(name => window.addEventListener(name, used, { passive: true, capture: true }));
    return () => USE_EVENTS.forEach(name => window.removeEventListener(name, used, { capture: true }));
  }, []);

  // say so when control goes without this page having let it go
  useEffect(() => {
    if (control === 'unknown') return;
    if (control === 'mine') {
      held.current = true;
      mayHold.current = true;
      letGo.current = false;
      setEnded('');
      return;
    }
    if (held.current && !letGo.current) {
      setEnded(control === 'local'
        ? 'The local operator took control back. Commands of yours that were waiting have been cancelled.'
        : 'Your control has ended. Commands of yours that were waiting have been cancelled.');
    } else if (control === 'other') {
      setEnded(''); // old news once somebody else has taken it since
    }
    held.current = false;
    mayHold.current = false;
  }, [control]);

  useEffect(() => {
    if (!holding) { setPaused(false); return undefined; }
    let renewedAt = 0;
    let idle = false;
    let stopped = false;
    function renew() {
      renewedAt = Date.now();
      post('/renew').then(() => { if (!stopped) refresh(); }, () => { if (!stopped) refresh(); });
    }
    function tick() {
      idle = Date.now() - lastUse.current > IDLE_AFTER_MS;
      setPaused(idle);
      if (!idle && Date.now() - renewedAt >= RENEW_EVERY_MS - 1000) renew();
    }
    // used again in time: renew at once, the lease may be about to run out
    wake.current = () => { if (idle) { idle = false; setPaused(false); renew(); } };
    tick();
    const timer = setInterval(tick, RENEW_EVERY_MS);
    return () => {
      stopped = true;
      wake.current = null;
      clearInterval(timer);
    };
  }, [holding, post, refresh]);

  const run = useCallback((what, path) => {
    setBusy(what);
    setProblem('');
    setEnded('');
    if (what === 'take') { mayHold.current = true; letGo.current = false; }
    else letGo.current = true;
    post(path)
      .then(() => { if (what === 'release') mayHold.current = false; })
      .catch(err => {
        if (what === 'release') letGo.current = false;
        // a refusal means there is no lease of ours; no answer leaves it open
        else if (err.response && err.response.status === 409) mayHold.current = false;
        setProblem(err.response ? errorText(err)
          : 'The MFF server did not answer. This panel shows who has control once it answers again.');
      })
      .finally(() => { setBusy(''); refresh(); });
  }, [post, refresh]);

  return {
    control,
    busy,
    problem,
    ended,
    paused,
    take: () => run('take', ''),
    release: () => run('release', '/release')
  };
}

function headline(control, lease) {
  if (control === 'mine') return `You have control (until ${formatClock(lease.remote.expires)}).`;
  if (control === 'other') return `${lease.remote.holder} has control (until ${formatClock(lease.remote.expires)}).`;
  if (control === 'free') return 'Nobody has remote control.';
  if (control === 'local') {
    const since = formatClock(lease.local.since);
    const who = [lease.local.by, since ? `since ${since}` : ''].filter(Boolean).join(', ');
    return `Local operator has control${who ? ` (${who})` : ''}.`;
  }
  return 'Who has control is not known.';
}

export function ControlPanel({ coreApi, state, controls, canWrite = true }) {
  const { control, busy, problem, ended, paused, take, release } = controls;
  const lease = state && state.lease;
  const online = !!(state && state.status && state.status.online);
  return (
    <div style={boxStyle} data-control={control}>
      <h4 style={headingStyle}>
        <Tip coreApi={coreApi} tab="temcontrol" tipKey="control" anchor="control">Control</Tip>{' '}
        <Help coreApi={coreApi} page="temcontrol" anchor="control" label="Control" />
      </h4>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px', fontSize: '13px' }}>
        <span aria-hidden="true"
          style={{ width: '14px', height: '14px', borderRadius: '50%', flexShrink: 0, backgroundColor: COLOURS[control] }} />
        <strong role="status">{headline(control, lease)}</strong>
        {control === 'mine' ? (
          <button type="button" style={busy ? offButtonStyle : buttonStyle} disabled={!!busy} onClick={release}>
            {busy === 'release' ? 'Releasing…' : 'Release control'}
          </button>
        ) : (
          canWrite && control !== 'unknown' && (
            <button type="button" disabled={control !== 'free' || !!busy} onClick={take}
              style={control !== 'free' || busy ? offButtonStyle : buttonStyle}>
              {busy === 'take' ? 'Taking…' : 'Take control'}
            </button>
          )
        )}
      </div>
      {control === 'mine' && paused && (
        <div style={warnStyle} role="alert">
          Not used for 10 minutes: your control is no longer renewed. Move the mouse to keep it.
        </div>
      )}
      {control === 'mine' && !online && <div style={warnStyle}>The instrument is offline.</div>}
      {ended && <div style={warnStyle} role="alert">{ended}</div>}
      {problem && <div style={errorStyle} role="alert">{problem}</div>}
      {state && state.leaseError && <div style={errorStyle}>{state.leaseError}</div>}
      {state && state.link === 'ok' && !lease && !state.leaseError && (
        <div style={hintStyle}>This Nucleo has no control lease.</div>
      )}
    </div>
  );
}
