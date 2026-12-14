// Who is who on the partners portal (plan section 5.1).
// - Staff: people with the Admin grant (the portal's admin role) or a staff role: partner manager, channel sales, finance,
//   read-only. They hold the permission `partners.staff` and the permissions of their role (RBAC, portal-core).
// - Partner people: belong to one partner company through the team module (company + partner role: partner_admin,
//   sales, technical, finance). Their company is found through the interfaces of `team` (membership) and `orgs` (company),
//   both named in those modules' contract.md. A partner person only ever sees their own company's records.
// - Anyone else who is signed in sees the "no partner company yet" page.
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, need, forbidden } from '@ooa-portals/portal-core/app.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { heroSlim } from '@ooa-portals/portal-core/ui.mjs';

export const STAFF = 'partners.staff';
export const STAFF_ROLES = [
  { code: 'partner_manager', shared: 'staff', name: 'Partner manager', description: 'Runs the partner programme: companies, people, applications, deals, levels and content.' },
  { code: 'channel_sales', shared: 'staff', name: 'Channel sales', description: 'Works with partners on deals and their customers.' },
  { code: 'finance', shared: 'staff', name: 'Finance', description: 'Incentives, statements and compliance documents.' },
  { code: 'readonly', shared: 'staff', name: 'Read-only', description: 'Sees the partner team pages; changes nothing.' },
];
export const STAFF_ROLE_CODES = STAFF_ROLES.map((r) => r.code);
export const PARTNER_ROLES = [['partner_admin', 'Partner admin'], ['sales', 'Sales'], ['technical', 'Technical'], ['finance', 'Finance']];
export const PARTNER_ROLE_CODES = PARTNER_ROLES.map(([c]) => c);
/** The shared role (packages/portal-frame/roles.mjs) each partner role is: the partner admin runs the company, the rest are members. */
export const PARTNER_SHARED = { partner_admin: 'partner_admin', sales: 'member', technical: 'member', finance: 'member' };
export const partnerRoleLabel = (code) => PARTNER_ROLES.find(([c]) => c === code)?.[1] ?? code;
const ALL = PARTNER_ROLE_CODES;

/** What each partner role may do on the partner pages. */
const PARTNER_CAN = {
  'company.edit': ['partner_admin'],
  'team.manage': ['partner_admin'],
  team: ALL,
  deals: ['partner_admin', 'sales'],
  customers: ['partner_admin', 'sales', 'technical'],
  incentives: ['partner_admin', 'finance'],
  enablement: ALL,
  exams: ALL,
  demo: ['partner_admin', 'sales', 'technical'],
  renewals: ['partner_admin', 'sales'],
  leads: ['partner_admin', 'sales'],
  funds: ['partner_admin', 'finance'],
  scorecard: ['partner_admin', 'sales', 'finance'],
  finder: ['partner_admin'],
  tickets: ['partner_admin', 'sales', 'technical'],
  library: ALL,
  news: ALL,
  compliance: ['partner_admin', 'finance'],
  reports: ['partner_admin'],
  level: ALL,
  agreement: ['partner_admin'],
};
export const partnerCan = (p, what) => Boolean(p) && (PARTNER_CAN[what] ?? []).includes(p.role);

/** The permission list of a module, with the shared staff marker. */
export const staffPermissions = (list) => [{ key: STAFF, label: 'Works on the partner team (staff pages)', group: 'Partners' }, ...list];

/**
 * The built-in roles a module adds grants to. grants: { permission: [staff role codes] }. The portal's admin role gets
 * every permission; every staff role gets `partners.staff`; `member` (everyone with access) gets nothing by role.
 */
