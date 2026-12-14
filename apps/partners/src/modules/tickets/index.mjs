// tickets: partners raise and follow support tickets for their customers (design: partners portal, addition 8). The
// tickets live on the support portal; this module calls its API (/api/v1, OpenAPI on support.) with the key of a
// partner desk account (SUPPORT_API_KEY, only in the settings file). Each ticket names the partner and the customer; when
// staff have matched the customer to its support organisation it is raised for that organisation. A partner sees only
// the tickets it raised, and only the replies that are not internal notes.
import { html, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, heroSlim, when } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, callService } from '../../lib/web.mjs';
import { csvLink, statusBadge } from '../../lib/look.mjs';

const CLOSED = ['resolved', 'closed'];
const api = (S, p, opts = {}) => callService(S, `${S.config.links.support}/api/v1${p}`, { key: S.config.supportKey, ...opts });

/** Refreshes the state of open tickets from the support portal (at most every 10 minutes each). */
async function refresh(S, rows) {
  if (!S.config.supportKey) return;
  const old = new Date(Date.now() - 600000).toISOString().slice(0, 19).replace('T', ' ');
  for (const t of rows.filter((x) => x.number && !CLOSED.includes(x.status_cat) && (!x.synced_at || x.synced_at < old))) {
    const got = await api(S, `/tickets/${encodeURIComponent(t.number)}`);
    if (got.status !== 200 || !got.body) continue;
    const after = { status_label: String(got.body.status_label ?? got.body.status ?? '').slice(0, 60), status_cat: String(got.body.status_category ?? '').slice(0, 20), synced_at: now() };
    await S.db.update('tickets_tickets', t.id, after);
    Object.assign(t, after);
  }
}

