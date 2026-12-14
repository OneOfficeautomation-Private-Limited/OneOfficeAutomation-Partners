// renewals: a customer's licences nearing their end become a renewal deal for the partner that looks after the customer
// (design: partners portal, addition 2). The dates come from the licences portal through customers.licences (its
// contract.md: next_expiry per customer). A renewal opens renewals.open_days (90) before the end, once per customer and
// end date, as an approved deal through deals.open, protected until the end date. Its result follows the deal's events.
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, need } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, button, table as grid, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, today, addDays } from '../../lib/web.mjs';
import { csvLink, statusBadge, stats as statTiles } from '../../lib/look.mjs';

const RESULT = { 'deal.won': 'won', 'deal.lost': 'lost', 'deal.expired': 'expired' };

/**
 * Looks at every active partner's customers and opens the renewals that are due. Returns { checked, opened, problems }.
 * Exported for the job and the "Check now" button.
 */
export async function scan(S, by = null) {
  const out = { checked: 0, opened: 0, problems: [] };
  const customers = S.module('customers');
  const deals = S.module('deals');
  if (!customers?.licences || !deals?.open) return { ...out, problems: ['The customers or deals module is off.'] };
  const days = Number(await S.settings.get('renewals.open_days')) || 90;
  const day = today(); const until = addDays(day, days);
  for (const c of await S.module('orgs').companies(S, { status: 'active' })) {
    const got = await customers.licences(S, c.code);
    if (!got.connected || !got.customers) { if (got.problem && !out.problems.includes(got.problem)) out.problems.push(got.problem); continue; }
    for (const x of got.customers) {
      out.checked++;
      const end = /^\d{4}-\d{2}-\d{2}/.test(String(x.next_expiry ?? '')) ? String(x.next_expiry).slice(0, 10) : null;
      if (!end || end < day || end > until) continue;
      const ref = String(x.id ?? x.name).slice(0, 60);
      if (await S.db.get('SELECT id FROM renewals_renewals WHERE company_id = ? AND customer_ref = ? AND expires_on = ?', [c.id, ref, end])) continue;
      const counts = x.licences ?? {};
      const dealId = await deals.open(S, { companyId: c.id, customer: x.name ?? ref, country: x.country, protectedUntil: end, source: 'renewals', notes: `Renewal: licences end on ${end} (${Number(counts.active ?? 0)} active).` }, by);
      const id = await S.db.insert('renewals_renewals', { company_id: c.id, customer_ref: ref, customer_name: String(x.name ?? ref).slice(0, 200), country: x.country ? String(x.country).slice(0, 2) : null, expires_on: end, licences: Number(counts.active ?? 0), deal_id: dealId, status: 'open', created_at: now(), updated_at: now() });
      await S.audit(by, 'renewal.open', 'renewal', id, { company: c.id, customer: x.name, expires_on: end, deal: dealId });
      const team = S.module('team');
      for (const to of team ? await team.emails(S, c.id, ['partner_admin', 'sales']) : []) await S.mail.queue({ to, template: 'renewals.opened', vars: { customer: x.name ?? ref, until: end, id: dealId } });
      out.opened++;
    }
  }
  return out;
}

