# tickets (switch `TICKETS`, needs `orgs`, `customers`)

Partners raise and follow support tickets for their customers. The tickets live on the support portal; this module
calls its API (`<SUPPORT_URL>/api/v1`: `POST /tickets`, `GET /tickets/<number>`, `POST /tickets/<number>/replies`) with
the key of a partner desk account there (`SUPPORT_API_KEY`, `ooa_<id>_<secret>`, only in the settings file). Without the
key the pages say raising tickets is not switched on.

Tables `tickets_tickets` (what was raised, by whom, its number and last known state; refreshed at most every 10
minutes), `tickets_orgs` (staff match a partner's customer, from `customers.list`, to its support organisation; a
matched customer's tickets are raised for that organisation, others for the desk account with the customer named).
Setting `tickets.copy_customer` (on): the customer contact gets an e-mail with the ticket number.

A partner sees only the tickets it raised, and never internal notes.

## Addresses

- Staff (`tickets.view`, matching with `tickets.manage`): `/staff/tickets` (CSV).
- Partner (partner admin, sales, technical): `/tickets` (CSV), raise (active companies only), `/tickets/<id>`, reply.
