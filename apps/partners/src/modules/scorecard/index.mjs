// scorecard: a partner's numbers for the year against its targets, and the yearly joint plan (design: partners portal,
// addition 5). The numbers come only from other modules' interfaces (deals.stats, enablement.counts, certs.passes,
// funds.budget); a module that is off shows as "-". The targets default to the next level's rules (levels.rules) and
// can be set in the joint plan, which the partner admin writes and the partner team agrees. A change to an agreed plan
// makes it a draft again.
import { html, field } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu, partnerCan } from '../../lib/people.mjs';
import { wantsCsv, num } from '../../lib/web.mjs';
import { csvLink, statusBadge } from '../../lib/look.mjs';

const thisYear = () => new Date().getUTCFullYear();
const pct = (n, t) => (t > 0 ? Math.min(100, Math.round((100 * n) / t)) : null);

/** Interface (contract.md): the numbers and targets of a company for a year. */
async function card(S, company, year = thisYear()) {
  const since = `${year}-01-01`;
  const deals = await S.module('deals')?.stats?.(S, company.id, { since }) ?? null;
  const certs = await S.module('enablement')?.counts?.(S, company.id) ?? null;
  const passes = await S.module('certs')?.passes?.(S, company.id, { since }) ?? null;
  const funds = await S.module('funds')?.budget?.(S, company, year) ?? null;
  const rules = await S.module('levels')?.rules?.(S) ?? [];
  const at = rules.findIndex((r) => r.level === company.level);
  const aim = rules.at(Math.min(at + 1, rules.length - 1)) ?? null;
  const plan = await S.db.get('SELECT * FROM scorecard_plans WHERE company_id = ? AND year = ?', [company.id, year]);
  const target = (k, rule) => (plan?.[k] != null ? Number(plan[k]) : aim ? aim[rule] : null);
  const rows = [
    { key: 'deals_won', label: 'Deals won', value: deals?.won ?? null, target: target('target_deals', 'min_deals_won') },
    { key: 'won_value', label: 'Value won', value: deals?.won_value ?? null, target: target('target_value', 'min_won_value') },
    { key: 'certified_people', label: 'Certified people', value: certs?.certified_people ?? null, target: target('target_certified', 'min_certified') },
    { key: 'open_value', label: 'Open pipeline value', value: deals?.open_value ?? null, target: null },
    { key: 'exams_passed', label: 'Exams passed', value: passes, target: null },
    { key: 'funds_used', label: 'Marketing funds used', value: funds ? `${(funds.used / 100).toLocaleString('en')} of ${(funds.budget / 100).toLocaleString('en')} ${funds.currency}` : null, target: null },
  ];
  return { year, level: company.level, aim: aim?.level ?? null, aimLabel: aim?.label ?? null, rows, plan: plan ?? null };
}

