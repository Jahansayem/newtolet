# Order and payment SMS through SMS Gate

NewTolet texts customers about their orders and payments. The texts are sent by your
own Android phone, using the free open-source app **SMS Gate**
([capcom6/android-sms-gateway](https://github.com/capcom6/android-sms-gateway),
docs at <https://docs.sms-gate.app>).

## How it works

```
order changes status / credit payment is credited
                             ▼
database trigger adds one row to public.sms_outbox (status = pending)
                             ▼
cron on the VPS, every minute:
   POST http://127.0.0.1:8000/functions/v1/sms-outbox   (Bearer SMS_CRON_KEY)
                             ▼
edge function sms-outbox
   1. claims up to 5 due rows
   2. builds the text from supabase/functions/_shared/sms.js
   3. POST https://api.sms-gate.app/3rdparty/v1/messages   (your SMS Gate login)
                             ▼
SMS Gate cloud pushes the message to your phone ──► the phone sends it from its SIM
                             ▼
later runs ask SMS Gate for the result and store it: sent, delivered or failed
```

## Which texts are sent

| When | Text |
|---|---|
| A new customer order is created | We received your home search order NT-… |
| Order → `PAYMENT_VERIFIED` | Payment for order NT-… is verified… |
| Order → `MATCHED` | Good news! We found a match… |
| Order → `COMPLETED` | Your order NT-… is completed… |
| Order → `CANCELLED` | Your order NT-… has been cancelled… |
| Order → `REFUNDED` | The refund for your order NT-… has been processed… |
| A credit-package payment is credited | We received your payment of Tk …. N credits added… |
| An admin creates a payment link that has a phone number | Bangla: বাসা খোঁজার ফি … টাকা। ৭ দিনে বাসা না পেলে টাকা ফেরত। পেমেন্ট করুন: www.newtolet.com/pay/?c=… |
| A payment made through a payment link is credited | Bangla: আপনার … টাকা পেমেন্ট আমরা পেয়েছি। আপনার কাঙ্ক্ষিত বাসাটি খুব শীঘ্রই খুঁজে দেওয়া হবে। |

Orders without a valid Bangladeshi mobile number are skipped. No other status sends a text.

The two payment link texts are in Bangla. Bangla costs **two SMS** per text (the English
ones cost one). They go to **every** payment link with a phone number, whatever the
link's purpose, and they promise a home search and a refund after 7 days: for a link
that is not a home search fee, leave the phone number empty and no text is sent. Their
triggers are in `supabase/migrations/20261130120000_sms_payment_link.sql`.

**To change the wording**, edit `SMS_TEMPLATES` in `supabase/functions/_shared/sms.js`,
run `npm test`, then redeploy (step 4 below). Keep an English text under
160 characters: that is one SMS. A text with Bangla letters or emoji is cut into 67-character
SMS, your SIM pays for each one, and the worker refuses anything over 134 characters (two SMS).

**To add or remove a status**, change the `case` list in `queue_sms_for_order_status()`
(`supabase/migrations/20261130090000_sms_outbox.sql`) in a new migration and add or
remove the matching template. `tests/sms.test.mjs` fails if the two lists differ.

## Setup

### 1. Phone

1. On the Android phone, open <https://github.com/capcom6/android-sms-gateway/releases>
   and download the APK from the latest release. Use the standard build, not `app-insecure.apk`.
2. Install it. Android will ask you to allow installing from this source. On Android 15
   or newer you may need to pause Play Protect scanning while installing, then turn it
   back on.
3. Open SMS Gate and allow the **Send SMS** permission.
4. On the Home tab, switch on **Cloud Server**, tap **Start Service**, and choose
   **Sign Up**. No email is needed.
5. A **username** and **password** now appear in the Cloud Server section. You need
   them in step 4 below. Treat the password like a bank PIN: anyone who has it can send
   texts from your phone.
6. In the app's Settings → System, turn off battery optimisation for SMS Gate. Xiaomi
   and Samsung phones are known to stop background apps; see <https://dontkillmyapp.com>.
7. In your phone's Messages app, turn off **RCS chats**.

### 2. Things to know when it is your personal phone

- Texts are sent from **your own number** and cost **your SIM balance**.
- They appear in your phone's sent messages.
- Nothing is sent while the phone is off or has no internet. A queued text waits up to
  6 hours and is then dropped, so customers never get a stale update a day late.
- SMS Gate advises against bulk sending: operators may block a SIM that sends too many
  texts. In the app, Settings → Messages lets you set a per-hour or per-day limit.
- Message text passes through SMS Gate's cloud server. The texts contain an order number
  or an amount, never a password or OTP.

### 3. Database

Run this yourself (type `!` first inside Claude Code), replacing `HOST`:

```
ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" < supabase/migrations/20261130090000_sms_outbox.sql
```

From this moment orders and payments are queued in `sms_outbox`, but nothing is sent yet.

### 4. Edge function

Put the username and password from the app into your shell, then deploy. The leading
space keeps the line out of your shell history in most shells.

```
 export SMS_GATE_USERNAME='from the app'
 export SMS_GATE_PASSWORD='from the app'
bash scripts/deploy/edge-functions.sh HOST sms-outbox
```

The script stores them in `/opt/supabase/.env` on the server, generates `SMS_CRON_KEY`,
installs the every-minute cron job, and prints a smoke test line. You want:

```
smoke sms: no key -> 401 (expect 401), health -> 200 ... "ok":true ...
```

`health -> 502` means the login failed or no phone is linked; the text after it says which.

Never put these two values in the repository or in a `NEXT_PUBLIC_*` variable.

### 5. Test, then switch on

On the server (`ssh root@HOST`), send yourself a test text:

```
KEY="$(grep -E '^SMS_CRON_KEY=' /opt/supabase/.env | cut -d= -f2- | tr -d "'\"")"
curl -s -X POST "http://127.0.0.1:8000/functions/v1/sms-outbox?action=test" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"phone":"01XXXXXXXXX"}'
```

When the text arrives, switch real sending on from your computer:

```
SMS_ENABLED=true bash scripts/deploy/edge-functions.sh HOST sms-outbox
```

Texts queued more than 6 hours before this point are marked `skipped`, not sent.

## Day to day

Check the phone link at any time (on the server, with `KEY` set as above):

```
curl -s "http://127.0.0.1:8000/functions/v1/sms-outbox?action=health" -H "Authorization: Bearer $KEY"
```

See the latest texts and what happened to them:

```
docker exec -i supabase-db psql -U postgres -d postgres -c \
  "select id, created_at, right(phone, 3) as phone_end, template, status, gateway_state, attempts, last_error from public.sms_outbox order by id desc limit 20"
```

| `status` | Meaning |
|---|---|
| `pending` | Waiting to be sent, or waiting to retry (`last_error` says why) |
| `accepted` | SMS Gate has it; the phone has not reported back yet |
| `sent` | The phone sent it |
| `delivered` | The customer's phone confirmed delivery |
| `failed` | Gave up after 6 tries, or the phone reported a failure |
| `skipped` | Too old (over 6 hours), or the number or template was not usable |

The cron log is `/var/log/newtolet-sms-outbox.log` (one HTTP status code per minute; `200` is good).

## Turning it off

- **Pause sending:** `SMS_ENABLED=false bash scripts/deploy/edge-functions.sh HOST sms-outbox`.
  Events keep queueing; anything older than 6 hours is skipped when you switch back on.
- **Remove completely:** apply `scripts/deploy/supabase-selfhost/rollback-sms-outbox.sql`
  and delete `/etc/cron.d/newtolet-sms-outbox` on the server.
- **Password leaked:** in the app, Settings → Cloud Server → Credentials → Password (14
  characters or more), then redeploy with the new `SMS_GATE_PASSWORD`.

## If something goes wrong

| What you see | Likely cause |
|---|---|
| `health` says "rejected the username or password" | Wrong `SMS_GATE_USERNAME` / `SMS_GATE_PASSWORD`; copy them again from the app |
| `health` says no phone is linked | Cloud Server is not started in the app |
| Rows stay `accepted` for a long time | Phone is offline, or Android stopped the app (battery optimisation) |
| `last_error` mentions "queue is full or the phone is offline" | Phone has been offline; rows retry automatically |
| Rows stay `pending` and `last_error` is empty | `SMS_ENABLED` is not `true`, or the cron job is not installed |
| No rows appear at all | Migration not applied, or the order has no valid phone number |

## Later options

- **Private server:** to keep texts off SMS Gate's cloud, host their server on the VPS
  and set `SMS_GATE_BASE_URL=https://your-host/api/3rdparty/v1`. No code change.
- **A dedicated phone:** sign in to the same SMS Gate account on a second phone and set
  `SMS_GATE_DEVICE_ID` to choose which one sends.
