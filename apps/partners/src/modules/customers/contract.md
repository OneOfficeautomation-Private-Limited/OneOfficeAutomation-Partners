# customers (switch `CUSTOMERS`, needs `orgs`)

The end customers each partner looks after. Table `customers_links`. A won deal adds its customer; partners add more by
hand. The licence summary comes from licenses. `GET /api/service/partner-customers?partner=<code>` (API 3.1, key
`SERVICE_KEY_LICENSES`), kept 10 minutes; without the key the page says it is not connected.

## Interface (`S.module('customers')`)

- `list(S, companyId?)`, `count(S, companyId?)`.
- `licences(S, partnerCode)`: `{ connected, customers?, problem? }`.

## Events

- Listens to `deal.won`. Emits `customer.added` `{ customer_id, company_id, deal_id }`.

## Addresses

- Staff: `/staff/customers` (CSV). Partner (partner admin, sales, technical): `/customers` (CSV).
