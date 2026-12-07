# NewTolet Listing Stats API (LifeOS dashboard)

Read-only REST API that reports how NewTolet listings change: totals now, counts per day, counts per hour, and the newest listings. Built for the owner's LifeOS dashboard. Nothing can be created, changed or deleted through it: `GET` is the only method.

| | |
|---|---|
| Base URL | `https://www.newtolet.com/api/v1/listing-stats` |
| Direct URL (no nginx) | `https://api.newtolet.com/functions/v1/listing-stats` |
| Auth | `Authorization: Bearer <API_KEY>` |
| Rate limit | 120 requests per minute per key |
| Time zone | `Asia/Dhaka` decides where a day and an hour begin; override with `?tz=` |
| OpenAPI | `GET /openapi.json` (needs the key) |

Always use the `www` host. This API has its own keys, separate from the order APIs.

## Endpoints

| Path | Returns |
|---|---|
| `GET /summary` | Totals now, plus today and the current hour |
| `GET /daily` | One row per calendar day, oldest first |
| `GET /hourly` | One row per hour, oldest first |
| `GET /recent` | The newest listings, public fields only |
| `GET /openapi.json` | OpenAPI 3 description |

## Connecting LifeOS

Store the key as a secret in LifeOS, never in a prompt or a page. A schedule that covers both views:

| When | Call | Use |
|---|---|---|
| Every hour | `GET /summary` | Headline numbers: today, this hour, totals |
| Every hour | `GET /hourly?hours=24` | Hourly chart |
| Once a day | `GET /daily?days=30` | Daily chart |
| Optional, every hour | `GET /recent?since=<time of the last call>` | The listings that arrived since |

```bash
BASE=https://www.newtolet.com/api/v1/listing-stats
KEY=<lifeos key>
curl -s "$BASE/summary" -H "Authorization: Bearer $KEY"
```

## Responses

```json
{ "success": true, "data": { }, "meta": { } }
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "..." } }
```

### The count object

Every day, every hour, and `today` / `this_hour` in the summary carry the same eight counts:

| Key | Counts listings that were |
|---|---|
| `created` | posted in that period (listings staff later deleted are still counted) |
| `pending_now` | posted in that period and are still waiting for review now |
| `approved` | approved in that period |
| `rejected` | rejected in that period |
| `updated` | last edited in that period |
| `deactivated` | switched off by their owner in that period |
| `deleted` | removed by staff in that period |
| `expired` | passed their 60-day freshness date in that period (an expired listing stays public) |

### Summary — `GET /summary`

```bash
curl -s "$BASE/summary" -H "Authorization: Bearer $KEY"
```

```json
{
  "generated_at": "2026-12-07T08:15:02Z",
  "timezone": "Asia/Dhaka",
  "today_date": "2026-12-07",
  "totals": { "live": 4460, "approved": 4441, "pending": 12, "rejected": 7, "public": 4398,
              "inactive": 43, "expired": 310, "rented": 25, "featured": 6, "pinned": 2, "deleted": 58 },
  "created": { "this_hour": 3, "today": 41, "yesterday": 67, "last_24h": 72, "last_7d": 389, "last_30d": 1502 },
  "today": { "created": 41, "pending_now": 4, "approved": 38, "rejected": 1, "updated": 9,
             "deactivated": 2, "deleted": 0, "expired": 5 },
  "this_hour": { "created": 3, "pending_now": 1, "approved": 2, "rejected": 0, "updated": 1,
                 "deactivated": 0, "deleted": 0, "expired": 0 },
  "created_today_by_category": [ { "name": "Family", "count": 22 }, { "name": "Bachelor", "count": 11 } ],
  "created_today_by_district": [ { "name": "Dhaka", "count": 30 }, { "name": "Chattogram", "count": 6 } ]
}
```

The numbers above are an example of the shape, not real data.

- `totals` describe listings as they stand now. `live` is everything not deleted by staff; `approved` + `pending` + `rejected` add up to it.
- `public` is approved, active and not deleted: what visitors can see. `expired`, `rented`, `featured` and `pinned` are parts of `public`.
- `created_today_by_district` lists at most 20 districts.

### Daily — `GET /daily`

```bash
curl -s "$BASE/daily?days=7" -H "Authorization: Bearer $KEY"
curl -s "$BASE/daily?from=2026-12-01&to=2026-12-07" -H "Authorization: Bearer $KEY"
```

| Parameter | Meaning |
|---|---|
| `days` | Number of days ending today (or ending `to`). Default 30, at most 366. Not together with `from` |
| `from`, `to` | `YYYY-MM-DD`, both included. `to` defaults to today |
| `tz` | Time zone, default `Asia/Dhaka` |

```json
"data": [ { "date": "2026-12-06", "created": 67, "pending_now": 0, "approved": 64, "rejected": 2,
            "updated": 15, "deactivated": 3, "deleted": 1, "expired": 4 } ],
"meta": { "timezone": "Asia/Dhaka", "from": "2026-12-06", "to": "2026-12-06", "count": 1 }
```

Every day in the range is present; a day on which nothing happened has zeros.

### Hourly — `GET /hourly`

```bash
curl -s "$BASE/hourly?hours=24" -H "Authorization: Bearer $KEY"
curl -s "$BASE/hourly?from=2026-12-07T00:00:00Z&to=2026-12-07T12:00:00Z" -H "Authorization: Bearer $KEY"
```

