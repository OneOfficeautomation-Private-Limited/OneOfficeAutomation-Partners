// onboarding: applications to become a partner (plan 5.2 #3). They come from oneofficeautomation.com's Apply form
// (POST /api/onboarding/applications, API 2.2) or are added by hand. The partner team reviews them, ticks the checklist
// (items are data: the list onboarding_checklist), may start onboarding (the company is made and its lead contact
// invited), and approves with a starting level (the company becomes active) or declines with a reason. The partner
// agreement (text and version kept here) is accepted by the company's partner admin; each acceptance is recorded.
import { createHash } from 'node:crypto';
import { html, field, select, textBlock, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, input, button, textarea, table as grid, when, heroSlim, countries, countryName, countrySelect, checkbox } from '@ooa-portals/portal-core/ui.mjs';
import { needService } from '../../lib/servicekeys.mjs';
import { listState, sqlPage, sqlCounts, filterGroup, listPage, cell } from '../../lib/listpage.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, staffMenu, partnerCan } from '../../lib/people.mjs';
import { wantsCsv, apiError, jsonBody, listChoice, listValue, listLabel, urlOk, staffWith, countryCode } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters } from '../../lib/look.mjs';

const STATUSES = ['new', 'review', 'onboarding', 'approved', 'declined'];
const OPEN = ['new', 'review', 'onboarding'];
const COM_STAGE = { submitted: 'new', review: 'review', approved: 'approved', rejected: 'declined' };
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const DEFAULT_AGREEMENT = { version: '', text: '' };

async function agreement(S) { return { ...DEFAULT_AGREEMENT, ...((await S.settings.get('onboarding.agreement')) ?? {}) }; }

/** Maps an application's partner type text to the list (or Other). */
async function typeOf(S, text) {
  const t = String(text ?? '').trim();
  if (!t) return { type: null, type_other: null };
  const hit = (await S.lists.items('partner_types', { all: true })).find((i) => i.code === t.toLowerCase() || i.label.toLowerCase() === t.toLowerCase());
  return hit && hit.code !== 'other' ? { type: hit.code, type_other: null } : { type: 'other', type_other: t.slice(0, 100) };
}
function countryOf(text) {
  const t = String(text ?? '').trim();
  // .com forwards the country as free text ("India"); keep it as given and add the code when it names a country
  return { country: countryCode(t, countries()), country_text: t.slice(0, 100) || null };
}

async function addApplication(S, a, by) {
  const row = {
    ref: a.ref ?? null, source: a.source, company_name: str(a.company, 200), website: urlOk(a.website) ? a.website || null : null, ...countryOf(a.country), ...(await typeOf(S, a.type)),
    contact_name: str(a.contact?.name ?? '', 200) || null, contact_email: str(a.contact?.email ?? '', 254).toLowerCase() || null, contact_phone: str(a.contact?.phone ?? '', 50) || null,
    message: str(a.message ?? '', 5000) || null, submitted_at: a.submitted_at ? String(a.submitted_at).slice(0, 19).replace('T', ' ') : now(), status: a.status ?? 'new',
    company_id: a.company_id ?? null, created_at: now(), updated_at: now(),
  };
  const id = await S.db.insert('onboarding_applications', row);
  await S.audit(by, 'application.create', 'application', id, changes({}, row));
  await S.events.emit('application.received', { application_id: id, company: row.company_name, source: row.source });
  if (row.status === 'new') for (const to of await staffWith(S, 'onboarding.manage')) await S.mail.queue({ to, template: 'onboarding.received', vars: { company: row.company_name, contact: row.contact_name ?? '', id } });
  return id;
}

