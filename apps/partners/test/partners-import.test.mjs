// The partner import script (scripts/partners-import.mjs) with many kinds of export file, run the way the server runs it
// (a separate `node` process on a temp file): a full good file and what it writes to the database, files that cannot be
// read (empty, broken JSON, wrong encoding), files with the wrong shape or column names or value types, duplicate rows,
// running the same file again, and sending to the portal (default address, errors). Also sendImport on its own.
// --direct uses a fresh SQLite file per case (MySQL job: the second test database, emptied first).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '@ooa-portals/portal-core/db.mjs';
import { idsChecksum } from '../src/lib/importer.mjs';
import { sendImport } from '../scripts/partners-import.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mysql = process.env.TEST_DB === 'mysql';
let dir; let n = 0;

before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'partners-import-')); });
after(async () => { await rm(dir, { recursive: true, force: true }); });

/** Runs the script with only the given settings (plus the coverage folder of the test run, so its lines count). */
const run = (args, env = {}) => new Promise((ok) => {
  const cov = process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {};
  execFile(process.execPath, ['scripts/partners-import.mjs', ...args], { cwd: appDir, env: { PATH: process.env.PATH, ...cov, ...env }, timeout: 60000 }, (err, stdout, stderr) => {
    ok({ code: err ? err.code : 0, stdout, stderr });
  });
});

