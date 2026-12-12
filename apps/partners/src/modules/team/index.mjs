// team: the people of each partner company and their partner roles (plan 5.2 #2), and the staff roles of the partner
// team. Inviting a person asks oneofficeautomation.com to give them access to this portal and set their partner company
// (API 4.1); removing them takes it back (4.2). Without the key (SERVICE_KEY_COM) the invitation is recorded and the page
// says to grant access on oneofficeautomation.com by hand. A person is linked to their invitation by e-mail address at
// their first sign-in (event person.created) or their first page after it.
import { html, field, select, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, forbidden } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, input, button, table as grid, when, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { needService } from '../../lib/servicekeys.mjs';
import { sharedRoleOf } from '@ooa-portals/portal-frame/roles.mjs';
import { listState, applyList, sqlPage, sqlCounts, filterGroup, listPage, cell } from '../../lib/listpage.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu, partnerCan, PARTNER_ROLES, PARTNER_ROLE_CODES, partnerRoleLabel, PARTNER_SHARED, STAFF_ROLES, STAFF_ROLE_CODES } from '../../lib/people.mjs';
import { wantsCsv, apiError, callService, many } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters } from '../../lib/look.mjs';

const roleSelect = (current) => select('role', PARTNER_ROLES.map(([value, label]) => ({ value, label })), current || 'sales');
const OPEN = ['invited', 'active'];

/** Interface: the partner company of a person ({ member_id, company_id, role }) or null; links an invitation by e-mail. */
async function membership(S, user) {
  if (!user?.id) return null;
  const db = S.db;
  let m = await db.get("SELECT * FROM team_members WHERE user_id = ? AND status IN ('invited', 'active') ORDER BY id LIMIT 1", [user.id]);
  if (!m) m = await linkByEmail(S, user);
  return m ? { member_id: m.id, company_id: m.company_id, role: m.role } : null;
}
async function linkByEmail(S, user) {
  const email = String(user.email ?? '').toLowerCase();
  if (!email) return null;
  const m = await S.db.get("SELECT * FROM team_members WHERE email = ? AND user_id IS NULL AND status IN ('invited', 'active') ORDER BY id LIMIT 1", [email]);
  if (!m) return null;
  const after = { user_id: user.id, status: 'active', joined_at: now(), updated_at: now() };
  await S.db.update('team_members', m.id, after);
  await S.audit({ user }, 'team.linked', 'team_member', m.id, changes(m, after));
  await S.events.emit('team.member_joined', { member_id: m.id, company_id: m.company_id, user_id: user.id, role: m.role });
  return { ...m, ...after };
}
/** Interface: the people of a company (invited and active). */
async function members(S, companyId) {
  return S.db.all("SELECT * FROM team_members WHERE company_id = ? AND status IN ('invited', 'active') ORDER BY name, email", [companyId]);
}
/** Interface: e-mail addresses of a company's people, optionally only some partner roles. */
async function emails(S, companyId, roles = null) {
  return (await members(S, companyId)).filter((m) => !roles || roles.includes(m.role)).map((m) => m.email);
}

/** Asks .com to grant or revoke (API 4.1, 4.2). Returns { status, detail, customer }. */
async function askCom(S, path, body) {
  const key = S.config.serviceKeys?.com;
  if (!key) return { status: 'not_connected', detail: 'Not connected to oneofficeautomation.com: grant access there by hand.' };
  const got = await callService(S, `${S.config.links.com}/api/service/partners/${path}`, { key, method: 'POST', body });
  if (got.status === 200 && got.body) {
    if (path === 'grant') return { status: 'granted', detail: got.body.invited ? 'oneofficeautomation.com sent an invitation to make an account.' : 'Access granted.', customer: got.body.customer ? String(got.body.customer).slice(0, 60) : null };
    return { status: got.body.removed ? 'revoked' : 'not_found', detail: got.body.removed ? 'Access removed on oneofficeautomation.com.' : 'oneofficeautomation.com had no access to remove.' };
  }
  // the person has no .com account yet: the invitation waits until they make one, then staff press "Invite again"
  if (path === 'grant' && got.status === 409 && got.body?.error === 'no_account') {
    return { status: 'no_account', detail: str(got.body.detail ?? '', 300) || `No oneofficeautomation.com account for this address yet. Make a free account at ${S.config.links.com}/signup with it.` };
  }
  return { status: 'failed', detail: `oneofficeautomation.com answered ${got.status || got.error}${got.body?.detail ? `: ${got.body.detail}` : ''}`.slice(0, 300) };
}

