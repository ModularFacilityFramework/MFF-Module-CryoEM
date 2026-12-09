// The Forms list: proposals and session reports in one list, the most recently
// edited first (by the real date of the edit, not the text it is shown as)
import { compareDates } from './dates';

export function mergeForms(proposals, reports) {
  const all = [
    ...proposals.map(p => ({ type: 'proposal', record: p, key: `p${p.id}`, title: p.title, session: p.bag_session || '', start: '', end: '', owner: p.owner_name || '', edited: p.updated_at, status: p.status || 'draft' })),
    ...(reports || []).map(r => ({ type: 'report', record: r, key: `r${r.id}`, title: r.shown_title, session: r.bag_session, start: r.start_at, end: r.end_at, owner: r.owner_name || '', edited: r.updated_at, status: r.status }))
  ];
  return all.sort((a, b) => compareDates(a.edited, b.edited, 'desc'));
}