/** Writes a file into the temp folder: an object is written as JSON, a string or Buffer as it is. */
async function file(content) {
  const p = path.join(dir, `export-${++n}.json`);
  await writeFile(p, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
  return p;
}

/** An empty database for --direct: { env for the script, dbCfg to look inside }. */
async function freshDb() {
  const data = path.join(dir, `data-${++n}`);
  if (!mysql) return { env: { PARTNERS_DATA_DIR: data }, dbCfg: { dialect: 'sqlite', file: path.join(data, 'partners.sqlite') } };
  const dbCfg = { dialect: 'mysql', host: process.env.DB_HOST ?? '127.0.0.1', port: Number(process.env.DB_PORT ?? 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME_2 };
  assert.match(dbCfg.database ?? '', /_test$/, 'DB_NAME_2 must be a test database (it is emptied)');
  const db = await createDb(dbCfg);
  try { for (const row of await db.all('SHOW TABLES')) await db.exec(`DROP TABLE \`${Object.values(row)[0]}\``); } finally { await db.close(); }
  return { env: { PARTNERS_DATA_DIR: data, DB_DIALECT: 'mysql', DB_HOST: dbCfg.host, DB_PORT: String(dbCfg.port), DB_USER: dbCfg.user, DB_PASSWORD: dbCfg.password, DB_NAME: dbCfg.database }, dbCfg };
}

/** Opens the database and runs fn(db); closes it after. */
async function inDb(dbCfg, fn) {
  const db = await createDb(dbCfg);
  try { return await fn(db); } finally { await db.close(); }
}
const count = async (db, table, where = '1 = 1', params = []) => Number((await db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, params)).n);
const checksumOf = (r) => r.stdout.match(/^Checksum of the ids: ([0-9a-f]{64})$/m)?.[1];

// A full export as .com writes it, with .com's column names and values.
const FULL = {
  partner_orgs: [
    { id: 'org-a', company: 'Acme Partners', status: 'active', country: 'India', type: 'reseller', website: 'https://acme.example.test', about: 'Sells and supports.', created_at: '2025-03-04T05:06:07.000Z', lead_id: 'lead-1' },
    { id: 'org-b', company: 'Beta Systems', status: 'inactive', country: 'Atlantis', type: 'Quantum broker', listed: 0, checklist: '{"kyc":true}' },
    { id: 'org-c', company: 'Gamma Group' },
  ],
  partner_users: [
    { id: 'u-1', org_id: 'org-a', email: 'Owner@Acme.Example.Test ', name: 'Olga Owner', role: 'owner' },
    { id: 'u-2', org_id: 'org-a', email: 'sam@acme.example.test', name: 'Sam Sales', role: 'member', active: 0 },
    { id: 'u-3', org_id: 'org-missing', email: 'nobody@acme.example.test' },
    { id: 'u-4', org_id: 'org-b', email: 'not-an-email' },
  ],
  deals: [
    { id: 'd-1', org_id: 'org-a', customer: 'Hooli', email: 'buyer@hooli.example.test', country: 'India', value: '12500.4', status: 'approved', protected_until: '2026-06-30T00:00:00Z', created_by: 'Sam Sales' },
    { id: 'd-2', org_id: 'org-b', customer: 'Initech', country: 'Narnia', value: 'about ten thousand', status: 'something-new' },
    { id: 'd-3', org_id: 'org-missing', customer: 'Nobody Inc' },
  ],
  leads: [
    { id: 'lead-1', kind: 'partner', stage: 'approved', payload: JSON.stringify({ pc: 'Acme Partners', pn: 'Olga Owner', pe: 'owner@acme.example.test', pk: 'India', pt: 'Reseller', pm: 'Hello' }), created_at: '2025-03-01T09:00:00Z' },
    { id: 'lead-2', kind: 'partner', payload: '{ broken json' },
    { id: 'lead-3', kind: 'customer', payload: {} },
    { id: 'lead-4', payload: { pn: 'Only A Name', pt: 'Not sure yet' }, stage: 'rejected' },
  ],
};

test('a full good export goes into the database: counts, checksum and every kind of row as .com had it', async () => {
  const { env, dbCfg } = await freshDb();
  const r = await run([await file(FULL), '--direct'], env);
  assert.equal(r.code, 0, r.stderr);
  // people: u-1 and u-2 (u-3 has no company here, u-4 no valid e-mail); deals: d-1, d-2 (d-3 has no company); applications: all partner leads
  assert.match(r.stdout, /^Imported: 3 orgs, 2 people, 2 deals, 3 applications\.$/m);
  assert.equal(checksumOf(r), idsChecksum(['org-a', 'org-b', 'org-c', 'u-1', 'u-2', 'd-1', 'd-2', 'lead-1', 'lead-2', 'lead-4']));
  await inDb(dbCfg, async (db) => {
    const a = await db.get("SELECT * FROM orgs_companies WHERE com_id = 'org-a'");
    assert.equal(a.name, 'Acme Partners');
    assert.equal(a.status, 'active');
    assert.equal(a.type, 'reseller');
    assert.deepEqual(JSON.parse(a.countries), ['IN']);
    assert.equal(a.website, 'https://acme.example.test');
    assert.equal(String(a.created_at).slice(0, 19).replace('T', ' '), '2025-03-04 05:06:07');
    assert.match(a.notes, /Moved from oneofficeautomation\.com \(org-a\)\./);
    const b = await db.get("SELECT * FROM orgs_companies WHERE com_id = 'org-b'");
    assert.equal(b.status, 'suspended', '.com inactive becomes suspended');
    assert.equal(b.type, 'other');
    assert.equal(b.type_other, 'Quantum broker');
    assert.equal(Number(b.listed), 0);
    assert.deepEqual(JSON.parse(b.countries), []);
    assert.match(b.notes, /Country on \.com: Atlantis\./);
    assert.match(b.notes, /Checklist on \.com: \{"kyc":true\}/);
    const c = await db.get("SELECT * FROM orgs_companies WHERE com_id = 'org-c'");
    assert.equal(c.status, 'onboarding', 'no status on .com: onboarding');

    const people = await db.all('SELECT * FROM team_members ORDER BY com_id');
    assert.deepEqual(people.map((p) => [p.com_id, p.email, p.role, p.status, p.company_id]), [
      ['u-1', 'owner@acme.example.test', 'partner_admin', 'invited', a.id],
      ['u-2', 'sam@acme.example.test', 'sales', 'removed', a.id],
    ]);

    const d1 = await db.get("SELECT * FROM deals_deals WHERE com_id = 'd-1'");
    assert.equal(d1.company_id, a.id);
    assert.equal(d1.customer_name, 'Hooli');
    assert.equal(d1.customer_domain, 'hooli.example.test');
    assert.equal(d1.customer_country, 'IN');
    assert.equal(Number(d1.value_amount), 12500);
    assert.equal(d1.status, 'approved');
    assert.equal(String(d1.protected_until).slice(0, 10), '2026-06-30');
    assert.equal(d1.created_by_name, 'Sam Sales');
    const d2 = await db.get("SELECT * FROM deals_deals WHERE com_id = 'd-2'");
    assert.equal(d2.value_amount, null, 'a value that is not a number is kept as text only');
    assert.equal(d2.value_text, 'about ten thousand');
    assert.equal(d2.customer_country, null);
    assert.equal(d2.country_text, 'Narnia');
    assert.equal(d2.status, 'submitted', 'an unknown .com status becomes submitted');
    assert.equal(await count(db, 'deals_deals', "com_id = 'd-3'"), 0);

    const apps = await db.all('SELECT * FROM onboarding_applications ORDER BY ref');
    assert.deepEqual(apps.map((x) => [x.ref, x.source, x.company_name, x.status, x.company_id]), [
      ['lead-1', 'import', 'Acme Partners', 'approved', a.id],
      ['lead-2', 'import', 'Unknown company', 'new', null],
      ['lead-4', 'import', 'Only A Name', 'declined', null],
    ]);
    assert.equal(apps[0].country, 'IN');
    assert.equal(apps[0].contact_email, 'owner@acme.example.test');
    assert.equal(apps[0].message, 'Hello');
    assert.equal(apps[2].type, null, '"Not sure yet" is no type');

    const audit = await db.get("SELECT * FROM audit_log WHERE action = 'import.com' ORDER BY id DESC LIMIT 1");
    assert.ok(audit, 'the import is in the audit log');
    assert.equal(JSON.parse(audit.detail).checksum, checksumOf(r));
  });
});

test('running the same file again adds nothing and gives the same counts and checksum; a grown file adds only the new rows', async () => {
  const { env, dbCfg } = await freshDb();
  const p = await file(FULL);
  const first = await run([p, '--direct'], env);
  assert.equal(first.code, 0, first.stderr);
  const tables = ['orgs_companies', 'team_members', 'deals_deals', 'onboarding_applications'];
  const before = await inDb(dbCfg, async (db) => Promise.all(tables.map((t) => count(db, t))));
  const second = await run([p, '--direct'], env);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(second.stdout, first.stdout);
  assert.deepEqual(await inDb(dbCfg, async (db) => Promise.all(tables.map((t) => count(db, t)))), before);

  const grown = structuredClone(FULL);
  grown.partner_orgs.push({ id: 'org-d', company: 'Delta Ltd', status: 'active' });
  grown.deals.push({ id: 'd-4', org_id: 'org-d', customer: 'Umbrella' });
  // a person already on the team by e-mail (made before the import, no .com id) gets the .com id instead of a second row
  grown.partner_users.push({ id: 'u-9', org_id: 'org-a', email: 'pat@acme.example.test', name: 'Pat' });
  await inDb(dbCfg, async (db) => {
    const a = await db.get("SELECT id FROM orgs_companies WHERE com_id = 'org-a'");
    await db.insert('team_members', { company_id: a.id, email: 'pat@acme.example.test', name: 'Pat', role: 'sales', status: 'invited', created_at: '2026-01-01 00:00:00', updated_at: '2026-01-01 00:00:00' });
  });
  const third = await run([await file(grown), '--direct'], env);
  assert.equal(third.code, 0, third.stderr);
  assert.match(third.stdout, /^Imported: 4 orgs, 3 people, 3 deals, 3 applications\.$/m);
  await inDb(dbCfg, async (db) => {
    assert.equal(await count(db, 'orgs_companies'), before[0] + 1);
    assert.equal(await count(db, 'deals_deals'), before[2] + 1);
    assert.equal(await count(db, 'team_members', "email = 'pat@acme.example.test'"), 1);
    assert.equal((await db.get("SELECT com_id FROM team_members WHERE email = 'pat@acme.example.test'")).com_id, 'u-9');
  });
});

test('duplicate rows in one file make one row each in the database, and the counts and checksum take each id once', async () => {
  const { env, dbCfg } = await freshDb();
  const dup = {
    partner_orgs: [{ id: 'org-x', company: 'Xeno' }, { id: 'org-x', company: 'Xeno again' }],
    partner_users: [
      { id: 'u-x', org_id: 'org-x', email: 'x@xeno.example.test' }, { id: 'u-x', org_id: 'org-x', email: 'x@xeno.example.test' },
      // the same person under a second .com id: still one team row, keeping the first id
      { id: 'u-y', org_id: 'org-x', email: 'X@xeno.example.test' },
    ],
    deals: [{ id: 'd-x', org_id: 'org-x', customer: 'One' }, { id: 'd-x', org_id: 'org-x', customer: 'Two' }],
    leads: [{ id: 'l-x', payload: { pc: 'Xeno' } }, { id: 'l-x', payload: { pc: 'Xeno 2' } }],
  };
  const r = await run([await file(dup), '--direct'], env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Imported: 1 orgs, 2 people, 1 deals, 1 applications\.$/m);
  assert.equal(checksumOf(r), idsChecksum(['org-x', 'u-x', 'u-y', 'd-x', 'l-x']));
  await inDb(dbCfg, async (db) => {
    assert.deepEqual((await db.all('SELECT name FROM orgs_companies')).map((x) => x.name), ['Xeno'], 'the first row wins');
    assert.deepEqual((await db.all('SELECT com_id FROM team_members')).map((x) => x.com_id), ['u-x']);
    assert.deepEqual((await db.all('SELECT customer_name FROM deals_deals')).map((x) => x.customer_name), ['One']);
    assert.deepEqual((await db.all('SELECT company_name FROM onboarding_applications')).map((x) => x.company_name), ['Xeno']);
  });
});

test('files that cannot be read are refused before anything is written: empty, blank, broken, not UTF-8', async () => {
  const { env, dbCfg } = await freshDb();
  const cases = [
    ['empty', await file('')],
    ['blank', await file('  \n\t ')],
    ['cut off', await file(JSON.stringify(FULL).slice(0, 200))],
    ['trailing comma', await file('{ "partner_orgs": [], }')],
    // UTF-16 (as some Windows tools save it): not UTF-8
    ['UTF-16', await file(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify({ partner_orgs: [] }), 'utf16le')]))],
  ];
  for (const [what, p] of cases) {
    const r = await run([p, '--direct'], env);
    assert.equal(r.code, 2, what);
    assert.match(r.stderr, /^Cannot read /, what);
    assert.equal(r.stdout, '', what);
  }
  // nothing was opened or made
  if (!mysql) await assert.rejects(import('node:fs/promises').then((fs) => fs.access(dbCfg.file)), /ENOENT/);
});

