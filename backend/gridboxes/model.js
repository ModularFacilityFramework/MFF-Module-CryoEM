// What is saved of a grid box (the online version of the paper grid box form),
// of its four grid positions, and what the form is pre-filled with. Pure
// functions.

const HOLE_SIZES = ['1.2', '2'];
const SPACINGS = ['1', '1.3', '2'];
const MESHES = ['200', '300'];
const GRID_MAKES = ['quantifoil', 'ultrafoil', 'other'];
const METALS = ['Au', 'Cu'];
const POLARITIES = ['negative', 'positive'];
const DEVICES = ['vitrobot', 'gp2'];
const SIDES = ['carbon', 'metal'];
const BLOT_MODES = ['single', 'single_sensor', 'multiple'];
const SURFACES = ['front', 'back'];
const POSITIONS = [1, 2, 3, 4];
// the kinds of box: the usual one (known by its number) and the 4 clipped one (four clipped grids only,
// known by a name that people make up; the name is kept in the same field as the number)
const BOX_TYPES = ['standard', 'clipped4'];
const BOX_TYPE_LABELS = { standard: 'Grid box', clipped4: '4 clipped' };

// what a new box holds, and what a new device's settings hold (the form's values)
const GLOW_DEFAULTS = { glow_polarity: 'negative', glow_current_ma: 25, glow_time_s: 60, glow_hold_s: 10, glow_pressure_mbar: 0.3 };
const DEVICE_DEFAULTS = {
  vitrobot: { sample_volume_ul: 3, humidity_pct: 90, temperature_c: 12 },
  gp2: {
    chamber_temperature_c: null, humidity_pct: null, preblot_s: null, blot_mode: 'single', blot_s: null,
    blot_position_mm: null, sensor_move_mm: null, blots_per_side: 1, side_applied: 'front', side_blotted: 'back',
    postblot_s: null, auto_plunge: true
  }
};
const GRID_DEFAULTS = { wait_s: 10, blot_s: null, blot_force: 10 };

// control characters other than a new line and a tab are never kept
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u0008\u000B-\u001F\u007F]/g;
const text = (value, max) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
  .replace(/\r\n?/g, '\n').replace(UNPRINTABLE, '').trim().slice(0, max);
const line = (value, max) => text(value, max).replace(/\s+/g, ' ');

// '' or null is "not said"; otherwise a number inside the limits, else undefined
function number(value, min, max) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}
const choice = (value, allowed) => {
  const v = String(value === null || value === undefined ? '' : value);
  return v === '' || allowed.includes(v) ? v : undefined;
};

// the device's own settings: only its own keys, each a number or a choice
function deviceSettingsFrom(device, given) {
  const g = given && typeof given === 'object' ? given : {};
  const out = {};
  const bad = label => ({ error: `Check the ${label}.` });
  const num = (key, label, min, max) => {
    const n = number(g[key], min, max);
    if (n === undefined) return bad(label);
    out[key] = n;
    return null;
  };
  let problem = null;
  if (device === 'vitrobot') {
    problem = num('sample_volume_ul', 'sample volume', 0, 100) || num('humidity_pct', 'humidity', 0, 100) || num('temperature_c', 'temperature', -10, 60);
  } else if (device === 'gp2') {
    problem = num('chamber_temperature_c', 'chamber temperature', -10, 60) || num('humidity_pct', 'humidity', 0, 100) ||
      num('preblot_s', 'pre-blotting time', 0, 600) || num('blot_s', 'blot time', 0, 600) ||
      num('blot_position_mm', 'blot position', -20, 20) || num('sensor_move_mm', 'additional move of the sensor', -20, 20) ||
      num('blots_per_side', 'number of blots per side', 0, 20) || num('postblot_s', 'post-blotting time', 0, 600);
    const mode = choice(g.blot_mode, BLOT_MODES);
    const applied = choice(g.side_applied, SURFACES);
    const blotted = choice(g.side_blotted, SURFACES);
    if (!problem && (mode === undefined || applied === undefined || blotted === undefined)) problem = bad('blotting mode and sides');
    out.blot_mode = mode;
    out.side_applied = applied;
    out.side_blotted = blotted;
    out.auto_plunge = g.auto_plunge === false || g.auto_plunge === 0 ? false : !!g.auto_plunge;
  }
  return problem ? { error: problem.error } : { settings: out };
}

