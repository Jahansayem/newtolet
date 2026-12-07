# NewTolet Order Home API (Muse AI agents)

REST API the Muse AI agents use to place an **Order Home** order for a Messenger customer: the same order the website form at `/orderhome` creates. The order shows in the admin **Orders** tab and, like every website order, in **Customer Orders**.

| | |
|---|---|
| Base URL | `https://www.newtolet.com/api/v1/order-home` |
| Direct URL (no nginx) | `https://api.newtolet.com/functions/v1/order-home` |
| Auth | `Authorization: Bearer <API_KEY>` |
| Content type | `application/json` |
| Rate limit | 120 requests per minute per key |
| OpenAPI | `GET /openapi.json` (needs the key) |

Always use the `www` host. `https://newtolet.com/...` redirects to `www`, and a redirected `POST` loses its body.

This is a separate API from the Customer Orders API (`docs/customer-order-api.md`, `/api/v1/orders`), with its own keys.

## How an order works

1. Muse collects the requirements and calls `POST /orders`. The order is created **unpaid** (`status: "pending_payment"`, `paid: false`). Paying is optional.
2. If the customer agrees to pay the service fee, Muse calls `POST /orders/{id}/payment-link`. The response carries `payment_link.url` (`https://www.newtolet.com/pay/?c=CODE`). The customer is also texted the link when the SMS gateway is on.
3. The customer pays on that page (EPS: bKash, Nagad, cards). The link becomes `PAID` and the order becomes paid (`status: "pending"`, `paid: true`). Muse can check with `GET /orders/{id}`.

The fee is set by the server (`service_fee_bdt` in `GET /options`, currently 500 BDT). The API never accepts a price or an amount.

## Endpoints

| Method and path | Purpose |
|---|---|
| `GET /options` | Allowed values for every choice field, and the service fee |
| `POST /orders` | Place an order |
| `GET /orders?phone=01XXXXXXXXX` | A customer's orders, newest first (at most 20) |
| `GET /orders/{id}` | One order, whether it is paid, and its payment link |
| `POST /orders/{id}/payment-link` | Create the order's payment link, or return the one still active |
| `GET /openapi.json` | OpenAPI 3 description, for building a connector |

`{id}` is the order's `id` (a uuid) or its `order_no` (for example `NT-2026-0042`).

## Responses

```json
{ "success": true, "data": { } }
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "...", "details": ["..."] } }
```

### The order object

```json
{
  "id": "0b9c2f8e-1111-4222-8333-444455556666",
  "order_no": "NT-2026-0042",
  "status": "pending_payment",
  "paid": false,
  "cost_bdt": 500,
  "source": "messenger",
  "created_by": "muse-1",
  "customer": { "name": "Rahim Uddin", "phone": "01712345678", "facebook_name": "Rahim",
                "facebook_thread_url": "https://www.facebook.com/messages/t/123", "has_website_account": false },
  "location": { "division": "Dhaka", "district": "Dhaka", "area": "Mirpur" },
  "extra_locations": [ { "division": "Dhaka", "district": "Dhaka", "area": "Uttara" } ],
  "category": "Family",
  "gender": "Any",
  "rooms": 2,
  "bathrooms": "1",
  "move_in_date": "2026-12-15",
  "max_budget": 15000,
  "preferences": { "kitchen": "Attached", "lift": "Required" },
  "notes": "Near metro",
  "payment_link": null,
  "created_at": "2026-12-01T09:40:00+00:00",
  "updated_at": "2026-12-01T09:40:00+00:00"
}
```

- `status`: `pending_payment` (placed, not paid) → `pending` (paid) → `confirmed` → `completed`; or `cancelled`. Staff move an order on from the admin panel.
- `paid`: true once the order's payment link is paid, or once staff have moved it past `pending_payment`.
- `payment_link`: `null` until one is created, then `{ code, url, amount_bdt, status, created_at, paid_at }` with `status` `ACTIVE`, `PAID` or `CANCELLED`.
- `customer.has_website_account`: a NewTolet account has this phone number, so the customer also sees the order under **My orders** on the website.
- `bathrooms` is text: `"1"` to `"4"`, or `"5+"`.

## Examples

