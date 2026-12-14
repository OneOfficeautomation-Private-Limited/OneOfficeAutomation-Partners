// levels: the rules for each partner level (certified people, deals won, value won in the year) and the yearly review
// with its history (plan 5.2 #6). Level names are data (the list partner_levels, owned by orgs). The numbers come from
// enablement.counts() and deals.stats() (their contract.md); a review that changes the level calls orgs.setLevel(),
// which sends level.changed.
import { html, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, table as grid, when, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, parseJson } from '../../lib/web.mjs';
import { csvLink, stats as statTiles, filters } from '../../lib/look.mjs';

const thisYear = () => new Date().getUTCFullYear();

/** The numbers of a company for a year (only from the other modules' interfaces). */
async function metrics(S, companyId, year) {
  const certs = await S.module('enablement')?.counts?.(S, companyId) ?? { certified_people: 0 };
  const deals = await S.module('deals')?.stats?.(S, companyId, { since: `${year}-01-01` }) ?? { won: 0, won_value: 0 };
  return { certified_people: certs.certified_people, deals_won: deals.won, won_value: deals.won_value };
}
/** The highest level whose rules the numbers meet (levels in list order, lowest first). */
function suggest(levels, rules, m) {
  let best = levels[0]?.code ?? null;
  for (const l of levels) {
    const r = rules.get(l.code);
    if (!r) continue;
    if (m.certified_people >= Number(r.min_certified) && m.deals_won >= Number(r.min_deals_won) && m.won_value >= Number(r.min_won_value)) best = l.code;
  }
  return best;
}

/** Interface (contract.md): the numbers and the level they point to for a company. */
async function standing(S, companyId, year = thisYear()) {
  const levels = await S.lists.items('partner_levels');
  const rules = new Map((await S.db.all('SELECT * FROM levels_rules')).map((r) => [r.level, r]));
  const m = await metrics(S, companyId, year);
  return { metrics: m, suggested: suggest(levels, rules, m) };
}

/** Interface (contract.md): the rules of every level, lowest first: [{ level, label, min_certified, min_deals_won, min_won_value }]. */
async function rules(S) {
  const by = new Map((await S.db.all('SELECT * FROM levels_rules')).map((r) => [r.level, r]));
  return (await S.lists.items('partner_levels')).map((l) => {
    const r = by.get(l.code);
    return { level: l.code, label: l.label, min_certified: Number(r?.min_certified ?? 0), min_deals_won: Number(r?.min_deals_won ?? 0), min_won_value: Number(r?.min_won_value ?? 0) };
  });
}