// the request body -> { box, grids } or { error }
function boxFrom(body) {
  const given = body || {};
  const box = {
    number: line(given.number, 40),
    box_type: choice(given.box_type === undefined || given.box_type === null || given.box_type === '' ? 'standard' : given.box_type, BOX_TYPES),
    user_id: given.user_id === null || given.user_id === undefined || given.user_id === '' ? null : Number(given.user_id),
    group_id: given.group_id === null || given.group_id === undefined || given.group_id === '' ? null : Number(given.group_id),
    science_sample_id: given.sample_id === null || given.sample_id === undefined || given.sample_id === '' ? null : Number(given.sample_id),
    hole_size: choice(given.hole_size, HOLE_SIZES),
    spacing: choice(given.spacing, SPACINGS),
    mesh: choice(given.mesh, MESHES),
    grid_make: choice(given.grid_make, GRID_MAKES),
    grid_make_other: line(given.grid_make_other, 100),
    grid_metal: choice(given.grid_metal, METALS),
    glow_polarity: choice(given.glow_polarity, POLARITIES),
    glow_current_ma: number(given.glow_current_ma, 0, 1000),
    glow_time_s: number(given.glow_time_s, 0, 3600),
    glow_hold_s: number(given.glow_hold_s, 0, 3600),
    glow_pressure_mbar: number(given.glow_pressure_mbar, 0, 1000),
    device: choice(given.device, DEVICES),
    side: choice(given.side, SIDES),
    colour_id: given.colour_id === null || given.colour_id === undefined || given.colour_id === '' ? null : Number(given.colour_id),
    notes: text(given.notes, 4000)
  };
  if (!box.box_type) return { error: 'Choose the kind of grid box from the list.' };
  if (!box.number) return { error: box.box_type === 'clipped4' ? 'Give the grid box its name.' : 'Give the grid box its number.' };
  for (const key of ['user_id', 'group_id', 'science_sample_id', 'colour_id']) {
    if (box[key] !== null && !(Number.isInteger(box[key]) && box[key] > 0)) return { error: 'Choose the user, group and sample from the lists.' };
  }
  if ([box.hole_size, box.spacing, box.mesh, box.grid_make, box.grid_metal].includes(undefined)) {
    return { error: 'Choose the grid type from the lists.' };
  }
  if (box.grid_make === 'other' && !box.grid_make_other) return { error: 'Say what the other grid is.' };
  if (box.grid_make !== 'other') box.grid_make_other = '';
  if ([box.glow_polarity, box.glow_current_ma, box.glow_time_s, box.glow_hold_s, box.glow_pressure_mbar].includes(undefined)) {
    return { error: 'Check the glow discharge numbers.' };
  }
  if (box.device === undefined || box.side === undefined) return { error: 'Choose the device and the side from the lists.' };
  const made = deviceSettingsFrom(box.device, given.device_settings);
  if (made.error) return { error: made.error };
  box.device_settings = box.device ? JSON.stringify(made.settings) : null;

  const list = Array.isArray(given.grids) ? given.grids : [];
  const grids = [];
  for (const g of list) {
    const position = Number(g && g.position);
    if (!POSITIONS.includes(position)) return { error: 'A grid position is 1 to 4.' };
    if (grids.some(x => x.position === position)) return { error: `Position ${position} is there twice.` };
    const grid = {
      position,
      wait_s: number(g.wait_s, 0, 3600),
      blot_s: number(g.blot_s, 0, 3600),
      blot_force: number(g.blot_force, -100, 100),
      conditions: text(g.conditions, 2000),
      clipped: g.clipped === null || g.clipped === undefined || g.clipped === '' ? null : (g.clipped === true || g.clipped === 1 || g.clipped === '1' ? 1 : 0),
      note: line(g.note, 500)
    };
    if ([grid.wait_s, grid.blot_s, grid.blot_force].includes(undefined)) return { error: `Check the conditions of position ${position}.` };
    grids.push(grid);
  }
  // a 4 clipped box holds four clipped grids, nothing else
  if (box.box_type === 'clipped4') {
    for (const position of POSITIONS) {
      let grid = grids.find(g => g.position === position);
      if (!grid) {
        grid = { position, wait_s: null, blot_s: null, blot_force: null, conditions: '', clipped: 1, note: '' };
        grids.push(grid);
      }
      grid.clipped = 1;
    }
  }
  return { box, grids: grids.sort((a, b) => a.position - b.position) };
}