```bash
BASE=https://www.newtolet.com/api/v1/order-home
KEY=<muse key>
```

### Place an order — `POST /orders`

```bash
curl -s -X POST "$BASE/orders" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: fb-thread-123-2026-12-01" \
  --data '{
    "customer": { "name": "Rahim Uddin", "phone": "01712345678", "facebook_name": "Rahim",
                  "facebook_thread_url": "https://www.facebook.com/messages/t/123" },
    "location": { "division": "Dhaka", "district": "Dhaka", "area": "Mirpur" },
    "extra_locations": [ { "division": "Dhaka", "district": "Dhaka", "area": "Uttara" } ],
    "category": "Family", "gender": "Any", "rooms": 2, "bathrooms": 1,
    "move_in_date": "2026-12-15", "max_budget": 15000,
    "preferences": { "kitchen": "Attached", "gas": "Pipeline", "lift": "Required" },
    "notes": "Near metro"
  }'
```

Response `201` with the order.

| Field | Required | Values |
|---|---|---|
| `customer.name` | yes | up to 80 characters |
| `customer.phone` | yes | Bangladeshi mobile: `01XXXXXXXXX` or `+8801XXXXXXXXX` |
| `customer.facebook_name`, `customer.facebook_thread_url` | no | text |
| `location.division` | yes | Barishal, Chattogram, Dhaka, Khulna, Mymensingh, Rajshahi, Rangpur, Sylhet |
| `location.district`, `location.area` | yes | text, in English as on the website (for example `Dhaka`, `Mirpur`) |
| `extra_locations` | no | up to 5 more `{ division, district, area }`; each needs a district or an area |
| `category` | yes | Family, Bachelor, Office, Sublet, Hostel, Shop, Warehouse, Factory |
| `gender` | yes | Any, Male, Female |
| `rooms` | yes | whole number, 1 to 50 |
| `bathrooms` | no | whole number; 5 or more is stored as `5+` |
| `move_in_date` | yes | `YYYY-MM-DD`, today or later (Dhaka time), within two years |
| `max_budget` | yes | whole number of BDT per month |
| `preferences.kitchen` | no | Attached, Shared, No Preference |
| `preferences.gas` | no | Pipeline, Cylinder, No Preference |
| `preferences.living_space` | no | Separate, Shared, No Preference |
| `preferences.room_sharing` | no | Private, Shared, No Preference |
| `preferences.floor` | no | Ground Floor, Lower Floor, Middle Floor, Upper Floor, No Preference |
| `preferences.lift`, `preferences.parking` | no | Required, Not Required, No Preference |
| `notes` | no | up to 1000 characters |
| `confirm_duplicate` | no | `true` to place a second order after a `409` |

- Choice values are matched without regard to case and stored in the spelling above. `GET /options` returns the same lists.
- **Idempotency:** send an `Idempotency-Key` header (for example the Messenger thread id plus the date). Sending the same key again with the same API key returns the first order with `200` instead of creating a second one.
- **Duplicate warning:** if the same phone already has an open order for the same district and area, the response is `409 DUPLICATE_ORDER_WARNING` with `existing_order_id`. To place a second one anyway, resend with `"confirm_duplicate": true`.
- A field the server owns (`cost`, `price`, `amount`, `status`, `paid`, `package`, `user_id`, …) or an unknown field is rejected with `VALIDATION_ERROR`; nothing is silently ignored.
- `notes`, the location and the requirements can become public if staff publish the order to the job feed. Never put a phone number, a name or an address in `notes`. The customer's name and phone are stored separately and are never public.

### Create the payment link — `POST /orders/{id}/payment-link`

```bash
curl -s -X POST "$BASE/orders/NT-2026-0042/payment-link" -H "Authorization: Bearer $KEY"
```

No body. Response `201` (new link) or `200` (the link that was already active): the order object with `payment_link` filled in, plus `sms_queued`.

```json
"payment_link": { "code": "ABCDEFGHJK", "url": "https://www.newtolet.com/pay/?c=ABCDEFGHJK",
                  "amount_bdt": 500, "status": "ACTIVE", "created_at": "…", "paid_at": null },
"sms_queued": true
```

