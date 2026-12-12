// incentives: commission and marketing-fund records, claims with approval, and statements per period (plan 5.2 #7).
// Records only: no payment is made here (DP4). Amounts are kept in hundredths (cents) per currency.
// The place to connect billing later: the event incentives.statement_made (and integrations' webhooks).
import { html, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, when, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, num, listChoice, listValue, listLabel, parseJson, staffWith, CURRENCIES_LIST } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters } from '../../lib/look.mjs';

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const thisPeriod = () => new Date().toISOString().slice(0, 7);
const money = (cents, cur) => `${(Number(cents ?? 0) / 100).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur ?? ''}`.trim();
const toCents = (v) => { const n = num(v); return n == null ? null : Math.round(n * 100); };
const curOf = (x) => (x.currency === 'other' ? x.currency_other ?? 'other' : x.currency);

/** Interface (contract.md): totals of entries per currency for a company and a period range. */
async function totals(S, companyId, from, to) {
  const rows = await S.db.all('SELECT amount_cents, currency, currency_other FROM incentives_entries WHERE company_id = ? AND period >= ? AND period <= ?', [companyId, from, to]);
  const out = {};
  for (const e of rows) out[curOf(e)] = (out[curOf(e)] ?? 0) + Number(e.amount_cents);
  return out;
}