const BOX_FIELDS = [
  'number', 'user_id', 'group_id', 'science_sample_id', 'sample_name', 'hole_size', 'spacing', 'mesh', 'grid_make', 'grid_make_other', 'grid_metal',
  'glow_polarity', 'glow_current_ma', 'glow_time_s', 'glow_hold_s', 'glow_pressure_mbar', 'device', 'device_settings', 'side', 'colour_id', 'box_type', 'notes'
];

const parsed = textValue => {
  try {
    const value = JSON.parse(textValue);
    return value && typeof value === 'object' ? value : {};
  } catch (e) {
    return {};
  }
};
const num = value => (value === null || value === undefined ? null : Number(value));

// a stored row (and its grids) as sent to the page
function boxRecord(row, grids) {
  return {
    id: Number(row.id), number: row.number, box_type: row.box_type || 'standard', user_id: row.user_id === null ? null : Number(row.user_id),
    group_id: row.group_id === null ? null : Number(row.group_id), sample_id: row.science_sample_id === null || row.science_sample_id === undefined ? null : Number(row.science_sample_id),
    sample_name: row.sample_name || '', hole_size: row.hole_size, spacing: row.spacing, mesh: row.mesh, grid_make: row.grid_make,
    grid_make_other: row.grid_make_other, grid_metal: row.grid_metal, glow_polarity: row.glow_polarity,
    glow_current_ma: num(row.glow_current_ma), glow_time_s: num(row.glow_time_s), glow_hold_s: num(row.glow_hold_s),
    glow_pressure_mbar: num(row.glow_pressure_mbar), device: row.device,
    device_settings: row.device ? { ...DEVICE_DEFAULTS[row.device], ...parsed(row.device_settings) } : {},
    side: row.side, colour_id: row.colour_id === null || row.colour_id === undefined ? null : Number(row.colour_id), notes: row.notes || '', archived: !!row.archived, version: row.version, owner_id: Number(row.owner_id),
    grids: POSITIONS.map(position => {
      const g = grids.find(x => Number(x.position) === position);
      return {
        position, wait_s: g ? num(g.wait_s) : null, blot_s: g ? num(g.blot_s) : null, blot_force: g ? num(g.blot_force) : null,
        conditions: g ? g.conditions || '' : '', clipped: g && g.clipped !== null ? !!g.clipped : null, note: g ? g.note : ''
      };
    })
  };
}

// "Quantifoil R1.2/1.3 Au 300 mesh" as one line, for lists, forms and Lab
function gridTypeText(box) {
  const make = box.grid_make === 'other' ? box.grid_make_other : ({ quantifoil: 'Quantifoil', ultrafoil: 'UltrAuFoil' }[box.grid_make] || '');
  const holes = box.hole_size && box.spacing ? `R${box.hole_size}/${box.spacing}` : '';
  const mesh = box.mesh ? `${box.mesh} mesh` : '';
  return [make, holes, box.grid_metal, mesh].filter(Boolean).join(' ');
}