- The amount is always the order's `cost_bdt`.
- A link is single-use and does not expire. Calling the endpoint again returns the same active link and does not text the customer again.
- `sms_queued: true` means the customer is being texted the link as well. Send `payment_link.url` in Messenger either way.
- `409 CONFLICT` if the order is already paid or is cancelled.
- The link also appears in the admin **Payment links** tab, attached to the order's Customer Order.

### Read an order — `GET /orders/{id}`

```bash
curl -s "$BASE/orders/NT-2026-0042" -H "Authorization: Bearer $KEY"
```

Use it to see whether the customer has paid: `paid: true`, `payment_link.status: "PAID"`.

### A customer's orders — `GET /orders?phone=`

```bash
curl -s "$BASE/orders?phone=01712345678" -H "Authorization: Bearer $KEY"
```

An array of order objects: orders placed through this API for that phone, and website orders of an account with that phone.

### Options — `GET /options`

```bash
curl -s "$BASE/options" -H "Authorization: Bearer $KEY"
```

`divisions`, `categories`, `genders`, `rooms`, `bathrooms`, `preferences`, `statuses`, `service_fee_bdt`.

## Errors

| Code | HTTP | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Missing or invalid field, unknown field, server-owned field sent |
| `UNAUTHORIZED` | 401 | Missing or unknown API key |
| `NOT_FOUND` | 404 | Unknown route or order (an archived order is not found) |
| `METHOD_NOT_ALLOWED` | 405 | Wrong HTTP method for the route |
| `DUPLICATE_ORDER_WARNING` | 409 | The customer already has an open order for that area (carries `existing_order_id`) |
| `CONFLICT` | 409 | Payment link asked for an order that is paid or cancelled |
| `RATE_LIMITED` | 429 | More than 120 requests in a minute (see `Retry-After`) |
| `INTERNAL_ERROR` | 500 | Unexpected failure, or the API keys are not configured |

## What the API never does

- Accept a price, an amount, a status or a paid flag from the caller.
- Mark an order paid. Only a paid payment link, the website's own checkout, or staff do that.
- Change, cancel or delete an order. Staff do that in the admin panel.
- Put the customer's name or phone on the public `orders` row. They live in `order_contacts`, which only admins with `orders.manage` can read.

## Keys

`ORDER_HOME_API_KEYS` in the functions environment on the server holds `label:key,label:key`. The label (for example `muse-1`) is recorded on every order and payment link it creates. Keys are generated by `scripts/deploy/edge-functions.sh` and stored on the server in `/root/orders-api-keys.txt` (lines starting `order-home`); they are never printed or committed. Give the key to Muse as a connector credential, never inside a prompt.

## Deployment

Do the steps in this order. The admin **Orders** tab reads the new `order_contacts` table, so the database step must come before a site build that includes this change.

1. **Database** — needs `20261116090000_customer_orders.sql`, `20261118100000_order_eps_payment.sql` and `20261119090000_payment_links.sql` (the migration stops with a clear message if one is missing). Dry run first, then apply:

   ```bash
   bash scripts/deploy/supabase-selfhost/run-rls-tests.sh HOST --dry-run-order-home
   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
     < supabase/migrations/20261201090000_order_home_agent_api.sql
   ```

   The dry run applies the migration and runs the T12 tests inside a transaction that is rolled back; it must print `PASS T12.1`, `PASS T12.2` and `RLS_TESTS_PASSED`.

2. **Function and key**:

   ```bash
   bash scripts/deploy/edge-functions.sh HOST order-home
   # more keys: ORDER_HOME_KEYS=2 bash scripts/deploy/edge-functions.sh HOST order-home
   ```

   The script generates `muse-1` if it does not exist, writes it to `/root/orders-api-keys.txt`, and runs a smoke test (no key → 401, options → 200, unknown order → 404).

3. **nginx** — add the `location ^~ /api/v1/order-home/` block from `scripts/deploy/nginx-newtolet.conf` to the live `www.newtolet.com` server block, then `nginx -t && systemctl reload nginx`. Until then the API is reachable at the direct URL only.

4. **Site** — build and publish the site so the admin Orders tab shows the Messenger customer's name and phone.

Revert: `scripts/deploy/supabase-selfhost/rollback-order-home-agent-api.sql` (deletes the stored contacts; read its header first).
