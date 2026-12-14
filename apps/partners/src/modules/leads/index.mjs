// leads: enquiries from the website passed to partners (design: partners portal, addition 3). .com sends each enquiry
// (POST /api/service/leads, key com); staff can add one by hand. The portal offers it to the best partner: same region or
// country first, then higher level, then products it names (finder.profile, when that module is on), then the fewest open
// leads. The partner accepts within leads.accept_days working days or returns it; after accepting it must make first
// contact within leads.contact_days. Either time running out sends the lead back to the queue and on to the next partner.
import { html, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, input, button, textarea, table as grid, heroSlim, countrySelect, countries } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { needService } from '../../lib/servicekeys.mjs';
import { wantsCsv, today, addDays, parseJson, jsonBody, apiError, countryCode } from '../../lib/web.mjs';
import { csvLink, statusBadge, stats as statTiles, filters } from '../../lib/look.mjs';

export const STATUSES = ['new', 'offered', 'accepted', 'contacted', 'won', 'lost'];
const OPEN = ['offered', 'accepted', 'contacted'];

/** day + n working days (Monday to Friday). */
export function addWorkingDays(day, n) {
  let d = day; let left = n;
  while (left > 0) { d = addDays(d, 1); const w = new Date(`${d}T00:00:00Z`).getUTCDay(); if (w !== 0 && w !== 6) left--; }
  return d;
}

/** The partners a lead may go to, best first. Exported for tests. */
export async function rank(S, lead) {
  const levels = (await S.lists.items('partner_levels')).map((l) => l.code);
  const tried = new Set(parseJson(lead.returned_by, []).map(Number));
  const finder = S.module('finder');
  const open = new Map((await S.db.all(`SELECT offered_to, COUNT(*) AS n FROM leads_leads WHERE status IN ('offered', 'accepted', 'contacted') GROUP BY offered_to`)).map((r) => [Number(r.offered_to), Number(r.n)]));
  const out = [];
  for (const c of await S.module('orgs').companies(S, { status: 'active' })) {
    if (tried.has(c.id)) continue;
    const place = (lead.country && c.countries.includes(lead.country) ? 2 : 0) + (lead.region && c.regions.includes(lead.region) ? 1 : 0);
    const prof = finder?.profile ? await finder.profile(S, c.id) : null;
    const skill = lead.product && prof?.products?.includes(lead.product) ? 1 : 0;
    out.push({ company: c, place, level: levels.indexOf(c.level), skill, open: open.get(c.id) ?? 0 });
  }
  return out.sort((a, b) => b.place - a.place || b.level - a.level || b.skill - a.skill || a.open - b.open || a.company.id - b.company.id);
}

/** Offers a lead to a company (or the best one). Returns the company or null (the lead stays in the queue). */
async function offer(S, lead, company = null, by = null) {
  const to = company ?? (await rank(S, lead)).find((x) => x.place > 0 || !lead.country)?.company ?? null;
  if (!to) return null;
  const days = Number(await S.settings.get('leads.accept_days')) || 2;
  const after = { status: 'offered', offered_to: to.id, offered_at: now(), accept_by: addWorkingDays(today(), days), contact_by: null, updated_at: now() };
  await S.db.update('leads_leads', lead.id, after);
  await S.audit(by, 'lead.offer', 'lead', lead.id, changes(lead, after));
  const team = S.module('team');
  for (const e of team ? await team.emails(S, to.id, ['partner_admin', 'sales']) : []) await S.mail.queue({ to: e, template: 'leads.offered', vars: { company: lead.company_name, until: after.accept_by } });
  return to;
}
/** Takes a lead back from its partner (returned or out of time) and offers it to the next one. */
async function takeBack(S, lead, reason, by = null) {
  const tried = [...new Set([...parseJson(lead.returned_by, []), lead.offered_to].filter(Boolean).map(Number))];
  const back = { status: 'new', offered_to: null, offered_at: null, accept_by: null, contact_by: null, returned_by: JSON.stringify(tried), last_reason: String(reason).slice(0, 500), updated_at: now() };
  await S.db.update('leads_leads', lead.id, back);
  await S.audit(by, 'lead.return', 'lead', lead.id, { from: lead.offered_to, reason });
  if (await S.settings.get('leads.auto_offer')) await offer(S, { ...lead, ...back }, null, by);
}

