import React, { useEffect, useState } from 'react';
import { useTableSort, SortTh } from '../tableSort';

const wrapperStyle = { border: '1px solid var(--line)', borderRadius: '4px', overflow: 'auto' };
const tableStyle = { width: '100%', borderCollapse: 'collapse' };
const theadStyle = { backgroundColor: 'var(--surface-alt)' };
const thStyle = { padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '13px' };
const tdStyle = { padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '13px' };
const loadingStyle = { textAlign: 'center', padding: '20px' };
const errorStyle = { textAlign: 'center', padding: '20px', color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 10%, var(--surface))', borderRadius: '4px', margin: '10px 0' };
const hintStyle = { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', border: '1px solid var(--status-warn)', borderRadius: '4px', padding: '8px 12px', display: 'inline-block', marginBottom: '12px' };
const noteStyle = { fontSize: '12px', color: 'var(--ink-muted)', margin: '0 0 10px' };
const saveButtonStyle = { padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: 'var(--brand)', marginTop: '12px' };
const savedChipStyle = { display: 'inline-block', padding: '2px 6px', margin: '0 0 0 10px', borderRadius: '3px', fontSize: '11px', color: 'var(--on-chrome)', backgroundColor: 'var(--status-ok)' };

function PageAccessTab({ coreApi }) {
  const { api } = coreApi;
  // whether the server will take a save from this person (null until it answers)
  const [canSave, setCanSave] = useState(null);
  const [pages, setPages] = useState([]);
  const [roles, setRoles] = useState([]);
  const [access, setAccess] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // the page name, then one column per role (sorts by whether the box is ticked)
  const columns = { page: { value: page => page.label, type: 'text' } };
  for (const role of roles) {
    columns[`role:${role}`] = { value: page => ((access[page.key] || []).includes(role) ? 1 : 0), type: 'number' };
  }
  const table = useTableSort(coreApi, pages, columns, 'cryoem.pageAccess.pages');

  useEffect(() => {
    api.get('/cryoem/page-access')
      .then(res => { setPages(res.data.pages); setRoles(res.data.roles); setAccess(res.data.access); })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, [api]);

  useEffect(() => {
    api.get('/cryoem/page-access/can-save')
      .then(() => setCanSave(true))
      .catch(() => setCanSave(false));
  }, [api]);

  function toggleRole(pageKey, role) {
    if (!canSave) return;
    setSaved(false);
    setAccess(prev => {
      const current = prev[pageKey] || [];
      const next = current.includes(role) ? current.filter(r => r !== role) : [...current, role];
      return { ...prev, [pageKey]: next };
    });
  }

  function handleSave() {
    setSaving(true);
    setError('');
    api.put('/cryoem/page-access', { access })
      .then(() => setSaved(true))
      .catch(err => setError(err.message))
      .finally(() => setSaving(false));
  }

  if (loading || canSave === null) return <div style={loadingStyle}>Loading...</div>;
  if (error) return <div style={errorStyle}>{error}</div>;

  return (
    <div>
      {!canSave && <p style={hintStyle}>Read-only - you cannot change page access.</p>}
      <p style={noteStyle}>TemControl access is set in Setup → Preferences → 🔐 Access.</p>
      <div style={wrapperStyle}>
        <table style={tableStyle}>
          <thead style={theadStyle}>
            <tr>
              <SortTh coreApi={coreApi} table={table} column="page" label="Page" style={thStyle}>Page</SortTh>
              {roles.map(role => (
                <SortTh key={role} coreApi={coreApi} table={table} column={`role:${role}`} label={role} style={thStyle}>{role}</SortTh>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map(page => (
              <tr key={page.key}>
                <td style={tdStyle}>{page.label}</td>
                {roles.map(role => (
                  <td key={role} style={tdStyle}>
                    <input type="checkbox" checked={(access[page.key] || []).includes(role)} disabled={!canSave} onChange={() => toggleRole(page.key, role)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canSave && (
        <div>
          <button style={saveButtonStyle} onClick={handleSave} disabled={saving}>{saving ? 'Saving...' : 'Save'}</button>
          {saved && <span style={savedChipStyle}>Saved</span>}
        </div>
      )}
    </div>
  );
}
export default PageAccessTab;
