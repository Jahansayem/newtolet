# NewTolet Order Stats API (LifeOS dashboard)

Read-only REST API that reports on **Order Home** orders: how many were placed, how many are paid and unpaid, and how much was paid, per hour, day, week and month. Built for the owner's LifeOS dashboard. Nothing can be created, changed or deleted through it: `GET` is the only method.

| | |
|---|---|
| Base URL | `https://www.newtolet.com/api/v1/order-stats` |
| Direct URL (no nginx) | `https://api.newtolet.com/functions/v1/order-stats` |
| Auth | `Authorization: Bearer <API_KEY>`, the same key as the Listing Stats API |
| Rate limit | 120 requests per minute per key (counted apart from Listing Stats) |
| Time zone | `Asia/Dhaka` decides where an hour, a day, a week and a month begin; override with `?tz=` |
| OpenAPI | `GET /openapi.json` (needs the key) |

Always use the `www` host.

## Endpoints

| Path | Returns | Default | Most |
|---|---|---|---|
| `GET /summary` | All-time totals, plus the current and previous hour, day, week and month | | |
| `GET /hourly?hours=` | One row per hour | 48 | 336 |
| `GET /daily?days=` | One row per day | 30 | 366 |
| `GET /weekly?weeks=` | One row per week, Monday to Sunday | 12 | 104 |
| `GET /monthly?months=` | One row per calendar month | 12 | 60 |
| `GET /recent?limit=` | The newest orders, without the customer's name or contact | 20 | 100 |
| `GET /openapi.json` | OpenAPI 3 description | | |

The four reports end with the period in progress. Add `?until=YYYY-MM-DD` to end with the period holding that date, for example `GET /hourly?hours=24&until=2026-12-01` for the 24 hours of 1 December.

```bash
BASE=https://www.newtolet.com/api/v1/order-stats
KEY=<lifeos key>
curl -s "$BASE/summary" -H "Authorization: Bearer $KEY"
curl -s "$BASE/monthly?months=12" -H "Authorization: Bearer $KEY"
```

## What "paid" means

An order row has no payment column, so paid is worked out from the order's status and its payment records.

| Count | Rule |
|---|---|
| `paid` | The order is past `pending_payment` (status `pending`, `confirmed` or `completed`) and its payment was not refunded, **or** it has a payment record. The same rule the Order Home API reports as `paid` |
| `paid_verified` | The part of `paid` with a payment record behind it: a credited gateway payment on the order, or a paid payment link under it |
| `unpaid` | Not paid and not cancelled. In practice, orders still in `pending_payment` |
| `cancelled` | Status `cancelled`. A cancelled order that was paid is also counted in `paid` |
| `refunded` | The order's payment was refunded and nothing else paid for it. Not counted as paid |

`paid` minus `paid_verified` is orders that staff moved on by hand, or that were marked confirmed before the payment gateway existed. The four orders of April 2026 are of that kind: the form of that time did not take a real payment.

Archived orders are left out of every count.

## Responses

```json
{ "success": true, "data": { }, "meta": { } }
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "..." } }
```

### A period row

```json
{ "period": "2026-11", "period_start_utc": "2026-10-31T18:00:00Z",
  "orders": 5, "paid": 1, "paid_verified": 1, "unpaid": 4, "cancelled": 0, "refunded": 0, "from_messenger": 0,
  "paid_amount_bdt": 500, "verified_amount_bdt": 500,
  "payments": 1, "payments_amount_bdt": 500 }
```

`period` is `2026-12-07T14:00` for an hour, `2026-12-07` for a day, the Monday's date for a week, and `2026-12` for a month. Every period in the range is present; one without orders has zeros.

A row answers two different questions:

| Keys | About |
|---|---|
| `orders`, `paid`, `paid_verified`, `unpaid`, `cancelled`, `refunded`, `from_messenger`, `paid_amount_bdt`, `verified_amount_bdt` | Orders **placed** in the period, as they stand now. `from_messenger` are the ones a Muse agent placed |
| `payments`, `payments_amount_bdt` | Orders that **became paid** in the period, whenever they were placed |

An order placed on Monday and paid on Tuesday is in Monday's `orders` and `paid`, and in Tuesday's `payments`. Use `payments_amount_bdt` for money received per period.

`paid_amount_bdt` uses the amount on the payment record; for a paid order without one it uses the order's own price. `verified_amount_bdt` counts payment records only.

### Summary — `GET /summary`

```json
{
  "generated_at": "2026-12-06T08:10:55Z",
  "timezone": "Asia/Dhaka",
  "totals":     { "orders": 18, "paid": 5, "paid_verified": 1, "unpaid": 13, "...": 0 },
  "this_hour":  { "period": "2026-12-06T14:00", "orders": 0, "...": 0 },
  "last_hour":  { },
  "today":      { "period": "2026-12-06" },
  "yesterday":  { },
  "this_week":  { "period": "2026-11-30" },
  "last_week":  { },
  "this_month": { "period": "2026-12" },
  "last_month": { }
}
```

`totals` covers every order that is not archived. The eight others are period rows.

### Recent orders — `GET /recent`

```json
{ "id": "5a552baf-c586-4805-bd6d-ffc57d5dd820", "order_no": "NT-2026-0019", "status": "pending",
  "paid": true, "paid_verified": true, "refunded": false, "cost_bdt": 500, "paid_amount_bdt": 500,
  "source": "website", "category": "Family", "division": "Chattogram", "district": "Chattogram",
  "area": "GEC Circle", "rooms": 3, "max_budget_bdt": 20000,
  "created_at": "2026-11-23T05:23:59Z", "paid_at": "2026-11-23T05:25:07Z" }
```

