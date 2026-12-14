# enablement (switch `ENABLEMENT`, needs `orgs`)

Courses (links to docs. and to any outside course) and the certificates partner people earn, with an end date. Tables
`enablement_courses`, `enablement_certificates`. A certificate past its end date no longer counts.

## Interface (`S.module('enablement')`)

- `counts(S, companyId?, { day? })`: `{ certified_people, certificates }` that are valid on that day (all companies when no id).
  Used by `levels` and `reports`.
- `record(S, { companyId, email, name?, title, certNo?, issuedOn, expiresOn? }, by?)`: records a certificate earned
  elsewhere (a passed exam of `certs`); its title is kept in the note. Returns the id; sends `certificate.recorded`.

## Events

- Emits `certificate.recorded` `{ certificate_id, company_id }`.

## Addresses

- Staff (`enablement.view`, change with `enablement.manage`): `/staff/learning` (CSV), courses and certificates.
- Partner (everyone in the company): `/learning` (CSV), own company only.
