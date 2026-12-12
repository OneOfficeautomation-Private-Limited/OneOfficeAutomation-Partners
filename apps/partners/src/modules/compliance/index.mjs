// compliance: a partner's agreements, tax and registration documents with expiry dates and reminders (plan 5.2 #11).
// Kinds are data (list document_kinds, with Other). Files are stored by portal-core (type allowlist, size limit, virus
// scan when clamd is set). A daily job e-mails before a document ends (setting compliance.remind_days) and marks it
// expired after.
import { html, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, table as grid, when, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { parseMultipart, storeFiles, dropTemp, sendFile } from '@ooa-portals/portal-core/files.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, today, addDays, isDay, listChoice, listValue, staffWith } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters } from '../../lib/look.mjs';

const DOC_TYPES = new Set(['pdf', 'png', 'jpg', 'jpeg', 'docx', 'zip']);
const state = (d, day = today()) => (d.status === 'replaced' ? 'replaced' : d.expires_on && d.expires_on < day ? 'expired' : 'valid');

/** Interface (contract.md): { valid, expiring, expired } documents of a company (or all). */
async function summary(S, companyId = null, { days = 30 } = {}) {
  const rows = await S.db.all(`SELECT status, expires_on FROM compliance_documents${companyId ? ' WHERE company_id = ?' : ''}`, companyId ? [companyId] : []);
  const day = today(); const soon = addDays(day, days);
  const out = { valid: 0, expiring: 0, expired: 0 };
  for (const d of rows) {
    const s = state(d, day);
    if (s === 'expired') out.expired += 1;
    else if (s === 'valid') { out.valid += 1; if (d.expires_on && d.expires_on <= soon) out.expiring += 1; }
  }
  return out;
}

export const complianceModule = {
  id: 'compliance',
  name: 'Compliance documents',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [table('compliance_documents', {
      id: 'id', company_id: 'ref!', kind: 'str:60!', kind_other: 'str:100', title: 'str:200!', file_id: 'ref!', issued_on: 'date', expires_on: 'date', status: "str:20!='valid'",
      note: 'str:300', reminded_at: 'time', uploaded_by: 'ref', created_at: 'time!', updated_at: 'time!',
    }, { indexes: [['company_id'], ['expires_on']] })],
  }],
  permissions: staffPermissions([
    { key: 'compliance.view', label: 'See the compliance documents of every partner', group: 'Partners' },
    { key: 'compliance.manage', label: 'Add and replace compliance documents', group: 'Partners' },
  ]),
  roles: staffRoles({ 'compliance.view': ['partner_manager', 'finance', 'readonly'], 'compliance.manage': ['partner_manager', 'finance'] }),
  settings: [{ key: 'compliance.remind_days', value: 30, label: 'Days before a document ends to remind', group: 'Compliance', type: 'int' }],
  lists: [{ name: 'document_kinds', label: 'Compliance document kinds', items: [{ code: 'agreement', label: 'Signed partner agreement' }, { code: 'tax', label: 'Tax registration' }, { code: 'registration', label: 'Company registration' }, { code: 'insurance', label: 'Insurance' }, { code: 'nda', label: 'Non-disclosure agreement' }, { code: 'other', label: 'Other' }] }],
  templates: [{ key: 'compliance.expiring', label: 'Compliance document ends soon', subject: '{{title}} of {{company}} ends on {{until}}', body: 'Hello,\n\n"{{title}}" of {{company}} ends on {{until}}. Upload the new one: {{site}}/documents\n' }],
  summary,
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/documents', label: 'Documents', icon: 'file', group: 'Partners', perm: 'compliance.view', order: 35 }]), ...partnerMenu(ctx, [{ href: '/documents', label: 'Documents', icon: 'file', group: 'Company', what: 'compliance', order: 35 }])],
  tiles: (ctx) => [
    has(ctx.user, 'compliance.view') && { href: '/staff/documents', icon: 'shield', title: 'Compliance documents', desc: 'Agreements, tax and registration papers, and their end dates.' },
    ctx.partner && ['partner_admin', 'finance'].includes(ctx.partner.role) && { href: '/documents', icon: 'shield', title: 'Documents', desc: 'Your agreements, tax and registration papers.' },
  ].filter(Boolean),
  async companyPanels(ctx, company) {
    if (!has(ctx.user, 'compliance.view')) return null;
    const s = await summary(ctx.S, company.id);
    return html`<section class="card"><h2>Documents</h2><p>${s.valid} valid (${s.expiring} ending soon), ${s.expired} expired. <a href="/staff/documents?company=${company.id}">See them</a></p></section>`;
  },

  jobs: [{
    name: 'expiry', every: 6 * 3600000,
    async run(S) {
      const day = today();
      const days = Number(await S.settings.get('compliance.remind_days')) || 30;
      const team = S.module('team');
      const orgs = S.module('orgs');
      const staff = await staffWith(S, 'compliance.manage');
      for (const d of await S.db.all("SELECT * FROM compliance_documents WHERE status = 'valid' AND reminded_at IS NULL AND expires_on IS NOT NULL AND expires_on >= ? AND expires_on <= ?", [day, addDays(day, days)])) {
        const c = await orgs.company(S, d.company_id);
        const to = new Set([...(team ? await team.emails(S, d.company_id, ['partner_admin', 'finance']) : []), ...staff]);
        for (const e of to) await S.mail.queue({ to: e, template: 'compliance.expiring', vars: { title: d.title, company: c?.name ?? '', until: d.expires_on } });
        await S.db.update('compliance_documents', d.id, { reminded_at: now() });
        await S.audit(null, 'document.reminded', 'document', d.id, { to: to.size });
      }
      for (const d of await S.db.all("SELECT * FROM compliance_documents WHERE status = 'valid' AND expires_on IS NOT NULL AND expires_on < ?", [day])) {
        await S.db.update('compliance_documents', d.id, { status: 'expired', updated_at: now() });
        await S.audit(null, 'document.expire', 'document', d.id, changes(d, { status: 'expired' }));
        await S.events.emit('document.expired', { document_id: d.id, company_id: d.company_id });
      }
    },
  }],

  routes(r, S) {
    const db = S.db;
    const kindLabel = async () => { const m = new Map((await S.lists.items('document_kinds', { all: true })).map((i) => [i.code, i.label])); return (d) => (d.kind === 'other' ? `Other: ${d.kind_other ?? ''}` : m.get(d.kind) ?? d.kind); };
    const cols = (names, kl) => [['Company', (d) => names.get(d.company_id)], ['Kind', kl], ['Title', (d) => d.title], ['Issued', (d) => d.issued_on], ['Ends', (d) => d.expires_on], ['State', (d) => state(d)], ['Added', (d) => d.created_at]];
    const docTable = (ctx, rows, kl, names, base) => grid(rows, [...(names ? [{ label: 'Company', cell: (d) => names.get(d.company_id) ?? '' }] : []), { label: 'Document', cell: (d) => html`<a href="${base}/${d.id}/file">${d.title}</a>` }, { label: 'Kind', cell: kl },
      { label: 'Ends', cell: (d) => d.expires_on ?? '' }, { label: 'State', cell: (d) => statusBadge(state(d)) }, { label: 'Added', cell: (d) => when(ctx, d.created_at) }], { empty: 'No documents yet.' });
    const uploadForm = async (ctx, action, companyPick) => form(ctx, action, html`${companyPick ? field('Company', companyPick) : ''}<div class="row">${field('Kind', await listChoice(S, 'document_kinds', 'kind', 'tax'))} ${field('Title', input('title', '', { required: true }))}</div>
<div class="row">${field('Issued', input('issued_on', '', { type: 'date', max: 10 }))} ${field('Ends', input('expires_on', '', { type: 'date', max: 10 }))}</div>${field('File (PDF, image, Word or zip)', html`<input type="file" name="file" required>`)}<p>${button('Upload')}</p>`, { multipart: true });
    const save = async (req, companyId) => {
      const ctx = req.ctx;
      const got = await parseMultipart(req, { tmpDir: `${S.config.dataDir}/tmp`, maxBytes: 20 * 1048576, maxFiles: 1, allowed: DOC_TYPES });
      if (!ctx.checkCsrf(got.fields._csrf)) { await dropTemp(got.files); return 'The form was too old. Open the page again.'; }
      const b = got.fields;
      const cid = companyId ?? (await S.module('orgs').company(S, b.company_id))?.id;
      const kind = await listValue(S, 'document_kinds', b, 'kind');
      if (!cid || !kind.code || !str(b.title, 200) || (b.issued_on && !isDay(b.issued_on)) || (b.expires_on && !isDay(b.expires_on))) { await dropTemp(got.files); return 'Give the kind, a title and correct dates.'; }
      if (got.problems.length || !got.files.length) { await dropTemp(got.files); return got.problems.join(' ') || 'Choose a file.'; }
      const { kept, problems } = await storeFiles(S, got.files, ctx.user.id);
      if (!kept.length) return problems.join(' ');
      const row = { company_id: cid, kind: kind.code, kind_other: kind.other, title: str(b.title, 200), file_id: kept[0].id, issued_on: b.issued_on || null, expires_on: b.expires_on || null, status: 'valid', uploaded_by: ctx.user.id, created_at: now(), updated_at: now() };
      const id = await db.insert('compliance_documents', row);
      await ctx.audit('document.create', 'document', id, changes({}, row));
      // the same kind uploaded again replaces the older valid one
      for (const old of await db.all("SELECT * FROM compliance_documents WHERE company_id = ? AND kind = ? AND id <> ? AND status = 'valid' AND kind <> 'other'", [cid, kind.code, id])) {
        await db.update('compliance_documents', old.id, { status: 'replaced', updated_at: now() });
        await ctx.audit('document.replace', 'document', old.id, { ...changes(old, { status: 'replaced' }), by_document: id });
      }
      return null;
    };
    const fileOf = async (ctx, d) => {
      const f = await db.get('SELECT * FROM files WHERE id = ?', [d.file_id]);
      if (!f) return notFound(ctx);
      await ctx.audit('document.download', 'document', d.id, { company: d.company_id });
      sendFile(ctx.res, S, f);
    };

    r.get(['/staff/documents', '/staff/documents.csv'], need('compliance.view'), async (req, res) => {
      const ctx = req.ctx;
      const company = int(req.query.company);
      const rows = await db.all(`SELECT * FROM compliance_documents${company ? ' WHERE company_id = ?' : ''} ORDER BY expires_on IS NULL, expires_on, id DESC LIMIT 5000`, company ? [company] : []);
      const all = await S.module('orgs').companies(S);
      const names = new Map(all.map((c) => [c.id, c.name]));
      const kl = await kindLabel();
      if (wantsCsv(req)) return sendCsv(res, 'compliance-documents', rows, cols(names, kl));
      render(ctx, {
        title: 'Documents', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], 'Documents'], title: 'Compliance documents', lead: 'Soonest end date first.' }),
        body: html`${filters('/staff/documents', select('company', [{ value: '', label: 'Any partner' }, ...all.map((c) => ({ value: c.id, label: c.name }))], company ?? ''))}<p class="actions">${csvLink(ctx)}</p>${docTable(ctx, rows, kl, names, '/staff/documents')}
${has(ctx.user, 'compliance.manage') ? html`<section class="card"><h2>Add a document</h2>${await uploadForm(ctx, '/staff/documents', select('company_id', all.map((c) => ({ value: c.id, label: c.name })), company ?? ''))}</section>` : ''}`,
      });
    });
    r.post('/staff/documents', need('compliance.manage'), async (req, res) => {
      const problem = await save(req, null);
      await req.ctx.redirect('/staff/documents', problem ?? 'Document added.', problem ? 'error' : 'ok');
    });
    r.get('/staff/documents/:id/file', need('compliance.view'), async (req, res) => {
      const d = await db.get('SELECT * FROM compliance_documents WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!d) return notFound(req.ctx);
      await fileOf(req.ctx, d);
    });

    r.get(['/documents', '/documents.csv'], needPartner('compliance'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const rows = await db.all('SELECT * FROM compliance_documents WHERE company_id = ? ORDER BY id DESC', [p.company_id]);
      const kl = await kindLabel();
      if (wantsCsv(req)) return sendCsv(res, 'documents', rows, cols(new Map(), kl).slice(1));
      render(ctx, {
        title: 'Documents', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], 'Documents'], title: 'Your documents', lead: 'We remind you before a document ends.' }),
        body: html`<p class="actions">${csvLink(ctx)}</p>${docTable(ctx, rows, kl, null, '/documents')}<section class="card"><h2>Upload a document</h2>${await uploadForm(ctx, '/documents', null)}</section>`,
      });
    });
    r.post('/documents', needPartner('compliance'), async (req, res) => {
      const problem = await save(req, req.ctx.partner.company_id);
      await req.ctx.redirect('/documents', problem ?? 'Document uploaded.', problem ? 'error' : 'ok');
    });
    r.get('/documents/:id/file', needPartner('compliance'), async (req, res) => {
      const d = await db.get('SELECT * FROM compliance_documents WHERE id = ? AND company_id = ?', [int(req.params.id) ?? 0, req.ctx.partner.company_id]);
      if (!d) return notFound(req.ctx);
      await fileOf(req.ctx, d);
    });
  },
};
