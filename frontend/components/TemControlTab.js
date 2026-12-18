// The TemControl page. Step 1: the connection to Nucleo, taking control, sending
// a command and the live list of replies and events. TemControl's own look and
// controls come later. Everything goes through this module's backend (../temcontrolFeed.js);
// the page does not belong to a project.
//
// Who may use it is core's page access ("temcontrol"): Dashboard.js only shows
// the tab to those users, and the backend checks it on every call.
import React, { useMemo, useRef, useState } from 'react';
import { useStatus, useStream, errorText } from '../temcontrolFeed';
import { ControlPanel, useControl, controlBlock } from './TemControlControl';
import { datesInText } from '../dates';

const sectionStyle = { border: '1px solid var(--line)', borderRadius: '4px', padding: '12px 16px', marginBottom: '16px' };
const headingStyle = { margin: '0 0 10px', fontSize: '14px' };
const hintStyle = { fontSize: '11px', color: 'var(--ink-muted)', margin: '4px 0 0' };
const warnStyle = { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', border: '1px solid var(--status-warn)', borderRadius: '4px', padding: '8px 12px', margin: '8px 0' };
const okStyle = { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-ok) 18%, var(--surface))', border: '1px solid var(--status-ok)', borderRadius: '4px', padding: '8px 12px', margin: '8px 0 0' };
const errorStyle = { fontSize: '12px', color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 14%, var(--surface))', border: '1px solid var(--danger)', borderRadius: '4px', padding: '8px 12px', margin: '8px 0 0' };
const badgeStyle = { display: 'inline-block', padding: '1px 8px', marginLeft: '8px', borderRadius: '10px', fontSize: '11px', fontWeight: 'bold', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--info) 15%, var(--surface))', border: '1px solid var(--info)' };
const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', margin: '0 0 4px' };
const inputStyle = { padding: '6px 8px', fontSize: '13px', border: '1px solid var(--line)', borderRadius: '4px', boxSizing: 'border-box' };
const argsStyle = { ...inputStyle, width: '100%', fontFamily: 'monospace', fontSize: '12px', resize: 'vertical' };
const buttonStyle = { padding: '6px 18px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', backgroundColor: 'var(--brand)' };
const smallButtonStyle = { padding: '2px 8px', fontSize: '11px', border: '1px solid var(--line)', borderRadius: '4px', cursor: 'pointer', backgroundColor: 'var(--surface)' };
const toolbarStyle = { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '8px', fontSize: '12px' };
const scrollStyle = { maxHeight: '480px', overflow: 'auto', border: '1px solid var(--line)', borderRadius: '4px' };
const tableStyle = { width: '100%', minWidth: '900px', borderCollapse: 'collapse', tableLayout: 'fixed' };
const thStyle = { padding: '8px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '12px', backgroundColor: 'var(--surface-alt)', position: 'sticky', top: 0 };
const tdStyle = { padding: '6px 8px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '12px', verticalAlign: 'top', overflowWrap: 'anywhere' };
const preStyle = { margin: 0, fontSize: '11px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', backgroundColor: 'var(--surface-alt)', padding: '8px', borderRadius: '4px' };

const LIGHTS = { green: 'var(--status-ok)', amber: 'var(--status-warn)', red: 'var(--status-danger)', grey: 'var(--ink-muted)' };

const TYPE_FILTERS = [
  { key: 'activity', label: 'All but state snapshots', types: ['command', 'reply', 'event', 'agent', 'lease'] },
  { key: 'results', label: 'Replies and events', types: ['reply', 'event'] },
  { key: 'command', label: 'Commands', types: ['command'] },
  { key: 'reply', label: 'Replies', types: ['reply'] },
  { key: 'event', label: 'Events', types: ['event'] },
  { key: 'state', label: 'State', types: ['state'] },
  { key: 'agent', label: 'Instrument connection', types: ['agent'] },
  { key: 'lease', label: 'Control', types: ['lease'] },
  { key: 'all', label: 'Everything', types: null }
];

const isString = v => typeof v === 'string';
const isDrafts = v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(isString);
const isKeyList = v => Array.isArray(v) && v.every(isString);

// day, month, year and the time with seconds
const seconds = (value, dates) => `${dates.formatDate(value)} ${dates.formatTime(value)}`;

function formatTime(value, dates) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return datesInText(String(value || ''));
  const withMs = `${dates.formatTime(date)}.${String(date.getMilliseconds()).padStart(3, '0')}`;
  // today's entries need no date
  return dates.formatDate(date) === dates.formatDate(new Date()) ? withMs : seconds(date, dates);
}

function whenText(value, dates) {
  if (value === null || value === undefined || value === '') return '';
  return formatTime(value, dates);
}

function light(state, dates) {
  if (!state) return { colour: 'grey', headline: 'Checking the connection…' };
  const { link, status, message } = state;
  if (link === 'ok' && status) {
    const name = status.title || status.name || state.instrument;
    if (status.online) {
      const since = whenText(status.online_since, dates);
      return { colour: 'green', headline: `Connected: ${name} is online${since ? ` since ${since}` : ''}.` };
    }
    const seen = whenText(status.last_seen, dates);
    return { colour: 'amber', headline: `Nucleo answers, but ${name} is offline (${seen ? `last seen ${seen}` : 'not seen'}).` };
  }
  const headlines = {
    not_configured: 'Not set up.',
    refused: 'Nucleo refuses this server.',
    rejected: 'Nucleo refused the request.',
    no_server: 'The MFF server does not answer.',
    denied: 'You do not have access to TemControl.'
  };
  return {
    colour: link === 'not_configured' ? 'grey' : 'red',
    headline: headlines[link] || 'No connection to Nucleo.',
    detail: datesInText(message)
  };
}

function ConnectionStatus({ coreApi, state }) {
  const { colour, headline, detail } = light(state, coreApi.dates);
  const status = state && state.status;
  return (
    <div style={sectionStyle}>
      <div role="status" style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '13px' }}>
        <span data-light={colour} aria-hidden="true"
          style={{ width: '14px', height: '14px', borderRadius: '50%', flexShrink: 0, backgroundColor: LIGHTS[colour], boxShadow: `0 0 6px ${LIGHTS[colour]}` }} />
        <span>
          <strong>{headline}</strong>
          {status && status.simulated && <span style={badgeStyle}>SIMULATED</span>}
        </span>
      </div>
      {detail && <div style={hintStyle}>{detail}</div>}
      {state && state.instrument && <div style={hintStyle}>Instrument in Nucleo: {state.instrument}.</div>}
    </div>
  );
}

