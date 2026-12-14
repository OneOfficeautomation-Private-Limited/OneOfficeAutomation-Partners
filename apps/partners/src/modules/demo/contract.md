# demo (switch `DEMO`, needs `orgs`)

Not-for-resale licences for partners. Table `demo_requests`; list `demo_products` (with Other). The number open at once
(asked or running) is limited by the company's level: setting `demo.limits` (JSON, level code -> number; default
registered 1, certified 3, strategic 10). A licence runs `demo.days` (90) and can be extended `demo.extensions` (1)
times; the partner asks, staff extend. A job (`demo-expiry`) e-mails 14 days before the end and marks it `expired`.

On approval the key comes from the licences portal, `POST <LICENSES_URL>/api/service/demo-licences`
`{ partner, product, days, request }` -> `{ key, id?, ends_on? }` (key `SERVICE_KEY_LICENSES`). When that is not
connected or fails, staff paste the key. The key is shown only to the partner's own people and is never written to the
audit log.

## Interface (`S.module('demo')`)

- `limitFor(S, levelCode)`: the number allowed at once.

## Addresses

- Staff (`demo.view`, decide with `demo.decide`): `/staff/demo` (CSV).
- Partner (partner admin, sales, technical): `/demo` (CSV), ask (active companies only), ask to extend.