/** Interface: invites a person into a company. Throws with a plain message when it cannot. Returns { member_id, com }. */
async function invite(S, { companyId, email, name, role }, by = null) {
  const db = S.db;
  email = String(email ?? '').trim().toLowerCase();
  if (!validEmail(email)) throw new Error('Give a valid e-mail address.');
  if (!PARTNER_ROLE_CODES.includes(role)) throw new Error('Choose a partner role.');
  const company = await S.module('orgs')?.company(S, companyId);
  if (!company) throw new Error('No such company.');
  if (company.status === 'ended') throw new Error('This company has ended.');
  const elsewhere = await db.get("SELECT id FROM team_members WHERE email = ? AND company_id <> ? AND status IN ('invited', 'active')", [email, company.id]);
  if (elsewhere) throw new Error('This person belongs to another partner company. Remove them there first.');
  const existing = await db.get('SELECT * FROM team_members WHERE company_id = ? AND email = ?', [company.id, email]);
  const user = await db.get('SELECT id FROM users WHERE email = ?', [email]);
  let memberId;
  if (existing && OPEN.includes(existing.status)) {
    memberId = existing.id;
    if (existing.role !== role || (name && existing.name !== name)) {
      const after = { role, name: str(name, 200) || existing.name, updated_at: now() };
      await db.update('team_members', existing.id, after);
      await S.audit(by, 'team.update', 'team_member', existing.id, changes(existing, after));
    }
  } else if (existing) {
    const after = { status: user ? 'active' : 'invited', role, name: str(name, 200) || existing.name, user_id: user?.id ?? null, removed_at: null, joined_at: user ? now() : null, invited_by: by?.user?.id ?? null, updated_at: now() };
    await db.update('team_members', existing.id, after);
    await S.audit(by, 'team.invite', 'team_member', existing.id, changes(existing, after));
    memberId = existing.id;
  } else {
    const row = { company_id: company.id, email, name: str(name, 200) || email, role, status: user ? 'active' : 'invited', user_id: user?.id ?? null, invited_by: by?.user?.id ?? null, created_at: now(), updated_at: now(), joined_at: user ? now() : null };
    memberId = await db.insert('team_members', row);
    await S.audit(by, 'team.invite', 'team_member', memberId, changes({}, row));
  }
  const com = await askCom(S, 'grant', { email, name: str(name, 200) || email, role: 'member', org: { id: company.code, name: company.name } });
  const inv = { member_id: memberId, company_id: company.id, email, sent_by: by?.user?.id ?? null, sent_at: now(), com_status: com.status, com_detail: com.detail, com_customer: com.customer ?? null };
  const invId = await db.insert('team_invites', inv);
  await S.audit(by, 'team.grant', 'team_invite', invId, { member: memberId, com_status: com.status, com_detail: com.detail });
  if (com.status === 'granted') {
    await S.mail.queue({ to: email, template: 'team.invited', vars: { name: str(name, 200) || email, company: company.name, by: by?.user?.name ?? 'The partner team', email } });
  } else if (com.status === 'no_account') {
    await S.mail.queue({ to: email, template: 'team.no_account', vars: { name: str(name, 200) || email, company: company.name, detail: com.detail, signup: `${S.config.links.com}/signup`, email } });
  }
  await S.events.emit('team.member_invited', { member_id: memberId, company_id: company.id, email, role, com_status: com.status });
  return { member_id: memberId, com };
}

/** Interface: removes a person from their company and takes back their access on .com. */
async function remove(S, memberId, by = null) {
  const m = await S.db.get('SELECT * FROM team_members WHERE id = ?', [memberId]);
  if (!m || !OPEN.includes(m.status)) throw new Error('No such person.');
  const after = { status: 'removed', removed_at: now(), updated_at: now() };
  await S.db.update('team_members', m.id, after);
  await S.audit(by, 'team.remove', 'team_member', m.id, changes(m, after));
  const com = await askCom(S, 'revoke', { email: m.email });
  await S.db.run('UPDATE team_invites SET revoked_at = ?, revoke_status = ? WHERE member_id = ? AND revoked_at IS NULL', [now(), com.status, m.id]);
  await S.audit(by, 'team.revoke', 'team_member', m.id, { com_status: com.status, com_detail: com.detail });
  await S.events.emit('team.member_removed', { member_id: m.id, company_id: m.company_id, email: m.email });
  return { com };
}