test('a file in a single-byte encoding (not UTF-8) is refused with what to do, and nothing is written', async () => {
  const { env, dbCfg } = await freshDb();
  const latin1 = Buffer.from(JSON.stringify({ partner_orgs: [{ id: 'org-l', company: 'Société Générale Partners' }] }), 'latin1');
  const r = await run([await file(latin1), '--direct'], env);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /^Cannot read .*: the file is not UTF-8\. Save it as UTF-8 and try again\.$/m);
  assert.equal(r.stdout, '');
  if (!mysql) await assert.rejects(import('node:fs/promises').then((fs) => fs.access(dbCfg.file)), /ENOENT/);
});

test('a UTF-8 file with a byte-order mark is read: the mark is taken off and accents stay as they are', async () => {
  const { env, dbCfg } = await freshDb();
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({ partner_orgs: [{ id: 'org-b', company: 'Société Générale Partners' }] }))]);
  const r = await run([await file(bom), '--direct'], env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Imported: 1 orgs/m);
  const name = await inDb(dbCfg, async (db) => (await db.get("SELECT name FROM orgs_companies WHERE com_id = 'org-b'")).name);
  assert.equal(name, 'Société Générale Partners');
});

test('a file of the wrong shape or with wrong value types is refused with what is wrong, and nothing is written', async () => {
  const { env, dbCfg } = await freshDb();
  const cases = [
    ['null', null, /^The file is not a JSON object\.$/m],
    ['a list', [{ id: 'org-1' }], /^The file is not a JSON object\.$/m],
    ['a number', 42, /^The file is not a JSON object\.$/m],
    ['a string', 'partner_orgs', /^The file is not a JSON object\.$/m],
    ['people as a string', { partner_users: 'u-1' }, /^partner_users must be a list\.$/m],
    ['deals as a number', { deals: 3 }, /^deals must be a list\.$/m],
    ['leads as null', { leads: null }, /^leads must be a list\.$/m],
    ['a row without id', { partner_orgs: [{ company: 'No Id' }] }, /^Every row of partner_orgs needs an id\.$/m],
    ['a blank id', { partner_users: [{ id: '   ', email: 'a@b.example.test' }] }, /^Every row of partner_users needs an id\.$/m],
    ['a row that is a string', { deals: ['d-1'] }, /^Every row of deals needs an id\.$/m],
    ['a row that is null', { leads: [null] }, /^Every row of leads needs an id\.$/m],
    // one bad row after good ones: the whole file is refused, the good rows are not written either
    ['a bad row after good ones', { partner_orgs: [{ id: 'org-ok', company: 'Fine' }, { company: 'Bad' }] }, /^Every row of partner_orgs needs an id\.$/m],
  ];
  for (const [what, data, message] of cases) {
    const r = await run([await file(JSON.stringify(data)), '--direct'], env);
    assert.equal(r.code, 2, what);
    assert.match(r.stderr, message, what);
  }
  if (!mysql) await assert.rejects(import('node:fs/promises').then((fs) => fs.access(dbCfg.file)), /ENOENT/);
});

