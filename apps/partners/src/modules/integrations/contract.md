# integrations (switch `INTEGRATIONS`, OFF by default, needs `orgs`)

Outgoing webhooks and a read API, for a CRM and later for billing. Tables `integrations_hooks`, `integrations_keys`
(only the SHA-256 of each key and its first 12 characters are kept; the key is shown once), `integrations_deliveries`
(the delivery log).

## Webhooks

- Listens to `deal.approved`, `company.activated`, `level.changed`; each active webhook that asked for the event gets a
  delivery: `POST` JSON `{ id, event, at, data }` with headers `X-OOA-Event`, `X-OOA-Delivery` and
  `X-OOA-Signature: sha256=<hex HMAC-SHA256 of the body with the webhook's secret>`.
- Job `webhooks` (every 30 s) sends what is due; a failure is tried again after n² minutes, 8 tries at most, then
  `failed` (staff can send it again).

## Interface (`S.module('integrations')`)

- `sendDue(S, limit?)`: sends the deliveries that are due now (the job uses it).

## Addresses

- Read API, `Authorization: Bearer <key>`: `GET /api/v1/companies`, `GET /api/v1/deals?since=YYYY-MM-DD`.
- Setup (`integrations.manage`, admin only): `/admin/integrations` (deliveries CSV), webhooks, keys.