export const levelsModule = {
  id: 'levels',
  name: 'Partner levels',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      table('levels_rules', { id: 'id', level: 'str:60!', min_certified: 'int!=0', min_deals_won: 'int!=0', min_won_value: 'bigint!=0', notes: 'str:500', updated_by: 'ref', updated_at: 'time!' }, { unique: [['level']] }),
      table('levels_reviews', {
        id: 'id', company_id: 'ref!', period: 'str:20!', from_level: 'str:60', to_level: 'str:60', suggested: 'str:60', metrics: 'json', note: 'str:500', decided_by: 'ref', decided_at: 'time!',
      }, { indexes: [['company_id'], ['period']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'levels.view', label: 'See level rules and reviews', group: 'Partners' },
    { key: 'levels.manage', label: 'Change level rules and decide level reviews', group: 'Partners' },
  ]),
  roles: staffRoles({ 'levels.view': ['partner_manager', 'channel_sales', 'finance', 'readonly'], 'levels.manage': ['partner_manager'] }),
  standing, rules,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/levels', label: 'Levels', icon: 'tag', group: 'Grow', perm: 'levels.view', order: 31 }]), ...partnerMenu(ctx, [{ href: '/level', label: 'Level', icon: 'tag', group: 'Grow', what: 'level', order: 31 }])],
  tiles: (ctx) => [
    has(ctx.user, 'levels.view') && { href: '/staff/levels', icon: 'star', title: 'Levels', desc: 'Level rules and the yearly review.' },
    ctx.partner && { href: '/level', icon: 'star', title: 'Your level', desc: 'Where you stand and what the next level needs.' },
  ].filter(Boolean),

  routes(r, S) {
    const db = S.db;
    const levelLabels = async () => new Map((await S.lists.items('partner_levels', { all: true })).map((l) => [l.code, l.label]));
    const rulesMap = async () => new Map((await db.all('SELECT * FROM levels_rules')).map((x) => [x.level, x]));

    r.get('/staff/levels', need('levels.view'), async (req, res) => {
      const ctx = req.ctx;
      const levels = await S.lists.items('partner_levels');
      const rules = await rulesMap();
      const manage = has(ctx.user, 'levels.manage');
      render(ctx, {
        title: 'Levels', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Levels'], title: 'Partner levels', lead: 'A company meets a level when it has at least these numbers in the year. Level names: Setup › Lists › Partner levels.' }),
        body: html`<section class="card"><h2>Rules</h2>${manage ? form(ctx, '/staff/levels', html`${grid(levels, [
  { label: 'Level', cell: (l) => l.label }, { label: 'Certified people', cell: (l) => input(`cert_${l.code}`, rules.get(l.code)?.min_certified ?? 0, { type: 'number', max: 6 }) },
  { label: 'Deals won', cell: (l) => input(`deals_${l.code}`, rules.get(l.code)?.min_deals_won ?? 0, { type: 'number', max: 6 }) }, { label: 'Value won', cell: (l) => input(`value_${l.code}`, rules.get(l.code)?.min_won_value ?? 0, { type: 'number', max: 15 }) },
])}<p>${button('Save the rules')}</p>`) : grid(levels, [{ label: 'Level', cell: (l) => l.label }, { label: 'Certified people', cell: (l) => rules.get(l.code)?.min_certified ?? 0 }, { label: 'Deals won', cell: (l) => rules.get(l.code)?.min_deals_won ?? 0 }, { label: 'Value won', cell: (l) => rules.get(l.code)?.min_won_value ?? 0 }])}</section>
<p class="actions"><a class="btn" href="/staff/levels/review">Yearly review</a> <a class="btn secondary" href="/staff/levels/history">History</a></p>`,
      });
    });
    r.post('/staff/levels', need('levels.manage'), async (req, res) => {
      const ctx = req.ctx;
      for (const l of await S.lists.items('partner_levels')) {
        const before = await db.get('SELECT * FROM levels_rules WHERE level = ?', [l.code]);
        const after = { min_certified: Math.max(0, int(req.body[`cert_${l.code}`]) ?? 0), min_deals_won: Math.max(0, int(req.body[`deals_${l.code}`]) ?? 0), min_won_value: Math.max(0, int(req.body[`value_${l.code}`]) ?? 0) };
        const diff = changes(before ?? {}, after);
        if (!Object.keys(diff).length) continue;
        await db.upsert('levels_rules', { level: l.code }, { ...after, updated_by: ctx.user.id, updated_at: now() });
        await ctx.audit('level_rule.update', 'level_rule', l.code, diff);
      }
      await ctx.redirect('/staff/levels', 'Rules saved.');
    });

    r.get(['/staff/levels/review', '/staff/levels/review.csv'], need('levels.view'), async (req, res) => {
      const ctx = req.ctx;
      const year = Math.min(2100, Math.max(2000, int(req.query.year) ?? thisYear()));
      const levels = await S.lists.items('partner_levels');
      const rules = await rulesMap();
      const labels = await levelLabels();
      const list = await S.module('orgs').companies(S, { status: ['active', 'onboarding'] });
      const rows = [];
      for (const c of list) { const m = await metrics(S, c.id, year); rows.push({ c, m, s: suggest(levels, rules, m) }); }
      if (wantsCsv(req)) {
        return sendCsv(res, `level-review-${year}`, rows, [['Company', (x) => x.c.name], ['Level now', (x) => labels.get(x.c.level) ?? x.c.level], ['Certified people', (x) => x.m.certified_people], ['Deals won', (x) => x.m.deals_won], ['Value won', (x) => x.m.won_value], ['Suggested', (x) => labels.get(x.s) ?? x.s]]);
      }
      const manage = has(ctx.user, 'levels.manage');
      render(ctx, {
        title: `Level review ${year}`, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/levels', 'Levels'], 'Review'], title: `Level review ${year}`, lead: 'The suggestion is the highest level whose rules are met. You decide.' }),
        body: html`${filters('/staff/levels/review', input('year', year, { type: 'number', max: 4 }))}<p class="actions">${csvLink(ctx)}</p>
${grid(rows, [
  { label: 'Company', cell: (x) => html`<a href="/staff/companies/${x.c.id}">${x.c.name}</a>` }, { label: 'Level now', cell: (x) => labels.get(x.c.level) ?? x.c.level ?? '' },
  { label: 'Certified people', cell: (x) => x.m.certified_people, num: true }, { label: 'Deals won', cell: (x) => x.m.deals_won, num: true }, { label: 'Value won', cell: (x) => x.m.won_value, num: true },
  { label: 'Suggested', cell: (x) => labels.get(x.s) ?? x.s ?? '' },
  ...(manage ? [{ label: 'Decision', cell: (x) => form(ctx, `/staff/levels/review/${x.c.id}`, html`<input type="hidden" name="year" value="${year}">${select('level', levels.map((l) => ({ value: l.code, label: l.label })), x.s ?? x.c.level)} ${input('note', '', { max: 300, placeholder: 'Note' })} ${button('Record', { kind: 'secondary small' })}`, { cls: 'inline' }) }] : []),
], { empty: 'No active companies.' })}`,
      });
    });
    r.post('/staff/levels/review/:id', need('levels.manage'), async (req, res) => {
      const ctx = req.ctx;
      const c = await S.module('orgs').company(S, req.params.id);
      const level = str(req.body.level, 60);
      const year = Math.min(2100, Math.max(2000, int(req.body.year) ?? thisYear()));
      if (!c || !(await S.lists.items('partner_levels')).some((l) => l.code === level)) return ctx.redirect('/staff/levels/review', 'Choose a company and a level.', 'error');
      const st = await standing(S, c.id, year);
      const row = { company_id: c.id, period: String(year), from_level: c.level, to_level: level, suggested: st.suggested, metrics: JSON.stringify(st.metrics), note: str(req.body.note, 500) || null, decided_by: ctx.user.id, decided_at: now() };
      const id = await db.insert('levels_reviews', row);
      await ctx.audit('level.review', 'company', c.id, { review: id, ...changes({ level: c.level }, { level }), suggested: st.suggested, period: row.period });
      if (level !== c.level) await S.module('orgs').setLevel(S, c.id, level, ctx, `Level review ${year}`);
      await ctx.redirect(`/staff/levels/review?year=${year}`, `${c.name}: recorded.`);
    });
    r.get(['/staff/levels/history', '/staff/levels/history.csv'], need('levels.view'), async (req, res) => {
      const ctx = req.ctx;
      const rows = await db.all('SELECT * FROM levels_reviews ORDER BY decided_at DESC LIMIT 5000');
      const names = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
      const labels = await levelLabels();
      if (wantsCsv(req)) return sendCsv(res, 'level-reviews', rows, [['Company', (x) => names.get(x.company_id)], ['Year', (x) => x.period], ['From', (x) => x.from_level], ['To', (x) => x.to_level], ['Suggested', (x) => x.suggested], ['Numbers', (x) => x.metrics], ['Note', (x) => x.note], ['When', (x) => x.decided_at]]);
      render(ctx, {
        title: 'Level history', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/levels', 'Levels'], 'History'], title: 'Level reviews' }),
        body: html`<p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Company', cell: (x) => names.get(x.company_id) ?? '' }, { label: 'Year', cell: (x) => x.period }, { label: 'From', cell: (x) => labels.get(x.from_level) ?? x.from_level ?? '' },
  { label: 'To', cell: (x) => labels.get(x.to_level) ?? x.to_level }, { label: 'Note', cell: (x) => x.note ?? '' }, { label: 'When', cell: (x) => when(ctx, x.decided_at) }], { empty: 'No reviews yet.' })}`,
      });
    });

    r.get('/level', needPartner('level'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const levels = await S.lists.items('partner_levels');
      const rules = await rulesMap();
      const st = await standing(S, p.company_id);
      const idx = levels.findIndex((l) => l.code === p.company.level);
      const next = levels[idx + 1];
      const nr = next ? rules.get(next.code) : null;
      const hist = await db.all('SELECT * FROM levels_reviews WHERE company_id = ? ORDER BY decided_at DESC', [p.company_id]);
      const labels = await levelLabels();
      render(ctx, {
        title: 'Your level', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Level'], title: `Level: ${labels.get(p.company.level) ?? p.company.level ?? 'none'}`, lead: 'Levels are reviewed once a year.' }),
        body: html`${statTiles([['Certified people', st.metrics.certified_people], [`Deals won in ${thisYear()}`, st.metrics.deals_won], [`Value won in ${thisYear()}`, st.metrics.won_value]])}
${nr ? html`<section class="card"><h2>For ${next.label}</h2><p>At least ${nr.min_certified} certified people, ${nr.min_deals_won} deals won and ${nr.min_won_value} in value won in the year.</p></section>` : ''}
<section class="card"><h2>Reviews</h2>${grid(hist, [{ label: 'Year', cell: (x) => x.period }, { label: 'From', cell: (x) => labels.get(x.from_level) ?? x.from_level ?? '' }, { label: 'To', cell: (x) => labels.get(x.to_level) ?? x.to_level }, { label: 'Numbers', cell: (x) => { const m = parseJson(x.metrics, {}); return `${m.certified_people ?? 0} certified, ${m.deals_won ?? 0} won`; } }], { empty: 'No reviews yet.' })}</section>`,
      });
    });
  },
};