export const scorecardModule = {
  id: 'scorecard',
  name: 'Scorecard and joint plan',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [table('scorecard_plans', {
      id: 'id', company_id: 'ref!', year: 'int!', goals: 'text', actions: 'text', target_deals: 'int', target_value: 'bigint', target_certified: 'int', status: "str:20!='draft'",
      written_by: 'ref', agreed_by: 'ref', agreed_at: 'time', created_at: 'time!', updated_at: 'time!',
    }, { unique: [['company_id', 'year']] })],
  }],
  permissions: staffPermissions([
    { key: 'scorecard.view', label: 'See every partner’s scorecard and joint plan', group: 'Partners' },
    { key: 'scorecard.manage', label: 'Set targets and agree joint plans', group: 'Partners' },
  ]),
  roles: staffRoles({ 'scorecard.view': ['partner_manager', 'channel_sales', 'finance', 'readonly'], 'scorecard.manage': ['partner_manager', 'channel_sales'] }),
  card,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/scorecards', label: 'Scorecards', icon: 'chart', group: 'Grow', perm: 'scorecard.view', order: 33 }]), ...partnerMenu(ctx, [{ href: '/scorecard', label: 'Scorecard', icon: 'chart', group: 'Grow', what: 'scorecard', order: 33 }])],
  tiles: (ctx) => [
    has(ctx.user, 'scorecard.view') && { href: '/staff/scorecards', icon: 'trend', title: 'Scorecards', desc: 'Each partner against its targets, and the joint plans.' },
    ctx.partner && partnerCan(ctx.partner, 'scorecard') && { href: '/scorecard', icon: 'trend', title: 'Scorecard', desc: 'Your year against your targets, and the joint plan.' },
  ].filter(Boolean),

  routes(r, S) {
    const db = S.db;
    const show = (v) => (v == null ? '-' : typeof v === 'number' ? v.toLocaleString('en') : v);
    const bar = (x) => { const p = typeof x.value === 'number' && x.target ? pct(x.value, x.target) : null; return p == null ? '' : html`<br><progress max="100" value="${p}" aria-label="${x.label}: ${p}%"></progress> <span class="small muted">${p}%</span>`; };
    const cardTable = (c) => grid(c.rows, [{ label: 'Measure', cell: (x) => html`<strong>${x.label}</strong>${x.target != null ? html`<br><span class="small muted">Target ${show(x.target)}</span>` : ''}${bar(x)}` }, { label: 'This year', cell: (x) => show(x.value), num: true }]);
    const planBlock = (ctx, c, action, canWrite, canAgree) => {
      const p = c.plan;
      const fields = html`${field('Goals for the year', textarea('goals', p?.goals ?? '', { rows: 3, max: 4000 }))}${field('What each side will do', textarea('actions', p?.actions ?? '', { rows: 4, max: 6000 }))}
<div class="row">${field('Target: deals won', input('target_deals', p?.target_deals ?? '', { type: 'number', max: 6 }))} ${field('Target: value won', input('target_value', p?.target_value ?? '', { max: 20 }))} ${field('Target: certified people', input('target_certified', p?.target_certified ?? '', { type: 'number', max: 6 }))}</div>`;
      return html`<section class="card"><h2>Joint plan ${c.year} ${statusBadge(p?.status ?? 'none')}</h2>
${p ? html`${p.goals ? html`<p><strong>Goals.</strong> ${p.goals}</p>` : ''}${p.actions ? html`<p><strong>Actions.</strong> ${p.actions}</p>` : ''}` : html`<p class="muted">No plan for ${c.year} yet. Empty targets use the rules of ${c.aimLabel ?? 'the level'}.</p>`}
${canWrite ? html`<details><summary>${p ? 'Change the plan' : 'Write the plan'}</summary>${form(ctx, action, html`${fields}<p>${button('Save')}</p>`)}</details>` : ''}
${canAgree && p?.status === 'draft' ? form(ctx, `${action}/agree`, button('Agree the plan'), { cls: 'inline' }) : ''}</section>`;
    };
    const readPlan = (b) => ({ goals: str(b.goals, 4000) || null, actions: str(b.actions, 6000) || null, target_deals: int(b.target_deals), target_value: num(b.target_value) == null ? null : Math.round(num(b.target_value)), target_certified: int(b.target_certified) });
    const savePlan = async (ctx, company, year, b) => {
      const v = readPlan(b);
      const had = await db.get('SELECT * FROM scorecard_plans WHERE company_id = ? AND year = ?', [company.id, year]);
      const after = { ...v, status: 'draft', agreed_by: null, agreed_at: null, written_by: ctx.user.id, updated_at: now() };
      if (had) await db.update('scorecard_plans', had.id, after);
      const id = had?.id ?? await db.insert('scorecard_plans', { company_id: company.id, year, ...after, created_at: now() });
      await ctx.audit(had ? 'plan.update' : 'plan.create', 'plan', id, changes(had ?? {}, after));
    };
    const agree = async (ctx, company, year) => {
      const p = await db.get("SELECT * FROM scorecard_plans WHERE company_id = ? AND year = ? AND status = 'draft'", [company.id, year]);
      if (!p) return false;
      const after = { status: 'agreed', agreed_by: ctx.user.id, agreed_at: now(), updated_at: now() };
      await db.update('scorecard_plans', p.id, after);
      await ctx.audit('plan.agree', 'plan', p.id, changes(p, after));
      await S.events.emit('scorecard.plan_agreed', { company_id: company.id, year });
      return true;
    };

    // ---------- staff ----------
    r.get(['/staff/scorecards', '/staff/scorecards.csv'], need('scorecard.view'), async (req, res) => {
      const ctx = req.ctx;
      const year = int(req.query.year) ?? thisYear();
      const list = [];
      for (const c of await S.module('orgs').companies(S, { status: ['active', 'onboarding'] })) list.push({ c, card: await card(S, c, year) });
      const val = (x, k) => x.card.rows.find((y) => y.key === k);
      if (wantsCsv(req)) {
        return sendCsv(res, `scorecards-${year}`, list, [['Company', (x) => x.c.name], ['Level', (x) => x.c.level], ['Deals won', (x) => val(x, 'deals_won').value], ['Deals target', (x) => val(x, 'deals_won').target], ['Value won', (x) => val(x, 'won_value').value], ['Value target', (x) => val(x, 'won_value').target], ['Certified people', (x) => val(x, 'certified_people').value], ['Certified target', (x) => val(x, 'certified_people').target], ['Open pipeline', (x) => val(x, 'open_value').value], ['Plan', (x) => x.card.plan?.status ?? 'none']]);
      }
      const cell = (x, k) => { const v = val(x, k); const p = typeof v.value === 'number' && v.target ? pct(v.value, v.target) : null; return html`<span class="muted small">${v.label}</span> ${show(v.value)} / ${show(v.target)}${p != null ? html` <span class="muted small">${p}%</span>` : ''}`; };
      render(ctx, {
        title: 'Scorecards', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Scorecards'], title: `Scorecards ${year}`, lead: 'Each partner this year against its targets: the joint plan’s, or else the next level’s rules.' }),
        body: html`<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(list, [{ label: 'Partner', cell: (x) => html`<a href="/staff/scorecards/${x.c.id}?year=${year}">${x.c.name}</a><br><span class="small muted">Plan</span> ${statusBadge(x.card.plan?.status ?? 'none')}` },
  { label: 'This year / target', cell: (x) => html`${cell(x, 'deals_won')}<br>${cell(x, 'won_value')}<br>${cell(x, 'certified_people')}` }], { empty: 'No active partners.' })}</section>`,
      });
    });
    const staffCompany = async (req) => { const c = await S.module('orgs').company(S, req.params.id); return c && ['active', 'onboarding'].includes(c.status) ? c : null; };
    r.get('/staff/scorecards/:id', need('scorecard.view'), async (req, res) => {
      const ctx = req.ctx;
      const c = await staffCompany(req);
      if (!c) return notFound(ctx);
      const year = int(req.query.year) ?? thisYear();
      const sc = await card(S, c, year);
      const manage = has(ctx.user, 'scorecard.manage');
      render(ctx, {
        title: `Scorecard: ${c.name}`, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/scorecards', 'Scorecards'], c.name], title: `${c.name}: ${year}`, lead: sc.aimLabel ? `Targets aim at ${sc.aimLabel} unless the plan sets them.` : '' }),
        body: html`<section class="card">${cardTable(sc)}</section>${planBlock(ctx, sc, `/staff/scorecards/${c.id}/plan?year=${year}`, manage, manage)}`,
      });
    });
    r.post('/staff/scorecards/:id/plan', need('scorecard.manage'), async (req, res) => {
      const c = await staffCompany(req);
      if (!c) return notFound(req.ctx);
      const year = int(req.query.year) ?? thisYear();
      await savePlan(req.ctx, c, year, req.body);
      await req.ctx.redirect(`/staff/scorecards/${c.id}?year=${year}`, 'Plan saved as a draft.');
    });
    r.post('/staff/scorecards/:id/plan/agree', need('scorecard.manage'), async (req, res) => {
      const c = await staffCompany(req);
      if (!c) return notFound(req.ctx);
      const year = int(req.query.year) ?? thisYear();
      const ok = await agree(req.ctx, c, year);
      await req.ctx.redirect(`/staff/scorecards/${c.id}?year=${year}`, ok ? 'Plan agreed.' : 'There is no draft to agree.', ok ? 'ok' : 'error');
    });

    // ---------- partner ----------
    r.get('/scorecard', needPartner('scorecard'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const sc = await card(S, p.company);
      render(ctx, {
        title: 'Scorecard', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Scorecard'], title: `Scorecard ${sc.year}`, lead: sc.aimLabel && sc.aim !== p.company.level ? `Your numbers this year against what ${sc.aimLabel} needs, or the targets of your joint plan.` : 'Your numbers this year against the targets of your joint plan.' }),
        body: html`<section class="card">${cardTable(sc)}</section>${planBlock(ctx, sc, '/scorecard/plan', p.role === 'partner_admin' && p.company.status === 'active', false)}`,
      });
    });
    r.post('/scorecard/plan', needPartner('scorecard', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      if (ctx.partner.role !== 'partner_admin') return notFound(ctx);
      await savePlan(ctx, ctx.partner.company, thisYear(), req.body);
      await ctx.redirect('/scorecard', 'Plan saved. The partner team agrees it.');
    });
  },
};
