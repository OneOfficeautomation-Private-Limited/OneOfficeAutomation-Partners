# partners portal (`apps/partners`)

The partner programme: partner companies, their people, deal registration, levels, incentives and enablement. Every feature is a module in `src/modules/<name>/`:

- `index.mjs`: the module (tables, permissions, roles, settings, routes, jobs, events), built on the portal core.
- `contract.md`: what it offers others (events it sends, events it listens to, its small interface), and its switch.
- tests in `test/<name>.test.mjs`.

Rules (plan section 4): a module never imports another module's files (`test/modules.test.mjs` fails if one does); it
talks through the core's events or the interface in the other module's `contract.md`. Each has a switch: `<NAME>=off`
in the settings file takes it out (menu, pages, jobs); its tables and data stay. Every change is audited; every list
exports to CSV (`src/lib/csv.mjs`).

## Modules

| Module | Switch | What it does |
| --- | --- | --- |
| `orgs` | `ORGS` | Partner companies: profile, addresses, logo, status (applied, onboarding, active, suspended, ended), level, the public directory (`GET /api/directory`) and the import from .com (`POST /api/service/import`). |
| `team` | `TEAM` | People of each company and their role (partner admin, sales, technical, finance); invites and removals ask .com for the portal grant; staff roles. |
| `onboarding` | `ONBOARDING` | Applications (from the .com Apply form or by hand), review, checklist, the partner agreement and its acceptance, approval. |
| `deals` | `DEALS` | Deal registration with the clash check, approve or decline, protection days, stages, history, reminders before protection ends. |
| `customers` | `CUSTOMERS` | Each partner's end customers; a won deal adds one; licence summaries from licenses. |
| `enablement` | `ENABLEMENT` | Courses (links) and certificates with an end date. |
| `levels` | `LEVELS` | The rules for each level and the yearly review. |
| `incentives` | `INCENTIVES` | Incentive records, claims and statements (no payments). |
| `library` | `LIBRARY` | Files for partners with their versions, shown by level and partner type. |
| `news` | `NEWS` | Announcements aimed at levels, types and regions; requests to the partner team. |
| `compliance` | `COMPLIANCE` | Agreements, tax and registration documents with end dates and reminders. |
| `reports` | `REPORTS` | Dashboards and CSV for staff and partner admins. |
| `integrations` | `INTEGRATIONS` (off by default) | Signed outgoing webhooks and a read API with keys. |

Staff are people with the Admin grant from single sign-on, or one of the staff roles (partner manager, channel sales,
finance, read-only) given at `/staff/staff-roles`. Partner people belong to one company; a signed-in person without one
sees a "no partner company yet" page.

## Scripts

- `npm run seed:sample`: sample companies, people and deals for local testing (made-up `*.example.test` addresses).
  Sign-in password: `SEED_PASSWORD`, or a random one it prints. Refuses MySQL unless `SEED_ALLOW_MYSQL=yes`.
- `node scripts/partners-import.mjs <export.json>`: the one-time move from .com. Sends the file to the running portal
  with `SERVICE_KEY_COM` (`PARTNERS_URL`, default `http://127.0.0.1:3103`); `--direct` writes into the database in the
  settings instead. Running it again makes no duplicates; it prints the counts and the checksum of the ids.
