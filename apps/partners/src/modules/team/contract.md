# team (switch `TEAM`, needs `orgs`)

The people of each partner company and their partner role (`partner_admin`, `sales`, `technical`, `finance`), and the
staff roles of the partner team (partner manager, channel sales, finance, read-only). Tables `team_members` (no
`team_id` column on purpose: portal-core's support-team lookup finds none here), `team_invites` (every answer of .com).

Inviting calls .com `POST /api/service/partners/grant` (API 4.1, key `SERVICE_KEY_COM`); removing calls `/revoke` (4.2).
Without the key the invitation is recorded as `not_connected` and the page says to grant access by hand. When .com
answers `409 no_account`, the invitation stays pending (`no_account`), the person gets an e-mail with the sign-up link,
and staff or the partner admin press "Invite again" once the account exists.

## Interface (`S.module('team')`)

- `membership(S, user)`: `{ member_id, company_id, role }` or null. Links an open invitation with the person's e-mail
  address the first time (event `team.member_joined`). Used by `lib/people.mjs` for every page.
- `members(S, companyId)`, `emails(S, companyId, roles?)`: invited and active people.
- `invite(S, { companyId, email, name, role }, by)`, `remove(S, memberId, by)`.

## Events

- Emits `team.member_invited`, `team.member_joined`, `team.member_removed`.
- Listens to `onboarding.started` and `onboarding.approved` (invites the lead contact as partner admin, once) and
  `person.created` (sent by the sign-on module's `onNewPerson` in modules/index.mjs: links the invitation).

## Addresses

- `GET /api/service/people?email=` (key `licenses`, API 2.3).
- Staff: `/staff/people` (CSV), invite/remove/role/invite again on the company page, `/staff/staff-roles` (admins).
- Partner: `/team` (CSV); the partner admin invites, removes, changes roles.