export function staffRoles(grants = {}) {
  const perms = Object.keys(grants);
  return [
    { code: 'admin', grants: Object.fromEntries([STAFF, ...perms].map((p) => [p, 'all'])) },
    ...STAFF_ROLES.map((r) => ({ ...r, audience: 'staff', grants: Object.fromEntries([[STAFF, 'all'], ...perms.filter((p) => grants[p].includes(r.code)).map((p) => [p, 'all'])]) })),
    { code: 'member', shared: 'member', name: 'Member', audience: 'member', description: 'Everyone with access to the portal. Partner people get their rights from their partner role.', grants: {} },
  ];
}

export const isStaff = (u) => has(u, STAFF);

/** The partner company of a person: { member_id, company_id, role, company } or null. */
export async function partnerOf(S, user) {
  if (!user || user.status !== 'active') return null;
  const team = S.module('team');
  const orgs = S.module('orgs');
  if (!team?.membership || !orgs?.company) return null;
  const m = await team.membership(S, user);
  if (!m) return null;
  const company = await orgs.company(S, m.company_id);
  return company ? { ...m, company_id: company.id, company } : null;
}

/** Loads ctx.partner once per request (the menu and the pages read it). */
export async function loadPartner(ctx) {
  if (!('partner' in ctx)) ctx.partner = await partnerOf(ctx.S, ctx.user);
  return ctx.partner;
}

/** A core part placed early in the module list: puts the person's partner company on every page request. */
export const partnerContextModule = {
  id: 'partnerctx',
  name: 'Partner company of the person',
  core: true,
  routes(r) {
    r.use(async (req, res, next) => {
      if (req.ctx?.user && !req.path.startsWith('/api/')) await loadPartner(req.ctx);
      // the shared frame's line under the name: the partner company and the person's partner role
      if (req.ctx?.partner?.company) req.ctx.frameDetail = [req.ctx.partner.company.name, partnerRoleLabel(req.ctx.partner.role)].filter(Boolean).join(' · ');
      next();
    });
  },
};

export function noCompanyPage(ctx, status = 403) {
  const site = ctx.S.config.links?.com ?? 'https://oneofficeautomation.com';
  render(ctx, {
    status, title: 'No partner company yet',
    hero: heroSlim({ title: 'No partner company yet', lead: 'Your account is not linked to a partner company.' }),
    body: html`<section class="card narrow"><p>If your company is a partner, ask its partner admin to invite you with this e-mail address: <strong>${ctx.user?.email ?? ''}</strong>. You see your company here the next time you open a page.</p>
<p>Not a partner yet? <a href="${site}/partners">Apply on oneofficeautomation.com</a>.</p></section>`,
  });
}

function companyClosedPage(ctx, p) {
  render(ctx, {
    status: 403, title: 'Partner account not open',
    hero: heroSlim({ title: 'Partner account not open', lead: `${p.company.name} is ${p.company.status}.` }),
    body: html`<section class="card narrow"><p>These pages open again when the partner team makes your company active. Ask the partner team if you think this is a mistake.</p></section>`,
  });
}

/**
 * Route guard for partner pages: signed in, in a partner company that is open (by default onboarding or active), and the
 * partner role allows `what` (see PARTNER_CAN). Sets ctx.partner.
 */
export const needPartner = (what, { statuses = ['onboarding', 'active'] } = {}) => [need(), async (req, res, next) => {
  const ctx = req.ctx;
  const p = await loadPartner(ctx);
  if (!p) return noCompanyPage(ctx);
  if (!statuses.includes(p.company.status)) return companyClosedPage(ctx, p);
  if (what && !partnerCan(p, what)) return forbidden(ctx);
  next();
}];

/** Menu entries for partner pages ({ href, label, what, order }): shown only to partner people whose role allows them. */
export const partnerMenu = (ctx, items) => (ctx.partner && ['onboarding', 'active'].includes(ctx.partner.company.status)
  ? items.filter((it) => partnerCan(ctx.partner, it.what)).map(({ what, ...it }) => it) : []);
/** Menu entries for staff pages: shown only with the permission. */
export const staffMenu = (ctx, items) => items.filter((it) => [].concat(it.perm).some((p) => has(ctx.user, p)));