test('an empty export, and one with other column names than .com uses, imports without failing', async () => {
  let { env, dbCfg } = await freshDb();
  let r = await run([await file({}), '--direct'], env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Imported: 0 orgs, 0 people, 0 deals, 0 applications\.$/m);
  assert.equal(checksumOf(r), idsChecksum([]));
  r = await run([await file({ partner_orgs: [], partner_users: [], deals: [], leads: [], something_else: [1, 2] }), '--direct'], env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Imported: 0 orgs/m);

  ({ env, dbCfg } = await freshDb());
  const odd = {
    // "name" instead of .com's "company" (taken as the name); numbers where text is expected; a level and type in other spelling
    partner_orgs: [{ id: 101, name: 'Wrong Column Co', country: 'IN', listed: 'no', level: 'NOPE', type: 'RESELLER', created_at: 20250101 }],
    // "mail" instead of "email": the person is left out
    partner_users: [{ id: 'u-odd', org_id: 101, mail: 'odd@odd.example.test' }],
    // "org" instead of "org_id": the deal is left out; a number value is fine
    deals: [{ id: 'd-odd', org: 101, customer: 'Lost' }, { id: 'd-num', org_id: '101', customer: 12345, value: 999.6, email: 42 }],
    leads: [{ id: 'l-odd', payload: 'null' }],
  };
  r = await run([await file(odd), '--direct'], env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Imported: 1 orgs, 0 people, 1 deals, 1 applications\.$/m);
  assert.equal(checksumOf(r), idsChecksum(['101', 'd-num', 'l-odd']));
  await inDb(dbCfg, async (db) => {
    const c = await db.get("SELECT * FROM orgs_companies WHERE com_id = '101'");
    assert.equal(c.name, 'Wrong Column Co', 'without a "company" column the "name" column is the name');
    assert.deepEqual(JSON.parse(c.countries), ['IN'], 'a two-letter country code is taken');
    assert.equal(Number(c.listed), 0);
    assert.equal(c.type, 'reseller');
    assert.equal(await count(db, 'team_members'), 0);
    const d = await db.get("SELECT * FROM deals_deals WHERE com_id = 'd-num'");
    assert.equal(d.customer_name, '12345');
    assert.equal(Number(d.value_amount), 1000);
    assert.equal(d.contact_email, '42');
    assert.equal((await db.get("SELECT company_name FROM onboarding_applications WHERE ref = 'l-odd'")).company_name, 'Unknown company');
  });
});

