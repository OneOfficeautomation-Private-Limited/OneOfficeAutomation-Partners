// Pieces of page the modules share, built only from the portal-core look (no new CSS).
import { html } from '@ooa-portals/portal-core/html.mjs';
import { badge, glyph } from '@ooa-portals/portal-core/ui.mjs';

/** A link to the same list as CSV (keeps the filters). */
export function csvLink(ctx) {
  const q = new URLSearchParams(ctx.query);
  q.delete('page');
  q.set('format', 'csv');
  return html`<a class="btn secondary small" href="${ctx.path}?${q}">${glyph('download')} CSV</a>`;
}
const KIND = {
  active: 'ok', approved: 'ok', won: 'ok', granted: 'ok', delivered: 'ok', valid: 'ok', accepted: 'ok', answered: 'ok', paid: 'ok', done: 'ok', sent: 'ok',
  applied: 'warn', onboarding: 'warn', submitted: 'warn', review: 'warn', new: 'warn', invited: 'warn', open: 'warn', expiring: 'warn', pending: 'warn', queued: 'warn', retry: 'warn',
  flagged: 'warn', no_account: 'warn', suspended: 'bad', ended: 'bad', declined: 'bad', lost: 'bad', expired: 'bad', removed: 'bad', failed: 'bad', not_connected: 'bad', revoked: 'bad', closed: '',
};
export const statusBadge = (s) => badge(String(s ?? '').replace(/_/g, ' '), KIND[s] ?? '');
/** Number tiles: [[label, n]]. */
export const stats = (list) => html`<div class="stats">${list.map(([label, n]) => html`<div class="stat"><span class="n">${n}</span>${label}</div>`)}</div>`;
/** A filter bar (GET form). */
export const filters = (action, inner) => html`<form method="get" action="${action}" class="filters">${inner} <button class="btn small">Show</button></form>`;
