// news: announcements to partners, targeted by level, partner type and region (none ticked: everyone), and requests
// from partners to the partner team, with an answer (plan 5.2 #10).
import { html, field, textBlock, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, textarea, table as grid, when, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { staffPermissions, staffRoles, needPartner, partnerMenu, staffMenu } from '../../lib/people.mjs';
import { wantsCsv, parseJson, many, listChoice, listValue, listChecks, staffWith } from '../../lib/web.mjs';
import { csvLink, statusBadge, filters } from '../../lib/look.mjs';

const shape = (p) => ({ ...p, levels: parseJson(p.levels, []), types: parseJson(p.types, []), regions: parseJson(p.regions, []) });
const reaches = (p, c) => (!p.levels.length || p.levels.includes(c.level)) && (!p.types.length || p.types.includes(c.type)) && (!p.regions.length || p.regions.some((x) => c.regions.includes(x)));
const STATES = ['open', 'answered', 'closed'];

export const newsModule = {
  id: 'news',
  name: 'News and requests',
  depends: ['orgs'],
  migrations: [{
    id: '001',
    tables: [
      table('news_posts', { id: 'id', title: 'str:200!', body: 'text!', levels: 'json', types: 'json', regions: 'json', active: 'bool!=1', published_at: 'time!', created_by: 'ref', created_at: 'time!', updated_at: 'time!' }, { indexes: [['published_at']] }),
      table('news_requests', {
        id: 'id', company_id: 'ref!', user_id: 'ref', topic: 'str:60', topic_other: 'str:100', subject: 'str:200!', body: 'text!', status: "str:20!='open'", answer: 'text', answered_by: 'ref', answered_at: 'time', created_at: 'time!',
      }, { indexes: [['company_id'], ['status']] }),
    ],
  }],
  permissions: staffPermissions([
    { key: 'news.manage', label: 'Write announcements to partners', group: 'Partners' },
    { key: 'news.requests', label: 'Answer requests from partners', group: 'Partners' },
  ]),
  roles: staffRoles({ 'news.manage': ['partner_manager'], 'news.requests': ['partner_manager', 'channel_sales'] }),
  lists: [{ name: 'request_topics', label: 'Request topics', items: [{ code: 'general', label: 'General' }, { code: 'sales', label: 'Sales support' }, { code: 'technical', label: 'Technical help' }, { code: 'marketing', label: 'Marketing' }, { code: 'other', label: 'Other' }] }],
  templates: [
    { key: 'news.request', label: 'Partner request (to the partner team)', subject: 'Request from {{company}}: {{subject}}', body: '{{company}} asks:\n\n{{body}}\n\nAnswer: {{site}}/staff/news/requests/{{id}}\n' },
    { key: 'news.answered', label: 'Request answered (to the partner)', subject: 'Answer: {{subject}}', body: 'Hello,\n\nThe partner team answered your request "{{subject}}":\n\n{{answer}}\n\n{{site}}/news/requests\n' },
  ],
  menu: (ctx) => [...staffMenu(ctx, [{ href: '/staff/news', label: 'News', icon: 'bell', group: 'Grow', perm: ['news.manage', 'news.requests'], order: 34 }]), ...partnerMenu(ctx, [{ href: '/news', label: 'News', icon: 'bell', group: 'Grow', what: 'news', order: 34 }])],
  tiles: (ctx) => [
    (has(ctx.user, 'news.manage') || has(ctx.user, 'news.requests')) && { href: '/staff/news', icon: 'chat', title: 'News and requests', desc: 'Announcements to partners and their questions.' },
    ctx.partner && { href: '/news', icon: 'chat', title: 'News', desc: 'Announcements, and ask the partner team.' },
  ].filter(Boolean),

  routes(r, S) {
    const db = S.db;
    const topicLabel = async () => { const m = new Map((await S.lists.items('request_topics', { all: true })).map((i) => [i.code, i.label])); return (q) => (q.topic === 'other' ? `Other: ${q.topic_other ?? ''}` : m.get(q.topic) ?? q.topic ?? ''); };
    const reqCols = (names, tl) => [['Id', (q) => q.id], ['Company', (q) => names.get(q.company_id)], ['Topic', tl], ['Subject', (q) => q.subject], ['Status', (q) => q.status], ['Asked', (q) => q.created_at], ['Answered', (q) => q.answered_at]];

    r.get(['/staff/news', '/staff/news.csv'], need(['news.manage', 'news.requests']), async (req, res) => {
      const ctx = req.ctx;
      const status = STATES.includes(req.query.status) ? req.query.status : '';
      const posts = (await db.all('SELECT * FROM news_posts ORDER BY published_at DESC LIMIT 200')).map(shape);
      const reqs = await db.all(`SELECT * FROM news_requests${status ? ' WHERE status = ?' : ''} ORDER BY id DESC LIMIT 5000`, status ? [status] : []);
      const names = new Map((await S.module('orgs').companies(S)).map((c) => [c.id, c.name]));
      const tl = await topicLabel();
      if (wantsCsv(req)) return sendCsv(res, 'partner-requests', reqs, reqCols(names, tl));
      const manage = has(ctx.user, 'news.manage');
      render(ctx, {
        title: 'News', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], 'News'], title: 'News and requests' }),
        body: html`<section class="card"><h2>Requests from partners</h2>${filters('/staff/news', select('status', [{ value: '', label: 'Any status' }, ...STATES.map((s) => ({ value: s, label: s }))], status))}<p class="actions">${csvLink(ctx)}</p>
${grid(reqs, [{ label: 'Subject', cell: (q) => html`<a href="/staff/news/requests/${q.id}">${q.subject}</a>` }, { label: 'Company', cell: (q) => names.get(q.company_id) ?? '' }, { label: 'Topic', cell: tl }, { label: 'Status', cell: (q) => statusBadge(q.status) }, { label: 'Asked', cell: (q) => when(ctx, q.created_at) }], { empty: 'No requests.' })}</section>
<section class="card"><h2>Announcements</h2>${grid(posts, [{ label: 'Title', cell: (p) => p.title }, { label: 'For', cell: (p) => [p.levels.join(', ') || 'all levels', p.types.join(', ') || 'all types', p.regions.join(', ') || 'all regions'].join('; ') },
  { label: 'Published', cell: (p) => when(ctx, p.published_at) }, ...(manage ? [{ label: '', cell: (p) => form(ctx, `/staff/news/posts/${p.id}`, html`<input type="hidden" name="active" value="${Number(p.active) ? '0' : '1'}">${button(Number(p.active) ? 'Withdraw' : 'Publish again', { kind: 'secondary small' })}`, { cls: 'inline' }) }] : [])], { empty: 'No announcements yet.' })}
${manage ? html`<details><summary>Write an announcement</summary>${form(ctx, '/staff/news/posts', html`${field('Title', input('title', '', { required: true }))}${field('Text', textarea('body', '', { rows: 8, required: true, max: 20000 }))}
${field('For levels', await listChecks(S, 'partner_levels', 'levels', []))}${field('For partner types', await listChecks(S, 'partner_types', 'types', []))}${field('For regions', await listChecks(S, 'partner_regions', 'regions', []))}<p>${button('Publish')}</p>`)}</details>` : ''}</section>`,
      });
    });
    r.post('/staff/news/posts', need('news.manage'), async (req, res) => {
      const ctx = req.ctx;
      const codes = async (l) => (await S.lists.items(l)).map((x) => x.code);
      const lv = await codes('partner_levels'); const ty = await codes('partner_types'); const rg = await codes('partner_regions');
      const row = { title: str(req.body.title, 200), body: str(req.body.body, 20000), levels: JSON.stringify(many(req.body.levels).filter((x) => lv.includes(x))), types: JSON.stringify(many(req.body.types).filter((x) => ty.includes(x))), regions: JSON.stringify(many(req.body.regions).filter((x) => rg.includes(x))), active: 1, published_at: now(), created_by: ctx.user.id, created_at: now(), updated_at: now() };
      if (!row.title || !row.body) return ctx.redirect('/staff/news', 'Give a title and the text.', 'error');
      const id = await db.insert('news_posts', row);
      await ctx.audit('news.create', 'news_post', id, changes({}, row));
      await S.events.emit('news.published', { post_id: id });
      await ctx.redirect('/staff/news', 'Published.');
    });
    r.post('/staff/news/posts/:id', need('news.manage'), async (req, res) => {
      const ctx = req.ctx;
      const p = await db.get('SELECT * FROM news_posts WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!p) return notFound(ctx);
      const after = { active: req.body.active === '1' ? 1 : 0 };
      await db.update('news_posts', p.id, { ...after, updated_at: now() });
      await ctx.audit('news.update', 'news_post', p.id, changes(p, after));
      await ctx.redirect('/staff/news', 'Saved.');
    });
    r.get('/staff/news/requests/:id', need('news.requests'), async (req, res) => {
      const ctx = req.ctx;
      const q = await db.get('SELECT * FROM news_requests WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!q) return notFound(ctx);
      const c = await S.module('orgs').company(S, q.company_id);
      render(ctx, {
        title: q.subject, hero: heroSlim({ crumbs: [['/', 'Home'], ['/staff/news', 'News'], q.subject], title: q.subject, meta: html`${statusBadge(q.status)} ${c?.name ?? ''}` }),
        body: html`<section class="card"><div class="prose">${textBlock(q.body)}</div></section>${q.answer ? html`<section class="card"><h2>Answer</h2><div class="prose">${textBlock(q.answer)}</div></section>` : ''}
<section class="card">${form(ctx, `/staff/news/requests/${q.id}`, html`${field('Answer', textarea('answer', '', { rows: 5, max: 20000 }))}<label class="check"><input type="checkbox" name="close"> Close the request</label><p>${button('Send')}</p>`)}</section>`,
      });
    });
    r.post('/staff/news/requests/:id', need('news.requests'), async (req, res) => {
      const ctx = req.ctx;
      const q = await db.get('SELECT * FROM news_requests WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!q) return notFound(ctx);
      const answer = str(req.body.answer, 20000);
      const after = { status: checked(req.body.close) ? 'closed' : answer ? 'answered' : q.status, ...(answer ? { answer, answered_by: ctx.user.id, answered_at: now() } : {}) };
      await db.update('news_requests', q.id, after);
      await ctx.audit('request.answer', 'news_request', q.id, changes(q, after));
      if (answer && q.user_id) { const u = await db.get('SELECT email FROM users WHERE id = ?', [q.user_id]); if (u) await S.mail.queue({ to: u.email, template: 'news.answered', vars: { subject: q.subject, answer } }); }
      await ctx.redirect(`/staff/news/requests/${q.id}`, 'Saved.');
    });

    // ---------- partners ----------
    r.get('/news', needPartner('news'), async (req, res) => {
      const ctx = req.ctx;
      const posts = (await db.all('SELECT * FROM news_posts WHERE active = 1 ORDER BY published_at DESC LIMIT 100')).map(shape).filter((p) => reaches(p, ctx.partner.company));
      render(ctx, {
        title: 'News', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], 'News'], title: 'News', actions: html`<a class="btn on-navy" href="/news/requests">Ask the partner team</a>` }),
        body: posts.length ? posts.map((p) => html`<section class="card"><h2>${p.title}</h2><p class="muted small">${when(ctx, p.published_at)}</p><div class="prose">${textBlock(p.body)}</div></section>`) : html`<p class="muted">No news yet.</p>`,
      });
    });
    r.get(['/news/requests', '/news/requests.csv'], needPartner('news'), async (req, res) => {
      const ctx = req.ctx;
      const p = ctx.partner;
      const rows = await db.all('SELECT * FROM news_requests WHERE company_id = ? ORDER BY id DESC', [p.company_id]);
      const tl = await topicLabel();
      if (wantsCsv(req)) return sendCsv(res, 'requests', rows, reqCols(new Map([[p.company_id, p.company.name]]), tl).filter(([h]) => h !== 'Company'));
      render(ctx, {
        title: 'Requests', wide: true, hero: heroSlim({ crumbs: [['/', 'Home'], ['/news', 'News'], 'Requests'], title: 'Your requests to the partner team' }),
        body: html`<p class="actions">${csvLink(ctx)}</p>${grid(rows, [{ label: 'Subject', cell: (q) => q.subject }, { label: 'Topic', cell: tl }, { label: 'Status', cell: (q) => statusBadge(q.status) }, { label: 'Answer', cell: (q) => (q.answer ? textBlock(q.answer) : '') }, { label: 'Asked', cell: (q) => when(ctx, q.created_at) }], { empty: 'No requests yet.' })}
<section class="card"><h2>Ask</h2>${form(ctx, '/news/requests', html`${field('Topic', await listChoice(S, 'request_topics', 'topic', 'general'))}${field('Subject', input('subject', '', { required: true }))}${field('Question', textarea('body', '', { rows: 5, required: true, max: 20000 }))}<p>${button('Send')}</p>`)}</section>`,
      });
    });
    r.post('/news/requests', needPartner('news'), async (req, res) => {
      const ctx = req.ctx;
      const t = await listValue(S, 'request_topics', req.body, 'topic');
      const row = { company_id: ctx.partner.company_id, user_id: ctx.user.id, topic: t.code, topic_other: t.other, subject: str(req.body.subject, 200), body: str(req.body.body, 20000), status: 'open', created_at: now() };
      if (!row.subject || !row.body) return ctx.redirect('/news/requests', 'Give a subject and your question.', 'error');
      const id = await db.insert('news_requests', row);
      await ctx.audit('request.create', 'news_request', id, changes({}, row));
      for (const to of await staffWith(S, 'news.requests')) await S.mail.queue({ to, template: 'news.request', vars: { company: ctx.partner.company.name, subject: row.subject, body: row.body, id } });
      await ctx.redirect('/news/requests', 'Sent. The partner team answers by e-mail and here.');
    });
  },
};
