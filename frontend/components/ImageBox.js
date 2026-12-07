// Picture areas used by the forms: each shows its pictures and takes pasted,
// dropped or chosen image files. The pictures live on the server, which only
// gives them to people who may see the form, so they are fetched through
// coreApi.api and shown from blob URLs.
import React, { useEffect, useRef, useState } from 'react';

const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px', marginTop: '14px' };
const hintTextStyle = { fontSize: '11px', color: 'var(--ink-muted)', marginTop: '2px' };
const buttonStyle = { padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: 'var(--ink-muted)', marginRight: '6px' };

// Each area is one outlined area that shows its pictures and is the paste
// and drop target: clicking it only focuses it (nothing opens), then Ctrl+V
// pastes an image from the clipboard (also while the pointer hovers over it),
// and image files can be dropped on it. A separate "Upload files…" button
// below it is the only thing that opens the file picker.
const zoneStyle = {
  // longhand border properties (not the `border` shorthand): the focus and drag
  // states override them, and React cannot restore a shorthand cleanly
  borderWidth: '2px', borderStyle: 'dashed', borderColor: 'var(--ink-muted)', borderRadius: '6px', padding: '10px', backgroundColor: 'var(--surface-alt)',
  minHeight: '130px', cursor: 'default', outline: 'none', display: 'flex', flexWrap: 'wrap', alignContent: 'flex-start',
  gap: '10px', boxSizing: 'border-box', position: 'relative', transition: 'background-color 0.1s, border-color 0.1s'
};
const zoneReadyStyle = { borderColor: 'var(--brand)', borderStyle: 'solid', backgroundColor: 'color-mix(in srgb, var(--brand) 10%, var(--surface))', boxShadow: '0 0 0 3px color-mix(in srgb, var(--brand) 25%, transparent)' };
const zoneDragStyle = { borderColor: 'var(--status-ok)', borderStyle: 'solid', backgroundColor: 'color-mix(in srgb, var(--status-ok) 12%, var(--surface))', boxShadow: '0 0 0 3px color-mix(in srgb, var(--status-ok) 25%, transparent)' };
const zonePromptStyle = { flex: '1 1 100%', alignSelf: 'center', textAlign: 'center', color: 'var(--ink-muted)', fontSize: '12px', padding: '8px' };
// Pictures are shown 500 px wide (smaller only when the area is narrower), height in
// proportion, wrapping onto the next line; a click opens one at 100% (its
// natural resolution, scrollable when larger than the window). (They used to be
// thumbnails of at most 160 x 120 px.)
const THUMB_WIDTH = 500;
const thumbStyle = { position: 'relative', border: '1px solid var(--line)', borderRadius: '4px', padding: '4px', backgroundColor: 'var(--surface)', maxWidth: '100%', boxSizing: 'border-box' };
const thumbButtonStyle = { display: 'block', padding: 0, margin: 0, border: 'none', background: 'none', cursor: 'zoom-in', maxWidth: '100%' };
const thumbImgStyle = { display: 'block', width: `${THUMB_WIDTH}px`, maxWidth: '100%', height: 'auto' };
const lightboxStyle = {
  position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, zIndex: 10000, backgroundColor: 'color-mix(in srgb, var(--chrome) 70%, transparent)',
  display: 'flex', overflow: 'auto', cursor: 'zoom-out', padding: '16px', boxSizing: 'border-box'
};
// natural size, no cap; margin:auto centres it while it fits and lets the overlay scroll when it does not
const lightboxImgStyle = { display: 'block', flexShrink: 0, margin: 'auto', maxWidth: 'none', backgroundColor: 'var(--surface)', boxShadow: '0 4px 24px color-mix(in srgb, var(--chrome) 70%, transparent)' };
const thumbRemoveStyle = {
  position: 'absolute', top: '-8px', right: '-8px', width: '20px', height: '20px', lineHeight: '16px', padding: 0,
  borderRadius: '50%', border: '1px solid var(--surface)', backgroundColor: 'var(--danger)', color: 'var(--on-chrome)', cursor: 'pointer', fontSize: '14px', textAlign: 'center'
};
const readyChipStyle = { position: 'absolute', top: '6px', right: '8px', fontSize: '11px', color: 'var(--on-chrome)', backgroundColor: 'var(--brand)', borderRadius: '3px', padding: '1px 6px' };

function PictureIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--ink-muted)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M21 16l-5-5-8 9" />
    </svg>
  );
}

// One stored picture.
// `src`: the API path of the picture; `extra`: what goes under it
function ImageThumb({ api, src, image, onRemove, disabled, extra }) {
  const [url, setUrl] = useState(null);
  const [open, setOpen] = useState(false);

  // Esc closes the full-size view
  useEffect(() => {
    if (!open) return undefined;
    const onKey = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => {
    let alive = true;
    let objectUrl = null;
    api.get(src, { responseType: 'blob' })
      .then(res => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(res.data);
        setUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, src]);

  return (
    <div style={thumbStyle}>
      {url ? (
        <button type="button" style={thumbButtonStyle} onClick={() => setOpen(true)} aria-label={`View ${image.filename} full size`} title="Click to view full size">
          <img src={url} alt={image.filename} style={thumbImgStyle} />
        </button>
      ) : <div style={{ width: '120px', height: '80px', color: 'var(--ink-muted)', fontSize: '11px' }}>Loading...</div>}
      <div style={{ fontSize: '11px', color: 'var(--ink-muted)', maxWidth: `${THUMB_WIDTH}px`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {image.filename} ({image.width_px}x{image.height_px})
      </div>
      {extra}
      {open && url && (
        <div style={lightboxStyle} role="dialog" aria-modal="true" aria-label={image.filename} onClick={() => setOpen(false)}>
          <img src={url} alt={image.filename} style={lightboxImgStyle} />
        </div>
      )}
      <button type="button" style={thumbRemoveStyle} onClick={() => onRemove(image)} disabled={disabled}
        aria-label={`Remove ${image.filename}`} title="Remove">×</button>
    </div>
  );
}

function imageFilesFrom(clipboardData) {
  const files = [];
  for (const item of Array.from(clipboardData?.items || [])) {
    if (item.kind === 'file' && /^image\//.test(item.type)) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  return files;
}

function isEditable(el) {
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

// `srcOf(image)`: its API path; `extra(image, index)`: controls under a picture
export default function ImageBox({ api, srcOf, label, hint, images, onAdd, onRemove, busy, extra }) {
  const zoneRef = useRef(null);
  const fileRef = useRef(null);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const onAddRef = useRef(onAdd);
  onAddRef.current = onAdd;

  // Ctrl+V while this area is focused, or while the pointer is over it (and
  // the keyboard focus is not in a text field, where a paste means text).
  useEffect(() => {
    if (!focused && !hovered) return undefined;
    function onPaste(e) {
      if (!focused && isEditable(document.activeElement)) return;
      const files = imageFilesFrom(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      onAddRef.current(files);
    }
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [focused, hovered]);

  const style = { ...zoneStyle, ...(dragging ? zoneDragStyle : focused ? zoneReadyStyle : {}) };

  return (
    <div>
      <label style={labelStyle}>{label}</label>
      {hint && <div style={{ ...hintTextStyle, marginBottom: '4px' }}>{hint}</div>}
      <div
        ref={zoneRef}
        tabIndex={0}
        role="group"
        aria-label={`${label}: pictures. Click to focus, then paste an image with Ctrl+V or drop image files here.`}
        style={style}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
        onDrop={e => { e.preventDefault(); setDragging(false); onAdd(e.dataTransfer.files); }}
      >
        {focused && <span style={readyChipStyle}>Ready to paste (Ctrl+V)</span>}
        {images.map((img, index) => <ImageThumb key={img.id} api={api} src={srcOf(img)} image={img} onRemove={onRemove} disabled={busy}
          extra={extra ? extra(img, index) : null} />)}
        <div style={{ ...zonePromptStyle, ...(images.length ? { padding: '2px', fontSize: '11px' } : {}) }}>
          {images.length === 0 && <div><PictureIcon /></div>}
          Click here, then paste (Ctrl+V), or drop images here
        </div>
      </div>
      <div style={{ marginTop: '6px' }}>
        <button type="button" style={buttonStyle} onClick={() => fileRef.current && fileRef.current.click()} disabled={busy}>Upload files…</button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif"
          multiple
          style={{ display: 'none' }}
          aria-label={`Upload ${label} image files`}
          onChange={e => { const files = Array.from(e.target.files); e.target.value = ''; if (files.length) onAdd(files); }}
        />
      </div>
    </div>
  );
}