async function setRole(S, memberId, role, by = null) {
  const m = await S.db.get('SELECT * FROM team_members WHERE id = ?', [memberId]);
  if (!m || !OPEN.includes(m.status) || !PARTNER_ROLE_CODES.includes(role)) throw new Error('No such person or role.');
  if (m.role === 'partner_admin' && role !== 'partner_admin' && (await lastAdmin(S, m))) throw new Error('A company needs at least one partner admin.');
  await S.db.update('team_members', m.id, { role, updated_at: now() });
  await S.audit(by, 'team.role', 'team_member', m.id, changes({ role: m.role }, { role }));
}
const lastAdmin = async (S, m) => Number((await S.db.get("SELECT COUNT(*) AS n FROM team_members WHERE company_id = ? AND role = 'partner_admin' AND status IN ('invited', 'active')", [m.company_id])).n) <= 1;

/** The latest invitation answer per person of a company. */
async function lastInvites(S, memberIds) {
  if (!memberIds.length) return new Map();
  const rows = await S.db.all(`SELECT * FROM team_invites WHERE member_id IN (${memberIds.map(() => '?').join(', ')}) ORDER BY id`, memberIds);
  return new Map(rows.map((r) => [r.member_id, r]));
}

export const teamModule = {
  id: 'team',
  name: 'Partner people',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      // no column team_id: portal-core's loadAccess reads "team_members ... team_id" for support teams and finds none here
      table('team_members', {
        id: 'id', company_id: 'ref!', user_id: 'ref', email: 'str:254!', name: 'str:200', role: "str:20!='sales'", status: "str:20!='invited'", invited_by: 'ref',
        com_id: 'str:60', created_at: 'time!', updated_at: 'time!', joined_at: 'time', removed_at: 'time',
      }, { unique: [['company_id', 'email'], ['com_id']], indexes: [['user_id'], ['email']] }),
      table('team_invites', {
        id: 'id', member_id: 'ref!', company_id: 'ref!', email: 'str:254!', sent_by: 'ref', sent_at: 'time!', com_status: 'str:20!', com_detail: 'str:300', com_customer: 'str:60',
        revoked_at: 'time', revoke_status: 'str:20',
      }, { indexes: [['member_id'], ['company_id']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'team.view', label: 'See the people of every partner company', group: 'Partners' },
    { key: 'team.manage', label: 'Invite and remove partner people', group: 'Partners' },
    { key: 'team.staff', label: 'Give and take the staff roles of the partner team', group: 'Partners' },
  ]),
  roles: staffRoles({ 'team.view': ['partner_manager', 'channel_sales', 'finance', 'readonly'], 'team.manage': ['partner_manager'], 'team.staff': [] }),
  templates: [
    { key: 'team.invited', label: 'Partner person invited', subject: 'You are in the {{company}} team on the partner portal', body: 'Hello {{name}},\n\n{{by}} added you to {{company}} on the ONEOFFICEAUTOMATION partner portal.\nSign in with your oneofficeautomation.com account ({{email}}): {{site}}/signin\n' },
    { key: 'team.no_account', label: 'Partner person invited without a .com account', subject: 'Make your oneofficeautomation.com account to join {{company}}', body: 'Hello {{name}},\n\nYou were invited to {{company}} on the ONEOFFICEAUTOMATION partner portal.\n{{detail}}\n\nMake a free account with this address ({{email}}): {{signup}}\nThen tell your partner admin or the partner team, who send the invitation again.\n' },
  ],
  setupLinks: () => [{ group: 'People and access', href: '/staff/staff-roles', label: 'Partner team (staff roles)', perm: 'team.staff' }],
  // the interface (contract.md)
  membership, members, emails, invite, remove,

  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/people', label: 'People', icon: 'users', group: 'Partners', perm: 'team.view', order: 21 }]), ...partnerMenu(ctx, [{ href: '/team', label: 'Team', icon: 'users', group: 'Company', what: 'team', order: 21 }])],
  tiles: (ctx) => [
    has(ctx.user, 'team.view') && { href: '/staff/people', icon: 'users', title: 'Partner people', desc: 'Everyone in every partner company, and their roles.' },
    ctx.partner && { href: '/team', icon: 'users', title: 'Your team', desc: 'The people of your company and their partner roles.' },
  ].filter(Boolean),

  listen(S, on) {
    // onboarding started or approved a company: invite its lead contact as partner admin (once)
    const inviteLead = async ({ company, contact, by }) => {
      const email = String(contact?.email ?? '').trim().toLowerCase();
      if (!email || !company?.id) return;
      if (await S.db.get("SELECT id FROM team_members WHERE company_id = ? AND email = ? AND status IN ('invited', 'active')", [company.id, email])) return;
      try { await invite(S, { companyId: company.id, email, name: contact.name, role: 'partner_admin' }, by ?? null); } catch (e) { S.log.warn?.(`team: lead contact of ${company.code} not invited: ${e.message}`); }
    };
    on('onboarding.started', inviteLead);
    on('onboarding.approved', inviteLead);
    // a person made by their first single sign-on: link their invitation
    on('person.created', async ({ user }) => { if (user) await linkByEmail(S, user); });
  },

  async importFrom(S, data, by) {
    const ids = [];
    const orgs = S.module('orgs');
    for (const p of data.partner_users ?? []) {
      const comId = String(p.id);
      const company = await orgs.companyByComId(S, String(p.org_id ?? ''));
      const email = String(p.email ?? '').trim().toLowerCase();
      if (!company || !validEmail(email)) continue;
      if (!(await S.db.get('SELECT id FROM team_members WHERE com_id = ?', [comId])) && !(await S.db.get('SELECT id FROM team_members WHERE company_id = ? AND email = ?', [company.id, email]))) {
        const user = await S.db.get('SELECT id FROM users WHERE email = ?', [email]);
        const row = {
          company_id: company.id, email, name: str(p.name, 200) || email, role: p.role === 'owner' ? 'partner_admin' : 'sales',
          status: Number(p.active ?? 1) === 1 ? (user ? 'active' : 'invited') : 'removed', user_id: user?.id ?? null, com_id: comId, created_at: now(), updated_at: now(),
        };
        const id = await S.db.insert('team_members', row);
        await S.audit(by, 'team.import', 'team_member', id, changes({}, row));
      } else if (!(await S.db.get('SELECT id FROM team_members WHERE com_id = ?', [comId]))) {
        await S.db.run('UPDATE team_members SET com_id = ? WHERE company_id = ? AND email = ? AND com_id IS NULL', [comId, company.id, email]);
      }
      ids.push(comId);
    }
    return { counts: { people: ids.length }, ids };
  },

  // the people of a company on its staff page (orgs calls every module's companyPanels)
  async companyPanels(ctx, company) {
    if (!has(ctx.user, 'team.view')) return null;
    const S = ctx.S;
    const list = await members(S, company.id);
    const inv = await lastInvites(S, list.map((m) => m.id));
    const manage = has(ctx.user, 'team.manage');
    return html`<section class="card"><h2>People</h2>${peopleTable(ctx, list, inv, manage ? `/staff/team` : null)}
${manage && company.status !== 'ended' ? inviteForm(ctx, `/staff/companies/${company.id}/team/invite`) : ''}</section>`;
  },

  routes(r, S) {
    const db = S.db;

    // which partner company a person belongs to, for licenses.' partner view (API 2.3)
    r.get('/api/service/people', needService(S.config.serviceKeys, 'licenses'), async (req, res) => {
      const email = str(req.query.email, 254).toLowerCase();
      if (!validEmail(email)) return apiError(res, 400, 'email', 'Give ?email=');
      const m = await db.get("SELECT * FROM team_members WHERE email = ? AND status IN ('invited', 'active') ORDER BY id LIMIT 1", [email]);
      const c = m ? await S.module('orgs').company(S, m.company_id) : null;
      if (!c || !['onboarding', 'active'].includes(c.status)) return res.json({ partner: null, roles: [] });
      res.json({ partner: { code: c.code, name: c.name }, roles: [m.role] });
    });

    // ---------- staff ----------
    // Partner people (page kit, look A): search, status / partner role / company filters, sort, grouped by status,
    // numbered, paged in SQL.
    r.get(['/staff/people', '/staff/people.csv'], need('team.view'), async (req, res) => {
      const ctx = req.ctx;
      const names = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
      const STATUS = [{ value: 'invited', label: 'Invited' }, { value: 'active', label: 'Active' }, { value: 'removed', label: 'Removed' }];
      const filters = [
        { name: 'status', label: 'Status', options: STATUS },
        { name: 'role', label: 'Partner role', options: PARTNER_ROLES.map(([value, label]) => ({ value, label })) },
        { name: 'company', label: 'Company', options: [...names].map(([value, label]) => ({ value: String(value), label })) },
      ];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'email', label: 'E-mail' }, { value: 'name', label: 'Name' }, { value: 'joined', label: 'Joined last' }] };
      const ORDER = { email: 'email, id', name: 'name, email, id', joined: 'joined_at DESC, id DESC' };
      const state = listState(req.query, { filters, sort });
      const q = str(state.q, 100).toLowerCase().replace(/[%_\\]/g, '');
      const where = ['1 = 1']; const args = [];
      if (q) { where.push('(LOWER(email) LIKE ? OR LOWER(name) LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
      if (state.filters.role) { where.push('role = ?'); args.push(state.filters.role); }
      if (state.filters.company) { where.push('company_id = ?'); args.push(Number(state.filters.company)); }
      const counts = await sqlCounts(db, { from: 'team_members', where, params: args, col: 'status' });
      if (state.filters.status) { where.push('status = ?'); args.push(state.filters.status); }
      if (wantsCsv(req)) {
        const rows = await db.all(`SELECT * FROM team_members WHERE ${where.join(' AND ')} ORDER BY ${ORDER[state.sort]} LIMIT 20000`, args);
        return sendCsv(res, 'partner-people', rows, [['Company', (m) => names.get(m.company_id)], ['Name', (m) => m.name], ['E-mail', (m) => m.email], ['Partner role', (m) => partnerRoleLabel(m.role)], ['Status', (m) => m.status], ['Joined', (m) => m.joined_at], ['Added', (m) => m.created_at]]);
      }
      const result = await sqlPage(db, { from: 'team_members', where, params: args, order: ORDER[state.sort], state });
      render(ctx, {
        title: 'Partner people', wide: true,
        body: listPage(ctx, {
          base: '/staff/people', eyebrow: 'Partners', title: 'Partner people', intro: 'Everyone in every partner company. Invite people on the company page.',
          badges: [`${counts.active ?? 0} active`, `${counts.invited ?? 0} invited`], actions: cell(csvLink(ctx)),
          search: { placeholder: 'Name or e-mail' }, filters, sort, state, result,
          groups: [filterGroup('/staff/people', req.query, state, { label: 'Status', name: 'status', options: STATUS, counts })], groupsLabel: 'Status',
          columns: [
            { key: 'name', label: 'Person', width: 30, cls: 'wrap', html: (m) => cell(html`${m.name} <span class="muted small">${m.email}</span>`) },
            { key: 'company_id', label: 'Company', width: 22, html: (m) => cell(html`<a href="/staff/companies/${m.company_id}">${names.get(m.company_id) ?? m.company_id}</a>`) },
            { key: 'role', label: 'Partner role', width: 14, html: (m) => cell(html`${partnerRoleLabel(m.role)} <span class="ok-tag">${sharedRoleOf({ shared: PARTNER_SHARED[m.role] }).label}</span>`) },
            { key: 'status', label: 'Status', width: 10, html: (m) => cell(statusBadge(m.status)) },
            { key: 'joined_at', label: 'Joined', width: 12, html: (m) => cell(when(ctx, m.joined_at)) },
          ],
          empty: { title: 'Nobody yet.' },
        }),
      });
    });
    r.post('/staff/companies/:id/team/invite', need('team.manage'), async (req, res) => {
      const ctx = req.ctx;
      const id = int(req.params.id);
      try {
        const { com } = await invite(S, { companyId: id, email: req.body.email, name: str(req.body.name, 200), role: str(req.body.role, 20) }, ctx);
        await ctx.redirect(`/staff/companies/${id}`, inviteMessage(com), com.status === 'granted' ? 'ok' : 'warn');
      } catch (e) { await ctx.redirect(`/staff/companies/${id}`, e.message, 'error'); }
    });
    r.post('/staff/team/:mid/remove', need('team.manage'), async (req, res) => {
      const ctx = req.ctx;
      const m = await db.get('SELECT * FROM team_members WHERE id = ?', [int(req.params.mid) ?? 0]);
      if (!m) return notFound(ctx);
      try { const { com } = await remove(S, m.id, ctx); await ctx.redirect(`/staff/companies/${m.company_id}`, `Removed. ${com.detail}`, com.status === 'revoked' ? 'ok' : 'warn'); } catch (e) { await ctx.redirect(`/staff/companies/${m.company_id}`, e.message, 'error'); }
    });
    r.post('/staff/team/:mid/again', need('team.manage'), async (req, res) => {
      const ctx = req.ctx;
      const m = await db.get("SELECT * FROM team_members WHERE id = ? AND status IN ('invited', 'active')", [int(req.params.mid) ?? 0]);
      if (!m) return notFound(ctx);
      try {
        const { com } = await invite(S, { companyId: m.company_id, email: m.email, name: m.name, role: m.role }, ctx);
        await ctx.redirect(`/staff/companies/${m.company_id}`, inviteMessage(com), com.status === 'granted' ? 'ok' : 'warn');
      } catch (e) { await ctx.redirect(`/staff/companies/${m.company_id}`, e.message, 'error'); }
    });
    r.post('/staff/team/:mid/role', need('team.manage'), async (req, res) => {
      const ctx = req.ctx;
      const m = await db.get('SELECT * FROM team_members WHERE id = ?', [int(req.params.mid) ?? 0]);
      if (!m) return notFound(ctx);
      try { await setRole(S, m.id, str(req.body.role, 20), ctx); await ctx.redirect(`/staff/companies/${m.company_id}`, 'Role changed.'); } catch (e) { await ctx.redirect(`/staff/companies/${m.company_id}`, e.message, 'error'); }
    });

    // the staff roles of the partner team (admins)
    r.get('/staff/staff-roles', need('team.staff'), async (req, res) => {
      const ctx = req.ctx;
      const q = str(req.query.q, 100).toLowerCase().replace(/[%_\\]/g, '');
      const people = await db.all(`SELECT * FROM users WHERE status = 'active' AND anonymised = 0${q ? ' AND (LOWER(email) LIKE ? OR LOWER(name) LIKE ?)' : ''} ORDER BY name LIMIT 300`, q ? [`%${q}%`, `%${q}%`] : []);
      const held = people.length ? await db.all(`SELECT ur.user_id, ro.code FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id WHERE ur.user_id IN (${people.map(() => '?').join(', ')})`, people.map((u) => u.id)) : [];
      const rolesOf = (u) => held.filter((h) => h.user_id === u.id).map((h) => h.code);
      render(ctx, {
        title: 'Partner team', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/admin', 'Setup'], 'Partner team'], title: 'The partner team', lead: 'Staff roles inside this portal. Access itself comes from oneofficeautomation.com (Admin grant).' }),
        body: html`${filters('/staff/staff-roles', input('q', q, { placeholder: 'Name or e-mail' }))}
<p class="muted small">${STAFF_ROLES.map((x) => html`<strong>${x.name}</strong>: ${x.description} `)}</p>
${grid(people, [
  { label: 'Person', cell: (u) => html`${u.name} <span class="muted small">${u.email}</span>` },
  { label: 'Staff roles', cell: (u) => form(ctx, `/staff/staff-roles/${u.id}`, html`${STAFF_ROLES.map((x) => html`<label class="check"><input type="checkbox" name="roles" value="${x.code}"${rolesOf(u).includes(x.code) ? html` checked` : ''}> ${x.name}</label> `)}${button('Save', { kind: 'secondary small' })}`, { cls: 'inline' }) },
  { label: 'Admin', cell: (u) => (rolesOf(u).includes('admin') ? 'Yes' : '') },
], { empty: 'Nobody found.' })}`,
      });
    });
    r.post('/staff/staff-roles/:uid', need('team.staff'), async (req, res) => {
      const ctx = req.ctx;
      const u = await db.get('SELECT * FROM users WHERE id = ?', [int(req.params.uid) ?? 0]);
      if (!u) return notFound(ctx);
      const want = many(req.body.roles).filter((c) => STAFF_ROLE_CODES.includes(c));
      const rows = await db.all(`SELECT ur.id, ro.code FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id WHERE ur.user_id = ? AND ro.code IN (${STAFF_ROLE_CODES.map(() => '?').join(', ')})`, [u.id, ...STAFF_ROLE_CODES]);
      const had = rows.map((x) => x.code);
      for (const x of rows) if (!want.includes(x.code)) await db.run('DELETE FROM user_roles WHERE id = ?', [x.id]);
      for (const code of want.filter((c) => !had.includes(c))) {
        const role = await db.get('SELECT id FROM roles WHERE code = ?', [code]);
        if (role) await db.insert('user_roles', { user_id: u.id, role_id: role.id });
      }
      await ctx.audit('team.staff_roles', 'user', u.id, changes({ roles: had.sort().join(' ') }, { roles: want.sort().join(' ') }));
      await ctx.redirect('/staff/staff-roles', `Staff roles of ${u.name} saved.`);
    });

    // ---------- the partner's own team ----------
    // The partner's own team (page kit, look A): search, status / partner role filters, sort, grouped by partner role,
    // numbered, paged. A company's team is small, so it is read once (own company only) and the rest is done on the
    // rows. A partner admin keeps each row's forms: change role, invite again, remove.
    r.get(['/team', '/team.csv'], needPartner('team'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const list = await members(S, p.company_id);
      const manage = partnerCan(p, 'team.manage');
      const STATUS = [{ value: 'active', label: 'Active' }, { value: 'invited', label: 'Invited' }];
      const ROLES = PARTNER_ROLES.map(([value, label]) => ({ value, label }));
      const filters = [{ name: 'role', label: 'Partner role', options: ROLES }, { name: 'status', label: 'Status', options: STATUS }];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'name', label: 'Name' }, { value: 'joined', label: 'Joined last' }] };
      const sorts = { name: (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')) || a.email.localeCompare(b.email), joined: (a, b) => String(b.joined_at ?? '').localeCompare(String(a.joined_at ?? '')) };
      const state = listState(req.query, { filters, sort });
      const searchIn = ['name', 'email'];
      if (wantsCsv(req)) {
        const rows = applyList(list, { ...state, page: 1, perPage: 1e9 }, { searchIn, filters, sorts }).rows;
        return sendCsv(res, 'team', rows, [['Name', (m) => m.name], ['E-mail', (m) => m.email], ['Partner role', (m) => partnerRoleLabel(m.role)], ['Status', (m) => m.status], ['Joined', (m) => m.joined_at]]);
      }
      const result = applyList(list, state, { searchIn, filters, sorts });
      const inv = manage ? await lastInvites(S, result.rows.map((m) => m.id)) : new Map();
      const counted = applyList(list, { ...state, filters: { ...state.filters, role: undefined }, page: 1, perPage: 1e9 }, { searchIn, filters }).rows;
      const counts = Object.fromEntries(ROLES.map((o) => [o.value, counted.filter((m) => m.role === o.value).length]));
      const page = listPage(ctx, {
        base: '/team', eyebrow: 'Company', title: `${p.company.name}: team`,
        intro: manage ? 'Invite colleagues with their work e-mail. They sign in with a oneofficeautomation.com account.' : 'The people of your company. Your partner admin invites colleagues.',
        badges: [`${list.filter((m) => m.status === 'active').length} active`, `${list.filter((m) => m.status === 'invited').length} invited`], actions: cell(csvLink(ctx)),
        search: { placeholder: 'Name or e-mail' }, filters, sort, state, result,
        groups: [filterGroup('/team', req.query, state, { label: 'Partner role', name: 'role', options: ROLES, counts })], groupsLabel: 'Partner role',
        columns: [
          { key: 'name', label: 'Person', width: 26, cls: 'wrap', html: (m) => cell(html`${m.name} <span class="muted small">${m.email}</span>`) },
          { key: 'role', label: 'Partner role', width: 20, html: (m) => cell(manage ? form(ctx, `/team/${m.id}/role`, html`${roleSelect(m.role)} ${button('Change', { kind: 'secondary small' })}`, { cls: 'inline' }) : partnerRoleLabel(m.role)) },
          { key: 'status', label: 'Status', width: 10, html: (m) => cell(statusBadge(m.status)) },
          ...(manage ? [
            { key: 'com', label: 'Access on .com', width: 16, html: (m) => cell(inv.get(m.id) ? html`${statusBadge(inv.get(m.id).com_status)} <span class="muted small">${when(ctx, inv.get(m.id).sent_at)}</span>` : '') },
            { key: 'act', label: 'Action', width: 18, html: (m) => cell(html`${inv.get(m.id) && inv.get(m.id).com_status !== 'granted' ? form(ctx, `/team/${m.id}/again`, button('Invite again', { kind: 'secondary small' }), { cls: 'inline' }) : ''} ${form(ctx, `/team/${m.id}/remove`, button('Remove', { kind: 'secondary small' }), { cls: 'inline' })}`) },
          ] : []),
        ],
        empty: { title: 'Nobody yet.' },
      });
      render(ctx, { title: 'Team', wide: true, body: html`${page}${manage ? html`<section class="card">${inviteForm(ctx, '/team/invite')}</section>` : ''}` });
    });
    r.post('/team/invite', needPartner('team.manage'), async (req, res) => {
      const ctx = req.ctx;
      try {
        const { com } = await invite(S, { companyId: ctx.partner.company_id, email: req.body.email, name: str(req.body.name, 200), role: str(req.body.role, 20) }, ctx);
        await ctx.redirect('/team', inviteMessage(com), com.status === 'granted' ? 'ok' : 'warn');
      } catch (e) { await ctx.redirect('/team', e.message, 'error'); }
    });
    const own = async (ctx, mid) => db.get("SELECT * FROM team_members WHERE id = ? AND company_id = ? AND status IN ('invited', 'active')", [int(mid) ?? 0, ctx.partner.company_id]);
    r.post('/team/:mid/remove', needPartner('team.manage'), async (req, res) => {
      const ctx = req.ctx;
      const m = await own(ctx, req.params.mid);
      if (!m) return notFound(ctx);
      if (m.role === 'partner_admin' && (await lastAdmin(S, m))) return ctx.redirect('/team', 'A company needs at least one partner admin.', 'error');
      const { com } = await remove(S, m.id, ctx);
      await ctx.redirect('/team', `Removed. ${com.detail}`, com.status === 'revoked' ? 'ok' : 'warn');
    });
    r.post('/team/:mid/again', needPartner('team.manage'), async (req, res) => {
      const ctx = req.ctx;
      const m = await own(ctx, req.params.mid);
      if (!m) return notFound(ctx);
      try {
        const { com } = await invite(S, { companyId: m.company_id, email: m.email, name: m.name, role: m.role }, ctx);
        await ctx.redirect('/team', inviteMessage(com), com.status === 'granted' ? 'ok' : 'warn');
      } catch (e) { await ctx.redirect('/team', e.message, 'error'); }
    });
    r.post('/team/:mid/role', needPartner('team.manage'), async (req, res) => {
      const ctx = req.ctx;
      const m = await own(ctx, req.params.mid);
      if (!m) return notFound(ctx);
      try { await setRole(S, m.id, str(req.body.role, 20), ctx); await ctx.redirect('/team', 'Role changed.'); } catch (e) { await ctx.redirect('/team', e.message, 'error'); }
    });
  },
};