test('with a module switched off its part of the file is left out', async () => {
  const { env, dbCfg } = await freshDb();
  const r = await run([await file(FULL), '--direct'], { ...env, DEALS: 'off', ONBOARDING: 'off' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Imported: 3 orgs, 2 people, 0 deals, 0 applications\.$/m);
  await inDb(dbCfg, async (db) => assert.equal(await count(db, 'orgs_companies'), 3));
});

test('sending: the default address uses PARTNERS_PORT; an error answer and a portal that is not running are reported', async () => {
  const seen = [];
  let answer = [200, { counts: { orgs: 1, people: 0 }, checksum: 'f'.repeat(64) }];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, method: req.method, auth: req.headers.authorization, type: req.headers['content-type'], body });
      res.writeHead(answer[0], { 'content-type': 'application/json' }).end(typeof answer[1] === 'string' ? answer[1] : JSON.stringify(answer[1]));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const port = String(server.address().port);
  const key = 'k'.repeat(32);
  try {
    const p = await file({ partner_orgs: [{ id: 'org-s', company: 'Sent' }] });
    let r = await run([p], { SERVICE_KEY_COM: key, PARTNERS_PORT: port });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `Imported: 1 orgs, 0 people.\nChecksum of the ids: ${'f'.repeat(64)}\n`);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/api/service/import');
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].auth, `Bearer ${key}`);
    assert.equal(seen[0].type, 'application/json');
    assert.deepEqual(JSON.parse(seen[0].body), { partner_orgs: [{ id: 'org-s', company: 'Sent' }] });

    // a trailing slash in PARTNERS_URL is fine
    r = await run([p], { SERVICE_KEY_COM: key, PARTNERS_URL: `http://127.0.0.1:${port}/` });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(seen[1].url, '/api/service/import');

    // no key at all
    r = await run([p], { PARTNERS_PORT: port });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Set SERVICE_KEY_COM/);
    assert.equal(seen.length, 2, 'nothing is sent without a key');

    answer = [422, { error: 'invalid', detail: 'partner_orgs must be a list.' }];
    r = await run([p], { SERVICE_KEY_COM: key, PARTNERS_PORT: port });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^The portal answered 422: partner_orgs must be a list\.$/m);
    answer = [500, 'not json at all'];
    r = await run([p], { SERVICE_KEY_COM: key, PARTNERS_PORT: port });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^The portal answered 500: no detail$/m);
  } finally { await new Promise((ok) => server.close(ok)); }

  // the port is closed now: nothing answers
  const r = await run([await file({})], { SERVICE_KEY_COM: key, PARTNERS_PORT: port });
  assert.equal(r.code, 1);
  assert.notEqual(r.stderr.trim(), '');
});

