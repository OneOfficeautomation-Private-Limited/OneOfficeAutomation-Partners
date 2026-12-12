// Sample data for local testing (npm run seed:sample): a few partner companies, their people, deals, an application,
// courses, certificates, news and incentives. Made-up names and *.example.test addresses only, never real people.
// Runs on the database in the settings (SQLite in apps/partners/data by default). Running it twice changes nothing.
// The sample people sign in with a password (SSO off): SEED_PASSWORD, or a random one printed once.
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createDb, now } from '@ooa-portals/portal-core/db.mjs';
import { createApp } from '@ooa-portals/portal-core/app.mjs';
import { hashPassword } from '@ooa-portals/portal-core/auth.mjs';
import { grantRoles } from '@ooa-portals/portal-core/modules/accounts.mjs';
import { configFromEnv } from '../src/config.mjs';
import { modulesFor } from '../src/modules/index.mjs';

const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Fills the sample data through the module interfaces where they exist. Returns { made, people }. */
export async function seedSample(S, { password }) {
  const db = S.db;
  const orgs = S.module('orgs');
  if (!orgs) throw new Error('The orgs module is switched off.');
  if (await orgs.companyByCode(S, 'sample-acme')) return { made: false, people: [] };
  const hash = await hashPassword(password);
  const people = [];
  const person = async (email, name, roles) => {
    const have = await db.get('SELECT id FROM users WHERE email = ?', [email]);
    const id = have?.id ?? await db.insert('users', { email, name, password_hash: hash, status: 'active', audience: roles.includes('member') ? 'member' : 'staff', email_verified: 1, created_at: now() });
    await grantRoles(db, id, roles);
    people.push(email);
    return id;
  };
  const member = async (companyId, email, name, role) => {
    const uid = await person(email, name, ['member']);
    if (S.module('team')) await db.insert('team_members', { company_id: companyId, user_id: uid, email, name, role, status: 'active', created_at: now(), updated_at: now(), joined_at: now() });
    return uid;
  };

  await person('admin@partners.example.test', 'Sam Admin', ['admin']);
  await person('manager@partners.example.test', 'Pat Manager', ['partner_manager']);
  await person('sales@partners.example.test', 'Chris Channel', ['channel_sales']);
  await person('finance@partners.example.test', 'Fin Ance', ['finance']);

  const acme = await orgs.createCompany(S, { code: 'sample-acme', name: 'Acme Automation (sample)', legal_name: 'Acme Automation Pvt Ltd', type: 'reseller', level: 'certified', countries: ['IN', 'AE'], regions: ['apac', 'emea'], website: 'https://acme.example.test', about: 'A sample reseller.', status: 'active' });
  const nordic = await orgs.createCompany(S, { code: 'sample-nordic', name: 'Nordic Flow (sample)', type: 'implementation', level: 'registered', countries: ['SE'], regions: ['emea'], website: 'https://nordic.example.test', about: 'A sample implementation partner.', status: 'active' });
  const newco = await orgs.createCompany(S, { code: 'sample-newco', name: 'NewCo Systems (sample)', type: 'other', type_other: 'Systems house', countries: ['US'], regions: ['americas'], status: 'onboarding', listed: false });
  const acmeAdmin = await member(acme, 'asha@acme.example.test', 'Asha (sample)', 'partner_admin');
  await member(acme, 'ravi@acme.example.test', 'Ravi (sample)', 'sales');
  await member(acme, 'tara@acme.example.test', 'Tara (sample)', 'technical');
  await member(nordic, 'erik@nordic.example.test', 'Erik (sample)', 'partner_admin');
  await member(newco, 'nina@newco.example.test', 'Nina (sample)', 'partner_admin');

  if (S.module('deals')) {
    const deal = (companyId, by, customer, domain, status, extra = {}) => db.insert('deals_deals', {
      company_id: companyId, created_by: by, customer_name: customer, customer_key: customer.toLowerCase(), customer_domain: domain, customer_country: 'DE', value_amount: 25000, currency: 'USD',
      stage: 'proposal', status, clash: 0, created_at: now(), updated_at: now(), ...extra,
    });
    await deal(acme, acmeAdmin, 'Globex (sample)', 'globex.example.test', 'approved', { protected_until: day(60) });
    await deal(acme, acmeAdmin, 'Initech (sample)', 'initech.example.test', 'submitted', { clash: 1, clash_note: 'Same customer as another open deal' });
    await deal(nordic, null, 'Initech (sample)', 'initech.example.test', 'submitted', { clash: 1, clash_note: 'Same customer as another open deal' });
    const won = await deal(acme, acmeAdmin, 'Hooli (sample)', 'hooli.example.test', 'won', { value_amount: 40000 });
    await S.events.emit('deal.won', { deal: { id: won, company_id: acme, customer: { name: 'Hooli (sample)', domain: 'hooli.example.test', country: 'US' } } });
  }
  if (S.module('onboarding')) {
    await db.insert('onboarding_applications', { ref: 'sample-lead-1', source: 'staff', company_name: 'Bright Bots (sample)', website: 'https://brightbots.example.test', country: 'QA', country_text: 'Qatar', type: 'referral', contact_name: 'Omar (sample)', contact_email: 'omar@brightbots.example.test', message: 'We would like to refer customers.', submitted_at: now(), status: 'new', created_at: now(), updated_at: now() });
    await S.settings.set('onboarding.agreement', { version: 'sample-1', text: 'Sample partner agreement. Not a real agreement.' });
  }
  if (S.module('enablement')) {
    const course = await db.insert('enablement_courses', { title: 'Partner basics (sample)', url: 'https://training.example.test/partner-basics', description: 'Start here.', levels: '[]', certifies: 1, active: 1, sort: 0, created_at: now(), updated_at: now() });
    await db.insert('enablement_certificates', { company_id: acme, member_email: 'tara@acme.example.test', person_name: 'Tara (sample)', course_id: course, issued_on: day(-30), expires_on: day(335), status: 'valid', created_at: now() });
  }
  if (S.module('levels')) {
    for (const [level, c, d] of [['registered', 0, 0], ['certified', 1, 1], ['strategic', 5, 10]]) await db.upsert('levels_rules', { level }, { min_certified: c, min_deals_won: d, min_won_value: 0, updated_at: now() });
  }
  if (S.module('news')) await db.insert('news_posts', { title: 'Welcome to the partner portal (sample)', body: 'This is sample news.', levels: '[]', types: '[]', regions: '[]', active: 1, published_at: now(), created_at: now(), updated_at: now() });
  if (S.module('incentives')) await db.insert('incentives_entries', { company_id: acme, kind: 'commission', amount_cents: 250000, currency: 'USD', period: new Date().toISOString().slice(0, 7), note: 'Sample commission', created_at: now() });
  await S.audit(null, 'sample.seed', null, null, { companies: 3, people: people.length });
  return { made: true, people };
}

// run as a script
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = configFromEnv();
  if (config.db.dialect === 'mysql' && process.env.SEED_ALLOW_MYSQL !== 'yes') {
    console.error('This puts sample data in a MySQL database. Set SEED_ALLOW_MYSQL=yes if that is what you want (never on the live portal).');
    process.exit(2);
  }
  await mkdir(config.dataDir, { recursive: true });
  const db = await createDb(config.db);
  const quiet = { info() {}, warn: (m) => console.warn(m), error: (m) => console.error(m) };
  const { S } = await createApp({ db, config, modules: modulesFor(config.env, quiet), log: quiet });
  const password = process.env.SEED_PASSWORD || randomBytes(9).toString('base64url');
  const out = await seedSample(S, { password });
  if (!out.made) console.log('Sample data is there already; nothing changed.');
  else {
    console.log(`Sample data made. ${out.people.length} people can sign in at /signin with the password ${process.env.SEED_PASSWORD ? '(SEED_PASSWORD)' : password}:`);
    for (const p of out.people) console.log(`  ${p}`);
  }
  await db.close();
}