export const onboardingModule = {
  id: 'onboarding',
  name: 'Partner applications',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      table('onboarding_applications', {
        id: 'id', ref: 'str:60', source: "str:20!='staff'", company_name: 'str:200!', website: 'str:300', country: 'str:2', country_text: 'str:100', type: 'str:60', type_other: 'str:100',
        contact_name: 'str:200', contact_email: 'str:254', contact_phone: 'str:50', message: 'text', submitted_at: 'time!', status: "str:20!='new'", reason: 'str:500',
        level: 'str:60', company_id: 'ref', decided_by: 'ref', decided_at: 'time', created_at: 'time!', updated_at: 'time!',
      }, { unique: [['ref']], indexes: [['status'], ['company_id']] }),
      table('onboarding_checklists', { id: 'id', application_id: 'ref!', item: 'str:60!', done: 'bool!', done_by: 'ref', done_at: 'time', note: 'str:300' }, { unique: [['application_id', 'item']] }),
      table('onboarding_agreements', {
        id: 'id', company_id: 'ref!', version: 'str:40!', text_sha256: 'str:64!', text: 'text!', accepted_by: 'ref!', accepted_name: 'str:200', accepted_email: 'str:254', accepted_at: 'time!', ip: 'str:64',
      }, { indexes: [['company_id']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'onboarding.view', label: 'See partner applications', group: 'Partners' },
    { key: 'onboarding.manage', label: 'Review, approve and decline partner applications; change the partner agreement', group: 'Partners' },
  ]),
  roles: staffRoles({ 'onboarding.view': ['partner_manager', 'channel_sales', 'readonly'], 'onboarding.manage': ['partner_manager'] }),
  lists: [
    { name: 'onboarding_checklist', label: 'Onboarding checklist', help: 'The steps of onboarding a new partner, in order.', items: [{ code: 'agreement', label: 'Partner agreement accepted' }, { code: 'training', label: 'Partner training completed' }, { code: 'sandbox', label: 'Sandbox environment issued' }] },
  ],
  templates: [
    { key: 'onboarding.received', label: 'New partner application (to the partner team)', subject: 'Partner application: {{company}}', body: 'A new partner application from {{company}} ({{contact}}).\nReview it: {{site}}/staff/applications/{{id}}\n' },
    { key: 'onboarding.declined', label: 'Partner application declined', subject: 'Your partner application: {{company}}', body: 'Hello {{name}},\n\nThank you for applying to become a ONEOFFICEAUTOMATION partner. We cannot approve the application of {{company}} at this time.\n{{reason}}\n' },
  ],
  setupLinks: () => [{ group: 'Partners', href: '/staff/agreement', label: 'Partner agreement', perm: 'onboarding.manage', icon: 'document' }],
  menu: (ctx) => staffMenu(ctx, [{ href: '/staff/applications', label: 'Applications', icon: 'inbox', group: 'Partners', perm: 'onboarding.view', order: 19 }]),
  async tiles(ctx) {
    const out = [];
    if (has(ctx.user, 'onboarding.view')) out.push({ href: '/staff/applications', icon: 'inbox', title: 'Applications', desc: 'New partners from the Apply form: review, checklist, approval.' });
    if (ctx.partner && partnerCan(ctx.partner, 'agreement')) {
      const a = await agreement(ctx.S);
      const done = a.version && (await ctx.S.db.get('SELECT id FROM onboarding_agreements WHERE company_id = ? AND version = ?', [ctx.partner.company_id, a.version]));
      if (a.version) out.push({ href: '/agreement', icon: 'document', title: 'Partner agreement', desc: done ? `Version ${a.version} accepted.` : `Version ${a.version} waits for your acceptance.` });
    }
    return out;
  },

  async importFrom(S, data, by) {
    const ids = [];
    const orgs = S.module('orgs');
    for (const l of data.leads ?? []) {
      if (l.kind && l.kind !== 'partner') continue;
      const ref = String(l.id);
      if (!(await S.db.get('SELECT id FROM onboarding_applications WHERE ref = ?', [ref]))) {
        let p = l.payload;
        if (typeof p === 'string') { try { p = JSON.parse(p); } catch { p = {}; } }
        p = p ?? {};
        const org = (data.partner_orgs ?? []).find((o) => String(o.lead_id ?? '') === ref);
        const company = org ? await orgs.companyByComId(S, String(org.id)) : null;
        await addApplication(S, {
          ref, source: 'import', company: p.pc || p.pn || 'Unknown company', country: p.pk, type: p.pt === 'Not sure yet' ? '' : p.pt, message: p.pm,
          contact: { name: p.pn, email: p.pe }, submitted_at: l.created_at, status: COM_STAGE[l.stage] ?? (company ? 'approved' : 'new'), company_id: company?.id ?? null,
        }, by);
      }
      ids.push(ref);
    }
    return { counts: { applications: ids.length }, ids };
  },

  async companyPanels(ctx, company) {
    if (!has(ctx.user, 'onboarding.view')) return null;
    const S = ctx.S;
    const apps = await S.db.all('SELECT * FROM onboarding_applications WHERE company_id = ? ORDER BY id', [company.id]);
    const acc = await S.db.all('SELECT * FROM onboarding_agreements WHERE company_id = ? ORDER BY id DESC', [company.id]);
    return html`<section class="card"><h2>Application and agreement</h2>
${apps.length ? html`<p>${apps.map((a) => html`<a href="/staff/applications/${a.id}">Application ${a.id}</a> ${statusBadge(a.status)} `)}</p>` : html`<p class="muted">No application.</p>`}
${grid(acc, [{ label: 'Agreement version', cell: (a) => a.version }, { label: 'Accepted by', cell: (a) => `${a.accepted_name ?? ''} (${a.accepted_email ?? ''})` }, { label: 'When', cell: (a) => when(ctx, a.accepted_at) }], { empty: 'The agreement is not accepted yet.' })}</section>`;
  },
  async ownCompanyPanels(ctx, company) {
    const S = ctx.S;
    const a = await agreement(S);
    if (!a.version) return null;
    const got = await S.db.get('SELECT * FROM onboarding_agreements WHERE company_id = ? AND version = ? ORDER BY id DESC LIMIT 1', [company.id, a.version]);
    return html`<section class="card"><h2>Partner agreement</h2>${got ? html`<p>Version ${a.version} accepted by ${got.accepted_name} on ${when(ctx, got.accepted_at)}.</p>` : html`<p>Version ${a.version} is not accepted yet. ${partnerCan(ctx.partner, 'agreement') ? html`<a href="/agreement">Read and accept it</a>.` : 'Your partner admin accepts it.'}</p>`}</section>`;
  },

  routes(r, S) {
    const db = S.db;
    const orgs = () => S.module('orgs');

    // ---------- from .com's Apply form (API 2.2) ----------
    r.post('/api/onboarding/applications', needService(S.config.serviceKeys, 'com'), jsonBody, async (req, res) => {
      const b = req.body ?? {};
      const ref = str(b.ref, 60);
      if (!ref) return apiError(res, 422, 'ref', 'Give ref (the lead id on oneofficeautomation.com).');
      const have = await db.get('SELECT id FROM onboarding_applications WHERE ref = ?', [ref]);
      if (have) return res.status(200).json({ id: have.id });
      if (!str(b.company, 200)) return apiError(res, 422, 'company', 'Give the company.');
      if (!validEmail(str(b.contact?.email, 254).toLowerCase())) return apiError(res, 422, 'contact', 'Give contact.email.');
      if (b.website && !urlOk(String(b.website))) return apiError(res, 422, 'website', 'The website must start with https://.');
      const id = await addApplication(S, { ...b, ref, source: 'com', website: b.website ? String(b.website).slice(0, 300) : null }, { ip: req.ip, user: null });
      res.status(201).json({ id });
    });

    // ---------- staff ----------
    // The list (page kit, look A): search, status / source / country filters, sort, grouped by status, numbered, paged in SQL.
    r.get(['/staff/applications', '/staff/applications.csv'], need('onboarding.view'), async (req, res) => {
      const ctx = req.ctx;
      const STATUS = STATUSES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }));
      const sources = (await db.all("SELECT DISTINCT source AS v FROM onboarding_applications WHERE source IS NOT NULL AND source <> '' ORDER BY source")).map((x) => x.v);
      const countryCodes = (await db.all("SELECT DISTINCT country AS v FROM onboarding_applications WHERE country IS NOT NULL AND country <> '' ORDER BY country")).map((x) => x.v);
      const filters = [
        { name: 'status', label: 'Status', options: STATUS },
        { name: 'source', label: 'Source', options: sources.map((s) => ({ value: s, label: s })) },
        { name: 'country', label: 'Country', options: countryCodes.map((c) => ({ value: c, label: countryName(c) || c })) },
      ];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'new', label: 'Newest first' }, { value: 'old', label: 'Oldest first' }, { value: 'company', label: 'Company' }] };
      const ORDER = { new: 'submitted_at DESC, id DESC', old: 'submitted_at, id', company: 'company_name, id' };
      const state = listState(req.query, { filters, sort });
      const q = str(state.q, 100).toLowerCase().replace(/[%_\\]/g, '');
      const where = ['1 = 1']; const args = [];
      if (q) { where.push('(LOWER(company_name) LIKE ? OR LOWER(contact_name) LIKE ? OR LOWER(contact_email) LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
      if (state.filters.source) { where.push('source = ?'); args.push(state.filters.source); }
      if (state.filters.country) { where.push('country = ?'); args.push(state.filters.country); }
      const counts = await sqlCounts(db, { from: 'onboarding_applications', where, params: args, col: 'status' });
      if (state.filters.status) { where.push('status = ?'); args.push(state.filters.status); }
      if (wantsCsv(req)) {
        const rows = await db.all(`SELECT * FROM onboarding_applications WHERE ${where.join(' AND ')} ORDER BY ${ORDER[state.sort]} LIMIT 20000`, args);
        return sendCsv(res, 'partner-applications', rows, [['Id', (a) => a.id], ['Ref', (a) => a.ref], ['Source', (a) => a.source], ['Company', (a) => a.company_name], ['Country', (a) => a.country ?? a.country_text],
          ['Type', (a) => (a.type === 'other' ? a.type_other : a.type)], ['Contact', (a) => a.contact_name], ['E-mail', (a) => a.contact_email], ['Status', (a) => a.status], ['Submitted', (a) => a.submitted_at], ['Reason', (a) => a.reason]]);
      }
      const result = await sqlPage(db, { from: 'onboarding_applications', where, params: args, order: ORDER[state.sort], state });
      render(ctx, {
        title: 'Applications', wide: true,
        body: listPage(ctx, {
          base: '/staff/applications', eyebrow: 'Partners', title: 'Partner applications', intro: 'From the Apply form on oneofficeautomation.com, or added by hand.',
          badges: [`${(counts.new ?? 0) + (counts.review ?? 0)} to look at`],
          actions: cell(html`${has(ctx.user, 'onboarding.manage') ? html`<a class="btn" href="/staff/applications/new">Add one by hand</a> ` : ''}${csvLink(ctx)}`),
          search: { placeholder: 'Company, contact or e-mail' }, filters, sort, state, result,
          groups: [filterGroup('/staff/applications', req.query, state, { label: 'Status', name: 'status', options: STATUS, counts })], groupsLabel: 'Status',
          columns: [
            { key: 'company_name', label: 'Company', width: 24, href: (a) => `/staff/applications/${a.id}` },
            { key: 'country', label: 'Country', width: 12, html: (a) => cell(a.country ? countryName(a.country) : a.country_text ?? '') },
            { key: 'contact', label: 'Contact', width: 26, cls: 'wrap', html: (a) => cell(html`${a.contact_name ?? ''} <span class="muted small">${a.contact_email ?? ''}</span>`) },
            { key: 'source', label: 'Source', width: 10 },
            { key: 'status', label: 'Status', width: 10, html: (a) => cell(statusBadge(a.status)) },
            { key: 'submitted_at', label: 'Submitted', width: 12, html: (a) => cell(when(ctx, a.submitted_at)) },
          ],
          empty: { title: 'No applications.' },
        }),
      });
    });

    r.get('/staff/applications/new', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      render(ctx, {
        title: 'Add an application', hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/applications', 'Applications'], 'Add'], title: 'Add an application by hand' }),
        body: html`<section class="card">${form(ctx, '/staff/applications/new', html`<div class="row">${field('Company', input('company', '', { required: true }))} ${field('Website', input('website', '', { type: 'url', max: 300, placeholder: 'https://' }))}</div>
<div class="row">${field('Country', countrySelect('country', ''))} ${field('Partner type', await listChoice(S, 'partner_types', 'type', ''))}</div>
<div class="row">${field('Contact name', input('contact_name', '', { required: true }))} ${field('Contact e-mail', input('contact_email', '', { type: 'email', required: true, max: 254 }))} ${field('Phone', input('contact_phone', '', { max: 50 }))}</div>
${field('About the business', textarea('message', '', { rows: 4, max: 5000 }))}<p>${button('Add')}</p>`)}</section>`,
      });
    });
    r.post('/staff/applications/new', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      const b = req.body;
      const email = str(b.contact_email, 254).toLowerCase();
      if (!str(b.company, 200) || !validEmail(email)) return ctx.redirect('/staff/applications/new', 'Give the company and a valid contact e-mail.', 'error');
      if (!urlOk(str(b.website, 300))) return ctx.redirect('/staff/applications/new', 'The website must start with https://.', 'error');
      const t = await listValue(S, 'partner_types', b, 'type');
      const id = await addApplication(S, { source: 'staff', company: b.company, website: str(b.website, 300), country: str(b.country, 2), type: t.code === 'other' ? t.other ?? 'other' : t.code, message: b.message, contact: { name: b.contact_name, email, phone: b.contact_phone } }, ctx);
      await ctx.redirect(`/staff/applications/${id}`, 'Application added.');
    });

    const getApp = async (id) => db.get('SELECT * FROM onboarding_applications WHERE id = ?', [int(id) ?? 0]);
    r.get('/staff/applications/:id', need('onboarding.view'), async (req, res) => {
      const ctx = req.ctx;
      const a = await getApp(req.params.id);
      if (!a) return notFound(ctx);
      const manage = has(ctx.user, 'onboarding.manage') && OPEN.includes(a.status);
      const items = await S.lists.items('onboarding_checklist');
      const ticks = new Map((await db.all('SELECT * FROM onboarding_checklists WHERE application_id = ?', [a.id])).map((t) => [t.item, t]));
      const done = items.filter((i) => Number(ticks.get(i.code)?.done) === 1).length;
      const levels = await S.lists.items('partner_levels');
      const company = a.company_id ? await orgs().company(S, a.company_id) : null;
      render(ctx, {
        title: a.company_name, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/applications', 'Applications'], a.company_name], title: a.company_name, meta: html`${statusBadge(a.status)} <span>${a.source}</span>${a.ref ? html` <span class="mono">${a.ref}</span>` : ''}` }),
        body: html`<div class="split"><div class="main">
<section class="card"><h2>Application</h2><dl class="kv"><dt>Company</dt><dd>${a.company_name}</dd><dt>Website</dt><dd>${a.website ?? ''}</dd>
<dt>Country</dt><dd>${a.country ? countryName(a.country) : a.country_text ?? ''}</dd><dt>Partner type</dt><dd>${await listLabel(S, 'partner_types', a.type, a.type_other)}</dd>
<dt>Contact</dt><dd>${a.contact_name ?? ''} ${a.contact_email ?? ''} ${a.contact_phone ?? ''}</dd><dt>Submitted</dt><dd>${when(ctx, a.submitted_at)}</dd>
${a.reason ? html`<dt>Reason</dt><dd>${a.reason}</dd>` : ''}${company ? html`<dt>Company</dt><dd><a href="/staff/companies/${company.id}">${company.name}</a> ${statusBadge(company.status)}</dd>` : ''}</dl>
${a.message ? html`<div class="prose">${textBlock(a.message)}</div>` : ''}</section>
<section class="card"><h2>Checklist (${done} of ${items.length})</h2>${grid(items, [
  { label: 'Step', cell: (i) => i.label },
  { label: 'Done', cell: (i) => { const t = ticks.get(i.code); return Number(t?.done) === 1 ? html`${statusBadge('done')} <span class="muted small">${when(ctx, t.done_at)}</span>` : ''; } },
  { label: '', cell: (i) => (manage ? form(ctx, `/staff/applications/${a.id}/checklist`, html`<input type="hidden" name="item" value="${i.code}"><input type="hidden" name="done" value="${Number(ticks.get(i.code)?.done) === 1 ? '0' : '1'}">${button(Number(ticks.get(i.code)?.done) === 1 ? 'Undo' : 'Mark done', { kind: 'secondary small' })}`, { cls: 'inline' }) : '') },
])}</section>
</div><aside class="side">
${manage ? html`
${a.status === 'new' ? html`<section class="card">${form(ctx, `/staff/applications/${a.id}/review`, html`<p>${button('Start the review', { kind: 'secondary' })}</p>`)}</section>` : ''}
${a.status !== 'onboarding' ? html`<section class="card"><h2>Start onboarding</h2><p class="small">Makes the company (status onboarding) and invites the contact as its partner admin, so they can accept the agreement.</p>${form(ctx, `/staff/applications/${a.id}/onboard`, html`${field('Starting level', select('level', levels.map((l) => ({ value: l.code, label: l.label })), a.level ?? levels[0]?.code))}<p>${button('Start onboarding', { kind: 'secondary' })}</p>`)}</section>` : ''}
<section class="card"><h2>Approve</h2><p class="small">The company becomes active${a.company_id ? '' : ' (it is made now)'} and the contact is invited as its partner admin.${done < items.length ? html` <strong>${items.length - done} checklist step(s) are open.</strong>` : ''}</p>
${form(ctx, `/staff/applications/${a.id}/approve`, html`${field('Starting level', select('level', levels.map((l) => ({ value: l.code, label: l.label })), a.level ?? levels[0]?.code))}<p>${button('Approve')}</p>`)}</section>
<section class="card"><h2>Decline</h2>${form(ctx, `/staff/applications/${a.id}/decline`, html`${field('Reason (sent to the contact)', textarea('reason', '', { rows: 3, required: true, max: 500 }))}${checkbox('notify', true, 'E-mail the contact')}<p>${button('Decline', { kind: 'secondary' })}</p>`)}</section>` : ''}
</aside></div>`,
      });
    });

    r.post('/staff/applications/:id/checklist', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      const a = await getApp(req.params.id);
      const item = str(req.body.item, 60);
      if (!a || !(await S.lists.items('onboarding_checklist', { all: true })).some((i) => i.code === item)) return notFound(ctx);
      const done = req.body.done === '1' ? 1 : 0;
      const before = await db.get('SELECT * FROM onboarding_checklists WHERE application_id = ? AND item = ?', [a.id, item]);
      const after = { done, done_by: done ? ctx.user.id : null, done_at: done ? now() : null };
      await db.upsert('onboarding_checklists', { application_id: a.id, item }, after);
      await ctx.audit('application.checklist', 'application', a.id, { item, ...changes({ done: before?.done ?? 0 }, { done }) });
      await ctx.redirect(`/staff/applications/${a.id}`, 'Checklist saved.');
    });
    const setApp = async (ctx, a, after, action) => {
      await db.update('onboarding_applications', a.id, { ...after, updated_at: now() });
      await ctx.audit(action, 'application', a.id, changes(a, after));
    };
    r.post('/staff/applications/:id/review', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      const a = await getApp(req.params.id);
      if (!a || a.status !== 'new') return notFound(ctx);
      await setApp(ctx, a, { status: 'review' }, 'application.review');
      await ctx.redirect(`/staff/applications/${a.id}`, 'In review.');
    });
    const levelFrom = async (body) => { const l = str(body.level, 60); return (await S.lists.items('partner_levels')).some((x) => x.code === l) ? l : null; };
    const contactOf = (a) => ({ email: a.contact_email, name: a.contact_name });
    /** Makes the company of an application when it has none yet. */
    const ensureCompany = async (ctx, a, status, level) => {
      if (a.company_id && (await orgs().company(S, a.company_id))) return orgs().company(S, a.company_id);
      const id = await orgs().createCompany(S, { name: a.company_name, website: a.website, countries: a.country ? [a.country] : [], type: a.type, type_other: a.type_other, level, status }, ctx);
      await setApp(ctx, a, { company_id: id }, 'application.company');
      a.company_id = id;
      return orgs().company(S, id);
    };
    r.post('/staff/applications/:id/onboard', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      const a = await getApp(req.params.id);
      if (!a || !['new', 'review'].includes(a.status)) return notFound(ctx);
      const level = await levelFrom(req.body);
      try {
        let c = await ensureCompany(ctx, a, 'onboarding', level);
        if (c.status === 'applied' || c.status === 'ended') c = await orgs().setStatus(S, c.id, 'onboarding', ctx, `Application ${a.id}`);
        await setApp(ctx, { ...a, company_id: c.id }, { status: 'onboarding', level }, 'application.onboarding');
        await S.events.emit('onboarding.started', { application_id: a.id, company: c, contact: contactOf(a), by: ctx });
      } catch (e) { return ctx.redirect(`/staff/applications/${a.id}`, e.message, 'error'); }
      await ctx.redirect(`/staff/applications/${a.id}`, 'Onboarding started; the contact is invited.');
    });
    r.post('/staff/applications/:id/approve', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      const a = await getApp(req.params.id);
      if (!a || !OPEN.includes(a.status)) return notFound(ctx);
      const level = await levelFrom(req.body);
      let c;
      try {
        c = await ensureCompany(ctx, a, 'applied', level);
        if (level && c.level !== level) c = await orgs().setLevel(S, c.id, level, ctx, `Starting level (application ${a.id})`);
        if (c.status !== 'active') c = await orgs().setStatus(S, c.id, 'active', ctx, `Application ${a.id} approved`);
      } catch (e) { return ctx.redirect(`/staff/applications/${a.id}`, e.message, 'error'); }
      await setApp(ctx, { ...a, company_id: c.id }, { status: 'approved', level, decided_by: ctx.user.id, decided_at: now() }, 'application.approve');
      await S.events.emit('onboarding.approved', { application_id: a.id, company: c, contact: contactOf(a), by: ctx });
      await ctx.redirect(`/staff/applications/${a.id}`, `Approved: ${c.name} is active and the contact is invited.`);
    });
    r.post('/staff/applications/:id/decline', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      const a = await getApp(req.params.id);
      if (!a || !OPEN.includes(a.status)) return notFound(ctx);
      const reason = str(req.body.reason, 500);
      if (!reason) return ctx.redirect(`/staff/applications/${a.id}`, 'Give a reason.', 'error');
      await setApp(ctx, a, { status: 'declined', reason, decided_by: ctx.user.id, decided_at: now() }, 'application.decline');
      if (checked(req.body.notify) && a.contact_email) await S.mail.queue({ to: a.contact_email, template: 'onboarding.declined', vars: { name: a.contact_name ?? '', company: a.company_name, reason } });
      await S.events.emit('onboarding.declined', { application_id: a.id, company: a.company_name, reason });
      await ctx.redirect(`/staff/applications/${a.id}`, 'Declined.');
    });

    // the agreement text and its version
    r.get('/staff/agreement', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      const a = await agreement(S);
      const n = a.version ? Number((await db.get('SELECT COUNT(*) AS n FROM onboarding_agreements WHERE version = ?', [a.version])).n) : 0;
      render(ctx, {
        title: 'Partner agreement', hero: heroSlim({ crumbs: [['/', 'Home'], ['/admin', 'Setup'], 'Partner agreement'], title: 'Partner agreement', lead: 'A new version asks every partner admin to accept again.' }),
        body: html`<section class="card">${a.version ? html`<p>Version <strong>${a.version}</strong>, accepted by ${n} compan${n === 1 ? 'y' : 'ies'}.</p>` : html`<p class="muted">No agreement yet.</p>`}
${form(ctx, '/staff/agreement', html`${field('Version', input('version', a.version, { required: true, max: 40, placeholder: 'for example 2026-12' }))}${field('Text', textarea('text', a.text, { rows: 16, required: true, max: 200000 }))}<p>${button('Save')}</p>`)}</section>`,
      });
    });
    r.post('/staff/agreement', need('onboarding.manage'), async (req, res) => {
      const ctx = req.ctx;
      const before = await agreement(S);
      const after = { version: str(req.body.version, 40), text: typeof req.body.text === 'string' ? req.body.text.slice(0, 200000) : '' };
      if (!after.version || !after.text.trim()) return ctx.redirect('/staff/agreement', 'Give the version and the text.', 'error');
      if (after.version === before.version && after.text !== before.text) return ctx.redirect('/staff/agreement', 'The text changed: give it a new version.', 'error');
      await S.settings.set('onboarding.agreement', after);
      await ctx.audit('agreement.update', 'agreement', after.version, { version: changes({ v: before.version }, { v: after.version }).v ?? null, text_sha256: { before: before.text ? sha(before.text) : null, after: sha(after.text) } });
      await ctx.redirect('/staff/agreement', 'Saved.');
    });

    // ---------- the partner admin accepts the agreement ----------
    r.get('/agreement', needPartner('agreement'), async (req, res) => {
      const ctx = req.ctx;
      const a = await agreement(S);
      const got = a.version ? await db.get('SELECT * FROM onboarding_agreements WHERE company_id = ? AND version = ? ORDER BY id DESC LIMIT 1', [ctx.partner.company_id, a.version]) : null;
      render(ctx, {
        title: 'Partner agreement', hero: heroSlim({ crumbs: [['/', 'Home'], 'Partner agreement'], title: 'Partner agreement', lead: a.version ? `Version ${a.version}` : 'No agreement yet.' }),
        body: a.version ? html`<section class="card"><div class="prose">${textBlock(a.text)}</div></section>
<section class="card">${got ? html`<p>${statusBadge('accepted')} by ${got.accepted_name} on ${when(ctx, got.accepted_at)}.</p>` : form(ctx, '/agreement', html`<input type="hidden" name="version" value="${a.version}">${checkbox('accept', false, `I accept this agreement for ${ctx.partner.company.name}`)}<p>${button('Accept')}</p>`)}</section>` : html`<p class="muted">The partner team has not published an agreement yet.</p>`,
      });
    });
    r.post('/agreement', needPartner('agreement'), async (req, res) => {
      const ctx = req.ctx;
      const a = await agreement(S);
      if (!a.version || req.body.version !== a.version) return ctx.redirect('/agreement', 'The agreement changed. Read it again.', 'error');
      if (!checked(req.body.accept)) return ctx.redirect('/agreement', 'Tick the box to accept.', 'error');
      const cid = ctx.partner.company_id;
      if (!(await db.get('SELECT id FROM onboarding_agreements WHERE company_id = ? AND version = ?', [cid, a.version]))) {
        const row = { company_id: cid, version: a.version, text_sha256: sha(a.text), text: a.text, accepted_by: ctx.user.id, accepted_name: ctx.user.name, accepted_email: ctx.user.email, accepted_at: now(), ip: ctx.ip ?? null };
        const id = await db.insert('onboarding_agreements', row);
        await ctx.audit('agreement.accept', 'company', cid, { acceptance: id, version: a.version, text_sha256: row.text_sha256 });
        // tick "agreement" on the company's open application
        const app = await db.get(`SELECT id FROM onboarding_applications WHERE company_id = ? AND status IN ('new', 'review', 'onboarding') ORDER BY id DESC LIMIT 1`, [cid]);
        if (app && (await S.lists.items('onboarding_checklist')).some((i) => i.code === 'agreement')) {
          await db.upsert('onboarding_checklists', { application_id: app.id, item: 'agreement' }, { done: 1, done_by: ctx.user.id, done_at: now(), note: `Version ${a.version}` });
          await ctx.audit('application.checklist', 'application', app.id, { item: 'agreement', done: { before: 0, after: 1 } });
        }
        await S.events.emit('agreement.accepted', { company_id: cid, version: a.version });
      }
      await ctx.redirect('/agreement', 'Thank you: the agreement is accepted.');
    });
  },
};
