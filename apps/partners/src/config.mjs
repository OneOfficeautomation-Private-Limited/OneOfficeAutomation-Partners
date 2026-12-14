// Settings from the environment (on the server: /srv/portals/partners/shared/partners.env, read with node --env-file).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ssoConfigFromEnv } from '@ooa-portals/portal-core/modules/sso.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** ONEOFFICEAUTOMATION's public key (the product's License.VENDOR_PUBLIC_KEY). */
export const VENDOR_PUBLIC_KEY = 'MCowBQYDK2VwAyEA5izC9CueL5Ke+I+88gmudgf4fs1wlxELhf9qRZ7J+uI=';

export function configFromEnv(env = process.env) {
  const baseUrl = (env.PARTNERS_BASE_URL ?? 'http://localhost:3103').replace(/\/$/, '');
  const dataDir = path.resolve(env.PARTNERS_DATA_DIR ?? path.join(here, '../data'));
  return {
    site: {
      id: 'partners', name: 'ONEOFFICEAUTOMATION partners', label: 'Partners', cookie: 'ooa_partners', css: null, audiences: [['staff', 'Staff'], ['member', 'Members']],
      // needs approval (enterprise batch, 12 Dec 2026): Register goes to .com's sign-up, then the "Ask for access" page
      signIn: ['register', 'customer', 'employee'],
      pitch: {
        title: 'The partner portal',
        text: 'For ONEOFFICEAUTOMATION partners and the partner team: companies, people, deals, levels and resources.',
        points: ['Register deals and see their protection', 'Your team, levels and certifications in one place', 'Sales kits, news and documents for partners'],
      },
    },
    publicDir: path.join(here, '../public'),
    port: Number(env.PARTNERS_PORT ?? 3103),
    host: env.PARTNERS_HOST ?? '127.0.0.1',
    baseUrl,
    secureCookies: baseUrl.startsWith('https://'),
    dataDir,
    db: env.DB_DIALECT === 'mysql'
      ? { dialect: 'mysql', host: env.DB_HOST ?? '127.0.0.1', port: Number(env.DB_PORT ?? 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME ?? 'ooa_partners' }
      : { dialect: 'sqlite', file: env.SQLITE_FILE ?? path.join(dataDir, 'partners.sqlite') },
    smtpUrl: env.SMTP_URL || null,
    mailFrom: env.MAIL_FROM ?? 'ONEOFFICEAUTOMATION partners <partners@oneofficeautomation.com>',
    setupToken: env.PARTNERS_SETUP_TOKEN && env.PARTNERS_SETUP_TOKEN.length >= 24 ? env.PARTNERS_SETUP_TOKEN : null,
    oauth: {},
    sso: ssoConfigFromEnv(env, 'partners'),
    vendorPublicKey: env.VENDOR_PUBLIC_KEY || VENDOR_PUBLIC_KEY,
    // keys for the links between the portals and .com (plan section 7): NAME -> key, from SERVICE_KEY_<NAME>
    serviceKeys: Object.fromEntries(Object.entries(env).filter(([k, v]) => k.startsWith('SERVICE_KEY_') && String(v).length >= 32).map(([k, v]) => [k.slice(12).toLowerCase(), String(v)])),
    // where the other services are (plan section 7)
    links: { com: env.COM_URL || 'https://oneofficeautomation.com', partners: env.PARTNERS_URL || 'https://partners.oneofficeautomation.com', licenses: env.LICENSES_URL || 'https://licenses.oneofficeautomation.com', support: env.SUPPORT_URL || 'https://support.oneofficeautomation.com' },
    // the key of the partner desk account on the support portal (its API: My account > API keys); only in the settings file
    supportKey: /^ooa_\S{20,}$/.test(env.SUPPORT_API_KEY ?? '') ? env.SUPPORT_API_KEY : null,
    env,
  };
}