export const renewalsModule = {
  id: 'renewals',
  name: 'Renewals',
  depends: ['orgs', 'deals', 'customers'],
  migrations: [{
    id: '001',
    tables: [table('renewals_renewals', {
      id: 'id', company_id: 'ref!', customer_ref: 'str:60!', customer_name: 'str:200!', country: 'str:2', expires_on: 'date!', licences: 'int!=0', deal_id: 'ref', status: "str:20!='open'", created_at: 'time!', updated_at: 'time!',
    }, { unique: [['company_id', 'customer_ref', 'expires_on']], indexes: [['status', 'expires_on'], ['deal_id']] })],
  }],
  permissions: staffPermissions([
    { key: 'renewals.view', label: 'See the renewals of every partner', group: 'Partners' },
    { key: 'renewals.manage', label: 'Look for due renewals now', group: 'Partners' },
  ]),
  roles: staffRoles({ 'renewals.view': ['partner_manager', 'channel_sales', 'finance', 'readonly'], 'renewals.manage': ['partner_manager', 'channel_sales'] }),
  settings: [{ key: 'renewals.open_days', value: 90, label: 'Days before the licences end that a renewal opens', group: 'Renewals', type: 'int' }],
  templates: [{ key: 'renewals.opened', label: 'Renewal opened (to the partner)', subject: 'Renewal due: {{customer}} by {{until}}', body: 'Hello,\n\nThe licences of {{customer}} end on {{until}}. A renewal deal is open for you: {{site}}/deals/{{id}}\n' }],
  scan,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/renewals', label: 'Renewals', icon: 'bell', group: 'Sell', perm: 'renewals.view', order: 24 }]), ...partnerMenu(ctx, [{ href: '/renewals', label: 'Renewals', icon: 'bell', group: 'Sell', what: 'renewals', order: 24 }])],
  tiles: (ctx) => [
    has(ctx.user, 'renewals.view') && { href: '/staff/renewals', icon: 'clock', title: 'Renewals', desc: 'Customers whose licences end soon, as partner deals.' },
    ctx.partner && ['partner_admin', 'sales'].includes(ctx.partner.role) && { href: '/renewals', icon: 'clock', title: 'Renewals', desc: 'Your customers whose licences end soon.' },
  ].filter(Boolean),
  jobs: [{ name: 'renewals', every: 24 * 3600000, async run(S) { await scan(S); } }],
  listen(S, on) {
    for (const [ev, status] of Object.entries(RESULT)) {
      on(ev, async ({ deal }) => {
        const r = deal?.id ? await S.db.get("SELECT * FROM renewals_renewals WHERE deal_id = ? AND status = 'open'", [deal.id]) : null;
        if (!r) return;
        await S.db.update('renewals_renewals', r.id, { status, updated_at: now() });
        await S.audit(null, `renewal.${status}`, 'renewal', r.id, { deal: deal.id });
      });
    }
  },

  routes(r, S) {
    const db = S.db;
    const cols = (names) => [['Company', (x) => names.get(x.company_id)], ['Customer', (x) => x.customer_name], ['Country', (x) => x.country], ['Licences end', (x) => x.expires_on], ['Active licences', (x) => x.licences], ['Deal', (x) => x.deal_id], ['Status', (x) => x.status], ['Opened', (x) => x.created_at]];
    const days = async () => Number(await S.settings.get('renewals.open_days')) || 90;
    const listTable = (rows, names, dealBase) => grid(rows, [{ label: 'Customer', cell: (x) => html`<strong>${x.customer_name}</strong>${names ? html`<br><span class="muted small">${names.get(x.company_id) ?? ''}</span>` : ''}${x.deal_id ? html`<br><a class="small" href="${dealBase}/${x.deal_id}">Deal ${x.deal_id}</a>` : ''}` },
      { label: 'Licences end', cell: (x) => x.expires_on }, { label: 'Status', cell: (x) => statusBadge(x.status) }], { empty: 'No renewals yet.' });

    r.get(['/staff/renewals', '/staff/renewals.csv'], need('renewals.view'), async (req, res) => {
      const ctx = req.ctx;
      const rows = await db.all('SELECT * FROM renewals_renewals ORDER BY expires_on, id LIMIT 5000');
      const names = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
      if (wantsCsv(req)) return sendCsv(res, 'renewals', rows, cols(names));
      const count = (s) => rows.filter((x) => x.status === s).length;
      render(ctx, {
        title: 'Renewals', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Renewals'], title: 'Renewals', lead: `A renewal opens ${await days()} days before a customer's licences end, as a deal for its partner. Dates come from the licences portal.` }),
        body: html`${statTiles([['open', count('open')], ['won', count('won')], ['lost', count('lost')], ['expired', count('expired')]])}
<section class="card"><p class="actions">${has(ctx.user, 'renewals.manage') ? form(ctx, '/staff/renewals/scan', button('Check now', { kind: 'secondary small' }), { cls: 'inline' }) : ''} ${csvLink(ctx)}</p>${listTable(rows, names, '/staff/deals')}</section>`,
      });
    });
    r.post('/staff/renewals/scan', need('renewals.manage'), async (req, res) => {
      const ctx = req.ctx;
      const got = await scan(S, ctx);
      await ctx.redirect('/staff/renewals', `${got.opened} renewals opened from ${got.checked} customers.${got.problems.length ? ` ${got.problems.join(' ')}` : ''}`, got.problems.length ? 'error' : 'ok');
    });
    r.get(['/renewals', '/renewals.csv'], needPartner('renewals'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const rows = await db.all('SELECT * FROM renewals_renewals WHERE company_id = ? ORDER BY expires_on, id', [p.company_id]);
      if (wantsCsv(req)) return sendCsv(res, 'renewals', rows, cols(new Map()).slice(1));
      render(ctx, {
        title: 'Renewals', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Renewals'], title: 'Renewals', lead: `Your customers whose licences end within ${await days()} days. Each is a protected deal: mark it won or lost there.` }),
        body: html`<section class="card"><p class="actions">${csvLink(ctx)}</p>${listTable(rows, null, '/deals')}</section>`,
      });
    });
  },
};
