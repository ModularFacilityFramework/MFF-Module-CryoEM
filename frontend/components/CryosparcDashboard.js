// The cryoSPARC page's dashboard: discs, project sizes by research group, and
// how complete the figures are. Worked out from the same rows as the tables, so
// it changes as counts come in.
import React from 'react';
import { age, attachedCount, byGroup, formatBytes, formatNumber, inTotals, rowName, stateLabel, totals } from '../cryosparcFormat';
import { datesInText } from '../dates';

const isKey = v => v === null || typeof v === 'string';

function SortedTable({ coreApi, name, rows, columns, rowKey }) {
  const sortColumns = {};
  for (const c of columns) sortColumns[c.key] = { value: c.value, type: c.type };
  const table = coreApi.useSortedRows(rows, sortColumns, { rememberAs: `cryoem.cryosparc.${name}`, defaultSort: null });
  return (
    <div className="mff-table-wrap">
      <table className="mff-table" data-table={name}>
        <thead>
          <tr>
            {columns.map(c => (
              <coreApi.ui.SortHeader key={c.key} table={table} column={c.key} label={c.label}>{c.label}</coreApi.ui.SortHeader>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(row => (
            <tr key={rowKey(row)}>
              {columns.map(c => (
                <td key={c.key} className={c.type === 'number' ? 'mff-num' : undefined}>{c.show ? c.show(row) : c.value(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const text = (key, label, value, show) => ({ key, label, value, show, type: 'text' });
const num = (key, label, value, show) => ({ key, label, value, type: 'number', show: show || (r => formatNumber(value(r))) });
const bytes = (key, label, value) => num(key, label, value, r => formatBytes(value(r)));

// onRemoveDisc: given to managers only
function CryosparcDashboard({ coreApi, data, onRemoveDisc }) {
  const [picked, setPicked] = coreApi.usePageState('cryoem.cryosparc.pie', null, isKey);
  const sections = byGroup(data.rows, data.groups).map(s => ({ ...s, sum: totals(s.rows) }));
  const all = totals(data.rows);
  const { scan } = data;

  const discs = data.discs.map(d => ({
    ...d,
    projects: data.rows.filter(r => r.mount === d.point && inTotals(r)).reduce((sum, r) => sum + r.bytes, 0)
  }));
  const states = [...new Set(data.rows.map(r => r.state))].map(state => {
    const rows = data.rows.filter(r => r.state === state);
    return { state, count: rows.length, bytes: totals(rows).bytes };
  });

  const DrillDownPie = coreApi.DrillDownPie;
  const slices = sections.filter(s => s.sum.bytes > 0).map(s => ({ key: s.key, name: s.name, value: s.sum.bytes }));
  // a saved slice that is gone shows the groups only
  const section = sections.find(s => s.key === picked && s.sum.bytes > 0) || null;
  const inside = section ? section.rows.filter(r => inTotals(r) && r.bytes > 0)
    .map(r => ({ key: String(r.id), name: r.uid ? `${r.uid} ${rowName(r)}` : rowName(r), value: r.bytes })) : [];

  return (
    <div>
      <div className="mff-box">
        <h4 className="mff-box-title">Totals <coreApi.ui.HelpIcon module="cryoem" page="cryosparc" anchor="what-you-see" label="Totals" /></h4>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '24px', fontSize: '13px' }}>
          <span>Active projects (attached): <strong>{formatNumber(attachedCount(data.rows))}</strong></span>
          <span><strong>{formatBytes(all.bytes)}</strong> on disc</span>
          <span><strong>{formatNumber(all.files)}</strong> files</span>
          <span><strong>{formatNumber(all.links)}</strong> links, {formatNumber(all.brokenLinks)} broken</span>
        </div>
        <p className="mff-hint" data-completeness="">
          {scan.counted} of {scan.folders} folders on disc counted
          {scan.oldestCountedAt ? `, the oldest ${age(scan.oldestCountedAt, data.now)}` : ''}
          {scan.incomplete ? `; ${scan.incomplete} incomplete or failed` : ''}
          {scan.running + scan.waiting ? `; ${scan.running} being counted, ${scan.waiting} waiting` : ''}.
          {data.missing.length ? ' A disc is not mounted: its figures are old.' : ''}
        </p>
      </div>

      <div className="mff-box">
        <h4 className="mff-box-title">Discs</h4>
        {discs.length ? (
          <SortedTable coreApi={coreApi} name="discs" rows={discs} rowKey={d => d.point} columns={[
            text('point', 'Disc', d => d.point, d => (
              <>
                {d.point}<div className="mff-mono mff-meta">{d.source}</div>
                {d.error && <div style={{ color: 'var(--danger)' }}>{datesInText(d.error)}</div>}
                {/* a disc MFF remembers and finds nothing mounted for has no source */}
                {onRemoveDisc && !d.source && d.error === 'not mounted' && (
                  <div>
                    <button type="button" className="mff-btn mff-btn-small" onClick={() => onRemoveDisc(d.point)}>Remove disc</button>
                    {' '}
                    <coreApi.ui.HelpIcon module="cryoem" page="cryosparc" anchor="remove-disc" label="Remove disc" />
                  </div>
                )}
              </>
            )),
            bytes('total', 'Capacity', d => (d.total === undefined ? null : d.total)),
            bytes('used', 'Used', d => (d.used === undefined ? null : d.used)),
            bytes('free', 'Free', d => (d.free === undefined ? null : d.free)),
            num('percent', 'Full', d => (d.total ? Math.round((100 * d.used) / d.total) : null),
              d => (d.total ? `${Math.round((100 * d.used) / d.total)} %` : '')),
            bytes('projects', 'cryoSPARC projects counted here', d => d.projects)
          ]} />
        ) : <div className="mff-hint">No disc to show yet.</div>}
      </div>

      <div className="mff-box">
        <h4 className="mff-box-title">Size by group</h4>
        {DrillDownPie && slices.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px' }}>
            <div style={{ flex: '1 1 320px' }}>
              <DrillDownPie title="Groups (choose one)" data={slices} valueFormatter={formatBytes} testId="cryosparc-groups"
                selectedKey={section ? section.key : null} onSelect={slice => setPicked(slice ? slice.key : null)} />
            </div>
            {section && (
              <div style={{ flex: '1 1 320px' }}>
                <DrillDownPie title={`Projects: ${section.name}`} data={inside} valueFormatter={formatBytes} testId="cryosparc-projects" />
              </div>
            )}
          </div>
        )}
        <SortedTable coreApi={coreApi} name="dashgroups" rows={sections} rowKey={s => s.key} columns={[
          text('name', 'Group', s => s.name),
          num('folders', 'Projects', s => s.sum.folders),
          num('counted', 'Counted', s => s.sum.counted),
          num('files', 'Files', s => s.sum.files),
          num('links', 'Links', s => s.sum.links),
          num('broken', 'Broken links', s => s.sum.brokenLinks),
          bytes('bytes', 'Size', s => s.sum.bytes)
        ]} />
      </div>

      <div className="mff-box">
        <h4 className="mff-box-title">Projects by state</h4>
        <SortedTable coreApi={coreApi} name="dashstates" rows={states} rowKey={s => s.state} columns={[
          text('state', 'State', s => stateLabel(s.state)),
          num('count', 'Projects', s => s.count),
          bytes('bytes', 'Size counted', s => s.bytes)
        ]} />
      </div>
    </div>
  );
}

export default CryosparcDashboard;
