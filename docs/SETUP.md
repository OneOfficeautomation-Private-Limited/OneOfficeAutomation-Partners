# Setting up partners.oneofficeautomation.com

The same steps as the Store portal (its docs/SETUP.md), with these values:

| | |
|---|---|
| Node app | `apps/partners`, PM2 `ooa-portal-partners` on 127.0.0.1:3103 |
| Folder | `/srv/portals/partners` (`current`, `releases`, `shared/partners.env`, `backups`) |
| Database | MySQL `ooa_partners`, user `ooa_partners` (made by `setup-portals.sh partners`) |
| nginx | `/etc/nginx/sites-available/ooa-portal-partners`; HTTPS by `certbot --nginx -d partners.oneofficeautomation.com` |
| Deploy | `.github/workflows/deploy-partners.yml` with the organisation secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` |

1. As root on the server, from a copy of this repository: `bash deploy/vps/setup-portals.sh partners`.
2. DNS: an A record `partners` pointing at the server; then `certbot --nginx -d partners.oneofficeautomation.com`.
3. Single sign-on: on oneofficeautomation.com, admin -> Portals, the `partners` entry with the addresses
   `https://partners.oneofficeautomation.com/sso/callback`, `/signed-out` and `/api/sso/backchannel-logout`; make its client
   secret on the server (`node scripts/identity-client.mjs secret partners` in the website's folder) and put `SSO=on`,
   `SSO_PRIVATE=on`, `SSO_PORTAL=partners`, `SSO_CLIENT_ID=partners`, `SSO_CLIENT_SECRET`, `SSO_KEY` (`openssl rand -hex 32`),
   `SSO_BREAKGLASS_EMAIL` into `shared/partners.env`. Reload: `pm2 reload ooa-portal-partners --update-env`.
4. Grant people access on oneofficeautomation.com (admin -> Identity -> Access): Admin for the partners team, Member for
   everyone else.

Switching a module off: `<NAME>=off` in `shared/partners.env` (for example `DEALS=off`), then reload. Its menu entries, pages
and jobs go; its data stays.
