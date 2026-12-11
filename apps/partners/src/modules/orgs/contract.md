# orgs (switch `ORGS`)

Partner companies: profile, addresses, logo, status flow `applied -> onboarding -> active -> suspended -> ended`
(`ended` may go back to `onboarding`), the `listed` flag and the public directory. Tables `orgs_companies`,
`orgs_addresses`. Lists `partner_types`, `partner_levels` (lowest first), `partner_regions`, `address_kinds` (with Other).

## Interface (`S.module('orgs')`)

- `company(S, id)`, `companyByCode(S, code)`, `companyByComId(S, comId)`: a company (`countries`, `regions` as arrays) or null.
- `companies(S, { status? })`: all companies, or those with the status (or list of statuses).
- `createCompany(S, data, by)`: makes a company; returns its id. `by` is the request context (or null for services).
- `setStatus(S, id, to, by, note)`: one step of the status flow; throws on a step the flow does not allow.
- `setLevel(S, id, level, by, note)`: changes the level (a code of `partner_levels`).

## Events it emits

- `company.created` `{ company }`
- `company.status_changed` `{ company, from, to, note }`
- `company.activated` `{ company, from? }` (made active, or made with status active)
- `level.changed` `{ company, from, to, note }`

## Hooks it calls on other modules

- `companyPanels(ctx, company)`: sections on the staff company page.
- `ownCompanyPanels(ctx, company)`: sections on the partner's own company page.
- `importFrom(S, data, by)`: the import (lib/importer.mjs), started by `POST /api/service/import`.

## Addresses

- Public: `GET /api/directory` (API 2.1), `GET /api/directory/<code>/logo`.
- `POST /api/service/import` (key `com`, API 2.4).
- Staff: `/staff/companies` (CSV), `/staff/companies/new`, `/staff/companies/<id>`. Partner: `/company`.
