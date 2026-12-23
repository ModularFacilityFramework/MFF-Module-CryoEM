// Words of the Grid boxes page and what a new box starts with (the paper form's
// values). The server sends the same defaults with the list.

export const HOLE_SIZES = ['1.2', '2'];
export const SPACINGS = ['1', '1.3', '2'];
export const MESHES = ['200', '300'];
export const GRID_MAKES = [['quantifoil', 'Quantifoil'], ['ultrafoil', 'UltrAuFoil'], ['other', 'Other']];
export const METALS = ['Au', 'Cu'];
export const POLARITIES = [['negative', 'Negative'], ['positive', 'Positive']];
export const DEVICES = [['vitrobot', 'Vitrobot'], ['gp2', 'Leica GP2']];
export const SIDES = [['carbon', 'Carbon side'], ['metal', 'Metal side']];
export const BLOT_MODES = [['single', 'Single'], ['single_sensor', 'Single with sensor'], ['multiple', 'Multiple']];
export const SURFACES = [['front', 'Front'], ['back', 'Back']];
export const POSITIONS = [1, 2, 3, 4];
// the kinds of box: the usual one with a number, and the 4 clipped one with a name
export const BOX_TYPES = [['standard', 'Grid box (with a number)'], ['clipped4', '4 clipped grid box (with a name)']];
export const typeWord = box => (box.box_type === 'clipped4' ? '4 clipped' : 'Grid box');

export const FALLBACK_DEFAULTS = {
  glow: { glow_polarity: 'negative', glow_current_ma: 25, glow_time_s: 60, glow_hold_s: 10, glow_pressure_mbar: 0.3 },
  device: {
    vitrobot: { sample_volume_ul: 3, humidity_pct: 90, temperature_c: 12 },
    gp2: {
      chamber_temperature_c: null, humidity_pct: null, preblot_s: null, blot_mode: 'single', blot_s: null, blot_position_mm: null,
      sensor_move_mm: null, blots_per_side: 1, side_applied: 'front', side_blotted: 'back', postblot_s: null, auto_plunge: true
    }
  },
  grid: { wait_s: 10, blot_s: null, blot_force: 10 }
};

const blank = value => (value === null || value === undefined ? '' : value);

// a new box, for this person
export function newBox(defaults, me) {
  const d = defaults || FALLBACK_DEFAULTS;
  return {
    id: null, version: 1, number: '', box_type: 'standard', user_id: me.id || null, group_id: me.group_id || null, sample_id: null, colour_id: null,
    hole_size: '', spacing: '', mesh: '', grid_make: '', grid_make_other: '', grid_metal: '',
    ...d.glow, device: 'vitrobot', device_settings: { ...d.device.vitrobot }, side: '', notes: '', archived: false,
    grids: POSITIONS.map(position => ({ position, ...d.grid, conditions: '', clipped: null, note: '' }))
  };
}

// a stored box as the form edits it: no empty (null) values in boxes
export function boxDraft(box) {
  return {
    ...box,
    glow_current_ma: blank(box.glow_current_ma), glow_time_s: blank(box.glow_time_s),
    glow_hold_s: blank(box.glow_hold_s), glow_pressure_mbar: blank(box.glow_pressure_mbar),
    device_settings: Object.fromEntries(Object.entries(box.device_settings || {}).map(([k, v]) => [k, blank(v)])),
    grids: box.grids.map(g => ({ ...g, wait_s: blank(g.wait_s), blot_s: blank(g.blot_s), blot_force: blank(g.blot_force) }))
  };
}

export const isBoxDraft = v => v === null || (typeof v === 'object' && typeof v.number === 'string' && Array.isArray(v.grids));
export const storageText = box => (box.storage ? `${box.storage.puck}, position ${box.storage.position}` : '');
