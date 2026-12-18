// Particle picking and extraction in the export form: Blob Picker after the Junk
// Detector, the diameter typed or taken from earlier processing of the sample,
// and Extract From Micrographs with the box worked out from it.
import React from 'react';
import { jobsOn, extractionOf } from '../exportForm';
import { row, column, tick } from './ExportParts';

function Box({ label, value, onChange, basis = '150px', disabled = false, placeholder }) {
  return (
    <label style={column(basis)}>
      {label}
      <input type="text" inputMode="decimal" value={value} className="mff-input mff-input-block" maxLength={12} disabled={disabled}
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
    <coreApi.ui.HelpTip module="cryoem" tab="cryosparc_export" tipKey={tipKey} anchor={anchor}>{words}</coreApi.ui.HelpTip>
  );
  const on = jobsOn(form);
  const found = (earlier || {}).found;
  const from = found && String(found.minDiameterA) === String(form.pick.minDiameterA) &&
    String(found.maxDiameterA) === String(form.pick.maxDiameterA);
  const sizes = extractionOf(form, eer);
  const shown = (typed, worked) => (typed === null || typed === undefined ? String(worked || '') : typed);

  return (
    <div data-picking>
      <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="pick">
        <Check label={tip('pick', 'Blob Picker', 'export-picking')} checked={on.pick} disabled={!on.curate}
          onChange={v => set('on', v, 'pick')} />
        {on.pick && (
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
        <div className="mff-hint" data-diameter-from>Diameters from {found.project} {found.job} ({found.type}).</div>
      )}
      {on.pick && earlier && !found && (
        <div className="mff-hint" data-no-earlier>No diameter found in earlier processing{earlier.problem ? `: ${earlier.problem}` : '.'}</div>
      )}
      <div style={{ ...row, alignItems: 'flex-end', marginTop: '8px' }} data-job="extract">
        <Check label="Extract From Micrographs" checked={on.extract} disabled={!on.pick}
          onChange={v => set('on', v, 'extract')} />
        {on.extract && (
          <>
            <Box label={tip('box', 'Box (pixels)', 'export-picking')} value={shown(form.extract.boxPx, sizes.boxPx)} placeholder={String(sizes.boxPx || '')}
              onChange={v => set('boxPx', v, 'extract')} />
            <Box label="Fourier crop to (pixels)" value={shown(form.extract.fourierCropPx, sizes.cropPx)}
              placeholder={String(sizes.cropPx || '')}
              onChange={v => set('fourierCropPx', v, 'extract')} />
            {sizes.finalPixelA && <span className="mff-hint" data-final-pixel>{sizes.finalPixelA.toFixed(2)} Å per pixel</span>}
          </>
        )}
      </div>
    </div>
  );
}
