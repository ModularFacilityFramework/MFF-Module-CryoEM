// The session report as it will be printed (the server's layout() of what is
// saved), drawn with plain inline styles so that "Copy" pastes it into a shared
// document as it looks: the session's heading, the table, then each sample's
// paragraph and pictures. The pictures are put in as data, since a pasted link to MFF would
// not open for others.
import React, { useEffect, useRef, useState } from 'react';

// Written colours on purpose, not the theme's: this is a printed page, white with
// black lines also in dark mode, and what Copy pastes has no theme to read.
const page = { backgroundColor: '#ffffff', color: '#222222', fontFamily: 'Arial, sans-serif', fontSize: '10pt', padding: '16px', maxWidth: '640px', border: '1px solid var(--line)', borderRadius: '4px', overflowX: 'auto' };
const headingStyle = { fontSize: '12pt', fontWeight: 500, margin: '0 0 10px' };
const cell = { border: '1px solid #000000', padding: '2px 6px', fontSize: '9pt', verticalAlign: 'middle', textAlign: 'left' };
const buttonStyle = { padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: 'var(--brand)', marginRight: '6px' };

const asData = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

// the clipboard API needs https; selecting the text and copying works without it
function copySelected(node) {
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
  const copied = document.execCommand('copy');
  selection.removeAllRanges();
  return copied;
}

// `stamp` changes whenever the saved report may have changed
function SessionReportPreview({ api, reportId, stamp }) {
  const [shown, setShown] = useState(null);
  const [pictures, setPictures] = useState({});
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const node = useRef(null);

  useEffect(() => {
    let alive = true;
    setNote('');
    api.get(`/cryoem/session-reports/${reportId}/preview`)
      .then(async res => {
        const ids = res.data.samples.flatMap(s => s.images.map(i => i.id));
        const data = {};
        for (const id of ids) {
          const picture = await api.get(`/cryoem/session-reports/${reportId}/images/${id}`, { responseType: 'blob' });
          data[id] = await asData(picture.data);
        }
        if (!alive) return;
        setPictures(data);
        setShown(res.data);
        setError('');
      })
      .catch(err => { if (alive) setError(err.response?.data?.error || err.message); });
    return () => { alive = false; };
  }, [api, reportId, stamp]);

  async function copy() {
    try {
      if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
        await navigator.clipboard.write([new window.ClipboardItem({
          'text/html': new Blob([node.current.innerHTML], { type: 'text/html' }),
          'text/plain': new Blob([node.current.innerText], { type: 'text/plain' })
        })]);
      } else if (!copySelected(node.current)) throw new Error('not copied');
      setNote('Copied. Paste it into the shared document.');
    } catch (err) {
      setNote(copySelected(node.current) ? 'Copied. Paste it into the shared document.' : 'Your browser did not copy it: select the text below and copy it.');
    }
  }

  if (error) return <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px' }}>{error}</div>;
  if (!shown) return <div style={{ fontSize: '13px' }}>Loading the preview…</div>;
  return (
    <div>
      <div style={{ marginBottom: '8px' }}>
        <button type="button" style={buttonStyle} onClick={copy}>Copy</button>
        <span role="status" style={{ fontSize: '12px' }}>{note}</span>
      </div>
      <div style={page}>
        <div ref={node}>
          <h3 style={headingStyle}>{shown.title}</h3>
          {shown.notes.map((text, i) => <p key={i}>{text}</p>)}
          {shown.table && (
            <table style={{ borderCollapse: 'collapse' }}>
              <tbody>
                <tr>{shown.table.head.map((text, i) => <td key={i} style={cell}><strong>{text}</strong></td>)}</tr>
                {shown.table.rows.map((cells, r) => <tr key={r}>{cells.map((text, i) => <td key={i} style={cell}>{text}</td>)}</tr>)}
              </tbody>
            </table>
          )}
          {shown.samples.filter(s => s.paragraphs.length || s.images.length).map(sample => (
            <div key={sample.key}>
              <p><u>{sample.name}</u>:{sample.paragraphs[0] ? ` ${sample.paragraphs[0]}` : ''}</p>
              {sample.paragraphs.slice(1).map((text, i) => <p key={i}>{text}</p>)}
              {sample.images.map(image => (
                <div key={image.id}>
                  <p><img src={pictures[image.id]} alt={image.caption} width={Math.min(560, image.width_px)}
                    height={Math.round(image.height_px * Math.min(560, image.width_px) / image.width_px)} /></p>
                  {image.caption && <p>{image.caption}</p>}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default SessionReportPreview;
