# Public catalog change stream

`GET /events/catalog` is an unauthenticated Server-Sent Events endpoint for cache invalidation only. It is not a record feed. On connection it emits `catalog.resync` with an empty object, then emits `catalog.changed` after successful JSON responses to allowlisted catalog/help/settings mutations. A change event contains only `resources: ["products"]` (or another allowlisted resource) and an opaque event ID; it never carries record data, order/customer/payment data, or storage references.

Allowlisted resources: categories, subcategories, brands, products, posters, stories, collections, store settings, retailer contacts, and support content. Order, user, rating, authentication, payment, and proof routes are excluded.

The connection sends an SSE comment heartbeat every 25 seconds, supports at most 100 concurrent clients per process, and releases client state on disconnect. Clients must refetch authoritative GET endpoints after a resync/change, reconnect with backoff, and resync on every new connection. Events are in-memory and are not replayed: a missed event is recovered by the next connection resync. This design fits the existing single free Render instance; multiple API instances would require shared event distribution before scaling.