// "value (integer, 50-1500000), ..." from a command's published arguments
function argumentsText(args) {
  if (!Array.isArray(args)) return '';
  return args.filter(a => a && a.name).map(a => {
    const about = [a.type, a.range].filter(Boolean).join(', ');
    return about ? `${a.name} (${about})` : a.name;
  }).join(', ');
}

// The commands the instrument says it has: {name, description, args}.
function commandList(status) {
  const list = status && Array.isArray(status.commands) ? status.commands : [];
  return list.map(item => (isString(item) ? { name: item } : item)).filter(item => item && isString(item.name));
}

function readArgs(text) {
  if (!text.trim()) return { args: {} };
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { error: 'The arguments are not valid JSON.' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'The arguments must be a JSON object, in { }.' };
  return { args: value };
}

function CommandForm({ coreApi, state, onSent, canWrite }) {
  const [command, setCommand] = coreApi.usePageState('cryoem.temcontrol.command', '', isString);
  const [drafts, setDrafts] = coreApi.usePageState('cryoem.temcontrol.argDrafts', {}, isDrafts);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const busy = useRef(false);

  const status = state && state.status;
  // the last published list stays while the connection or the instrument is down
  const known = useRef([]);
  const published = commandList(status);
  if (published.length || (status && status.online)) known.current = published;
  const commands = known.current;
  const names = commands.map(item => item.name);
  // with a published list only its names can be sent; nothing is pre-chosen
  const selected = names.length ? (names.includes(command) ? command : '') : command.trim();
  const argsText = (selected && drafts[selected]) || '';
  const parsed = readArgs(argsText);
  const info = commands.find(item => item.name === selected);
  const argsHelp = info ? argumentsText(info.args) : '';
  const hint = info && [info.description, argsHelp ? `Arguments: ${argsHelp}` : (Array.isArray(info.args) ? 'No arguments' : '')]
    .filter(Boolean).join('. ');

  let blocked = '';
  // only a command the instrument publishes with "control": false is a read
  const needsControl = !!info && info.control !== false;
  if (!canWrite) blocked = 'You can only read this page.';
  else if (!state || state.link !== 'ok') blocked = 'No connection to Nucleo.';
  else if (!status.online) blocked = 'The instrument is offline.';
  else if (!selected) blocked = 'Choose a command.';
  else if (needsControl && controlBlock(state)) blocked = controlBlock(state);
  else if (parsed.error) blocked = parsed.error;

  function setArgs(text) {
    setDrafts(prev => {
      const next = { ...prev };
      if (text) next[selected] = text;
      else delete next[selected];
      return next;
    });
  }

  function send(event) {
    event.preventDefault();
    if (blocked || busy.current) return;
    busy.current = true;
    setSending(true);
    setResult(null);
    const name = selected;
    coreApi.api.post('/cryoem/temcontrol/commands', { command: name, args: parsed.args }, { timeout: 30000 })
      .then(res => {
        const sent = res.data.command || {};
        setResult({ ok: true, text: `Nucleo accepted ${name} as ${sent.id}.` });
        onSent();
      })
      .catch(err => {
        // without any answer from our server the command may still have gone
        let text = err.response ? errorText(err)
          : 'The MFF server did not answer. It is not known whether the command was sent: check the list below before sending it again.';
        const code = err.response && err.response.data && err.response.data.code;
        if (code === 'local_control') text = 'Local operator has control. The command was not sent.';
        if (code === 'lease_required') text = 'You do not have control, so the command was not sent. Take control first.';
        setResult({ ok: false, text });
        if (code === 'local_control' || code === 'lease_required') onSent();
      })
      .finally(() => { busy.current = false; setSending(false); });
  }

  return (
    <form style={sectionStyle} onSubmit={send}>
      <h4 style={headingStyle}>Send a command <coreApi.ui.HelpIcon module="cryoem" page="temcontrol" anchor="what-to-do" label="Send a command" /></h4>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-start' }}>
        <div>
          <label style={labelStyle} htmlFor="cryoem-tem-command">Command</label>
          {names.length > 0 ? (
            <select id="cryoem-tem-command" style={{ ...inputStyle, minWidth: '200px' }} value={selected}
              onChange={e => { setCommand(e.target.value); setResult(null); }}>
              <option value="">Choose a command…</option>
              {names.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          ) : (
            <input id="cryoem-tem-command" style={{ ...inputStyle, minWidth: '200px' }} value={command} maxLength={128}
              autoComplete="off" onChange={e => { setCommand(e.target.value); setResult(null); }} />
          )}
        </div>
        <div style={{ flex: '1 1 260px' }}>
          <label style={labelStyle} htmlFor="cryoem-tem-args"><coreApi.ui.HelpTip module="cryoem" tab="temcontrol" tipKey="arguments">Arguments (JSON, empty for none)</coreApi.ui.HelpTip></label>
          <textarea id="cryoem-tem-args" style={argsStyle} rows={3} maxLength={8000} spellCheck={false}
            placeholder='{"name": value}' value={argsText} disabled={!selected} onChange={e => setArgs(e.target.value)} />
          {hint && <div style={hintStyle}>{hint}</div>}
          {info && <div style={hintStyle}>{needsControl ? 'Needs control.' : 'No control needed.'}</div>}
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '8px' }}>
        <button type="submit" disabled={!!blocked || sending}
          style={blocked || sending ? { ...buttonStyle, backgroundColor: 'var(--ink-muted)', cursor: 'not-allowed' } : buttonStyle}>
          {sending ? 'Sending…' : 'Send'}
        </button>
        {blocked && <span style={{ fontSize: '12px', color: 'var(--ink)' }}>{blocked}</span>}
      </div>
      {result && <div style={result.ok ? okStyle : errorStyle} role="alert">{result.text}</div>}
    </form>
  );
}