export const incentivesModule = {
  id: 'incentives',
  name: 'Incentives',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      table('incentives_entries', {
        id: 'id', company_id: 'ref!', kind: 'str:60!', kind_other: 'str:100', amount_cents: 'bigint!', currency: 'str:10!', currency_other: 'str:30', period: 'str:7!', note: 'str:500',
        deal_id: 'ref', claim_id: 'ref', created_by: 'ref', created_at: 'time!',
      }, { indexes: [['company_id', 'period']] }),
      table('incentives_claims', {
        id: 'id', company_id: 'ref!', kind: 'str:60!', kind_other: 'str:100', amount_cents: 'bigint!', currency: 'str:10!', currency_other: 'str:30', period: 'str:7!', description: 'text!',
        status: "str:20!='submitted'", reason: 'str:500', submitted_by: 'ref', decided_by: 'ref', decided_at: 'time', created_at: 'time!',
      }, { indexes: [['company_id'], ['status']] }),
      table('incentives_statements', {
        id: 'id', company_id: 'ref!', period_from: 'str:7!', period_to: 'str:7!', totals: 'json', entries_json: 'json', note: 'str:500', created_by: 'ref', created_at: 'time!',
      }, { indexes: [['company_id']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'incentives.view', label: 'See incentives, claims and statements of every partner', group: 'Partners' },
    { key: 'incentives.manage', label: 'Add incentive records, decide claims, make statements', group: 'Partners' },
  ]),
  roles: staffRoles({ 'incentives.view': ['partner_manager', 'finance', 'readonly'], 'incentives.manage': ['finance'] }),
  lists: [CURRENCIES_LIST, { name: 'incentive_kinds', label: 'Incentive kinds', items: [{ code: 'commission', label: 'Commission' }, { code: 'mdf', label: 'Marketing fund' }, { code: 'rebate', label: 'Rebate' }, { code: 'spiff', label: 'Sales bonus' }, { code: 'other', label: 'Other' }] }],
  templates: [
    { key: 'incentives.claim', label: 'Incentive claim (to finance)', subject: 'Incentive claim from {{company}}', body: '{{company}} claims {{amount}} ({{kind}}).\nDecide: {{site}}/staff/incentives\n' },
    { key: 'incentives.decided', label: 'Incentive claim decided (to the partner)', subject: 'Your claim of {{amount}}: {{decision}}', body: 'Hello,\n\nYour incentive claim of {{amount}} is {{decision}}.{{reason}}\nSee it: {{site}}/incentives\n' },
  ],
  totals,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/incentives', label: 'Incentives', icon: 'money', group: 'Sell', perm: 'incentives.view', order: 32 }]), ...partnerMenu(ctx, [{ href: '/incentives', label: 'Incentives', icon: 'money', group: 'Sell', what: 'incentives', order: 32 }])],
  tiles: (ctx) => [
    has(ctx.user, 'incentives.view') && { href: '/staff/incentives', icon: 'coin', title: 'Incentives', desc: 'Records, claims and statements. No payments here.' },
    ctx.partner && ['partner_admin', 'finance'].includes(ctx.partner.role) && { href: '/incentives', icon: 'coin', title: 'Incentives', desc: 'Your commission and fund records, claims and statements.' },
  ].filter(Boolean),

  routes(r, S) {
    const db = S.db;
    const kindLabel = async () => { const m = new Map((await S.lists.items('incentive_kinds', { all: true })).map((i) => [i.code, i.label])); return (x) => (x.kind === 'other' ? `Other: ${x.kind_other ?? ''}` : m.get(x.kind) ?? x.kind); };
    const entryCols = (names, kl) => [['Company', (e) => names.get(e.company_id)], ['Period', (e) => e.period], ['Kind', kl], ['Amount', (e) => (Number(e.amount_cents) / 100).toFixed(2)], ['Currency', curOf], ['Note', (e) => e.note], ['Added', (e) => e.created_at]];
    const claimCols = (names, kl) => [['Company', (c) => names.get(c.company_id)], ['Period', (c) => c.period], ['Kind', kl], ['Amount', (c) => (Number(c.amount_cents) / 100).toFixed(2)], ['Currency', curOf], ['Description', (c) => c.description], ['Status', (c) => c.status], ['Reason', (c) => c.reason], ['Sent', (c) => c.created_at]];
    const readAmount = async (body) => {
      const kind = await listValue(S, 'incentive_kinds', body, 'kind');
      const cur = await listValue(S, 'currencies', body, 'currency');
      const cents = toCents(body.amount);
      const period = PERIOD_RE.test(String(body.period ?? '')) ? body.period : null;
      if (!kind.code || !cur.code || cents == null || !period) return null;
      return { kind: kind.code, kind_other: kind.other, currency: cur.code, currency_other: cur.other, amount_cents: cents, period };
    };
    const amountFields = async () => html`<div class="row">${field('Kind', await listChoice(S, 'incentive_kinds', 'kind', 'commission'))} ${field('Amount', input('amount', '', { required: true, max: 20, placeholder: '1250.00' }))} ${field('Currency', await listChoice(S, 'currencies', 'currency', 'USD'))} ${field('Month', input('period', thisPeriod(), { type: 'month', required: true, max: 7 }))}</div>`;
    const entryTable = (rows, kl, names) => grid(rows, [...(names ? [{ label: 'Company', cell: (e) => names.get(e.company_id) ?? '' }] : []), { label: 'Month', cell: (e) => e.period }, { label: 'Kind', cell: kl }, { label: 'Amount', cell: (e) => money(e.amount_cents, curOf(e)), num: true }, { label: 'Note', cell: (e) => e.note ?? '' }], { empty: 'No records yet.' });
    const statementTable = (ctx, rows, names, base) => grid(rows, [...(names ? [{ label: 'Company', cell: (s) => names.get(s.company_id) ?? '' }] : []), { label: 'Months', cell: (s) => html`<a href="${base}/${s.id}">${s.period_from} to ${s.period_to}</a>` },
      { label: 'Totals', cell: (s) => Object.entries(parseJson(s.totals, {})).map(([c, v]) => money(v, c)).join(', ') }, { label: 'Made', cell: (s) => when(ctx, s.created_at) }], { empty: 'No statements yet.' });

    // ---------- staff ----------
    r.get(['/staff/incentives', '/staff/incentives.csv'], need('incentives.view'), async (req, res) => {
      const ctx = req.ctx;
      const company = int(req.query.company);
      const what = req.query.list === 'claims' ? 'claims' : 'entries';
      const all = await S.module('orgs').companies(S);
      const names = new Map(all.map((c) => [c.id, c.name]));
      const kl = await kindLabel();
      const w = company ? ' WHERE company_id = ?' : '';
      const a = company ? [company] : [];
      const entries = await db.all(`SELECT * FROM incentives_entries${w} ORDER BY period DESC, id DESC LIMIT 5000`, a);
      const claims = await db.all(`SELECT * FROM incentives_claims${w} ORDER BY id DESC LIMIT 5000`, a);
      if (wantsCsv(req)) return what === 'claims' ? sendCsv(res, 'incentive-claims', claims, claimCols(names, kl)) : sendCsv(res, 'incentive-records', entries, entryCols(names, kl));
      const statements = await db.all(`SELECT * FROM incentives_statements${w} ORDER BY id DESC LIMIT 500`, a);
      const manage = has(ctx.user, 'incentives.manage');
      const pick = select('company_id', all.map((c) => ({ value: c.id, label: c.name })), company ?? '');
      render(ctx, {
        title: 'Incentives', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Incentives'], title: 'Incentives', lead: 'Records, claims and statements. Payments are made outside this portal.' }),
        body: html`${filters('/staff/incentives', select('company', [{ value: '', label: 'Any partner' }, ...all.map((c) => ({ value: c.id, label: c.name }))], company ?? ''))}
<section class="card"><h2>Claims</h2><p class="actions"><a class="btn secondary small" href="/staff/incentives?${new URLSearchParams({ ...(company ? { company } : {}), list: 'claims', format: 'csv' })}">CSV</a></p>
${grid(claims, [{ label: 'Company', cell: (c) => names.get(c.company_id) ?? '' }, { label: 'Month', cell: (c) => c.period }, { label: 'Kind', cell: kl }, { label: 'Amount', cell: (c) => money(c.amount_cents, curOf(c)), num: true },
  { label: 'Description', cell: (c) => c.description }, { label: 'Status', cell: (c) => statusBadge(c.status) },
  ...(manage ? [{ label: '', cell: (c) => (c.status === 'submitted' ? form(ctx, `/staff/incentives/claims/${c.id}`, html`${input('reason', '', { max: 300, placeholder: 'Reason (for decline)' })} ${button('Approve', { kind: 'small', name: 'decision', value: 'approve' })} ${button('Decline', { kind: 'secondary small', name: 'decision', value: 'decline' })}`, { cls: 'inline' }) : c.reason ?? '') }] : [])], { empty: 'No claims.' })}</section>
<section class="card"><h2>Records</h2><p class="actions">${csvLink(ctx)}</p>${entryTable(entries, kl, names)}
${manage ? html`<details><summary>Add a record</summary>${form(ctx, '/staff/incentives/entries', html`${field('Company', pick)}${await amountFields()}${field('Note', input('note', '', { max: 500 }))}<p>${button('Add')}</p>`)}</details>` : ''}</section>
<section class="card"><h2>Statements</h2>${statementTable(ctx, statements, names, '/staff/incentives/statements')}
${manage ? html`<details><summary>Make a statement</summary>${form(ctx, '/staff/incentives/statements', html`<div class="row">${field('Company', pick)} ${field('From month', input('from', thisPeriod(), { type: 'month', required: true, max: 7 }))} ${field('To month', input('to', thisPeriod(), { type: 'month', required: true, max: 7 }))}</div>${field('Note', input('note', '', { max: 500 }))}<p>${button('Make the statement')}</p>`)}</details>` : ''}</section>`,
      });
    });
    r.post('/staff/incentives/entries', need('incentives.manage'), async (req, res) => {
      const ctx = req.ctx;
      const company = await S.module('orgs').company(S, req.body.company_id);
      const a = await readAmount(req.body);
      if (!company || !a) return ctx.redirect('/staff/incentives', 'Give the company, kind, amount, currency and month.', 'error');
      const row = { company_id: company.id, ...a, note: str(req.body.note, 500) || null, created_by: ctx.user.id, created_at: now() };
      const id = await db.insert('incentives_entries', row);
      await ctx.audit('incentive.create', 'incentive', id, changes({}, row));
      await ctx.redirect(`/staff/incentives?company=${company.id}`, 'Record added.');
    });
    r.post('/staff/incentives/claims/:id', need('incentives.manage'), async (req, res) => {
      const ctx = req.ctx;
      const c = await db.get("SELECT * FROM incentives_claims WHERE id = ? AND status = 'submitted'", [int(req.params.id) ?? 0]);
      if (!c) return notFound(ctx);
      const approve = req.body.decision === 'approve';
      const reason = str(req.body.reason, 500);
      if (!approve && !reason) return ctx.redirect('/staff/incentives', 'Give a reason to decline.', 'error');
      const after = { status: approve ? 'approved' : 'declined', reason: reason || null, decided_by: ctx.user.id, decided_at: now() };
      await db.update('incentives_claims', c.id, after);
      await ctx.audit(approve ? 'claim.approve' : 'claim.decline', 'claim', c.id, changes(c, after));
      if (approve) {
        const row = { company_id: c.company_id, kind: c.kind, kind_other: c.kind_other, amount_cents: c.amount_cents, currency: c.currency, currency_other: c.currency_other, period: c.period, note: `Claim ${c.id}`, claim_id: c.id, created_by: ctx.user.id, created_at: now() };
        const id = await db.insert('incentives_entries', row);
        await ctx.audit('incentive.create', 'incentive', id, changes({}, row));
      }
      const team = S.module('team');
      for (const to of team ? await team.emails(S, c.company_id, ['partner_admin', 'finance']) : []) await S.mail.queue({ to, template: 'incentives.decided', vars: { amount: money(c.amount_cents, curOf(c)), decision: after.status, reason: reason ? ` Reason: ${reason}` : '' } });
      await S.events.emit(`incentives.claim_${after.status}`, { claim_id: c.id, company_id: c.company_id });
      await ctx.redirect('/staff/incentives', `Claim ${after.status}.`);
    });
    r.post('/staff/incentives/statements', need('incentives.manage'), async (req, res) => {
      const ctx = req.ctx;
      const company = await S.module('orgs').company(S, req.body.company_id);
      const from = String(req.body.from ?? ''); const to = String(req.body.to ?? '');
      if (!company || !PERIOD_RE.test(from) || !PERIOD_RE.test(to) || from > to) return ctx.redirect('/staff/incentives', 'Give the company and the months (from before to).', 'error');
      const lines = await db.all('SELECT id, period, kind, kind_other, amount_cents, currency, currency_other, note FROM incentives_entries WHERE company_id = ? AND period >= ? AND period <= ? ORDER BY period, id', [company.id, from, to]);
      const row = { company_id: company.id, period_from: from, period_to: to, totals: JSON.stringify(await totals(S, company.id, from, to)), entries_json: JSON.stringify(lines), note: str(req.body.note, 500) || null, created_by: ctx.user.id, created_at: now() };
      const id = await db.insert('incentives_statements', row);
      await ctx.audit('statement.create', 'statement', id, { company: company.id, from, to, totals: row.totals });
      await S.events.emit('incentives.statement_made', { statement_id: id, company_id: company.id, from, to, totals: JSON.parse(row.totals) });
      await ctx.redirect(`/staff/incentives/statements/${id}`, 'Statement made.');
    });

    const statementPage = async (ctx, s, back) => {
      const kl = await kindLabel();
      const lines = parseJson(s.entries_json, []);
      const company = await S.module('orgs').company(S, s.company_id);
      if (wantsCsv(ctx.req)) return sendCsv(ctx.res, `statement-${s.id}`, lines, [['Month', (e) => e.period], ['Kind', kl], ['Amount', (e) => (Number(e.amount_cents) / 100).toFixed(2)], ['Currency', curOf], ['Note', (e) => e.note]]);
      render(ctx, {
        title: `Statement ${s.id}`, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], [back, 'Incentives'], `Statement ${s.id}`], title: `Statement: ${company?.name ?? ''}`, lead: `${s.period_from} to ${s.period_to}. A record of amounts, not a payment.` }),
        body: html`<p class="actions">${csvLink(ctx)}</p>${entryTable(lines, kl, null)}<section class="card"><h2>Totals</h2><p>${Object.entries(parseJson(s.totals, {})).map(([c, v]) => money(v, c)).join(', ') || 'Nothing in these months.'}</p>${s.note ? html`<p>${s.note}</p>` : ''}</section>`,
      });
    };
    r.get('/staff/incentives/statements/:id', need('incentives.view'), async (req, res) => {
      const s = await db.get('SELECT * FROM incentives_statements WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!s) return notFound(req.ctx);
      await statementPage(req.ctx, s, '/staff/incentives');
    });

    // ---------- partner (partner admin, finance) ----------
    r.get(['/incentives', '/incentives.csv'], needPartner('incentives'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const kl = await kindLabel();
      const entries = await db.all('SELECT * FROM incentives_entries WHERE company_id = ? ORDER BY period DESC, id DESC', [p.company_id]);
      const claims = await db.all('SELECT * FROM incentives_claims WHERE company_id = ? ORDER BY id DESC', [p.company_id]);
      const names = new Map([[p.company_id, p.company.name]]);
      if (wantsCsv(req)) return req.query.list === 'claims' ? sendCsv(res, 'claims', claims, claimCols(names, kl).slice(1)) : sendCsv(res, 'incentive-records', entries, entryCols(names, kl).slice(1));
      const statements = await db.all('SELECT * FROM incentives_statements WHERE company_id = ? ORDER BY id DESC', [p.company_id]);
      render(ctx, {
        title: 'Incentives', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Incentives'], title: 'Incentives', lead: 'Your records, claims and statements. Payments are made outside this portal.' }),
        body: html`<section class="card"><h2>Records</h2><p class="actions">${csvLink(ctx)}</p>${entryTable(entries, kl, null)}</section>
<section class="card"><h2>Claims</h2><p class="actions"><a class="btn secondary small" href="/incentives?list=claims&amp;format=csv">CSV</a></p>${grid(claims, [{ label: 'Month', cell: (c) => c.period }, { label: 'Kind', cell: kl }, { label: 'Amount', cell: (c) => money(c.amount_cents, curOf(c)), num: true }, { label: 'Description', cell: (c) => c.description }, { label: 'Status', cell: (c) => statusBadge(c.status) }, { label: 'Reason', cell: (c) => c.reason ?? '' }], { empty: 'No claims yet.' })}
<details><summary>Make a claim</summary>${form(ctx, '/incentives/claims', html`${await amountFields()}${field('What it is for', textarea('description', '', { rows: 3, required: true, max: 2000 }))}<p>${button('Send the claim')}</p>`)}</details></section>
<section class="card"><h2>Statements</h2>${statementTable(ctx, statements, null, '/incentives/statements')}</section>`,
      });
    });
    r.post('/incentives/claims', needPartner('incentives', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const a = await readAmount(req.body);
      const description = str(req.body.description, 2000);
      if (!a || !description) return ctx.redirect('/incentives', 'Give the kind, amount, currency, month and what it is for.', 'error');
      const row = { company_id: ctx.partner.company_id, ...a, description, status: 'submitted', submitted_by: ctx.user.id, created_at: now() };
      const id = await db.insert('incentives_claims', row);
      await ctx.audit('claim.create', 'claim', id, changes({}, row));
      for (const to of await staffWith(S, 'incentives.manage')) await S.mail.queue({ to, template: 'incentives.claim', vars: { company: ctx.partner.company.name, amount: money(a.amount_cents, curOf(a)), kind: await listLabel(S, 'incentive_kinds', a.kind, a.kind_other) } });
      await ctx.redirect('/incentives', 'Claim sent.');
    });
    r.get('/incentives/statements/:id', needPartner('incentives'), async (req, res) => {
      const s = await db.get('SELECT * FROM incentives_statements WHERE id = ? AND company_id = ?', [int(req.params.id) ?? 0, req.ctx.partner.company_id]);
      if (!s) return notFound(req.ctx);
      await statementPage(req.ctx, s, '/incentives');
    });
  },
};
