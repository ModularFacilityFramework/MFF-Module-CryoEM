// Particle picking and extraction in the export form: Blob Picker after the Junk
// Detector, the diameter typed, taken from earlier processing of the sample or
// tuned first, and Extract From Micrographs with the box worked out from it.
import React from 'react';
import { jobsOn, extractionOf } from '../exportForm';
import { row, column, tick, input, styles } from './ExportParts';
import { Tip } from '../help';

function Box({ label, value, onChange, basis = '150px', disabled = false, placeholder }) {
  return (
    <label style={column(basis)}>
      {label}
      <input type="text" inputMode="decimal" value={value} style={input} maxLength={12} disabled={disabled}
        placeholder={placeholder} onChange={e => onChange(e.target.value)} />
    </label>
  );
}

function Check({ label, checked, onChange, disabled, basis = '220px' }) {
  return (
    <div style={column(basis)}>
      <label style={tick}>
        <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
        <span>{label}</span>
      </label>
    </div>
  );
}

//   form, set  the export form
//   eer        whether the movies are EER (upsampling then divides the pixel)
//   earlier    { found: { minDiameterA, maxDiameterA, project, job, type } | null,
//              problem }, or null while unread
export function Picking({ coreApi, form, set, eer, earlier }) {
  const tip = (tipKey, words, anchor) => (
    <Tip coreApi={coreApi} tab="cryosparc_export" tipKey={tipKey} anchor={anchor}>{words}</Tip>
  );
  const on = jobsOn(form);
  const found = (earlier || {}).found;
  const from = found && !on.tune && String(found.minDiameterA) === String(form.pick.minDiameterA) &&
    String(found.maxDiameterA) === String(form.pick.maxDiameterA);
  const sizes = extractionOf(form, eer);
  const shown = (typed, worked) => (typed === null || typed === undefined ? String(worked || '') : typed);
  const setWindow = (i, key, value) => set('windows',
    form.tune.windows.map((w, n) => (n === i ? { ...w, [key]: value } : w)), 'tune');

  return (
    <div data-picking>
      <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="pick">
        <Check label={tip('pick', 'Blob Picker', 'export-picking')} checked={on.pick} disabled={!on.curate}
          onChange={v => set('on', v, 'pick')} />
        {on.pick && !on.tune && (
          <>
            <Box label="Smallest diameter (Å)" value={form.pick.minDiameterA} onChange={v => set('minDiameterA', v, 'pick')} />
            <Box label="Largest diameter (Å)" value={form.pick.maxDiameterA} onChange={v => set('maxDiameterA', v, 'pick')} />
          </>
        )}
        {on.pick && (
          <label style={{ ...tick, alignItems: 'center' }}>
            <input type="checkbox" checked={!!form.pick.elliptical} onChange={e => set('elliptical', e.target.checked, 'pick')} />
            <span>Elliptical blob</span>
          </label>
        )}
      </div>
      {on.pick && from && (
        <div style={styles.hint} data-diameter-from>Diameters from {found.project} {found.job} ({found.type}).</div>
      )}
      {on.pick && !on.tune && earlier && !found && (
        <div style={styles.hint} data-no-earlier>No diameter found in earlier processing{earlier.problem ? `: ${earlier.problem}` : '.'}</div>
      )}
      {on.pick && (
        <div style={{ marginTop: '6px', marginLeft: '22px' }} data-tune>
          <label style={tick}>
            <input type="checkbox" checked={on.tune} onChange={e => set('on', e.target.checked, 'tune')} />
            <span>{tip('tune', 'Tune the diameter first', 'export-tune')}</span>
          </label>
          {on.tune && (
            <>
              <div style={{ ...row, alignItems: 'flex-end', marginTop: '6px' }}>
                <Box label="On this many micrographs" value={form.tune.micrographs} basis="190px"
                  onChange={v => set('micrographs', v, 'tune')} />
              </div>
              {form.tune.windows.map((w, i) => (
                <div key={i} style={{ ...row, alignItems: 'flex-end', marginTop: '6px' }} data-window={i + 1}>
                  <Box label={`Window ${i + 1}: smallest (Å)`} value={w.minDiameterA} basis="180px"
                    onChange={v => setWindow(i, 'minDiameterA', v)} />
                  <Box label={`Window ${i + 1}: largest (Å)`} value={w.maxDiameterA} basis="180px"
                    onChange={v => setWindow(i, 'maxDiameterA', v)} />
                </div>
              ))}
            </>
          )}
        </div>
      )}
      <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="extract">
        <Check label="Extract From Micrographs" checked={on.extract} disabled={!on.pick}
          onChange={v => set('on', v, 'extract')} />
        {on.extract && !on.tune && (
          <>
            <Box label={tip('box', 'Box (pixels)', 'export-picking')} value={shown(form.extract.boxPx, sizes.boxPx)} placeholder={String(sizes.boxPx || '')}
              onChange={v => set('boxPx', v, 'extract')} />
            <Box label="Fourier crop to (pixels)" value={shown(form.extract.fourierCropPx, sizes.cropPx)}
              placeholder={String(sizes.cropPx || '')}
              onChange={v => set('fourierCropPx', v, 'extract')} />
            {sizes.finalPixelA && <span style={styles.hint} data-final-pixel>{sizes.finalPixelA.toFixed(2)} Å per pixel</span>}
          </>
        )}
        {on.extract && on.tune && <span style={styles.hint}>Box and crop follow the window chosen.</span>}
      </div>
    </div>
  );
}