| Parameter | Meaning |
|---|---|
| `hours` | Number of hours ending with the current one (or the one holding `to`). Default 48, at most 336. Not together with `from` |
| `from`, `to` | Times with a zone, such as `2026-12-07T00:00:00Z`. The hour holding each one is included. `to` defaults to now. At most 14 days apart |
| `tz` | Time zone, default `Asia/Dhaka` |

```json
"data": [ { "hour": "2026-12-07T14:00", "hour_utc": "2026-12-07T08:00:00Z", "created": 3, "pending_now": 1,
            "approved": 2, "rejected": 0, "updated": 1, "deactivated": 0, "deleted": 0, "expired": 0 } ]
```

`hour` is the start of the hour in the requested time zone; `hour_utc` is the same moment in UTC. The last row is the hour still in progress. Write a `+06:00` offset as `%2B06:00` in a URL, or use `Z`.

### Recent listings — `GET /recent`

```bash
curl -s "$BASE/recent?limit=10" -H "Authorization: Bearer $KEY"
curl -s "$BASE/recent?since=2026-12-07T08:00:00Z" -H "Authorization: Bearer $KEY"
```

`limit` is 1 to 100 (default 20). `since` returns only listings created after that time. Newest first; listings staff deleted are left out.

```json
{ "id": "0b9c2f8e-1111-4222-8333-444455556666", "number": "104512", "category": "Family",
  "property_type": "Apartment", "district": "Dhaka", "area": "Mirpur", "rent_bdt": 15000,
  "rent_negotiable": false, "status": "approved", "availability": "available", "is_public": true,
  "is_featured": false, "created_at": "2026-12-07T08:02:11Z", "reviewed_at": "2026-12-07T08:02:11Z",
  "expires_at": "2027-02-05T08:02:11Z",
  "url": "https://www.newtolet.com/listdetails/?id=0b9c2f8e-1111-4222-8333-444455556666" }
```

`url` is `null` unless the listing is public. Times are UTC.

## Limits of the numbers

There is no history table for listings, so some counts are the best the data allows:

- **`approved` and `rejected`** use the time of the listing's latest review. A listing reviewed twice is counted once, at the later time, under its current status.
- **A listing its owner deleted outright** is gone from the database and drops out of every count, including past `created` counts. Listings deleted by staff are kept and counted.
- **`updated`** relies on the edit time the application records. An edit that did not record it is not counted, and a listing edited twice counts once, at the later time.
- **`deactivated`** counts listings that are still switched off; one that was switched back on is no longer counted.
- Past days can therefore change slightly when listings are reviewed again, edited again or deleted.

## Errors

| Code | HTTP | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Unknown parameter, bad date or time, range too wide, unknown time zone |
| `UNAUTHORIZED` | 401 | Missing or unknown API key |
| `NOT_FOUND` | 404 | Unknown route |
| `METHOD_NOT_ALLOWED` | 405 | Any method other than `GET` |
| `RATE_LIMITED` | 429 | More than 120 requests in a minute (see `Retry-After`) |
| `INTERNAL_ERROR` | 500 | Unexpected failure, or the API keys are not configured |

## What the API never does

- Write anything. The SQL functions behind it only read, and the function has no route that accepts a body.
- Return a contact number, the owner's identity, a description, a street address, or a moderation note.
- Return anything to a caller without a key, including which routes exist.

## Keys

`LISTING_STATS_API_KEYS` in the functions environment on the server holds `label:key,label:key`. Keys are generated by `scripts/deploy/edge-functions.sh` (label `lifeos-1`) and stored on the server in `/root/orders-api-keys.txt` (lines starting `listing-stats`); they are never printed or committed. To read the key:

```bash
ssh root@HOST "awk '\$1 == \"listing-stats\" { print \$3 }' /root/orders-api-keys.txt"
```

To replace a key, remove its entry from `LISTING_STATS_API_KEYS` in `/opt/supabase/.env` on the server and run the deploy script again; it generates the missing one.

## Deployment

1. **Database** — needs the migrations up to `20261204090000_search_canonical_location.sql` and `20261116090000_customer_orders.sql` (the migration stops with a clear message if something is missing). It adds functions only: no table, column or index. Dry run first, then apply:

   ```bash
   bash scripts/deploy/supabase-selfhost/run-rls-tests.sh HOST --dry-run-listing-stats
   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
     < supabase/migrations/20261207090000_listing_stats_api.sql
   ```

   The dry run applies the migration and runs the T14 tests inside a transaction that is rolled back; it must print `PASS T14.1`, `PASS T14.2`, `PASS T14.3` and `RLS_TESTS_PASSED`.

2. **Function and key**:

   ```bash
   bash scripts/deploy/edge-functions.sh HOST listing-stats
   ```

   The script generates `lifeos-1` if it does not exist, writes it to `/root/orders-api-keys.txt`, and runs a smoke test (no key → 401, summary → 200, daily → 200, POST → 405).

3. **nginx** — add the `location ^~ /api/v1/listing-stats/` block from `scripts/deploy/nginx-newtolet.conf` to the live `www.newtolet.com` server block, then `nginx -t && systemctl reload nginx`. Until then the API is reachable at the direct URL only.

No site build is needed: the website does not use this API.

Revert: `scripts/deploy/supabase-selfhost/rollback-listing-stats-api.sql`, then remove the function directory and the nginx block. No data is lost.
