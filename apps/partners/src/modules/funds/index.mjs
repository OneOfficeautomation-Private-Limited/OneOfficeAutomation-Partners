// funds: marketing money for partner activities (design: partners portal, addition 4). A partner asks for an amount for
// an activity; staff approve it within the company's yearly budget (setting funds.budgets, per level); after the activity
// the partner sends proof and claims up to the approved amount within funds.claim_days; staff approve the claim.
// Records only: no payment is made here; funds.claim_approved is the place to connect billing later.
import { html, field } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { parseMultipart, storeFiles, dropTemp, sendFile, ALLOWED } from '@ooa-portals/portal-core/files.mjs';
import { form, input, button, textarea, table as grid, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, today, addDays, isDay, num, listChoice, listValue, listLabel, staffWith } from '../../lib/web.mjs';
import { csvLink, statusBadge, stats as statTiles } from '../../lib/look.mjs';

const DEFAULT_BUDGETS = { registered: 0, certified: 2000, strategic: 10000 };
const PROOF_TYPES = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'zip', 'docx', 'pptx', 'xlsx'].filter((x) => ALLOWED.has(x)));
// money in hundredths; the yearly budget is set in whole units of funds.currency
const money = (cents, cur) => `${(Number(cents ?? 0) / 100).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
const thisYear = () => new Date().getUTCFullYear();
// what counts against the budget: everything approved, claimed or paid out (the claimed amount once there is one)
const USED = ['approved', 'proof_sent', 'claim_approved'];
const usedOf = (x) => (x.status === 'claim_approved' || x.status === 'proof_sent' ? Number(x.claim_cents ?? x.amount_cents) : Number(x.amount_cents));

/** Interface (contract.md): the budget of a company for a year: { currency, budget, used, left } in hundredths. */
async function budget(S, company, year = thisYear()) {
  const b = await S.settings.get('funds.budgets');
  const map = b && typeof b === 'object' ? b : DEFAULT_BUDGETS;
  const total = Math.round((Number(map[company.level] ?? 0) || 0) * 100);
  const rows = await S.db.all(`SELECT status, amount_cents, claim_cents FROM funds_requests WHERE company_id = ? AND year = ? AND status IN (${USED.map(() => '?').join(', ')})`, [company.id, year, ...USED]);
  const used = rows.reduce((n, x) => n + usedOf(x), 0);
  return { currency: (await S.settings.get('funds.currency')) || 'USD', budget: total, used, left: Math.max(0, total - used) };
}

export const fundsModule = {
  id: 'funds',
  name: 'Marketing funds',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [table('funds_requests', {
      id: 'id', company_id: 'ref!', year: 'int!', title: 'str:200!', kind: 'str:60!', kind_other: 'str:100', activity_on: 'date!', amount_cents: 'bigint!', description: 'text!',
      status: "str:20!='submitted'", reason: 'str:500', claim_cents: 'bigint', proof_file_id: 'ref', proof_note: 'str:1000', claim_by: 'date',
      requested_by: 'ref', decided_by: 'ref', decided_at: 'time', claimed_at: 'time', claim_decided_by: 'ref', claim_decided_at: 'time', created_at: 'time!', updated_at: 'time!',
    }, { indexes: [['company_id', 'year'], ['status']] })],
  }],
  permissions: staffPermissions([
    { key: 'funds.view', label: 'See marketing fund requests and claims of every partner', group: 'Partners' },
    { key: 'funds.decide', label: 'Approve and decline marketing fund requests and claims', group: 'Partners' },
  ]),
  roles: staffRoles({ 'funds.view': ['partner_manager', 'finance', 'readonly'], 'funds.decide': ['partner_manager', 'finance'] }),
  settings: [
    { key: 'funds.budgets', value: DEFAULT_BUDGETS, label: 'Yearly marketing budget per level code (whole units of the currency)', group: 'Marketing funds', type: 'json' },
    { key: 'funds.currency', value: 'USD', label: 'Currency of the marketing budgets', group: 'Marketing funds', type: 'text' },
    { key: 'funds.claim_days', value: 60, label: 'Days after the activity to send proof and claim', group: 'Marketing funds', type: 'int' },
  ],
  lists: [{ name: 'fund_activities', label: 'Marketing activities', items: [{ code: 'event', label: 'Event or trade fair' }, { code: 'webinar', label: 'Webinar' }, { code: 'digital', label: 'Online campaign' }, { code: 'print', label: 'Printed material' }, { code: 'other', label: 'Other' }] }],
  templates: [
    { key: 'funds.request', label: 'Marketing fund request or claim (to the partner team)', subject: 'Marketing funds: {{what}} from {{company}}', body: '{{company}}: {{what}} of {{amount}} for "{{title}}".\nDecide: {{site}}/staff/funds\n' },
    { key: 'funds.decided', label: 'Marketing fund decided (to the partner)', subject: 'Marketing funds for "{{title}}": {{decision}}', body: 'Hello,\n\n{{what}} for "{{title}}" is {{decision}}.{{detail}}\nSee it: {{site}}/funds\n' },
  ],
  budget,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/funds', label: 'Marketing funds', icon: 'money', group: 'Sell', perm: 'funds.view', order: 33 }]), ...partnerMenu(ctx, [{ href: '/funds', label: 'Marketing funds', icon: 'money', group: 'Sell', what: 'funds', order: 33 }])],
  tiles: (ctx) => [
    has(ctx.user, 'funds.view') && { href: '/staff/funds', icon: 'coin', title: 'Marketing funds', desc: 'Requests, proof and claims against each partner’s budget.' },
    ctx.partner && ['partner_admin', 'finance'].includes(ctx.partner.role) && { href: '/funds', icon: 'coin', title: 'Marketing funds', desc: 'Ask for money for an activity, then claim it with proof.' },
  ].filter(Boolean),
  jobs: [{
    name: 'funds-lapse', every: 24 * 3600000,
    async run(S) {
      for (const x of await S.db.all("SELECT * FROM funds_requests WHERE status = 'approved' AND claim_by < ?", [today()])) {
        await S.db.update('funds_requests', x.id, { status: 'lapsed', updated_at: now() });
        await S.audit(null, 'funds.lapse', 'funds', x.id, { claim_by: x.claim_by });
      }
    },
  }],

  routes(r, S) {
    const db = S.db;
    const cur = async () => (await S.settings.get('funds.currency')) || 'USD';
    const kindOf = (x) => listLabel(S, 'fund_activities', x.kind, x.kind_other);
    const cols = (names, c) => [['Company', (x) => names.get(x.company_id)], ['Year', (x) => x.year], ['Activity', (x) => x.title], ['Date', (x) => x.activity_on], [`Asked (${c})`, (x) => (Number(x.amount_cents) / 100).toFixed(2)], [`Claimed (${c})`, (x) => (x.claim_cents == null ? '' : (Number(x.claim_cents) / 100).toFixed(2))], ['Status', (x) => x.status], ['Claim by', (x) => x.claim_by], ['Reason', (x) => x.reason]];
    const note = async (x, what, decision, detail = '') => {
      const team = S.module('team');
      for (const to of team ? await team.emails(S, x.company_id, ['partner_admin', 'finance']) : []) await S.mail.queue({ to, template: 'funds.decided', vars: { title: x.title, what, decision, detail } });
    };

    // ---------- staff ----------
    r.get(['/staff/funds', '/staff/funds.csv'], need('funds.view'), async (req, res) => {
      const ctx = req.ctx;
      const rows = await db.all('SELECT * FROM funds_requests ORDER BY id DESC LIMIT 5000');
      const all = await S.module('orgs').companies(S);
      const names = new Map(all.map((c) => [c.id, c.name]));
      const c = await cur();
      if (wantsCsv(req)) return sendCsv(res, 'marketing-funds', rows, cols(names, c));
      const decide = has(ctx.user, 'funds.decide');
      const act = (x) => {
        if (!decide) return x.reason ?? '';
        if (x.status === 'submitted') return form(ctx, `/staff/funds/${x.id}`, html`${input('reason', '', { max: 300, placeholder: 'Reason (for decline)' })} ${button('Approve', { kind: 'small', name: 'decision', value: 'approve' })} ${button('Decline', { kind: 'secondary small', name: 'decision', value: 'decline' })}`, { cls: 'inline' });
        if (x.status === 'proof_sent') return form(ctx, `/staff/funds/${x.id}`, html`${input('reason', '', { max: 300, placeholder: 'Reason (to refuse)' })} ${button('Approve the claim', { kind: 'small', name: 'decision', value: 'claim_approve' })} ${button('Refuse', { kind: 'secondary small', name: 'decision', value: 'claim_decline' })}`, { cls: 'inline' });
        return x.reason ?? '';
      };
      const count = (s) => rows.filter((x) => x.status === s).length;
      render(ctx, {
        title: 'Marketing funds', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Marketing funds'], title: 'Marketing funds', lead: `Requests and claims against each partner's yearly budget (${c}). Records only: payments are made outside this portal.` }),
        body: html`${statTiles([['requests to decide', count('submitted')], ['claims to check', count('proof_sent')], ['claims approved', count('claim_approved')]])}
<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Company', cell: (x) => names.get(x.company_id) ?? '' }, { label: 'Activity', cell: (x) => html`<strong>${x.title}</strong><br><span class="muted small">${x.activity_on}</span>` },
  { label: 'Amount', cell: (x) => html`${money(x.amount_cents, c)}${x.claim_cents != null ? html`<br><span class="muted small">claimed ${money(x.claim_cents, c)}</span>` : ''}`, num: true }, { label: 'Status', cell: (x) => statusBadge(x.status) },
  { label: 'Proof', cell: (x) => (x.proof_file_id ? html`<a href="/staff/funds/${x.id}/proof">File</a>` : '') }, { label: '', cell: act }], { empty: 'No requests yet.' })}</section>`,
      });
    });
    r.post('/staff/funds/:id', need('funds.decide'), async (req, res) => {
      const ctx = req.ctx;
      const x = await db.get('SELECT * FROM funds_requests WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!x) return notFound(ctx);
      const d = String(req.body.decision ?? '');
      const reason = str(req.body.reason, 500);
      const c = await cur();
      let after; let words;
      if (d === 'approve' && x.status === 'submitted') {
        const company = await S.module('orgs').company(S, x.company_id);
        const b = await budget(S, company, Number(x.year));
        if (Number(x.amount_cents) > b.left) return ctx.redirect('/staff/funds', `Over the budget: ${money(b.left, c)} left this year.`, 'error');
        const days = Number(await S.settings.get('funds.claim_days')) || 60;
        after = { status: 'approved', claim_by: addDays(x.activity_on, days), decided_by: ctx.user.id, decided_at: now() };
        words = ['The request', 'approved', ` Send proof and claim by ${after.claim_by}.`];
      } else if (d === 'decline' && x.status === 'submitted') {
        if (!reason) return ctx.redirect('/staff/funds', 'Give a reason to decline.', 'error');
        after = { status: 'declined', reason, decided_by: ctx.user.id, decided_at: now() };
        words = ['The request', 'declined', ` Reason: ${reason}`];
      } else if (d === 'claim_approve' && x.status === 'proof_sent') {
        after = { status: 'claim_approved', claim_decided_by: ctx.user.id, claim_decided_at: now() };
        words = ['The claim', 'approved', ` ${money(x.claim_cents, c)} is recorded for payment.`];
      } else if (d === 'claim_decline' && x.status === 'proof_sent') {
        if (!reason) return ctx.redirect('/staff/funds', 'Give a reason to refuse the claim.', 'error');
        after = { status: 'approved', reason, claim_cents: null, claimed_at: null };
        words = ['The claim', 'refused', ` Reason: ${reason}. You can send proof again by ${x.claim_by}.`];
      } else return ctx.redirect('/staff/funds', 'That cannot be done now.', 'error');
      await db.update('funds_requests', x.id, { ...after, updated_at: now() });
      await ctx.audit(`funds.${d}`, 'funds', x.id, changes(x, after));
      if (after.status === 'claim_approved') await S.events.emit('funds.claim_approved', { request_id: x.id, company_id: x.company_id, amount_cents: Number(x.claim_cents), currency: c });
      await note(x, ...words);
      await ctx.redirect('/staff/funds', 'Saved.');
    });
    const proof = async (ctx, x) => {
      const f = x?.proof_file_id ? await db.get('SELECT * FROM files WHERE id = ?', [x.proof_file_id]) : null;
      if (!f) return notFound(ctx);
      await ctx.audit('funds.proof_download', 'funds', x.id, {});
      sendFile(ctx.res, S, f);
    };
    r.get('/staff/funds/:id/proof', need('funds.view'), async (req, res) => proof(req.ctx, await db.get('SELECT * FROM funds_requests WHERE id = ?', [int(req.params.id) ?? 0])));

    // ---------- partner (partner admin, finance) ----------
    r.get(['/funds', '/funds.csv'], needPartner('funds'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const rows = await db.all('SELECT * FROM funds_requests WHERE company_id = ? ORDER BY id DESC', [p.company_id]);
      const c = await cur();
      if (wantsCsv(req)) return sendCsv(res, 'marketing-funds', rows, cols(new Map(), c).slice(1));
      const b = await budget(S, p.company);
      const act = (x) => (x.status === 'approved' ? html`<details><summary>Send proof and claim</summary>${form(ctx, `/funds/${x.id}/claim`, html`${field(`Amount to claim (${c})`, input('amount', (Number(x.amount_cents) / 100).toFixed(2), { required: true, max: 20 }))}${field('Proof (PDF, image, Office file or zip)', html`<input type="file" name="file" required>`)}${field('What was done', textarea('proof_note', '', { rows: 2, max: 1000 }))}<p>${button('Claim')}</p>`, { multipart: true })}</details>` : x.reason ?? '');
      render(ctx, {
        title: 'Marketing funds', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Marketing funds'], title: 'Marketing funds', lead: `${thisYear()} budget ${money(b.budget, c)}: ${money(b.used, c)} used, ${money(b.left, c)} left.` }),
        body: html`${statTiles([['budget', money(b.budget, c)], ['used', money(b.used, c)], ['left', money(b.left, c)]])}
<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Activity', cell: (x) => html`<strong>${x.title}</strong><br><span class="muted small">${x.activity_on}</span>` }, { label: 'Amount', cell: (x) => money(x.claim_cents ?? x.amount_cents, c), num: true },
  { label: 'Status', cell: (x) => html`${statusBadge(x.status)}${x.status === 'approved' ? html`<br><span class="muted small">claim by ${x.claim_by}</span>` : ''}` }, { label: '', cell: act }], { empty: 'No requests yet.' })}
${b.left > 0 && p.company.status === 'active' ? html`<details><summary>Ask for marketing funds</summary>${form(ctx, '/funds', html`<div class="row">${field('Activity', input('title', '', { required: true }))} ${field('Kind', await listChoice(S, 'fund_activities', 'kind', 'event'))}</div>
<div class="row">${field('Date of the activity', input('activity_on', '', { type: 'date', required: true, max: 10 }))} ${field(`Amount (${c})`, input('amount', '', { required: true, max: 20 }))}</div>${field('Plan and expected results', textarea('description', '', { rows: 3, required: true, max: 4000 }))}<p>${button('Ask')}</p>`)}</details>` : html`<p class="muted">${b.budget ? 'No budget left this year.' : 'Your level has no marketing budget.'}</p>`}</section>`,
      });
    });
    r.post('/funds', needPartner('funds', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const b = req.body;
      const kind = await listValue(S, 'fund_activities', b, 'kind');
      const cents = num(b.amount) == null ? null : Math.round(num(b.amount) * 100);
      if (!str(b.title, 200) || !kind.code || !isDay(b.activity_on) || !cents || cents <= 0 || !str(b.description, 4000)) return ctx.redirect('/funds', 'Give the activity, its kind, date, amount and plan.', 'error');
      const left = (await budget(S, p.company, Number(b.activity_on.slice(0, 4)))).left;
      if (cents > left) return ctx.redirect('/funds', `That is more than the budget left (${money(left, await cur())}).`, 'error');
      const row = { company_id: p.company_id, year: Number(b.activity_on.slice(0, 4)), title: str(b.title, 200), kind: kind.code, kind_other: kind.other, activity_on: b.activity_on, amount_cents: cents, description: str(b.description, 4000), status: 'submitted', requested_by: ctx.user.id, created_at: now(), updated_at: now() };
      const id = await db.insert('funds_requests', row);
      await ctx.audit('funds.request', 'funds', id, changes({}, row));
      for (const to of await staffWith(S, 'funds.decide')) await S.mail.queue({ to, template: 'funds.request', vars: { company: p.company.name, what: `a request (${await kindOf(row)})`, amount: money(cents, await cur()), title: row.title } });
      await ctx.redirect('/funds', 'Asked. The partner team decides.');
    });
    r.post('/funds/:id/claim', needPartner('funds', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const got = await parseMultipart(req, { tmpDir: `${S.config.dataDir}/tmp`, maxBytes: 20 * 1048576, maxFiles: 1, allowed: PROOF_TYPES });
      if (!ctx.checkCsrf(got.fields._csrf)) { await dropTemp(got.files); return ctx.redirect('/funds', 'The form was too old. Open the page again.', 'error'); }
      const x = await db.get("SELECT * FROM funds_requests WHERE id = ? AND company_id = ? AND status = 'approved'", [int(req.params.id) ?? 0, ctx.partner.company_id]);
      if (!x) { await dropTemp(got.files); return notFound(ctx); }
      const cents = num(got.fields.amount) == null ? null : Math.round(num(got.fields.amount) * 100);
      if (!cents || cents <= 0 || cents > Number(x.amount_cents)) { await dropTemp(got.files); return ctx.redirect('/funds', 'Claim an amount up to the approved one.', 'error'); }
      if (got.problems.length || !got.files.length) { await dropTemp(got.files); return ctx.redirect('/funds', got.problems.join(' ') || 'Add the proof.', 'error'); }
      const { kept, problems } = await storeFiles(S, got.files, ctx.user.id);
      if (!kept.length) return ctx.redirect('/funds', problems.join(' '), 'error');
      const after = { status: 'proof_sent', claim_cents: cents, proof_file_id: kept[0].id, proof_note: str(got.fields.proof_note, 1000) || null, claimed_at: now(), reason: null, updated_at: now() };
      await db.update('funds_requests', x.id, after);
      await ctx.audit('funds.claim', 'funds', x.id, changes(x, after));
      for (const to of await staffWith(S, 'funds.decide')) await S.mail.queue({ to, template: 'funds.request', vars: { company: ctx.partner.company.name, what: 'a claim', amount: money(cents, await cur()), title: x.title } });
      await ctx.redirect('/funds', 'Claim sent with its proof.');
    });
    r.get('/funds/:id/proof', needPartner('funds'), async (req, res) => proof(req.ctx, await db.get('SELECT * FROM funds_requests WHERE id = ? AND company_id = ?', [int(req.params.id) ?? 0, req.ctx.partner.company_id])));
  },
};
