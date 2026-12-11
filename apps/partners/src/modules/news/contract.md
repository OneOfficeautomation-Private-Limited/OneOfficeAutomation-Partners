# news (switch `NEWS`, needs `orgs`)

Announcements to partners, aimed at levels, partner types and regions (none ticked: everyone), and requests from
partners to the partner team. Tables `news_posts`, `news_requests`. Topics: list `request_topics` with Other. A new
request e-mails staff with `news.requests`; an answer e-mails the person who asked.

## Interface

None.

## Events

- Emits `news.published` `{ post_id }`.

## Addresses

- Staff: `/staff/news` (requests CSV; writing needs `news.manage`), `/staff/news/requests/:id` (`news.requests`).
- Partner (everyone): `/news`, `/news/requests` (own company's requests, CSV).