export const leadsModule = {
  id: 'leads',
  name: 'Leads',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [table('leads_leads', {
      id: 'id', source: "str:20!='manual'", ext_ref: 'str:60', company_name: 'str:200!', contact_name: 'str:200', contact_email: 'str:254', phone: 'str:60', country: 'str:2', region: 'str:60', product: 'str:60', message: 'text',
      status: "str:20!='new'", offered_to: 'ref', offered_at: 'time', accept_by: 'date', contact_by: 'date', contacted_at: 'time', returned_by: 'json', last_reason: 'str:500', outcome_note: 'str:500',
      created_by: 'ref', created_at: 'time!', updated_at: 'time!',
    }, { unique: [['source', 'ext_ref']], indexes: [['status'], ['offered_to', 'status']] })],
  }],
  permissions: staffPermissions([
    { key: 'leads.view', label: 'See every lead', group: 'Partners' },
    { key: 'leads.manage', label: 'Add leads and offer them to partners', group: 'Partners' },
  ]),
  roles: staffRoles({ 'leads.view': ['partner_manager', 'channel_sales', 'readonly'], 'leads.manage': ['partner_manager', 'channel_sales'] }),
  settings: [
    { key: 'leads.accept_days', value: 2, label: 'Working days a partner has to accept a lead', group: 'Leads', type: 'int' },
    { key: 'leads.contact_days', value: 30, label: 'Days after accepting to make first contact', group: 'Leads', type: 'int' },
    { key: 'leads.auto_offer', value: true, label: 'Offer new and returned leads to the best partner straight away', group: 'Leads', type: 'bool' },
  ],
  templates: [{ key: 'leads.offered', label: 'Lead offered (to the partner)', subject: 'A lead for you: {{company}}', body: 'Hello,\n\nA customer enquiry from {{company}} is offered to you. Accept or return it by {{until}}: {{site}}/leads\n' }],
  rank,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/leads', label: 'Leads', icon: 'inbox', group: 'Sell', perm: 'leads.view', order: 21 }]), ...partnerMenu(ctx, [{ href: '/leads', label: 'Leads', icon: 'inbox', group: 'Sell', what: 'leads', order: 21 }])],
  tiles: (ctx) => [
    has(ctx.user, 'leads.view') && { href: '/staff/leads', icon: 'inbox', title: 'Leads', desc: 'Website enquiries and the partners they went to.' },
    ctx.partner && ['partner_admin', 'sales'].includes(ctx.partner.role) && { href: '/leads', icon: 'inbox', title: 'Leads', desc: 'Customer enquiries offered to you.' },
  ].filter(Boolean),
  jobs: [{
    name: 'leads-time', every: 3600000,
    async run(S) {
      const day = today();
      for (const l of await S.db.all("SELECT * FROM leads_leads WHERE status = 'offered' AND accept_by < ?", [day])) await takeBack(S, l, 'Not accepted in time');
      for (const l of await S.db.all("SELECT * FROM leads_leads WHERE status = 'accepted' AND contact_by < ?", [day])) await takeBack(S, l, 'No first contact in time');
      if (await S.settings.get('leads.auto_offer')) for (const l of await S.db.all("SELECT * FROM leads_leads WHERE status = 'new'")) await offer(S, l);
    },
  }],

  routes(r, S) {
    const db = S.db;
    const lead = async (id) => db.get('SELECT * FROM leads_leads WHERE id = ?', [int(id) ?? 0]);
    const cols = (names) => [['Lead', (l) => l.id], ['Company', (l) => l.company_name], ['Contact', (l) => l.contact_name], ['E-mail', (l) => l.contact_email], ['Country', (l) => l.country], ['Region', (l) => l.region], ['Product', (l) => l.product], ['Status', (l) => l.status], ['Partner', (l) => names.get(l.offered_to)], ['Accept by', (l) => l.accept_by], ['Contact by', (l) => l.contact_by], ['Note', (l) => l.outcome_note ?? l.last_reason], ['Received', (l) => l.created_at]];
    const readLead = async (b) => {
      const country = countryCode(b.country, countries());
      const regions = (await S.lists.items('partner_regions')).map((x) => x.code);
      const email = str(b.contact_email ?? b.email, 254).toLowerCase();
      const row = {
        company_name: str(b.company ?? b.company_name, 200), contact_name: str(b.contact_name ?? b.name, 200) || null, contact_email: email && validEmail(email) ? email : null, phone: str(b.phone, 60) || null,
        country, region: regions.includes(String(b.region ?? '')) ? b.region : null, product: str(b.product, 60) || null, message: str(b.message, 5000) || null,
      };
      return row.company_name && (row.contact_email || row.phone) ? row : null;
    };
    const save = async (row, by) => {
      const id = await db.insert('leads_leads', { ...row, status: 'new', returned_by: '[]', created_at: now(), updated_at: now() });
      await S.audit(by, 'lead.create', 'lead', id, changes({}, row));
      const got = await lead(id);
      const to = (await S.settings.get('leads.auto_offer')) ? await offer(S, got, null, by) : null;
      return { id, offered_to: to?.code ?? null };
    };

    // ---------- from .com ----------
    r.post('/api/service/leads', needService(S.config.serviceKeys, 'com'), jsonBody, async (req, res) => {
      const row = await readLead(req.body ?? {});
      if (!row) return apiError(res, 422, 'format', 'company and contact_email (or phone) are needed');
      const ref = str(req.body.ref ?? req.body.id, 60) || null;
      if (ref) { const had = await db.get("SELECT id, status FROM leads_leads WHERE source = 'com' AND ext_ref = ?", [ref]); if (had) return res.json({ id: had.id, status: had.status, duplicate: true }); }
      const got = await save({ ...row, source: 'com', ext_ref: ref }, null);
      res.status(201).json(got);
    });

    // ---------- staff ----------
    r.get(['/staff/leads', '/staff/leads.csv'], need('leads.view'), async (req, res) => {
      const ctx = req.ctx;
      const st = STATUSES.includes(req.query.status) ? req.query.status : '';
      const rows = await db.all(`SELECT * FROM leads_leads${st ? ' WHERE status = ?' : ''} ORDER BY id DESC LIMIT 5000`, st ? [st] : []);
      const all = await S.module('orgs').companies(S);
      const names = new Map(all.map((c) => [c.id, c.name]));
      if (wantsCsv(req)) return sendCsv(res, 'leads', rows, cols(names));
      const manage = has(ctx.user, 'leads.manage');
      const active = all.filter((c) => c.status === 'active').map((c) => ({ value: c.id, label: c.name }));
      const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
      for (const l of await db.all('SELECT status FROM leads_leads')) counts[l.status] = (counts[l.status] ?? 0) + 1;
      render(ctx, {
        title: 'Leads', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Leads'], title: 'Leads', lead: `Partners accept within ${Number(await S.settings.get('leads.accept_days')) || 2} working days and make first contact within ${Number(await S.settings.get('leads.contact_days')) || 30} days; otherwise the lead moves on.` }),
        body: html`${statTiles([['in the queue', counts.new], ['offered', counts.offered], ['with partners', counts.accepted + counts.contacted], ['won', counts.won]])}
${filters('/staff/leads', select('status', [{ value: '', label: 'Any status' }, ...STATUSES.map((s) => ({ value: s, label: s }))], st))}
<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Lead', cell: (l) => html`<strong>${l.company_name}</strong><br><span class="muted small">${[l.contact_name, l.country, l.product].filter(Boolean).join(' · ')}</span>${l.last_reason && l.status === 'new' ? html`<br><span class="muted small">${l.last_reason}</span>` : ''}
${manage && ['new', 'offered'].includes(l.status) ? html`<div>${form(ctx, `/staff/leads/${l.id}/offer`, html`${select('company_id', [{ value: '', label: 'Best match' }, ...active], '')} ${button('Offer', { kind: 'small' })}`, { cls: 'inline' })}</div>` : ''}` },
  { label: 'Status', cell: (l) => html`${statusBadge(l.status)}${names.get(l.offered_to) ? html`<br><span class="small">${names.get(l.offered_to)}</span>` : ''}` }], { empty: 'No leads yet.' })}
${manage ? html`<details><summary>Add a lead</summary>${form(ctx, '/staff/leads', html`<div class="row">${field('Customer company', input('company', '', { required: true }))} ${field('Contact', input('contact_name', ''))} ${field('E-mail', input('contact_email', '', { type: 'email', max: 254 }))}</div>
<div class="row">${field('Country', countrySelect('country', ''))} ${field('Region', select('region', [{ value: '', label: 'Choose…' }, ...(await S.lists.items('partner_regions')).map((x) => ({ value: x.code, label: x.label }))], ''))} ${field('Product', input('product', '', { max: 60 }))}</div>
${field('What they asked', textarea('message', '', { rows: 3, max: 5000 }))}<p>${button('Add')}</p>`)}</details>` : ''}</section>`,
      });
    });
    r.post('/staff/leads', need('leads.manage'), async (req, res) => {
      const ctx = req.ctx;
      const row = await readLead(req.body);
      if (!row) return ctx.redirect('/staff/leads', 'Give the customer company and an e-mail address or phone.', 'error');
      const got = await save({ ...row, source: 'manual', created_by: ctx.user.id }, ctx);
      await ctx.redirect('/staff/leads', got.offered_to ? 'Lead added and offered.' : 'Lead added to the queue: no partner matches yet.');
    });
    r.post('/staff/leads/:id/offer', need('leads.manage'), async (req, res) => {
      const ctx = req.ctx;
      const l = await lead(req.params.id);
      if (!l || !['new', 'offered'].includes(l.status)) return notFound(ctx);
      const company = req.body.company_id ? await S.module('orgs').company(S, req.body.company_id) : null;
      if (req.body.company_id && company?.status !== 'active') return ctx.redirect('/staff/leads', 'Choose an active partner.', 'error');
      const to = await offer(S, l, company, ctx);
      await ctx.redirect('/staff/leads', to ? `Offered to ${to.name}.` : 'No partner matches: it stays in the queue.', to ? 'ok' : 'error');
    });

    // ---------- partner ----------
    const ownLead = async (ctx, id) => db.get('SELECT * FROM leads_leads WHERE id = ? AND offered_to = ?', [int(id) ?? 0, ctx.partner.company_id]);
    r.get(['/leads', '/leads.csv'], needPartner('leads'), async (req, res) => {
      const ctx = req.ctx;
      const rows = await db.all('SELECT * FROM leads_leads WHERE offered_to = ? ORDER BY id DESC', [ctx.partner.company_id]);
      if (wantsCsv(req)) return sendCsv(res, 'leads', rows, cols(new Map()).filter(([h]) => h !== 'Partner'));
      const contactDays = Number(await S.settings.get('leads.contact_days')) || 30;
      const act = (l) => {
        if (l.status === 'offered') return html`${form(ctx, `/leads/${l.id}/accept`, button('Accept', { kind: 'small' }), { cls: 'inline' })} ${form(ctx, `/leads/${l.id}/return`, html`${input('reason', '', { max: 300, placeholder: 'Why (to return it)' })} ${button('Return', { kind: 'secondary small' })}`, { cls: 'inline' })}`;
        if (l.status === 'accepted') return form(ctx, `/leads/${l.id}/contacted`, button('First contact made', { kind: 'small' }), { cls: 'inline' });
        if (l.status === 'contacted') return form(ctx, `/leads/${l.id}/outcome`, html`${input('note', '', { max: 300, placeholder: 'Note' })} ${button('Won', { kind: 'small', name: 'result', value: 'won' })} ${button('Lost', { kind: 'secondary small', name: 'result', value: 'lost' })}`, { cls: 'inline' });
        return l.outcome_note ?? '';
      };
      render(ctx, {
        title: 'Leads', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Leads'], title: 'Leads', lead: `Customer enquiries offered to ${ctx.partner.company.name}. Accept or return each by its date; after accepting, make first contact within ${contactDays} days.` }),
        body: html`<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Customer', cell: (l) => html`<strong>${l.company_name}</strong><br><span class="muted small">${l.status === 'offered' ? [l.country, l.product].filter(Boolean).join(' · ') : [l.contact_name, l.contact_email, l.phone].filter(Boolean).join(' · ')}</span>${l.message && l.status !== 'offered' ? html`<br><span class="small">${l.message}</span>` : ''}<div>${act(l)}</div>` },
  { label: 'Status', cell: (l) => html`${statusBadge(l.status)}${l.status === 'offered' || l.status === 'accepted' ? html`<br><span class="muted small">by ${l.status === 'offered' ? l.accept_by : l.contact_by}</span>` : ''}` }], { empty: 'No leads for you yet.' })}</section>`,
      });
    });
    const step = (path, from, fn) => r.post(`/leads/:id/${path}`, needPartner('leads', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const l = await ownLead(ctx, req.params.id);
      if (!l || l.status !== from) return notFound(ctx);
      await fn(ctx, l, req.body);
    });
    step('accept', 'offered', async (ctx, l) => {
      const after = { status: 'accepted', contact_by: addDays(today(), Number(await S.settings.get('leads.contact_days')) || 30), updated_at: now() };
      await db.update('leads_leads', l.id, after);
      await ctx.audit('lead.accept', 'lead', l.id, changes(l, after));
      await ctx.redirect('/leads', 'Accepted: the contact details are below.');
    });
    step('return', 'offered', async (ctx, l, b) => {
      await takeBack(S, l, str(b.reason, 300) || 'Returned by the partner', ctx);
      await ctx.redirect('/leads', 'Returned.');
    });
    step('contacted', 'accepted', async (ctx, l) => {
      const after = { status: 'contacted', contacted_at: now(), contact_by: null, updated_at: now() };
      await db.update('leads_leads', l.id, after);
      await ctx.audit('lead.contacted', 'lead', l.id, changes(l, after));
      await ctx.redirect('/leads', 'Noted. Register a deal when it is real.');
    });
    step('outcome', 'contacted', async (ctx, l, b) => {
      const after = { status: b.result === 'won' ? 'won' : 'lost', outcome_note: str(b.note, 500) || null, updated_at: now() };
      await db.update('leads_leads', l.id, after);
      await ctx.audit(`lead.${after.status}`, 'lead', l.id, changes(l, after));
      await S.events.emit(`lead.${after.status}`, { lead_id: l.id, company_id: l.offered_to });
      await ctx.redirect('/leads', after.status === 'won' ? 'Well done.' : 'Marked lost.');
    });
  },
};
