// news: targeted posts, requests to the partner team and answers, scoping, CSV, audit, switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, checkSwitchedOff } from './helpers.mjs';

let P; let one; let two;
before(async () => {
  P = await startPortal();
  await P.person('pm@x.test', ['partner_manager']);
  await P.person('cs@x.test', ['channel_sales']);
  one = await P.partnerCompany('One Ltd', { people: { partner_admin: 'admin@one.test', sales: 'sales@one.test' } });
  two = await P.partnerCompany('Two Ltd', { people: { partner_admin: 'admin@two.test' } });
  await P.db.update('orgs_companies', two.id, { regions: JSON.stringify(['emea']) });
});
after(async () => { await P.close(); });

test('news: posts reach only the partners they target; requests go to the team and are answered', async () => {
  const s = await P.signedIn('pm@x.test');
  await s.post('/staff/news/posts', { title: 'EMEA event', body: 'See you in Dubai.', regions: 'emea' }, '/staff/news');
  await s.post('/staff/news/posts', { title: 'For everyone', body: 'Release 5 is out.' }, '/staff/news');
  assert.ok(await P.auditHas('news.create'));
  const a1 = await P.signedIn('admin@one.test');
  const n1 = await a1.text('/news');
  assert.match(n1.body, /For everyone/);
  assert.doesNotMatch(n1.body, /EMEA event/);
  const a2 = await P.signedIn('admin@two.test');
  assert.match((await a2.text('/news')).body, /EMEA event/);
  await a1.post('/news/requests', { topic: 'technical', subject: 'Need a sandbox', body: 'Please send one.' }, '/news/requests');
  const q = await P.db.get("SELECT * FROM news_requests WHERE subject = 'Need a sandbox'");
  assert.equal(Number(q.company_id), one.id);
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'news.request' AND to_addr = 'cs@x.test'"));
  const c = await P.signedIn('cs@x.test');
  await c.post(`/staff/news/requests/${q.id}`, { answer: 'Sent to your inbox.' }, `/staff/news/requests/${q.id}`);
  assert.equal((await P.db.get('SELECT status FROM news_requests WHERE id = ?', [q.id])).status, 'answered');
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'news.answered' AND to_addr = 'admin@one.test'"));
  assert.doesNotMatch((await a2.text('/news/requests?format=csv')).body, /sandbox/);
  assert.match((await a1.text('/news/requests?format=csv')).body, /sandbox/);
  assert.match((await c.text('/staff/news?format=csv')).body, /Need a sandbox/);
  assert.equal((await c.post('/staff/news/posts', { title: 'x', body: 'y' }, '/staff/news')).status, 403);
});

test('NEWS=off: its pages 404; reports still work', async () => {
  await checkSwitchedOff('NEWS', ['/staff/news', '/news', '/news/requests'], '/staff/reports');
});