function inviteMessage(com) {
  if (com.status === 'granted') return `Invitation recorded. ${com.detail}`;
  if (com.status === 'no_account') return `Invitation pending: ${com.detail} We e-mailed them how to make a free account; press "Invite again" once they have it.`;
  if (com.status === 'not_connected') return 'Invitation recorded. Not connected to oneofficeautomation.com: grant access to the partners portal there by hand (Member, with this partner company).';
  return `Invitation recorded, but oneofficeautomation.com did not grant access (${com.detail}). Grant it there by hand.`;
}
const inviteForm = (ctx, action) => form(ctx, action, html`<h2>Invite a person</h2><div class="row">${field('Work e-mail', input('email', '', { type: 'email', required: true, max: 254 }))} ${field('Name', input('name', '', { required: true }))} ${field('Partner role', roleSelect('sales'))}</div><p>${button('Invite')}</p>`);
function peopleTable(ctx, list, inv, base) {
  return grid(list, [
    { label: 'Person', cell: (m) => html`${m.name} <span class="muted small">${m.email}</span>` },
    { label: 'Partner role', cell: (m) => (base ? form(ctx, `${base}/${m.id}/role`, html`${roleSelect(m.role)} ${button('Change', { kind: 'secondary small' })}`, { cls: 'inline' }) : partnerRoleLabel(m.role)) },
    { label: 'Status', cell: (m) => statusBadge(m.status) },
    { label: 'Access on .com', cell: (m) => (inv.get(m.id) ? html`${statusBadge(inv.get(m.id).com_status)} <span class="muted small">${when(ctx, inv.get(m.id).sent_at)}</span>` : '') },
    { label: '', cell: (m) => (base ? html`${inv.get(m.id) && inv.get(m.id).com_status !== 'granted' ? form(ctx, `${base}/${m.id}/again`, button('Invite again', { kind: 'secondary small' }), { cls: 'inline' }) : ''} ${form(ctx, `${base}/${m.id}/remove`, button('Remove', { kind: 'secondary small' }), { cls: 'inline' })}` : '') },
  ], { empty: 'Nobody yet.' });
}