test('sendImport: the address, key and body it sends, and how it reports an error answer', async () => {
  const calls = [];
  const fake = (status, body) => async (url, init) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const data = { partner_orgs: [{ id: 'o' }] };
  const out = await sendImport(data, { url: 'http://portal.example.test/', key: 'secret-key', fetch: fake(200, { counts: { orgs: 1 }, checksum: 'abc' }) });
  assert.deepEqual(out, { counts: { orgs: 1 }, checksum: 'abc' });
  assert.equal(calls[0].url, 'http://portal.example.test/api/service/import');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.authorization, 'Bearer secret-key');
  assert.deepEqual(JSON.parse(calls[0].init.body), data);
  assert.ok(calls[0].init.signal, 'the call has a time limit');
  await assert.rejects(sendImport(data, { url: 'http://p.example.test', key: 'k', fetch: fake(403, { error: 'forbidden' }) }), /^Error: The portal answered 403: forbidden$/);
  await assert.rejects(sendImport(data, { url: 'http://p.example.test', key: 'k', fetch: fake(502, '<html>bad gateway</html>') }), /^Error: The portal answered 502: no detail$/);
  // a 200 whose body is not JSON gives an empty answer rather than an error
  assert.deepEqual(await sendImport(data, { url: 'http://p.example.test', key: 'k', fetch: fake(200, 'ok') }), {});
});
