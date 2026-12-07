// Words and small helpers of the Experiments page
import { formatDate } from './dates';

export const STATUSES = [['planning', 'Planning'], ['shipped', 'Shipped'], ['collected', 'Collected'], ['processing', 'Processing'], ['closed', 'Closed']];
export const DECISIONS = [['', 'Not decided'], ['taken', 'Taken forward'], ['reserve', 'Reserve'], ['not_taken', 'Not taken']];
export const GRID_FIELDS = [
  ['grid_type', 'Grid type'], ['glow_discharge', 'Glow discharge'], ['device', 'Vitrification device'],
  ['blot_time', 'Blot time (s)'], ['blot_force', 'Blot force'], ['humidity', 'Humidity (%)'], ['temperature', 'Temperature (°C)']
];

export const KINDS = [['spa', 'Single particle'], ['tomo', 'Tomography'], ['screening', 'Screening']];

export const wordOf = (list, key) => (list.find(item => item[0] === key) || list[0])[1];
export const dayRange = e => [formatDate(e.start_at), formatDate(e.end_at)].filter(Boolean)
  .filter((day, i, all) => all.indexOf(day) === i).join(' – ');
export const experimentName = e => [e.visit, e.title].filter(Boolean).join(' ');
export const isStale = err => !!(err.response && err.response.data && err.response.data.code === 'changed');
export const messageOf = err => (err.response && err.response.data && err.response.data.error) || err.message;
