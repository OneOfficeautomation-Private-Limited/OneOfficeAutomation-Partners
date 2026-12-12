// reports: dashboards and CSV for the partner team and for partner admins (plan 5.2 #12): companies by status and level,
// the deal pipeline, deals won, certifications. No tables: it reads the other modules only through the interfaces in
// their contract.md (orgs.companies, deals.stats, enablement.counts, customers.count, compliance.summary); a part that is
// switched off simply shows nothing.
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, need } from '@ooa-portals/portal-core/app.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { table as grid, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv } from '../../lib/web.mjs';
import { csvLink, stats as statTiles } from '../../lib/look.mjs';

/** One row of numbers per company, from the interfaces. */
async function companyRow(S, c) {
  const d = await S.module('deals')?.stats?.(S, c.id);
  const e = await S.module('enablement')?.counts?.(S, c.id);
  const k = await S.module('customers')?.count?.(S, c.id);
  const doc = await S.module('compliance')?.summary?.(S, c.id);
  return {
    company: c.name, code: c.code, status: c.status, level: c.level ?? '', type: c.type === 'other' ? c.type_other ?? 'other' : c.type ?? '',
    deals: d?.total ?? 0, open: d ? (d.by_status.submitted ?? 0) + (d.by_status.approved ?? 0) : 0, won: d?.won ?? 0, won_value: d?.won_value ?? 0, open_value: d?.open_value ?? 0,
    certified: e?.certified_people ?? 0, customers: k ?? 0, docs_expired: doc?.expired ?? 0,
  };
}
const COLS = [['Company', (x) => x.company], ['Code', (x) => x.code], ['Status', (x) => x.status], ['Level', (x) => x.level], ['Type', (x) => x.type], ['Deals', (x) => x.deals], ['Open deals', (x) => x.open],
  ['Open value', (x) => x.open_value], ['Won', (x) => x.won], ['Won value', (x) => x.won_value], ['Certified people', (x) => x.certified], ['Customers', (x) => x.customers], ['Expired documents', (x) => x.docs_expired]];
const count = (list, key) => { const m = new Map(); for (const x of list) m.set(x[key] || 'none', (m.get(x[key] || 'none') ?? 0) + 1); return [...m]; };

export const reportsModule = {
  id: 'reports',
  name: 'Reports',
  depends: ['orgs'],
  permissions: staffPermissions([{ key: 'reports.view', label: 'See the partner reports', group: 'Partners' }]),
  roles: staffRoles({ 'reports.view': ['partner_manager', 'channel_sales', 'finance', 'readonly'] }),
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/reports', label: 'Reports', icon: 'chart', group: 'Insight', perm: 'reports.view', order: 40 }]), ...partnerMenu(ctx, [{ href: '/reports', label: 'Reports', icon: 'chart', group: 'Insight', what: 'reports', order: 40 }])],
  tiles: (ctx) => [
    has(ctx.user, 'reports.view') && { href: '/staff/reports', icon: 'chart', title: 'Reports', desc: 'Pipeline, deals won, certifications and levels.' },
    ctx.partner?.role === 'partner_admin' && { href: '/reports', icon: 'chart', title: 'Reports', desc: 'Your pipeline, deals won and certifications.' },
  ].filter(Boolean),

  routes(r, S) {
    const levelLabels = async () => new Map((await S.lists.items('partner_levels', { all: true })).map((l) => [l.code, l.label]));
    const stageLabels = async () => new Map((await S.lists.items('deal_stages', { all: true })).map((l) => [l.code, l.label]));
    const pipeline = async (d) => { const sl = await stageLabels(); return grid(Object.entries(d?.by_stage ?? {}).map(([k, n]) => ({ k, n })), [{ label: 'Stage', cell: (x) => sl.get(x.k) ?? x.k }, { label: 'Open deals', cell: (x) => x.n, num: true }], { empty: 'No open deals.' }); };

    r.get(['/staff/reports', '/staff/reports.csv'], need('reports.view'), async (req, res) => {
      const ctx = req.ctx;
      const companies = await S.module('orgs').companies(S);
      const rows = [];
      for (const c of companies) rows.push(await companyRow(S, c));
      if (wantsCsv(req)) return sendCsv(res, 'partner-report', rows, COLS);
      const d = await S.module('deals')?.stats?.(S, null);
      const e = await S.module('enablement')?.counts?.(S, null);
      const ll = await levelLabels();
      render(ctx, {
        title: 'Reports', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], 'Reports'], title: 'Partner reports', lead: 'All partners. The CSV has one row per company.' }),
        body: html`${statTiles([['Active partners', companies.filter((c) => c.status === 'active').length], ['Open deals', d ? (d.by_status.submitted ?? 0) + (d.by_status.approved ?? 0) : 0], ['Deals won', d?.won ?? 0], ['Value won', d?.won_value ?? 0], ['Certified people', e?.certified_people ?? 0]])}
<div class="split"><div class="main"><section class="card"><h2>Pipeline by stage</h2>${await pipeline(d)}</section></div><aside class="side">
<section class="card"><h2>Companies by status</h2>${grid(count(companies, 'status').map(([k, n]) => ({ k, n })), [{ label: 'Status', cell: (x) => x.k }, { label: 'Companies', cell: (x) => x.n, num: true }])}</section>
<section class="card"><h2>Companies by level</h2>${grid(count(companies, 'level').map(([k, n]) => ({ k, n })), [{ label: 'Level', cell: (x) => ll.get(x.k) ?? x.k }, { label: 'Companies', cell: (x) => x.n, num: true }])}</section></aside></div>
<section class="card"><h2>Per company</h2><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Company', cell: (x) => x.company }, { label: 'Status', cell: (x) => x.status }, { label: 'Level', cell: (x) => ll.get(x.level) ?? x.level },
  { label: 'Open deals', cell: (x) => x.open, num: true }, { label: 'Won', cell: (x) => x.won, num: true }, { label: 'Won value', cell: (x) => x.won_value, num: true }, { label: 'Certified', cell: (x) => x.certified, num: true }, { label: 'Customers', cell: (x) => x.customers, num: true }], { empty: 'No companies yet.' })}</section>`,
      });
    });

    r.get(['/reports', '/reports.csv'], needPartner('reports'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const row = await companyRow(S, p.company);
      if (wantsCsv(req)) {
        const deals = await S.module('deals')?.list?.(S, p.company_id) ?? [];
        if (req.query.list === 'deals') return sendCsv(res, 'deals-report', deals, [['Customer', (x) => x.customer_name], ['Stage', (x) => x.stage], ['Status', (x) => x.status], ['Value', (x) => x.value_amount], ['Currency', (x) => x.currency], ['Registered', (x) => x.created_at], ['Protected until', (x) => x.protected_until]]);
        return sendCsv(res, 'report', [row], COLS);
      }
      const d = await S.module('deals')?.stats?.(S, p.company_id);
      render(ctx, {
        title: 'Reports', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], 'Reports'], title: `${p.company.name}: report` }),
        body: html`${statTiles([['Open deals', row.open], ['Open value', row.open_value], ['Deals won', row.won], ['Value won', row.won_value], ['Certified people', row.certified], ['Customers', row.customers]])}
<p class="actions">${csvLink(ctx)} <a class="btn secondary small" href="/reports?list=deals&amp;format=csv">Deals CSV</a></p><section class="card"><h2>Pipeline by stage</h2>${await pipeline(d)}</section>`,
      });
    });
  },
};