function brief(value) {
  if (value === null || value === undefined) return '';
  // the instrument's own dates, turned round before the text is cut short
  const text = datesInText(isString(value) ? value : JSON.stringify(value));
  if (text === '{}') return '';
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

// Nucleo logs the state after every change of control, and how a lease ended.
function leaseSummary(data) {
  const withoutId = name => String(name || '').replace(/ \(user \d+\)$/, '');
  if (isString(data.state)) return [`control ${data.state}`, data.reason].filter(Boolean).join(': ');
  if (data.local && data.local.taken) return `local operator has control${data.local.by ? ` (${data.local.by})` : ''}`;
  if (data.remote) return `${withoutId(data.remote.on_behalf_of || data.remote.by)} has control`;
  if (data.local) return 'nobody has remote control';
  return brief(data);
}

// One line saying what an entry holds; the whole entry can be opened.
function summary(entry) {
  const data = entry.data || {};
  if (entry.type === 'command' && data.status) {
    // the first entry of a command says what was asked and by whom
    if (data.command) {
      const who = data.on_behalf_of || data.by;
      return [data.status, brief(data.args), who ? `by ${who}` : ''].filter(Boolean).join(' · ');
    }
    const { status, attempt, ...rest } = data;
    return [status, attempt > 1 ? `attempt ${attempt}` : '', brief(rest)].filter(Boolean).join(' · ');
  }
  if (entry.type === 'lease') return leaseSummary(data);
  if (entry.type === 'agent' && typeof data.online === 'boolean') {
    return [data.online ? 'online' : 'offline', [data.agent, data.version].filter(Boolean).join(' '), data.reason]
      .filter(Boolean).join(' · ');
  }
  if (entry.type === 'agent' && data.hello) {
    const who = [data.agent, data.version].filter(Boolean).join(' ');
    return [`hello from ${who || 'the instrument'}`, data.commands !== undefined ? `${data.commands} commands` : ''].filter(Boolean).join(' · ');
  }
  if (entry.type === 'reply') {
    const late = data.late ? ' (late)' : '';
    if (data.ok === false) return `Failed${late}: ${brief((data.error && data.error.message) || data.error)}`;
    return `OK${late}${brief(data.result) ? `: ${brief(data.result)}` : ''}`;
  }
  if (entry.type === 'event' && data.kind) {
    // the instrument's own time and event id are in the whole entry
    const { kind, agent_time: agentTime, event_id: eventId, ...rest } = data;
    return brief(rest) ? `${kind}: ${brief(rest)}` : kind;
  }
  return brief(data);
}

function typeColour(entry) {
  if (entry.type === 'reply') return entry.data && entry.data.ok === false ? 'var(--danger)' : 'var(--status-ok)';
  if (entry.type === 'event') return 'var(--brand)';
  if (entry.type === 'agent') return 'var(--ink)';
  return 'var(--ink-muted)';
}

const COLUMNS = {
  time: { value: row => row.time, type: 'date' },
  seq: { value: row => row.seq, type: 'number' },
  type: { value: row => row.type, type: 'text' },
  command: { value: row => row.command, type: 'text' },
  detail: { value: row => row.detail, type: 'text' }
};

const HEADERS = [
  { key: 'time', label: 'Time', width: '140px' },
  { key: 'seq', label: 'No.', width: '90px' },
  { key: 'type', label: 'Type', width: '100px' },
  { key: 'command', label: 'Command', width: '170px' },
  { key: 'detail', label: 'Details' }
];

// Newest first, until a column is sorted.
function toRows(entries) {
  const commandNames = new Map();
  for (const entry of entries) {
    const data = entry.data || {};
    const name = data.command;
    if (entry.command_id && isString(name)) commandNames.set(entry.command_id, name);
  }
  return entries.map(entry => {
    const id = entry.command_id || '';
    const name = commandNames.get(id);
    return {
      seq: entry.seq,
      time: entry.time,
      type: entry.type,
      command: [name, id].filter(Boolean).join(' '),
      detail: datesInText(summary(entry)),
      entry
    };
  }).reverse();
}

function StreamList({ coreApi, feed }) {
  const [typeFilter, setTypeFilter] = coreApi.usePageState('cryoem.temcontrol.typeFilter', 'activity', TYPE_FILTERS.map(f => f.key));
  const [search, setSearch] = coreApi.usePageState('cryoem.temcontrol.search', '', isString);
  const [openRows, setOpenRows] = coreApi.usePageState('cryoem.temcontrol.openRows', [], isKeyList);

  const allRows = useMemo(() => toRows(feed.entries), [feed.entries]);
  const types = (TYPE_FILTERS.find(f => f.key === typeFilter) || TYPE_FILTERS[0]).types;
  const needle = search.trim().toLowerCase();
  const rows = allRows.filter(row =>
    (!types || types.includes(row.type)) &&
    (!needle || `${row.type} ${row.command} ${row.detail}`.toLowerCase().includes(needle)));
  const table = coreApi.useSortedRows(rows, COLUMNS, { rememberAs: 'cryoem.temcontrol.stream', defaultSort: null });

  const keyOf = row => `${feed.epoch}:${row.seq}`;
  function toggle(key) {
    setOpenRows(prev => (prev.includes(key) ? prev.filter(k => k !== key) : prev.concat(key).slice(-50)));
  }

  let empty = '';
  if (!feed.loaded) empty = feed.error ? 'Nothing could be read yet.' : 'Reading…';
  else if (!allRows.length) empty = 'No replies or events yet.';
  else if (!rows.length) empty = 'Nothing matches the filter.';

  return (
    <div style={{ ...sectionStyle, marginBottom: 0 }}>
      <h4 style={headingStyle}>Replies and events</h4>
      <div style={toolbarStyle}>
        <label htmlFor="cryoem-tem-type">Show</label>
        <select id="cryoem-tem-type" style={inputStyle} value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
          {TYPE_FILTERS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
        </select>
        <input type="search" aria-label="Search the list" placeholder="Search…" style={inputStyle} value={search} maxLength={200}
          onChange={e => setSearch(e.target.value)} />
        <span style={{ color: 'var(--ink-muted)' }}>{rows.length} of {allRows.length} shown</span>
      </div>
      {feed.error && <div style={warnStyle} role="alert">The list is not updating: {feed.error}</div>}
      {feed.restarted && <div style={warnStyle}>Nucleo started a new stream: the list was read again.</div>}
      {feed.missed && <div style={warnStyle}>Some entries are missing: Nucleo no longer had them.</div>}
      <div style={scrollStyle}>
        <table style={tableStyle}>
          <thead>
            <tr>
              {HEADERS.map(h => (
                <coreApi.ui.SortHeader key={h.key} table={table} column={h.key} label={h.label}
                  style={h.width ? { ...thStyle, width: h.width } : thStyle}>{h.label}</coreApi.ui.SortHeader>
              ))}
              <th style={{ ...thStyle, width: '70px' }} aria-label="Whole entry" />
            </tr>
          </thead>
          <tbody>
            {table.rows.map(row => {
              const key = keyOf(row);
              const open = openRows.includes(key);
              return (
                <React.Fragment key={key}>
                  <tr>
                    <td style={tdStyle} title={seconds(row.time, coreApi.dates)}>{formatTime(row.time, coreApi.dates)}</td>
                    <td style={tdStyle}>{row.seq}</td>
                    <td style={{ ...tdStyle, color: typeColour(row.entry), fontWeight: 'bold' }}>{row.type}</td>
                    <td style={tdStyle}>{row.command}</td>
                    <td style={tdStyle}>{row.detail}</td>
                    <td style={tdStyle}>
                      <button type="button" style={smallButtonStyle} aria-expanded={open}
                        aria-label={`${open ? 'Hide' : 'Show'} entry ${row.seq}`} onClick={() => toggle(key)}>
                        {open ? 'Hide' : 'Show'}
                      </button>
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td style={tdStyle} colSpan={HEADERS.length + 1}><pre style={preStyle}>{datesInText(JSON.stringify(row.entry, null, 2))}</pre></td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {empty && <tr><td style={{ ...tdStyle, color: 'var(--ink-muted)' }} colSpan={HEADERS.length + 1}>{empty}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TemControlTab({ coreApi, canWrite = true }) {
  const [state, refresh] = useStatus(coreApi.api);
  const feed = useStream(coreApi.api);
  const controls = useControl(coreApi.api, state, refresh);
  return (
    // fills the viewer page: full height, scrolls inside, no padding of its own
    <div style={{ height: '100%', overflowY: 'auto', boxSizing: 'border-box' }}>
      <ConnectionStatus coreApi={coreApi} state={state} />
      <ControlPanel canWrite={canWrite} coreApi={coreApi} state={state} controls={controls} />
      <CommandForm coreApi={coreApi} state={state} onSent={refresh} canWrite={canWrite} />
      <StreamList coreApi={coreApi} feed={feed} />
    </div>
  );
}

export default TemControlTab;