Newest first. `source` is `website` or `messenger`. Times are UTC.

## Limits of the numbers

- **Paid time.** It is the earliest of the gateway payment, the paid link, and the audit entry of staff moving the order out of `pending_payment`. A paid order with none of these (the April 2026 ones) is counted as paid at the moment it was placed.
- **Counts describe orders as they are now.** If an order placed last month is paid today, last month's `paid` goes up by one and today's `payments` goes up by one.
- **A payment link not attached to an order** is not an Order Home payment and is not counted here.

## Errors

| Code | HTTP | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Unknown parameter, count out of range, bad date, unknown time zone |
| `UNAUTHORIZED` | 401 | Missing or unknown API key |
| `NOT_FOUND` | 404 | Unknown route |
| `METHOD_NOT_ALLOWED` | 405 | Any method other than `GET` |
| `RATE_LIMITED` | 429 | More than 120 requests in a minute (see `Retry-After`) |
| `INTERNAL_ERROR` | 500 | Unexpected failure, or the API keys are not configured |

## What the API never does

- Write anything. The SQL functions behind it only read, and the function has no route that accepts a body.
- Return a customer's name, phone number, Facebook details, notes or preferences text.
- Return anything to a caller without a key, including which routes exist.

## Keys

The API answers to the Listing Stats keys (`LISTING_STATS_API_KEYS`, label `lifeos-1`). See `docs/listing-stats-api.md` for where the key is stored and how to replace it. Replacing it changes it for both APIs.

## Connecting LifeOS

Paste this into Claude to add the panel, with your key in place of `<KEY>`. Keep the key out of anything you share.

```text
Add a "NewTolet Order Home" panel to my LifeOS artifact, next to the listings panel. It shows paid and unpaid Order Home orders from a read-only JSON API.

API
- Base URL: https://www.newtolet.com/api/v1/order-stats
- Every request needs this header: Authorization: Bearer <KEY>
- GET only. CORS is open. Limit: 120 requests per minute.
- Every response is { "success": true, "data": ..., "meta": ... } or { "success": false, "error": { "code", "message" } }.

Endpoints
1. GET /summary
   data = { generated_at, timezone, totals, this_hour, last_hour, today, yesterday, this_week, last_week, this_month, last_month }
   Each of those nine is a row with the keys listed under "Row".
2. GET /hourly?hours=24, GET /daily?days=30, GET /weekly?weeks=12, GET /monthly?months=12
   data = one row per period, oldest first, empty periods included. The last row is the period still in progress.

Row
{ period, period_start_utc,
  orders, paid, paid_verified, unpaid, cancelled, refunded, from_messenger, paid_amount_bdt, verified_amount_bdt,
  payments, payments_amount_bdt }
- period is "2026-12-07T14:00" for an hour, "2026-12-07" for a day, the Monday's date for a week, "2026-12" for a month. Dhaka time.
- orders ... verified_amount_bdt describe orders PLACED in the period. unpaid = not paid and not cancelled. paid_verified = the part of paid with a payment record.
- payments and payments_amount_bdt describe orders that BECAME PAID in the period. Use payments_amount_bdt for money received.

3. GET /recent?limit=10
   data = newest orders: { order_no, status, paid, paid_verified, cost_bdt, paid_amount_bdt, source, category, division, district, area, rooms, max_budget_bdt, created_at (UTC), paid_at (UTC or null) }

What to build
- Headline tiles from /summary: orders today, paid today, unpaid today, money received this month (this_month.payments_amount_bdt), all-time unpaid (totals.unpaid).
- A Hourly / Daily / Weekly / Monthly switch. For the chosen report, a stacked bar chart of paid and unpaid per period, and a line for payments_amount_bdt.
- Under the chart, a table of the same rows: period, orders, paid, unpaid, cancelled, money received.
- A "this vs last" strip comparing today/yesterday, this_week/last_week, this_month/last_month for orders and paid.
- "Newest orders" list from /recent with order_no, area and district, category, cost, and a Paid or Unpaid badge.
- Show "Last updated <time>" and a Refresh button.

Behaviour
- On load, fetch /summary, /hourly?hours=24, /daily?days=30, /weekly?weeks=12, /monthly?months=12 and /recent?limit=10 in parallel.
- Refresh /summary, /hourly and /recent every hour while the page is open. Refresh the other three once a day.
- All times shown in Asia/Dhaka. Amounts in BDT.
- If a request fails, keep the last good data on screen and show the error code and message in a small notice. Never show fake or sample numbers. If nothing has loaded yet, show an empty state that says so.
- Zeros are real: an empty chart means no orders came in. Do not hide or smooth them.
```

## Deployment

1. **Database** — needs the migrations named at the top of the file (the migration stops with a clear message if one is missing). It adds functions only. Dry run first, then apply:

   ```bash
   bash scripts/deploy/supabase-selfhost/run-rls-tests.sh HOST --dry-run-order-stats
   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
     < supabase/migrations/20261208090000_order_stats_api.sql
   ```

   The dry run must print `PASS T15.1`, `PASS T15.2` and `RLS_TESTS_PASSED`.

2. **Function**: `bash scripts/deploy/edge-functions.sh HOST order-stats`. It runs a smoke test (no key → 401, summary → 200, monthly → 200, POST → 405).

3. **nginx** — add the `location ^~ /api/v1/order-stats/` block from `scripts/deploy/nginx-newtolet.conf` to the live `www.newtolet.com` server block, then `nginx -t && systemctl reload nginx`.

Revert: `scripts/deploy/supabase-selfhost/rollback-order-stats-api.sql`, then remove the function directory and the nginx block. No data is lost.