export const ticketsModule = {
  id: 'tickets',
  name: 'Support tickets for customers',
  depends: ['orgs', 'customers'],
  migrations: [{
    id: '001',
    tables: [
      table('tickets_tickets', {
        id: 'id', company_id: 'ref!', customer_id: 'ref', customer_name: 'str:200!', subject: 'str:200!', number: 'str:30', support_org_id: 'int', status_label: 'str:60', status_cat: 'str:20',
        problem: 'str:300', raised_by: 'ref', synced_at: 'time', created_at: 'time!', updated_at: 'time!',
      }, { indexes: [['company_id'], ['number']] }),
      table('tickets_orgs', { id: 'id', customer_id: 'ref!', support_org_id: 'int!', set_by: 'ref', set_at: 'time!' }, { unique: [['customer_id']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'tickets.view', label: 'See support tickets partners raised for customers', group: 'Partners' },
    { key: 'tickets.manage', label: 'Match partner customers to support organisations', group: 'Partners' },
  ]),
  roles: staffRoles({ 'tickets.view': ['partner_manager', 'channel_sales', 'readonly'], 'tickets.manage': ['partner_manager'] }),
  settings: [{ key: 'tickets.copy_customer', value: true, label: 'E-mail the customer contact when a partner raises a ticket for them', group: 'Support tickets', type: 'bool' }],
  templates: [{ key: 'tickets.copied', label: 'Ticket raised for a customer (to the customer contact)', subject: 'Support ticket {{number}}: {{subject}}', body: 'Hello,\n\n{{partner}} raised support ticket {{number}} for {{customer}}: "{{subject}}". They follow it with the support team and keep you informed.\n' }],
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/tickets', label: 'Customer tickets', icon: 'ticket', group: 'Sell', perm: 'tickets.view', order: 27 }]), ...partnerMenu(ctx, [{ href: '/tickets', label: 'Support tickets', icon: 'ticket', group: 'Sell', what: 'tickets', order: 27 }])],
  tiles: (ctx) => [
    has(ctx.user, 'tickets.view') && { href: '/staff/tickets', icon: 'ticket', title: 'Customer tickets', desc: 'Support tickets partners raised for their customers.' },
    ctx.partner && ['partner_admin', 'sales', 'technical'].includes(ctx.partner.role) && { href: '/tickets', icon: 'ticket', title: 'Support tickets', desc: 'Raise and follow tickets for your customers.' },
  ].filter(Boolean),

  routes(r, S) {
    const db = S.db;
    const cols = (names) => [['Company', (t) => names.get(t.company_id)], ['Ticket', (t) => t.number], ['Customer', (t) => t.customer_name], ['Subject', (t) => t.subject], ['State', (t) => t.status_label ?? t.problem], ['Raised', (t) => t.created_at]];
    const state = (t) => (t.number ? statusBadge(t.status_label || 'sent') : statusBadge('failed'));
    const connected = () => Boolean(S.config.supportKey);

    // ---------- staff ----------
    r.get(['/staff/tickets', '/staff/tickets.csv'], need('tickets.view'), async (req, res) => {
      const ctx = req.ctx;
      const rows = await db.all('SELECT * FROM tickets_tickets ORDER BY id DESC LIMIT 5000');
      const names = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
      if (wantsCsv(req)) return sendCsv(res, 'customer-tickets', rows, cols(names));
      const maps = await db.all('SELECT * FROM tickets_orgs ORDER BY id DESC');
      const custs = new Map((await S.module('customers').list(S)).map((c) => [c.id, c]));
      const manage = has(ctx.user, 'tickets.manage');
      render(ctx, {
        title: 'Customer tickets', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Customer tickets'], title: 'Customer tickets', lead: connected() ? 'Tickets partners raised for their customers on the support portal.' : 'The support portal is not connected (SUPPORT_API_KEY): partners cannot raise tickets here yet.' }),
        body: html`<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Ticket', cell: (t) => (t.number ? html`<a href="${S.config.links.support}/tickets/${t.number}" rel="noopener">${t.number}</a>` : '') }, { label: 'Partner', cell: (t) => names.get(t.company_id) ?? '' },
  { label: 'Customer', cell: (t) => t.customer_name }, { label: 'Subject', cell: (t) => t.subject }, { label: 'State', cell: state }], { empty: 'No tickets yet.' })}</section>
<section class="card"><h2>Customers matched to support organisations</h2><p class="muted">A ticket for a matched customer is raised for its organisation on the support portal; otherwise for the partner desk, with the customer named.</p>
${grid(maps, [{ label: 'Customer', cell: (m) => custs.get(m.customer_id)?.name ?? `#${m.customer_id}` }, { label: 'Partner', cell: (m) => names.get(custs.get(m.customer_id)?.company_id) ?? '' }, { label: 'Support organisation', cell: (m) => m.support_org_id, num: true }], { empty: 'None matched yet.' })}
${manage ? html`<details><summary>Match a customer</summary>${form(ctx, '/staff/tickets/orgs', html`<div class="row">${field('Customer', select('customer_id', [...custs.values()].map((c) => ({ value: c.id, label: `${c.name} (${names.get(c.company_id) ?? ''})` })), ''))} ${field('Support organisation number', input('support_org_id', '', { type: 'number', required: true, max: 10 }))}</div><p>${button('Save')}</p>`)}</details>` : ''}</section>`,
      });
    });
    r.post('/staff/tickets/orgs', need('tickets.manage'), async (req, res) => {
      const ctx = req.ctx;
      const cid = int(req.body.customer_id); const oid = int(req.body.support_org_id);
      const cust = cid ? (await S.module('customers').list(S)).find((c) => c.id === cid) : null;
      if (!cust || !oid || oid < 1) return ctx.redirect('/staff/tickets', 'Choose a customer and give the organisation number.', 'error');
      const had = await db.get('SELECT * FROM tickets_orgs WHERE customer_id = ?', [cid]);
      const row = { support_org_id: oid, set_by: ctx.user.id, set_at: now() };
      if (had) await db.update('tickets_orgs', had.id, row); else await db.insert('tickets_orgs', { customer_id: cid, ...row });
      await ctx.audit('ticket_org.set', 'customer', cid, changes(had ?? {}, { support_org_id: oid }));
      await ctx.redirect('/staff/tickets', 'Saved.');
    });

    // ---------- partner ----------
    const own = async (ctx, id) => db.get('SELECT * FROM tickets_tickets WHERE id = ? AND company_id = ?', [int(id) ?? 0, ctx.partner.company_id]);
    r.get(['/tickets', '/tickets.csv'], needPartner('tickets'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const rows = await db.all('SELECT * FROM tickets_tickets WHERE company_id = ? ORDER BY id DESC', [p.company_id]);
      if (wantsCsv(req)) return sendCsv(res, 'tickets', rows, cols(new Map()).slice(1));
      await refresh(S, rows);
      const custs = await S.module('customers').list(S, p.company_id);
      render(ctx, {
        title: 'Support tickets', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Support tickets'], title: 'Support tickets', lead: 'Raise a ticket with the support team for one of your customers, and follow it here.' }),
        body: html`<section class="card"><p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Ticket', cell: (t) => html`<a href="/tickets/${t.id}">${t.number ?? 'not sent'}</a>` }, { label: 'Customer', cell: (t) => t.customer_name }, { label: 'Subject', cell: (t) => t.subject }, { label: 'State', cell: state }], { empty: 'No tickets yet.' })}
${!connected() ? html`<p class="muted">Raising tickets here is not switched on yet. Use the support portal meanwhile.</p>` : !custs.length ? html`<p class="muted">Add a customer first (Customers).</p>` : p.company.status !== 'active' ? '' : html`<details><summary>Raise a ticket</summary>${form(ctx, '/tickets', html`${field('Customer', select('customer_id', custs.map((c) => ({ value: c.id, label: c.name })), ''))}${field('Subject', input('subject', '', { required: true }))}${field('What happens, and what you tried', textarea('body', '', { rows: 6, required: true, max: 20000 }))}<p>${button('Raise the ticket')}</p>`)}</details>`}</section>`,
      });
    });
    r.post('/tickets', needPartner('tickets', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const cust = (await S.module('customers').list(S, p.company_id)).find((c) => c.id === int(req.body.customer_id));
      const subject = str(req.body.subject, 200); const body = str(req.body.body, 20000);
      if (!cust || !subject || !body) return ctx.redirect('/tickets', 'Choose the customer and give a subject and the details.', 'error');
      if (!connected()) return ctx.redirect('/tickets', 'Raising tickets here is not switched on yet.', 'error');
      const map = await db.get('SELECT * FROM tickets_orgs WHERE customer_id = ?', [cust.id]);
      const text = `Raised by partner ${p.company.name} (${ctx.user.name ?? ''}, ${ctx.user.email}) for customer ${cust.name}${cust.domain ? ` (${cust.domain})` : ''}.\n\n${body}`;
      const got = await api(S, '/tickets', { method: 'POST', body: { subject: `[${cust.name}] ${subject}`.slice(0, 200), body: text, ...(map ? { organisation_id: Number(map.support_org_id) } : {}) } });
      const ok = got.status === 201 && got.body?.number;
      const row = { company_id: p.company_id, customer_id: cust.id, customer_name: cust.name, subject, number: ok ? String(got.body.number).slice(0, 30) : null, support_org_id: map ? Number(map.support_org_id) : null,
        status_label: ok ? String(got.body.status_label ?? got.body.status ?? '').slice(0, 60) : null, status_cat: ok ? String(got.body.status_category ?? 'new').slice(0, 20) : null,
        problem: ok ? null : `The support portal answered ${got.status || got.error}${got.body?.detail ? `: ${String(got.body.detail).slice(0, 200)}` : ''}`, raised_by: ctx.user.id, synced_at: ok ? now() : null, created_at: now(), updated_at: now() };
      const id = await db.insert('tickets_tickets', row);
      await ctx.audit('ticket.raise', 'ticket', id, changes({}, row));
      if (ok && cust.contact_email && (await S.settings.get('tickets.copy_customer'))) await S.mail.queue({ to: cust.contact_email, template: 'tickets.copied', vars: { number: row.number, subject, partner: p.company.name, customer: cust.name } });
      await ctx.redirect(ok ? `/tickets/${id}` : '/tickets', ok ? `Ticket ${row.number} raised.` : `Not raised: ${row.problem}.`, ok ? 'ok' : 'error');
    });
    r.get('/tickets/:id', needPartner('tickets'), async (req, res) => {
      const ctx = req.ctx;
      const t = await own(ctx, req.params.id);
      if (!t) return notFound(ctx);
      const got = t.number && connected() ? await api(S, `/tickets/${encodeURIComponent(t.number)}`) : null;
      const msgs = got?.status === 200 ? (got.body?.messages ?? []).filter((m) => !m.internal) : null;
      if (got?.status === 200) await db.update('tickets_tickets', t.id, { status_label: String(got.body.status_label ?? '').slice(0, 60), status_cat: String(got.body.status_category ?? '').slice(0, 20), synced_at: now() });
      const label = got?.status === 200 ? got.body.status_label : t.status_label;
      render(ctx, {
        title: `Ticket ${t.number ?? ''}`, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/tickets', 'Support tickets'], t.number ?? 'Not sent'], title: t.subject, lead: `${t.customer_name}${label ? ` · ${label}` : ''}` }),
        body: html`${t.problem ? html`<section class="card"><p>${t.problem}</p></section>` : ''}
<section class="card"><h2>Messages</h2>${msgs == null ? html`<p class="muted">The support portal did not answer; try again later.</p>` : msgs.map((m) => html`<article class="section"><p class="muted small">${m.author} · ${when(ctx, String(m.at ?? '').replace('T', ' ').slice(0, 19))}</p><p>${String(m.body ?? '').split('\n').map((l, i) => html`${i ? html`<br>` : ''}${l}`)}</p></article>`)}
${msgs && t.number && !CLOSED.includes(t.status_cat) && ctx.partner.company.status === 'active' ? form(ctx, `/tickets/${t.id}/reply`, html`${field('Reply', textarea('body', '', { rows: 4, required: true, max: 20000 }))}<p>${button('Send')}</p>`) : ''}</section>`,
      });
    });
    r.post('/tickets/:id/reply', needPartner('tickets', { statuses: ['active'] }), async (req, res) => {
      const ctx = req.ctx;
      const t = await own(ctx, req.params.id);
      if (!t?.number) return notFound(ctx);
      const body = str(req.body.body, 20000);
      if (!body) return ctx.redirect(`/tickets/${t.id}`, 'Write the reply.', 'error');
      const got = await api(S, `/tickets/${encodeURIComponent(t.number)}/replies`, { method: 'POST', body: { body: `${ctx.user.name ?? ctx.user.email} (${ctx.partner.company.name}):\n\n${body}` } });
      await ctx.audit('ticket.reply', 'ticket', t.id, { ok: got.status === 201 });
      await ctx.redirect(`/tickets/${t.id}`, got.status === 201 ? 'Reply sent.' : `Not sent: the support portal answered ${got.status || got.error}.`, got.status === 201 ? 'ok' : 'error');
    });
  },
};