// a colour of the Setup list as the page sends it, from a row or from the body of a request
// ({ colour } or { error }): a name and "#RRGGBB"
function colourFrom(body) {
  const given = body || {};
  const name = line(given.name, 40);
  const colour = String(given.colour === null || given.colour === undefined ? '' : given.colour).trim().toUpperCase();
  if (!name) return { error: 'Give the colour a name.' };
  if (!/^#[0-9A-F]{6}$/.test(colour)) return { error: 'Choose the colour with the colour box (it looks like #ECC0C7).' };
  return { colour: { name, colour } };
}

// the colours the list starts with (the user completes them in Setup)
const FIRST_COLOURS = [
  { name: 'Pink', colour: '#ECC0C7' }, { name: 'Blue', colour: '#A9D0EE' },
  { name: 'Green', colour: '#9BDB84' }, { name: 'Yellow', colour: '#F7D447' }, { name: 'White', colour: '#FFFFFF' },
  { name: 'Light purple', colour: '#D6C4EC' }
];
// colours added to the first list later: put once into lists that were started before them
const LATER_COLOURS = [
  { mark: 'gridbox_colour_white_added', name: 'White', colour: '#FFFFFF' },
  { mark: 'gridbox_colour_light_purple_added', name: 'Light purple', colour: '#D6C4EC' }
];

const DEVICE_LABELS = { vitrobot: 'Vitrobot', gp2: 'Leica GP2' };

const SHOWN = value => (value === null || value === undefined || value === '' ? '' : String(Number(value)));
const distinct = values => [...new Set(values.filter(v => v !== ''))];

// What a box says in the words of an experiment's grid preparation (the Methods
// text and the forms): { grid_type, glow_discharge, device, blot_time,
// blot_force, humidity, temperature }, each a line of text, '' where not said.
function factsOfBox(box) {
  const s = box.device_settings || {};
  const glow = [
    box.glow_polarity ? `${box.glow_polarity} polarity` : '',
    box.glow_current_ma !== null ? `${SHOWN(box.glow_current_ma)} mA` : '',
    box.glow_time_s !== null ? `${SHOWN(box.glow_time_s)} s` : '',
    box.glow_hold_s !== null ? `${SHOWN(box.glow_hold_s)} s hold` : '',
    box.glow_pressure_mbar !== null ? `${SHOWN(box.glow_pressure_mbar)} mbar` : ''
  ].filter(Boolean).join(', ');
  const perGrid = key => distinct(box.grids.map(g => SHOWN(g[key]))).join(', ');
  return {
    grid_type: gridTypeText(box),
    glow_discharge: glow,
    device: DEVICE_LABELS[box.device] || '',
    blot_time: box.device === 'vitrobot' ? perGrid('blot_s') : SHOWN(s.blot_s),
    blot_force: box.device === 'vitrobot' ? perGrid('blot_force') : '',
    humidity: SHOWN(s.humidity_pct),
    temperature: SHOWN(box.device === 'gp2' ? s.chamber_temperature_c : s.temperature_c)
  };
}

// the facts of several boxes together: what is the same is said once
function factsOfBoxes(boxes) {
  const each = boxes.map(factsOfBox);
  const out = {};
  for (const key of ['grid_type', 'glow_discharge', 'device', 'blot_time', 'blot_force', 'humidity', 'temperature']) {
    out[key] = distinct(each.map(f => f[key])).join(' / ');
  }
  return out;
}

module.exports = {
  HOLE_SIZES, SPACINGS, MESHES, GRID_MAKES, METALS, POLARITIES, DEVICES, SIDES, BLOT_MODES, SURFACES, POSITIONS,
  GLOW_DEFAULTS, DEVICE_DEFAULTS, GRID_DEFAULTS, BOX_FIELDS, BOX_TYPES, BOX_TYPE_LABELS, FIRST_COLOURS, LATER_COLOURS, colourFrom, DEVICE_LABELS, factsOfBox, factsOfBoxes, boxFrom, boxRecord, gridTypeText, deviceSettingsFrom
};
