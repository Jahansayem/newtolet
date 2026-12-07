# Promo Call API

Lets an outside service (Muse AI agents) ask the NewTolet phone system to call a customer.
The customer sees **09649551551**, hears a recorded promo message, and can press
**1** to be put through to the NewTolet hotline menu or **9** to stop receiving these calls.

Base URL: `https://hotline.newtolet.com/promo-api/`
Every request needs the header `Authorization: Bearer <API key>`.
The key is in `/home/hotline/promo-api/config.php` on the server.

## Queue calls

```
POST /promo-api/calls
Content-Type: application/json

{"phone": "01712345678", "message": "default", "ref": "muse-lead-123"}
```

or many at once (max 100): `{"phones": ["017...", "018..."], "ref": "batch-7"}`

- `phone` / `phones`: Bangladesh mobile numbers (`01XXXXXXXXX`, `8801…` and `+8801…` are accepted). Anything else is rejected.
- `message` (optional): which recording to play. `default` plays `promo_default.wav`.
- `ref` (optional): your own reference, returned with the call.

Response `202` (or `422` if nothing was accepted):

```json
{"accepted": 1, "rejected": 1, "results": [
  {"phone": "01712345678", "call_id": "9f2c41d0a7b3e685", "status": "queued"},
  {"phone": "01812345678", "error": "called_recently"}
]}
```

Rejection reasons: `invalid_number`, `do_not_call`, `called_recently` (same number within 7 days), `daily_cap_reached`.

## Check a call

`GET /promo-api/calls/{call_id}`

| `status` | Meaning |
|---|---|
| `queued` | Waiting (or waiting for its retry, or for calling hours) |
| `dialing` | Ringing / in progress |
| `answered` | Customer picked up; see `result` |
| `no_answer`, `busy` | Not reached after 2 attempts |
| `failed` | Could not be placed; see `hangup_cause` |
| `skipped` | Number went on the do-not-call list before it was dialled |

`result` for answered calls: `answered` (hung up during the message), `played` (heard it all, pressed nothing), `pressed_1` (transferred to the hotline), `opt_out` (pressed 9).

`GET /promo-api/calls?since=2026-11-30T10:00:00%2B06:00&limit=100` lists calls changed since a time (ISO date or unix seconds), newest first.

## Do-not-call list

- `GET /promo-api/dnc` lists the numbers.
- `POST /promo-api/dnc` with `{"phone": "017..."}` adds one (and cancels its queued calls).
- `DELETE /promo-api/dnc/017...` removes one.

Customers who press 9 are added automatically.

## Health

`GET /promo-api/health` shows whether the dialer is running, whether the trunk is registered, whether it is inside calling hours, and call counts by status.

## For AI agents

- `GET /promo-api/openapi.json` (same key) is a machine-readable description of every endpoint, for building a connector.
- `MUSE_AGENT_PROMPT.md` is the standing instruction for the Muse agent that finds leads and queues calls.

## Rules the dialer follows

Set in `config.php`; restart with `systemctl restart promo-dialer` after changing.

- Calls go out only 10:00–20:00 Bangladesh time. Calls queued outside those hours wait.
- One call at a time, 5 seconds apart.
- No answer or busy: one retry after 30 minutes.
- 60 API requests per minute, 500 calls per day.

## Recordings

`message: "name"` plays `/var/lib/freeswitch/recordings/furniture.bditzone.com/promo_name.wav`
(8 kHz mono 16-bit WAV; names use `a-z 0-9 _`). To add one from any audio file:

```
ffmpeg -i input.mp3 -ar 8000 -ac 1 -sample_fmt s16 promo_name.wav
```

## Server layout

| Path | What |
|---|---|
| `/home/hotline/promo-api/` | API (`public/index.php`), dialer (`worker.php`), `config.php`, `data/promo.sqlite` |
| `/usr/share/freeswitch/scripts/promo_call.lua` | What the customer hears |
| `/etc/systemd/system/promo-dialer.service` | Dialer service; logs: `journalctl -u promo-dialer` |
| `/etc/nginx/sites-available/hotline` | `location ^~ /promo-api/` block |

Source is kept in the NewTolet repo at `scripts/deploy/hotline-promo-api/`.
