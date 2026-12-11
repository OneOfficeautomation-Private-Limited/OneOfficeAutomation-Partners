// Shared test harness: a real portal (all modules switched on unless the env says otherwise) on SQLite in memory, or on
// MySQL in CI (TEST_DB=mysql; the test database is emptied first, test files run one at a time), with people, signed-in
// browsers (cookie jar + CSRF) and a stand-in for the other services' HTTP calls.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDb, now } from '@ooa-portals/portal-core/db.mjs';
import { createApp } from '@ooa-portals/portal-core/app.mjs';
import { hashPassword } from '@ooa-portals/portal-core/auth.mjs';
import { grantRoles } from '@ooa-portals/portal-core/modules/accounts.mjs';
import { configFromEnv } from '../src/config.mjs';
import { allModules, modulesFor } from '../src/modules/index.mjs';
import { switchName } from '../src/lib/switches.mjs';

export const PW = 'correct-horse-battery-9';
export const KEY_COM = 'c'.repeat(40);
export const KEY_LICENSES = 'l'.repeat(40);
const quiet = { info() {}, warn() {}, error(m) { if (!/job /.test(m)) console.error(m); } };

const dbConfig = () => (process.env.TEST_DB === 'mysql'
  ? { dialect: 'mysql', host: process.env.DB_HOST ?? '127.0.0.1', port: Number(process.env.DB_PORT ?? 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME }
  : { dialect: 'sqlite', file: ':memory:' });

/** Every off-by-default module switched on, plus the given switches. */
export const allOn = (extra = {}) => ({ ...Object.fromEntries(allModules.filter((m) => m.offByDefault).map((m) => [switchName(m), 'on'])), ...extra });

/**
 * Starts a portal. env: switches and settings (SERVICE_KEY_COM, ...). fetch: stand-in for calls to other services
 * ((url, init) => Response). Returns helpers; call close() at the end.
 */
let open = 0;
export async function startPortal({ env = {}, fetch } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'partners-test-'));
  const fullEnv = { PARTNERS_DATA_DIR: dir, ...allOn(), ...env };
  // A second portal started while one is open (a few tests do) gets its own database (MySQL: DB_NAME_2), so it does not
  // empty the first one's tables.
  const cfg = dbConfig();
  if (cfg.dialect === 'mysql' && open > 0) cfg.database = process.env.DB_NAME_2;
  const db = await createDb(cfg);
  open++;
  if (db.dialect === 'mysql') {
    if (!/_test$/.test(cfg.database ?? '')) throw new Error('TEST_DB=mysql needs databases whose names end in _test (DB_NAME, DB_NAME_2; they are emptied).');
    for (const row of await db.all('SHOW TABLES')) await db.exec(`DROP TABLE \`${Object.values(row)[0]}\``);
  }
  const config = configFromEnv(fullEnv);
  if (fetch) config.fetch = fetch;
  const { app, S } = await createApp({ db, config, modules: modulesFor(fullEnv, quiet), log: quiet });
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  S.config.baseUrl = base;
  const cookieName = config.site.cookie;

  async function person(email, roles = ['member'], { name } = {}) {
    const id = await db.insert('users', { email, name: name ?? email.split('@')[0], password_hash: await hashPassword(PW), status: 'active', audience: roles.includes('member') ? 'member' : 'staff', email_verified: 1, created_at: now() });
    await grantRoles(db, id, roles);
    return id;
  }
  function browser() {
    let cookie = '';
    return {
      async go(p, opts = {}) {
        const r = await globalThis.fetch(base + p, { redirect: 'manual', ...opts, headers: { ...(opts.headers ?? {}), ...(cookie ? { cookie } : {}) } });
        for (const c of r.headers.getSetCookie?.() ?? []) if (c.startsWith(`${cookieName}=`)) cookie = c.split(';')[0];
        return r;
      },
      async text(p) { const r = await this.go(p); return { status: r.status, body: await r.text(), headers: r.headers }; },
      async csrf(p = '/me') { const h = await (await this.go(p)).text(); return h.match(/name="_csrf" value="([^"]+)"/)?.[1]; },
      async post(p, fields = {}, from = '/me') {
        const _csrf = await this.csrf(from);
        const body = new URLSearchParams();
        body.append('_csrf', _csrf ?? '');
        for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) body.append(k, x);
        return this.go(p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
      },
      async upload(p, fields, file, name, from = '/me', fieldName = 'file') {
        const fd = new FormData();
        fd.append('_csrf', await this.csrf(from));
        for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) fd.append(k, x);
        fd.append(fieldName, new Blob([file]), name);
        return this.go(p, { method: 'POST', body: fd });
      },
      async flash(p) { return (await (await this.go(p)).text()).match(/class="flash[^"]*"[^>]*>([^<]*)/)?.[1] ?? ''; },
    };
  }
  async function signedIn(email) {
    const b = browser();
    const r = await b.post('/signin', { email, password: PW }, '/signin');
    assert.equal(r.status, 303, `sign-in of ${email}`);
    return b;
  }
  /** Calls an /api/ address with a service key. */
  async function api(p, { key, method = 'GET', body } = {}) {
    const r = await globalThis.fetch(base + p, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    let json = null;
    const text = await r.text();
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: r.status, json, text, headers: r.headers };
  }
  /** A partner company with people: { id, code, admin, sales, ... } (ids of users), made through the module interfaces. */
  async function partnerCompany(name, { status = 'active', people = {} } = {}) {
    const id = await S.module('orgs').createCompany(S, { name, status, countries: ['IN'], type: 'reseller' });
    const c = await S.module('orgs').company(S, id);
    const out = { id, code: c.code };
    for (const [role, email] of Object.entries(people)) {
      out[role] = await person(email);
      await db.insert('team_members', { company_id: id, user_id: out[role], email, name: email.split('@')[0], role, status: 'active', created_at: now(), updated_at: now(), joined_at: now() });
    }
    return out;
  }
  async function auditHas(action, objectId) {
    const row = await db.get(`SELECT * FROM audit_log WHERE action = ?${objectId != null ? ' AND object_id = ?' : ''} ORDER BY id DESC LIMIT 1`, objectId != null ? [action, String(objectId)] : [action]);
    return row ? { ...row, detail: row.detail ? JSON.parse(row.detail) : null } : null;
  }
  async function close() {
    open--;
    await new Promise((ok) => server.close(ok));
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
  return { S, db, base, dir, person, browser, signedIn, api, partnerCompany, auditHas, close };
}

/** A stand-in for another service: records calls, answers with handler(url, body) -> [status, json]. */
export function fakeService(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), method: init.method ?? 'GET', body, auth: init.headers?.authorization });
    const [status, json] = await handler(String(url), body, init);
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: fetchImpl, calls };
}

/** Checks that switching a module off takes its addresses away (404) while another still answers. */
export async function checkSwitchedOff(name, offPaths, stillPath) {
  const p = await startPortal({ env: { [name]: 'off' } });
  try {
    await p.person('admin@off.test', ['admin']);
    const b = await p.signedIn('admin@off.test');
    for (const x of offPaths) {
      const r = x.startsWith('/api/') ? await p.api(x) : await b.go(x);
      assert.equal(r.status, 404, `${x} with ${name}=off`);
    }
    if (stillPath) assert.equal((await b.go(stillPath)).status, 200, `${stillPath} still works with ${name}=off`);
    return p.S;
  } finally { await p.close(); }
}
