# onboarding (switch `ONBOARDING`, needs `orgs`)

Applications to become a partner, their review, the onboarding checklist (list `onboarding_checklist`), the partner
agreement (text and version, setting `onboarding.agreement`, edited at `/staff/agreement`) and each acceptance.
Tables `onboarding_applications`, `onboarding_checklists`, `onboarding_agreements`.

Status of an application: `new -> review -> onboarding -> approved`, or `declined` (with a reason).
Starting onboarding makes the company (status onboarding) through `orgs.createCompany`; approving makes it active
(`orgs.setStatus`) with the chosen starting level (`orgs.setLevel`).

## Events

- Emits `application.received` `{ application_id, company, source }`, `onboarding.started` and `onboarding.approved`
  `{ application_id, company, contact: { email, name }, by }` (team invites the contact), `onboarding.declined`,
  `agreement.accepted` `{ company_id, version }`.
- Listens to nothing.

## Addresses

- `POST /api/onboarding/applications` (key `com`, API 2.2): idempotent by `ref`; `country` and `type` may be free text
  (kept as given; a country name or code is also stored as its ISO code; a type that is not in `partner_types` is Other).
- Staff: `/staff/applications` (CSV), `/staff/applications/new`, `/staff/applications/<id>`, `/staff/agreement`.
- Partner admin: `/agreement`.
