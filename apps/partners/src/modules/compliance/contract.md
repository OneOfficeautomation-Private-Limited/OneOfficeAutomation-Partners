# compliance (switch `COMPLIANCE`, needs `orgs`)

A partner's agreements, tax and registration papers with end dates. Table `compliance_documents`; the file is in
portal-core's `files` (PDF, images, Word, zip). Kinds: list `document_kinds` with Other. Uploading the same kind again
replaces the older one. Job `expiry`: e-mails partner admins, partner finance and staff `compliance.remind_days` (30)
days before the end, and marks documents past the end as expired. Downloads are audited.

## Interface (`S.module('compliance')`)

- `summary(S, companyId?, { days? })`: `{ valid, expiring, expired }`.

## Events

- Emits `document.expired` `{ document_id, company_id }`.

## Addresses

- Staff (`compliance.view`, add with `compliance.manage`): `/staff/documents` (CSV), `/staff/documents/:id/file`.
- Partner (partner admin, finance): `/documents` (CSV), upload, `/documents/:id/file` (own company only).
