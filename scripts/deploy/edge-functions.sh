#!/usr/bin/env bash
# Deploy Supabase Edge Functions from this repo to the self-hosted stack on the VPS.
#
#   AGENT_USER_ID=<uuid> bash scripts/deploy/edge-functions.sh HOST [FUNCTION ...]
#
#   HOST           VPS IP or hostname (user defaults to root; use user@host to override)
#   FUNCTION ...   function directories under supabase/functions to deploy,
#                  default: agent-listings. supabase/functions/_shared is always included.
#                  Payments: paymently-create-checkout paymently-verify paymently-approve
#                  Customer Orders API: customer-orders (needs the customer orders migration)
#                  Payment links: payment-links (needs 20261119090000_payment_links.sql and
#                  the same EPS_* values as the paymently-* functions)
#                  Order Home API for Muse: order-home (needs 20261201090000_order_home_agent_api.sql)
#                  Listing Stats API for LifeOS: listing-stats (needs 20261207090000_listing_stats_api.sql)
#                  Order Stats API for LifeOS: order-stats (needs 20261208090000_order_stats_api.sql;
#                  it uses the Listing Stats keys)
#
# Environment (all optional once the server .env already has them):
#   AGENT_USER_ID  value for LISTINGS_AGENT_USER_ID (from create-agent-owner.sh)
#   AGENT_API_KEY  value for LISTINGS_AGENT_API_KEY; generated with openssl if absent
#   AGENT_EXTRA_KEYS  number of additional agent keys that must exist (labels agent-2 ..
#                  agent-<n+1> in LISTINGS_AGENT_API_KEYS). Missing ones are generated;
#                  existing ones are never rotated. Keys are not printed: they are written
#                  to /root/agent-api-keys.txt (chmod 600) on the server.
#   ORDERS_AGENT_KEYS  number of Customer Orders API agent keys that must exist (labels
#                  agent-1 .. agent-<n> in ORDERS_AGENT_API_KEYS); default 1 when
#                  customer-orders is deployed. Agent keys cannot verify payments.
#   ORDERS_ADMIN_KEYS  same for admin keys (admin-1 .. admin-<n> in ORDERS_ADMIN_API_KEYS);
#                  default 1. Missing keys are generated, existing ones are never rotated.
#                  They are written to /root/orders-api-keys.txt (chmod 600), not printed.
#   ORDER_HOME_KEYS  number of Order Home API keys that must exist (labels muse-1 ..
#                  muse-<n> in ORDER_HOME_API_KEYS); default 1 when order-home is deployed.
#                  Written to the same file, never printed, never rotated.
#   LISTING_STATS_KEYS  number of Listing Stats API keys that must exist (labels lifeos-1 ..
#                  lifeos-<n> in LISTING_STATS_API_KEYS); default 1 when listing-stats or
#                  order-stats is deployed. Written to the same file, never printed, never rotated.
#   SITE_URL       value for NEXT_PUBLIC_SITE_URL inside the functions container
#   PUBLIC_URL    value for SUPABASE_PUBLIC_URL inside the functions container (the
#                  browser-reachable Supabase URL, e.g. https://api.newtolet.com);
#                  defaults to SUPABASE_PUBLIC_URL or API_EXTERNAL_URL from the server .env
#   SMOKE_IMAGE_URL optional public JPEG/PNG URL; when set, the smoke test creates a
#                  listing with that image, checks the stored copy, and soft-deletes it
#   SSH_KEY        private key path, default ~/.ssh/newtolet_vps
#   EPS_BASE_URL   EPS gateway: https://sandboxpgapi.eps.com.bd (test) or
#                  https://pgapi.eps.com.bd (live)
#   EPS_MERCHANT_ID, EPS_STORE_ID, EPS_USERNAME, EPS_PASSWORD, EPS_HASH_KEY
#                  EPS merchant credentials for the paymently-* functions. Stored
#                  single-quoted in the server .env and forwarded to the container.
#                  Required (from the environment or an earlier run) whenever a
#                  paymently-* function is deployed; NEXT_PUBLIC_SITE_URL must be https.
#   EPS_TRANSACTION_TYPE_ID  optional EPS TransactionTypeId override
#   FB_PAGE_ID, FB_PAGE_ACCESS_TOKEN  Facebook Page auto-post (facebook-page-post); the
#                  token must be a non-expiring Page token, see claudedocs/FACEBOOK_PAGE_AUTOPOST.md.
#                  Required (from the environment or an earlier run) when it is deployed.
#   FB_AUTOPOST_ENABLED  "true" publishes to the Page; anything else is a dry run
#   FB_GRAPH_VERSION, FB_APP_SECRET  optional Graph API version / appsecret_proof secret
#                  FB_POSTER_CRON_KEY is generated on the server; a cron job in
#                  /etc/cron.d/newtolet-facebook-post runs the worker every minute.
#   SMS_GATE_USERNAME, SMS_GATE_PASSWORD  SMS Gate cloud login for order and payment texts
#                  (sms-outbox); shown in the phone app under Cloud Server, see
#                  claudedocs/SMS_GATEWAY.md. Required (from the environment or an earlier
#                  run) when it is deployed.
#   SMS_ENABLED    "true" sends texts; anything else is a dry run (rows stay queued)
#   SMS_GATE_BASE_URL, SMS_GATE_DEVICE_ID  optional private-server URL / one phone's id
#                  SMS_CRON_KEY is generated on the server; a cron job in
#                  /etc/cron.d/newtolet-sms-outbox runs the worker every minute.
#
# What it does on the server (/opt/supabase):
#   1. replaces volumes/functions/<name> and volumes/functions/_shared with the repo copy
#   2. writes docker-compose.override.yml that passes the agent secrets to the
#      `functions` service (the upstream docker-compose.yml is left untouched so
#      update.sh keeps working)
#   3. adds the secrets to .env (chmod 600) and makes COMPOSE_FILE load the override
#   4. recreates the functions container and smoke-tests agent-listings and, when
#      deployed, paymently-verify (unknown reference -> 404, eps-ping -> 200) and
#      customer-orders (no key -> 401, agent key list -> 200, agent key verify -> 403)
#      and order-home (no key -> 401, options -> 200, unknown order -> 404)
#      and listing-stats (no key -> 401, summary -> 200, POST -> 405)
#      and order-stats (no key -> 401, summary -> 200, monthly -> 200, POST -> 405)
#
# Works from Git Bash on Windows: only tar, ssh and scp are required.

set -euo pipefail

TARGET="${1:?usage: edge-functions.sh HOST [FUNCTION ...]}"
shift
FUNCTIONS=("$@")
if [[ ${#FUNCTIONS[@]} -eq 0 ]]; then FUNCTIONS=(agent-listings); fi
SSH_KEY="${SSH_KEY:-$HOME/.ssh/newtolet_vps}"
case "$TARGET" in
  *@*) ;;
  *) TARGET="root@$TARGET" ;;
esac

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC="$REPO_ROOT/supabase/functions"
for name in "${FUNCTIONS[@]}"; do
  if [[ ! -f "$SRC/$name/index.ts" ]]; then
    echo "no index.ts in $SRC/$name" >&2
    exit 1
  fi
done

STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="edge-functions-$STAMP.tar.gz"
SSH_OPTS=(-i "$SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new)

echo "packing _shared ${FUNCTIONS[*]}"
tar -czf "$ARCHIVE" -C "$SRC" _shared "${FUNCTIONS[@]}"
trap 'rm -f "$ARCHIVE"' EXIT

echo "uploading to $TARGET"
scp "${SSH_OPTS[@]}" -q "$ARCHIVE" "$TARGET:/tmp/$ARCHIVE"

echo "installing on the server"
# Values are %q-quoted so passwords with shell metacharacters survive the ssh command line.
REMOTE_ENV=()
for key in AGENT_USER_ID AGENT_API_KEY AGENT_EXTRA_KEYS SMOKE_IMAGE_URL ORDERS_AGENT_KEYS ORDERS_ADMIN_KEYS ORDER_HOME_KEYS LISTING_STATS_KEYS \
  EPS_BASE_URL EPS_MERCHANT_ID EPS_STORE_ID EPS_USERNAME EPS_PASSWORD EPS_HASH_KEY EPS_TRANSACTION_TYPE_ID   FB_PAGE_ID FB_PAGE_ACCESS_TOKEN FB_AUTOPOST_ENABLED FB_GRAPH_VERSION FB_APP_SECRET \
  SMS_GATE_USERNAME SMS_GATE_PASSWORD SMS_GATE_BASE_URL SMS_GATE_DEVICE_ID SMS_ENABLED; do
  REMOTE_ENV+=("$(printf '%s=%q' "$key" "${!key:-}")")
done
REMOTE_ENV+=("$(printf 'SITE_URL_OVERRIDE=%q' "${SITE_URL:-}")" "$(printf 'PUBLIC_URL_OVERRIDE=%q' "${PUBLIC_URL:-}")")
ssh "${SSH_OPTS[@]}" "$TARGET" "${REMOTE_ENV[@]}" bash -s -- "$ARCHIVE" "${FUNCTIONS[@]}" <<'REMOTE'
set -euo pipefail
ARCHIVE="$1"; shift
FUNCTIONS=("$@")
STACK=/opt/supabase
FN_DIR="$STACK/volumes/functions"
ENV_FILE="$STACK/.env"
OVERRIDE="$STACK/docker-compose.override.yml"

cd "$STACK"

# 1. Function sources. Replace only the directories we ship.
TMP="$(mktemp -d)"
tar -xzf "/tmp/$ARCHIVE" -C "$TMP"
rm -f "/tmp/$ARCHIVE"
for name in _shared "${FUNCTIONS[@]}"; do
  rm -rf "$FN_DIR/$name"
  cp -R "$TMP/$name" "$FN_DIR/$name"
done
rm -rf "$TMP"
chown -R root:root "$FN_DIR"
find "$FN_DIR" -type d -exec chmod 755 {} + -o -type f -exec chmod 644 {} +

# 2. Compose override that exposes the agent secrets to the functions service.
#    Rewritten when a newer variable (SUPABASE_PUBLIC_URL, EPS_HASH_KEY) is missing from an older copy.
#    The rewrite replaces the whole file, so the template also carries the auth: block that
#    enable-google-oauth.sh adds; without it a rewrite switches Google sign-in off.
if [[ ! -f "$OVERRIDE" ]] || ! grep -q "LISTINGS_AGENT_API_KEY" "$OVERRIDE" || ! grep -q "SUPABASE_PUBLIC_URL" "$OVERRIDE" || ! grep -q "EPS_HASH_KEY" "$OVERRIDE"; then
  if [[ -f "$OVERRIDE" ]]; then
    cp -a "$OVERRIDE" "$OVERRIDE.bak-$(date +%Y%m%d-%H%M%S)"
  fi
  cat > "$OVERRIDE" <<'YAML'
# Local additions to the upstream docker-compose.yml. Loaded through COMPOSE_FILE in .env.
# Secrets live in .env; this file only forwards them to the containers.
services:
  auth:
    environment:
      # Google sign-in. Values live in .env; the callback must be registered in Google Cloud console.
      GOTRUE_EXTERNAL_GOOGLE_ENABLED: ${GOOGLE_ENABLED:-false}
      GOTRUE_EXTERNAL_GOOGLE_CLIENT_ID: ${GOOGLE_CLIENT_ID:-}
      GOTRUE_EXTERNAL_GOOGLE_SECRET: ${GOOGLE_SECRET:-}
      GOTRUE_EXTERNAL_GOOGLE_REDIRECT_URI: ${API_EXTERNAL_URL}/callback
  functions:
    environment:
      LISTINGS_AGENT_API_KEY: ${LISTINGS_AGENT_API_KEY}
      # Additional agent keys as label:key,label:key (optional).
      LISTINGS_AGENT_API_KEYS: ${LISTINGS_AGENT_API_KEYS:-}
      LISTINGS_AGENT_USER_ID: ${LISTINGS_AGENT_USER_ID}
      # Customer Orders API keys as label:key,label:key. The list a key is in sets its scope.
      ORDERS_AGENT_API_KEYS: ${ORDERS_AGENT_API_KEYS:-}
      ORDERS_ADMIN_API_KEYS: ${ORDERS_ADMIN_API_KEYS:-}
      # Order Home API keys (Muse AI agents) as label:key,label:key.
      ORDER_HOME_API_KEYS: ${ORDER_HOME_API_KEYS:-}
      # Listing Stats API keys (LifeOS dashboard, read-only) as label:key,label:key.
      LISTING_STATS_API_KEYS: ${LISTING_STATS_API_KEYS:-}
      NEXT_PUBLIC_SITE_URL: ${NEXT_PUBLIC_SITE_URL:-${SITE_URL}}
      # Browser-reachable Supabase URL; agent-listings builds stored image URLs from it.
      SUPABASE_PUBLIC_URL: ${SUPABASE_PUBLIC_URL:-${API_EXTERNAL_URL}}
      # EPS payment gateway credentials for the paymently-* functions (values live in .env).
      EPS_BASE_URL: ${EPS_BASE_URL:-https://sandboxpgapi.eps.com.bd}
      EPS_MERCHANT_ID: ${EPS_MERCHANT_ID:-}
      EPS_STORE_ID: ${EPS_STORE_ID:-}
      EPS_USERNAME: ${EPS_USERNAME:-}
      EPS_PASSWORD: ${EPS_PASSWORD:-}
      EPS_HASH_KEY: ${EPS_HASH_KEY:-}
      EPS_TRANSACTION_TYPE_ID: ${EPS_TRANSACTION_TYPE_ID:-}
      # Facebook Page auto-post (facebook-page-post). Values live in .env.
      FB_PAGE_ID: ${FB_PAGE_ID:-}
      FB_PAGE_ACCESS_TOKEN: ${FB_PAGE_ACCESS_TOKEN:-}
      FB_POSTER_CRON_KEY: ${FB_POSTER_CRON_KEY:-}
      FB_AUTOPOST_ENABLED: ${FB_AUTOPOST_ENABLED:-false}
      FB_GRAPH_VERSION: ${FB_GRAPH_VERSION:-v24.0}
      FB_APP_SECRET: ${FB_APP_SECRET:-}
      # Order and payment texts through SMS Gate (sms-outbox). Values live in .env.
      SMS_GATE_USERNAME: ${SMS_GATE_USERNAME:-}
      SMS_GATE_PASSWORD: ${SMS_GATE_PASSWORD:-}
      SMS_GATE_BASE_URL: ${SMS_GATE_BASE_URL:-}
      SMS_GATE_DEVICE_ID: ${SMS_GATE_DEVICE_ID:-}
      SMS_CRON_KEY: ${SMS_CRON_KEY:-}
      SMS_ENABLED: ${SMS_ENABLED:-false}
YAML
  echo "wrote $OVERRIDE"
elif ! grep -q "LISTINGS_AGENT_API_KEYS:" "$OVERRIDE"; then
  # Older override: add the one new line in place so blocks other scripts added survive.
  sed -i 's|^\( *\)LISTINGS_AGENT_API_KEY: .*|&\n\1LISTINGS_AGENT_API_KEYS: ${LISTINGS_AGENT_API_KEYS:-}|' "$OVERRIDE"
  echo "added LISTINGS_AGENT_API_KEYS to $OVERRIDE"
fi
if ! grep -q "ORDERS_AGENT_API_KEYS:" "$OVERRIDE"; then
  # Existing override: add the two Customer Orders lines in place so other blocks survive.
  sed -i 's|^\( *\)LISTINGS_AGENT_USER_ID: .*|&\n\1ORDERS_AGENT_API_KEYS: ${ORDERS_AGENT_API_KEYS:-}\n\1ORDERS_ADMIN_API_KEYS: ${ORDERS_ADMIN_API_KEYS:-}|' "$OVERRIDE"
  echo "added ORDERS_AGENT_API_KEYS / ORDERS_ADMIN_API_KEYS to $OVERRIDE"
fi
if ! grep -q "ORDER_HOME_API_KEYS:" "$OVERRIDE"; then
  # Existing override: add the Order Home line in place so other blocks survive.
  sed -i 's|^\( *\)ORDERS_ADMIN_API_KEYS: .*|&\n\1ORDER_HOME_API_KEYS: ${ORDER_HOME_API_KEYS:-}|' "$OVERRIDE"
  echo "added ORDER_HOME_API_KEYS to $OVERRIDE"
fi
if ! grep -q "LISTING_STATS_API_KEYS:" "$OVERRIDE"; then
  # Existing override: add the Listing Stats line in place so other blocks survive.
  sed -i 's|^\( *\)ORDER_HOME_API_KEYS: .*|&\n\1LISTING_STATS_API_KEYS: ${LISTING_STATS_API_KEYS:-}|' "$OVERRIDE"
  echo "added LISTING_STATS_API_KEYS to $OVERRIDE"
fi

if ! grep -q "FB_PAGE_ACCESS_TOKEN:" "$OVERRIDE"; then
  # Existing override: append the Facebook lines under the functions service in place.
  FB_LINES="$(mktemp)"
  cat > "$FB_LINES" <<'YAML'
      # Facebook Page auto-post (facebook-page-post). Values live in .env.
      FB_PAGE_ID: ${FB_PAGE_ID:-}
      FB_PAGE_ACCESS_TOKEN: ${FB_PAGE_ACCESS_TOKEN:-}
      FB_POSTER_CRON_KEY: ${FB_POSTER_CRON_KEY:-}
      FB_AUTOPOST_ENABLED: ${FB_AUTOPOST_ENABLED:-false}
      FB_GRAPH_VERSION: ${FB_GRAPH_VERSION:-v24.0}
      FB_APP_SECRET: ${FB_APP_SECRET:-}
YAML
  sed -i "/^ *LISTINGS_AGENT_USER_ID: .*/r $FB_LINES" "$OVERRIDE"
  rm -f "$FB_LINES"
  echo "added FB_* variables to $OVERRIDE"
fi

if ! grep -q "SMS_GATE_PASSWORD:" "$OVERRIDE"; then
  # Existing override: append the SMS lines under the functions service in place.
  SMS_LINES="$(mktemp)"
  cat > "$SMS_LINES" <<'YAML'
      # Order and payment texts through SMS Gate (sms-outbox). Values live in .env.
      SMS_GATE_USERNAME: ${SMS_GATE_USERNAME:-}
      SMS_GATE_PASSWORD: ${SMS_GATE_PASSWORD:-}
      SMS_GATE_BASE_URL: ${SMS_GATE_BASE_URL:-}
      SMS_GATE_DEVICE_ID: ${SMS_GATE_DEVICE_ID:-}
      SMS_CRON_KEY: ${SMS_CRON_KEY:-}
      SMS_ENABLED: ${SMS_ENABLED:-false}
YAML
  sed -i "/^ *LISTINGS_AGENT_USER_ID: .*/r $SMS_LINES" "$OVERRIDE"
  rm -f "$SMS_LINES"
  echo "added SMS_* variables to $OVERRIDE"
fi

# 3. Secrets and COMPOSE_FILE in .env.
set_env() {  # set_env KEY VALUE  (adds or replaces the line)
  local key="$1" value="$2"
  if grep -qE "^${key}=" "$ENV_FILE"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"
  else
    printf '\n%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}
get_env() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2-; }
set_secret() {  # set_secret KEY VALUE  (single-quoted so $ and # survive compose's .env parsing)
  local key="$1" value="$2"
  if [[ "$value" == *"'"* ]]; then
    echo "$key contains a single quote, which this script cannot store safely" >&2
    exit 1
  fi
  sed -i "/^${key}=/d" "$ENV_FILE"
  if [[ -s "$ENV_FILE" && -n "$(tail -c1 "$ENV_FILE")" ]]; then echo >> "$ENV_FILE"; fi
  printf "%s='%s'\n" "$key" "$value" >> "$ENV_FILE"
}

if [[ -n "${AGENT_API_KEY:-}" ]]; then
  set_env LISTINGS_AGENT_API_KEY "$AGENT_API_KEY"
elif [[ -z "$(get_env LISTINGS_AGENT_API_KEY)" ]]; then
  GENERATED="$(openssl rand -hex 32)"
  set_env LISTINGS_AGENT_API_KEY "$GENERATED"
  echo "generated LISTINGS_AGENT_API_KEY (shown once, store it in your agent config):"
  echo "  $GENERATED"
fi

# Additional agent keys: make sure agent-2 .. agent-<n+1> exist, never rotate existing ones.
EXTRA_COUNT="${AGENT_EXTRA_KEYS:-0}"
if ! [[ "$EXTRA_COUNT" =~ ^[0-9]+$ ]]; then
  echo "AGENT_EXTRA_KEYS must be a whole number, got '$EXTRA_COUNT'" >&2
  exit 1
fi
if (( EXTRA_COUNT > 0 )); then
  KEY_LIST="$(get_env LISTINGS_AGENT_API_KEYS || true)"   # absent on the first run
  ADDED=""
  for n in $(seq 2 $((EXTRA_COUNT + 1))); do
    label="agent-$n"
    case ",$KEY_LIST" in *",$label:"*) continue ;; esac
    KEY_LIST="${KEY_LIST:+$KEY_LIST,}$label:$(openssl rand -hex 32)"
    ADDED="$ADDED $label"
  done
  if [[ -n "$ADDED" ]]; then
    set_env LISTINGS_AGENT_API_KEYS "$KEY_LIST"
    echo "generated agent keys:$ADDED"
  else
    echo "agent keys agent-2..agent-$((EXTRA_COUNT + 1)) already exist; none generated"
  fi
fi

# One "label key" line per configured key, for the operator and the smoke test below.
KEYS_FILE=/root/agent-api-keys.txt
(
  umask 077
  {
    echo "agent-1 $(get_env LISTINGS_AGENT_API_KEY)"
    { get_env LISTINGS_AGENT_API_KEYS || true; } | tr ',' '\n' | sed 's/:/ /' | grep . || true
  } > "$KEYS_FILE"
)
chmod 600 "$KEYS_FILE"
echo "agent keys on file: $(cut -d' ' -f1 "$KEYS_FILE" | tr '\n' ' ')(read them with: cat $KEYS_FILE)"

# Customer Orders API keys: make sure <prefix>-1 .. <prefix>-<n> exist, never rotate existing ones.
DEPLOYING_ORDERS=0
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qx customer-orders; then DEPLOYING_ORDERS=1; fi
ensure_order_keys() {  # ensure_order_keys ENV_NAME LABEL_PREFIX COUNT
  local env_name="$1" prefix="$2" count="$3" list added="" label n
  if ! [[ "$count" =~ ^[0-9]+$ ]]; then
    echo "the key count for $env_name must be a whole number, got '$count'" >&2
    exit 1
  fi
  list="$(get_env "$env_name" || true)"   # absent on the first run
  for n in $(seq 1 "$count"); do
    label="$prefix-$n"
    case ",$list" in *",$label:"*) continue ;; esac
    list="${list:+$list,}$label:$(openssl rand -hex 32)"
    added="$added $label"
  done
  if [[ -n "$added" ]]; then
    set_env "$env_name" "$list"
    echo "generated $env_name keys:$added"
  fi
}
ensure_order_keys ORDERS_AGENT_API_KEYS agent "${ORDERS_AGENT_KEYS:-$DEPLOYING_ORDERS}"
ensure_order_keys ORDERS_ADMIN_API_KEYS admin "${ORDERS_ADMIN_KEYS:-$DEPLOYING_ORDERS}"
# Order Home API keys for the Muse AI agents: muse-1 .. muse-<n>.
DEPLOYING_ORDER_HOME=0
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qx order-home; then DEPLOYING_ORDER_HOME=1; fi
ensure_order_keys ORDER_HOME_API_KEYS muse "${ORDER_HOME_KEYS:-$DEPLOYING_ORDER_HOME}"
# Listing Stats API keys for the LifeOS dashboard: lifeos-1 .. lifeos-<n>.
DEPLOYING_LISTING_STATS=0
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qx listing-stats; then DEPLOYING_LISTING_STATS=1; fi
# The Order Stats API answers to the same keys.
DEPLOYING_ORDER_STATS=0
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qx order-stats; then DEPLOYING_ORDER_STATS=1; fi
ensure_order_keys LISTING_STATS_API_KEYS lifeos "${LISTING_STATS_KEYS:-$(( DEPLOYING_LISTING_STATS || DEPLOYING_ORDER_STATS ))}"

# One "scope label key" line per Customer Orders key, for the operator and the smoke test below.
ORDER_KEYS_FILE=/root/orders-api-keys.txt
(
  umask 077
  {
    { get_env ORDERS_AGENT_API_KEYS || true; } | tr ',' '\n' | sed 's/:/ /' | { grep . || true; } | sed 's/^/agent /'
    { get_env ORDERS_ADMIN_API_KEYS || true; } | tr ',' '\n' | sed 's/:/ /' | { grep . || true; } | sed 's/^/admin /'
    { get_env ORDER_HOME_API_KEYS || true; } | tr ',' '\n' | sed 's/:/ /' | { grep . || true; } | sed 's/^/order-home /'
    { get_env LISTING_STATS_API_KEYS || true; } | tr ',' '\n' | sed 's/:/ /' | { grep . || true; } | sed 's/^/listing-stats /'
  } > "$ORDER_KEYS_FILE"
)
chmod 600 "$ORDER_KEYS_FILE"
if [[ -s "$ORDER_KEYS_FILE" ]]; then
  echo "order API keys on file: $(cut -d' ' -f1,2 "$ORDER_KEYS_FILE" | tr ' ' ':' | tr '\n' ' ')(read them with: cat $ORDER_KEYS_FILE)"
fi

if [[ -n "${AGENT_USER_ID:-}" ]]; then
  set_env LISTINGS_AGENT_USER_ID "$AGENT_USER_ID"
elif [[ -z "$(get_env LISTINGS_AGENT_USER_ID)" ]]; then
  echo "LISTINGS_AGENT_USER_ID is not set. Run create-agent-owner.sh and pass AGENT_USER_ID=<uuid>." >&2
  exit 1
fi

if [[ -n "${SITE_URL_OVERRIDE:-}" ]]; then
  set_env NEXT_PUBLIC_SITE_URL "$SITE_URL_OVERRIDE"
elif [[ -z "$(get_env NEXT_PUBLIC_SITE_URL)" ]]; then
  set_env NEXT_PUBLIC_SITE_URL "$(get_env SITE_URL)"
fi

if [[ -n "${PUBLIC_URL_OVERRIDE:-}" ]]; then
  set_env SUPABASE_PUBLIC_URL "${PUBLIC_URL_OVERRIDE%/}"
fi
PUBLIC_BASE="$(get_env SUPABASE_PUBLIC_URL)"; PUBLIC_BASE="${PUBLIC_BASE:-$(get_env API_EXTERNAL_URL)}"
case "$PUBLIC_BASE" in
  ""|*localhost*|*127.0.0.1*|*kong:*)
    echo "SUPABASE_PUBLIC_URL/API_EXTERNAL_URL is '$PUBLIC_BASE'; pass PUBLIC_URL=http://<public-host>:8000 so stored image URLs work in browsers." >&2
    exit 1
    ;;
esac
PUBLIC_BASE="${PUBLIC_BASE%/}"

# EPS secrets: store whatever the caller passed; require a full set when deploying payments.
for key in EPS_BASE_URL EPS_MERCHANT_ID EPS_STORE_ID EPS_USERNAME EPS_PASSWORD EPS_HASH_KEY EPS_TRANSACTION_TYPE_ID; do
  if [[ -n "${!key:-}" ]]; then set_secret "$key" "${!key}"; fi
done
DEPLOYING_PAYMENTS=0
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qE '^(paymently-|payment-links$)'; then
  DEPLOYING_PAYMENTS=1
  for key in EPS_MERCHANT_ID EPS_STORE_ID EPS_USERNAME EPS_PASSWORD EPS_HASH_KEY; do
    if ! grep -qE "^${key}=.+" "$ENV_FILE"; then
      echo "$key is missing from $ENV_FILE; pass it in the environment (see header)." >&2
      exit 1
    fi
  done
  case "$(get_env NEXT_PUBLIC_SITE_URL)" in
    https://*) ;;
    *) echo "NEXT_PUBLIC_SITE_URL must be https for EPS return URLs; pass SITE_URL=https://www.newtolet.com" >&2; exit 1 ;;
  esac
fi

# Facebook Page auto-post: store what the caller passed, generate the cron key once.
for key in FB_PAGE_ID FB_PAGE_ACCESS_TOKEN FB_AUTOPOST_ENABLED FB_GRAPH_VERSION FB_APP_SECRET; do
  if [[ -n "${!key:-}" ]]; then set_secret "$key" "${!key}"; fi
done
DEPLOYING_FACEBOOK=0
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qx facebook-page-post; then
  DEPLOYING_FACEBOOK=1
  for key in FB_PAGE_ID FB_PAGE_ACCESS_TOKEN; do
    if ! grep -qE "^${key}=.+" "$ENV_FILE"; then
      echo "$key is missing from $ENV_FILE; pass it in the environment (see header)." >&2
      exit 1
    fi
  done
  if [[ -z "$(get_env FB_POSTER_CRON_KEY)" ]]; then
    set_secret FB_POSTER_CRON_KEY "$(openssl rand -hex 32)"
    echo "generated FB_POSTER_CRON_KEY"
  fi
fi

# SMS Gate: store what the caller passed, generate the cron key once.
for key in SMS_GATE_USERNAME SMS_GATE_PASSWORD SMS_GATE_BASE_URL SMS_GATE_DEVICE_ID SMS_ENABLED; do
  if [[ -n "${!key:-}" ]]; then set_secret "$key" "${!key}"; fi
done
DEPLOYING_SMS=0
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qx sms-outbox; then
  DEPLOYING_SMS=1
  for key in SMS_GATE_USERNAME SMS_GATE_PASSWORD; do
    if ! grep -qE "^${key}=.+" "$ENV_FILE"; then
      echo "$key is missing from $ENV_FILE; pass it in the environment (see header)." >&2
      exit 1
    fi
  done
  if [[ -z "$(get_env SMS_CRON_KEY)" ]]; then
    set_secret SMS_CRON_KEY "$(openssl rand -hex 32)"
    echo "generated SMS_CRON_KEY"
  fi
fi

COMPOSE_FILE_VALUE="$(get_env COMPOSE_FILE)"
if [[ -z "$COMPOSE_FILE_VALUE" ]]; then
  set_env COMPOSE_FILE "docker-compose.yml:docker-compose.override.yml"
elif [[ "$COMPOSE_FILE_VALUE" != *docker-compose.override.yml* ]]; then
  set_env COMPOSE_FILE "${COMPOSE_FILE_VALUE}:docker-compose.override.yml"
fi
chmod 600 "$ENV_FILE"

# 4. Recreate the functions container so it picks up the new environment.
# </dev/null everywhere: this script arrives on stdin, so children must not read it.
# The caller's variables arrive in this shell's environment, empty when the caller did not
# set them, and compose prefers the shell over .env. Drop them so .env is the only source;
# otherwise the container is created with blank EPS/SMS/FB secrets.
unset EPS_BASE_URL EPS_MERCHANT_ID EPS_STORE_ID EPS_USERNAME EPS_PASSWORD EPS_HASH_KEY EPS_TRANSACTION_TYPE_ID \
  FB_PAGE_ID FB_PAGE_ACCESS_TOKEN FB_AUTOPOST_ENABLED FB_GRAPH_VERSION FB_APP_SECRET \
  SMS_GATE_USERNAME SMS_GATE_PASSWORD SMS_GATE_BASE_URL SMS_GATE_DEVICE_ID SMS_ENABLED
docker compose config --services >/dev/null </dev/null   # fails fast on a broken override
docker compose up -d --no-deps functions </dev/null
docker compose restart functions >/dev/null </dev/null
for _ in $(seq 1 30); do
  STATUS="$(docker inspect -f '{{.State.Health.Status}}' supabase-edge-functions 2>/dev/null </dev/null || true)"
  [[ "$STATUS" == "healthy" ]] && break
  sleep 2
done
echo "functions container: ${STATUS:-unknown}"

# Smoke test (only when agent-listings was deployed).
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qx agent-listings; then
  PORT="$(get_env API_GW_HTTP_PORT)"; PORT="${PORT:-8000}"
  KEY="$(get_env LISTINGS_AGENT_API_KEY)"
  BASE="http://127.0.0.1:${PORT}/functions/v1/agent-listings"
  NOKEY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$BASE?limit=1" </dev/null)"
  WITHKEY="$(curl -s -o /tmp/agent-smoke.json -w '%{http_code}' --max-time 60 "$BASE?limit=1" -H "X-Agent-API-Key: $KEY" </dev/null)"
  WRONGKEY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$BASE?limit=1" -H "X-Agent-API-Key: $(openssl rand -hex 32)" </dev/null)"
  echo "smoke: no key -> $NOKEY (expect 401), wrong key -> $WRONGKEY (expect 401), with key -> $WITHKEY (expect 200)"
  # Every configured key must be accepted, and nothing else.
  while read -r label labelled_key; do
    CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$BASE?limit=1" -H "Authorization: Bearer $labelled_key" </dev/null)"
    echo "smoke: $label -> $CODE (expect 200)"
    [[ "$CODE" == "200" ]] || WITHKEY="$label:$CODE"
  done < "$KEYS_FILE"
  if [[ "$WITHKEY" != "200" || "$NOKEY" != "401" || "$WRONGKEY" != "401" ]]; then
    head -c 600 /tmp/agent-smoke.json; echo
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    rm -f /tmp/agent-smoke.json
    exit 1
  fi
  rm -f /tmp/agent-smoke.json

  # Optional end-to-end image check: create a listing with one remote image, verify the
  # stored copy is served from the public base, then soft-delete the listing.
  if [[ -n "${SMOKE_IMAGE_URL:-}" ]]; then
    BODY="$(printf '{"category":"Family","property_type":"Apartment","total_rooms":0,"rent_period":"Monthly","rent_amount_bdt":1,"state_district":"Dhaka","area":"Smoke Test","available_from":"%s","contact_number":"01700000000","short_description":"Deployment smoke test listing, safe to reject.","images":[{"image_url":"%s"}]}' "$(date +%Y-%m-%d)" "$SMOKE_IMAGE_URL")"
    CREATE="$(curl -s -o /tmp/agent-smoke-create.json -w '%{http_code}' --max-time 90 -X POST "$BASE" \
      -H "X-Agent-API-Key: $KEY" -H "Content-Type: application/json" --data "$BODY" </dev/null)"
    LISTING_ID="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("data",{}).get("id",""))' /tmp/agent-smoke-create.json 2>/dev/null </dev/null || true)"
    IMAGE_URL="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); i=d.get("data",{}).get("images",[]); print(i[0]["url"] if i else "")' /tmp/agent-smoke-create.json 2>/dev/null </dev/null || true)"
    SKIPPED="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps(d.get("images_skipped")))' /tmp/agent-smoke-create.json 2>/dev/null </dev/null || true)"
    echo "smoke image: create -> $CREATE (expect 201), images_skipped=$SKIPPED"
    echo "smoke image: stored url -> ${IMAGE_URL:-<none>}"
    IMAGE_OK=1
    if [[ "$CREATE" != "201" || "$SKIPPED" != "[]" || "$IMAGE_URL" != "$PUBLIC_BASE/storage/v1/object/public/property-images/"* ]]; then
      IMAGE_OK=0
    else
      IMG_STATUS="$(curl -s -o /dev/null -w '%{http_code} %{content_type}' --max-time 30 "$IMAGE_URL" </dev/null)"
      echo "smoke image: GET stored copy -> $IMG_STATUS (expect 200 image/*)"
      [[ "$IMG_STATUS" == 200\ image/* ]] || IMAGE_OK=0
    fi
    if [[ -n "$LISTING_ID" ]]; then
      DEL="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 -X DELETE "$BASE/$LISTING_ID" -H "X-Agent-API-Key: $KEY" </dev/null)"
      echo "smoke image: soft-deleted test listing $LISTING_ID -> $DEL"
    fi
    if [[ "$IMAGE_OK" != "1" ]]; then
      head -c 800 /tmp/agent-smoke-create.json; echo
      echo "--- recent functions logs ---"
      docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
      rm -f /tmp/agent-smoke-create.json
      exit 1
    fi
    rm -f /tmp/agent-smoke-create.json
  fi
fi
# Payments smoke test (only when paymently-verify was deployed): an unknown reference
# must come back as a 404 JSON error (function routed, env loaded, DB reachable) and the
# key-guarded eps-ping must get an EPS auth token (credentials + outbound access).
if [[ "$DEPLOYING_PAYMENTS" == "1" ]] && printf '%s\n' "${FUNCTIONS[@]}" | grep -qx paymently-verify; then
  PORT="$(get_env API_GW_HTTP_PORT)"; PORT="${PORT:-8000}"
  ANON="$(get_env ANON_KEY)"
  VERIFY="http://127.0.0.1:${PORT}/functions/v1/paymently-verify"
  PAY_OK=1
  CODE="$(curl -s -o /tmp/pay-smoke.json -w '%{http_code}' --max-time 60 -X POST "$VERIFY" \
    -H "Content-Type: application/json" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" \
    --data '{"provider":"eps","reference":"0000000000"}' </dev/null)"
  echo "smoke payments: unknown reference -> $CODE (expect 404 Payment transaction not found)"
  if [[ "$CODE" != "404" ]] || ! grep -q "Payment transaction not found" /tmp/pay-smoke.json; then PAY_OK=0; fi
  PING="$(curl -s -o /tmp/pay-ping.json -w '%{http_code}' --max-time 60 -X POST "$VERIFY" \
    -H "Content-Type: application/json" -H "X-Agent-API-Key: $(get_env LISTINGS_AGENT_API_KEY)" \
    --data '{"action":"eps-ping"}' </dev/null)"
  echo "smoke payments: eps-ping -> $PING (expect 200): $(head -c 200 /tmp/pay-ping.json)"
  [[ "$PING" == "200" ]] || PAY_OK=0
  if [[ "$PAY_OK" != "1" ]]; then
    head -c 600 /tmp/pay-smoke.json; echo
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    rm -f /tmp/pay-smoke.json /tmp/pay-ping.json
    exit 1
  fi
  rm -f /tmp/pay-smoke.json /tmp/pay-ping.json
fi
# Payment links smoke test (only when payment-links was deployed): an unknown code must
# come back as a 404 JSON error (function routed, env loaded, payment_links table present).
if printf '%s\n' "${FUNCTIONS[@]}" | grep -qx payment-links; then
  PORT="$(get_env API_GW_HTTP_PORT)"; PORT="${PORT:-8000}"
  ANON="$(get_env ANON_KEY)"
  CODE="$(curl -s -o /tmp/paylink-smoke.json -w '%{http_code}' --max-time 60 -X POST \
    "http://127.0.0.1:${PORT}/functions/v1/payment-links" \
    -H "Content-Type: application/json" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" \
    --data '{"action":"get","code":"AAAAAAAAAA"}' </dev/null)"
  echo "smoke payment-links: unknown code -> $CODE (expect 404 Payment link not found)"
  if [[ "$CODE" != "404" ]] || ! grep -q "Payment link not found" /tmp/paylink-smoke.json; then
    head -c 600 /tmp/paylink-smoke.json; echo
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    rm -f /tmp/paylink-smoke.json
    exit 1
  fi
  rm -f /tmp/paylink-smoke.json
fi

# Customer Orders API smoke test (only when customer-orders was deployed). Read-only apart
# from the rate-limit counter: no key and a wrong key are refused, an agent key can list
# orders, an agent key is refused payment-verify, an admin key can list.
if [[ "$DEPLOYING_ORDERS" == "1" ]]; then
  PORT="$(get_env API_GW_HTTP_PORT || true)"; PORT="${PORT:-8000}"
  ORDERS_BASE="http://127.0.0.1:${PORT}/functions/v1/customer-orders/orders"
  AGENT_ORDER_KEY="$(awk '$1 == "agent" { print $3; exit }' "$ORDER_KEYS_FILE")"
  ADMIN_ORDER_KEY="$(awk '$1 == "admin" { print $3; exit }' "$ORDER_KEYS_FILE")"
  O_NOKEY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$ORDERS_BASE?per_page=1" </dev/null)"
  O_WRONG="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$ORDERS_BASE?per_page=1" -H "Authorization: Bearer $(openssl rand -hex 32)" </dev/null)"
  O_AGENT="$(curl -s -o /tmp/orders-smoke.json -w '%{http_code}' --max-time 60 "$ORDERS_BASE?per_page=1" -H "Authorization: Bearer $AGENT_ORDER_KEY" </dev/null)"
  O_ADMIN="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$ORDERS_BASE?per_page=1" -H "Authorization: Bearer $ADMIN_ORDER_KEY" </dev/null)"
  O_VERIFY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 -X POST "$ORDERS_BASE/NT-2000-0001/payment-verify" \
    -H "Authorization: Bearer $AGENT_ORDER_KEY" -H "Content-Type: application/json" --data '{"action":"verify"}' </dev/null)"
  O_UNKNOWN="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 -X POST "$ORDERS_BASE/NT-2000-0001/status" \
    -H "Authorization: Bearer $AGENT_ORDER_KEY" -H "Content-Type: application/json" --data '{"to_status":"SEARCHING_BY_AI","reason":"smoke"}' </dev/null)"
  echo "smoke orders: no key -> $O_NOKEY (expect 401), wrong key -> $O_WRONG (expect 401), agent list -> $O_AGENT (expect 200), admin list -> $O_ADMIN (expect 200)"
  echo "smoke orders: agent payment-verify -> $O_VERIFY (expect 403), unknown order -> $O_UNKNOWN (expect 404)"
  if [[ "$O_NOKEY" != "401" || "$O_WRONG" != "401" || "$O_AGENT" != "200" || "$O_ADMIN" != "200" || "$O_VERIFY" != "403" || "$O_UNKNOWN" != "404" ]]; then
    head -c 600 /tmp/orders-smoke.json; echo
    echo "If the list call returned 500, apply supabase/migrations/20261116090000_customer_orders.sql first."
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    rm -f /tmp/orders-smoke.json
    exit 1
  fi
  rm -f /tmp/orders-smoke.json
fi
# Order Home API smoke test (only when order-home was deployed). Read-only apart from the
# rate-limit counter: no key and a wrong key are refused, a key can read the options (which
# also proves the migration is applied), an unknown order is a 404.
if [[ "$DEPLOYING_ORDER_HOME" == "1" ]]; then
  PORT="$(get_env API_GW_HTTP_PORT || true)"; PORT="${PORT:-8000}"
  OH_BASE="http://127.0.0.1:${PORT}/functions/v1/order-home"
  OH_KEY="$(awk '$1 == "order-home" { print $3; exit }' "$ORDER_KEYS_FILE")"
  H_NOKEY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$OH_BASE/options" </dev/null)"
  H_WRONG="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$OH_BASE/options" -H "Authorization: Bearer $(openssl rand -hex 32)" </dev/null)"
  H_OPTIONS="$(curl -s -o /tmp/order-home-smoke.json -w '%{http_code}' --max-time 60 "$OH_BASE/options" -H "Authorization: Bearer $OH_KEY" </dev/null)"
  H_UNKNOWN="$(curl -s -o /tmp/order-home-unknown.json -w '%{http_code}' --max-time 60 "$OH_BASE/orders/00000000-0000-4000-8000-000000000000" -H "Authorization: Bearer $OH_KEY" </dev/null)"
  echo "smoke order-home: no key -> $H_NOKEY (expect 401), wrong key -> $H_WRONG (expect 401), options -> $H_OPTIONS (expect 200), unknown order -> $H_UNKNOWN (expect 404)"
  if [[ "$H_NOKEY" != "401" || "$H_WRONG" != "401" || "$H_OPTIONS" != "200" || "$H_UNKNOWN" != "404" ]]; then
    head -c 600 /tmp/order-home-smoke.json; echo
    head -c 600 /tmp/order-home-unknown.json; echo
    echo "If a call returned 500, apply supabase/migrations/20261201090000_order_home_agent_api.sql first."
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    rm -f /tmp/order-home-smoke.json /tmp/order-home-unknown.json
    exit 1
  fi
  rm -f /tmp/order-home-smoke.json /tmp/order-home-unknown.json
fi
# Listing Stats API smoke test (only when listing-stats was deployed). Read-only apart from
# the rate-limit counter: no key and a wrong key are refused, a key can read the summary and
# two days (which also proves the migration is applied), and a POST is refused.
if [[ "$DEPLOYING_LISTING_STATS" == "1" ]]; then
  PORT="$(get_env API_GW_HTTP_PORT || true)"; PORT="${PORT:-8000}"
  LS_BASE="http://127.0.0.1:${PORT}/functions/v1/listing-stats"
  LS_KEY="$(awk '$1 == "listing-stats" { print $3; exit }' "$ORDER_KEYS_FILE")"
  L_NOKEY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$LS_BASE/summary" </dev/null)"
  L_WRONG="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$LS_BASE/summary" -H "Authorization: Bearer $(openssl rand -hex 32)" </dev/null)"
  L_SUMMARY="$(curl -s -o /tmp/listing-stats-smoke.json -w '%{http_code}' --max-time 60 "$LS_BASE/summary" -H "Authorization: Bearer $LS_KEY" </dev/null)"
  L_DAILY="$(curl -s -o /tmp/listing-stats-daily.json -w '%{http_code}' --max-time 60 "$LS_BASE/daily?days=2" -H "Authorization: Bearer $LS_KEY" </dev/null)"
  L_POST="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 -X POST "$LS_BASE/summary" -H "Authorization: Bearer $LS_KEY" </dev/null)"
  echo "smoke listing-stats: no key -> $L_NOKEY (expect 401), wrong key -> $L_WRONG (expect 401), summary -> $L_SUMMARY (expect 200), daily -> $L_DAILY (expect 200), POST -> $L_POST (expect 405)"
  if [[ "$L_NOKEY" != "401" || "$L_WRONG" != "401" || "$L_SUMMARY" != "200" || "$L_DAILY" != "200" || "$L_POST" != "405" ]]; then
    head -c 600 /tmp/listing-stats-smoke.json; echo
    head -c 600 /tmp/listing-stats-daily.json; echo
    echo "If a call returned 500, apply supabase/migrations/20261207090000_listing_stats_api.sql first."
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    rm -f /tmp/listing-stats-smoke.json /tmp/listing-stats-daily.json
    exit 1
  fi
  echo "smoke listing-stats: totals $(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["data"]["totals"]))' /tmp/listing-stats-smoke.json 2>/dev/null </dev/null || true)"
  rm -f /tmp/listing-stats-smoke.json /tmp/listing-stats-daily.json
fi
# Order Stats API smoke test (only when order-stats was deployed). Read-only apart from the
# rate-limit counter: no key and a wrong key are refused, a key can read the summary and the
# monthly report (which also proves the migration is applied), and a POST is refused.
if [[ "$DEPLOYING_ORDER_STATS" == "1" ]]; then
  PORT="$(get_env API_GW_HTTP_PORT || true)"; PORT="${PORT:-8000}"
  OS_BASE="http://127.0.0.1:${PORT}/functions/v1/order-stats"
  OS_KEY="$(awk '$1 == "listing-stats" { print $3; exit }' "$ORDER_KEYS_FILE")"
  S_NOKEY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$OS_BASE/summary" </dev/null)"
  S_WRONG="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$OS_BASE/summary" -H "Authorization: Bearer $(openssl rand -hex 32)" </dev/null)"
  S_SUMMARY="$(curl -s -o /tmp/order-stats-smoke.json -w '%{http_code}' --max-time 60 "$OS_BASE/summary" -H "Authorization: Bearer $OS_KEY" </dev/null)"
  S_MONTHLY="$(curl -s -o /tmp/order-stats-monthly.json -w '%{http_code}' --max-time 60 "$OS_BASE/monthly?months=2" -H "Authorization: Bearer $OS_KEY" </dev/null)"
  S_POST="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 -X POST "$OS_BASE/summary" -H "Authorization: Bearer $OS_KEY" </dev/null)"
  echo "smoke order-stats: no key -> $S_NOKEY (expect 401), wrong key -> $S_WRONG (expect 401), summary -> $S_SUMMARY (expect 200), monthly -> $S_MONTHLY (expect 200), POST -> $S_POST (expect 405)"
  if [[ "$S_NOKEY" != "401" || "$S_WRONG" != "401" || "$S_SUMMARY" != "200" || "$S_MONTHLY" != "200" || "$S_POST" != "405" ]]; then
    head -c 600 /tmp/order-stats-smoke.json; echo
    head -c 600 /tmp/order-stats-monthly.json; echo
    echo "If a call returned 500, apply supabase/migrations/20261208090000_order_stats_api.sql first."
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    rm -f /tmp/order-stats-smoke.json /tmp/order-stats-monthly.json
    exit 1
  fi
  echo "smoke order-stats: totals $(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["data"]["totals"]))' /tmp/order-stats-smoke.json 2>/dev/null </dev/null || true)"
  rm -f /tmp/order-stats-smoke.json /tmp/order-stats-monthly.json
fi
# Facebook Page auto-post: cron runner (reads the key from .env at run time, so the key
# never sits in the crontab) plus a smoke test of the auth gate and the Page token.
if [[ "$DEPLOYING_FACEBOOK" == "1" ]]; then
  PORT="$(get_env API_GW_HTTP_PORT || true)"; PORT="${PORT:-8000}"
  RUNNER=/usr/local/bin/newtolet-facebook-post
  cat > "$RUNNER" <<RUNNER_SH
#!/usr/bin/env bash
# Runs the facebook-page-post worker once. Installed by scripts/deploy/edge-functions.sh.
KEY="\$(grep -E '^FB_POSTER_CRON_KEY=' $ENV_FILE | head -1 | cut -d= -f2- | tr -d "'\"")"
exec curl -s -o /dev/null -w '%{http_code}\n' --max-time 55 -X POST \
  "http://127.0.0.1:${PORT}/functions/v1/facebook-page-post" -H "Authorization: Bearer \$KEY"
RUNNER_SH
  chmod 700 "$RUNNER"
  printf '%s\n' "# NewTolet: post newly approved listings to the Facebook Page" \
    "* * * * * root $RUNNER >> /var/log/newtolet-facebook-post.log 2>&1" > /etc/cron.d/newtolet-facebook-post
  chmod 644 /etc/cron.d/newtolet-facebook-post
  echo "installed cron: /etc/cron.d/newtolet-facebook-post (log /var/log/newtolet-facebook-post.log)"

  FB_URL="http://127.0.0.1:${PORT}/functions/v1/facebook-page-post"
  FB_KEY="$(get_env FB_POSTER_CRON_KEY | tr -d "'\"")"
  F_NOKEY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 -X POST "$FB_URL" </dev/null)"
  F_HEALTH="$(curl -s -o /tmp/fb-health.json -w '%{http_code}' --max-time 60 "$FB_URL?action=health" -H "Authorization: Bearer $FB_KEY" </dev/null)"
  echo "smoke facebook: no key -> $F_NOKEY (expect 401), health -> $F_HEALTH (expect 200): $(head -c 300 /tmp/fb-health.json)"
  rm -f /tmp/fb-health.json
  if [[ "$F_NOKEY" != "401" || "$F_HEALTH" != "200" ]]; then
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    exit 1
  fi
fi
# SMS outbox: cron runner (reads the key from .env at run time) plus a smoke test of the
# auth gate and the SMS Gate login. Health also reports whether a phone is linked.
if [[ "$DEPLOYING_SMS" == "1" ]]; then
  PORT="$(get_env API_GW_HTTP_PORT || true)"; PORT="${PORT:-8000}"
  RUNNER=/usr/local/bin/newtolet-sms-outbox
  cat > "$RUNNER" <<RUNNER_SH
#!/usr/bin/env bash
# Runs the sms-outbox worker once. Installed by scripts/deploy/edge-functions.sh.
KEY="\$(grep -E '^SMS_CRON_KEY=' $ENV_FILE | head -1 | cut -d= -f2- | tr -d "'\"")"
exec curl -s -o /dev/null -w '%{http_code}\n' --max-time 55 -X POST \
  "http://127.0.0.1:${PORT}/functions/v1/sms-outbox" -H "Authorization: Bearer \$KEY"
RUNNER_SH
  chmod 700 "$RUNNER"
  printf '%s\n' "# NewTolet: send queued order and payment texts through SMS Gate" \
    "* * * * * root $RUNNER >> /var/log/newtolet-sms-outbox.log 2>&1" > /etc/cron.d/newtolet-sms-outbox
  chmod 644 /etc/cron.d/newtolet-sms-outbox
  echo "installed cron: /etc/cron.d/newtolet-sms-outbox (log /var/log/newtolet-sms-outbox.log)"

  SMS_URL="http://127.0.0.1:${PORT}/functions/v1/sms-outbox"
  SMS_KEY="$(get_env SMS_CRON_KEY | tr -d "'\"")"
  S_NOKEY="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 -X POST "$SMS_URL" </dev/null)"
  S_HEALTH="$(curl -s -o /tmp/sms-health.json -w '%{http_code}' --max-time 60 "$SMS_URL?action=health" -H "Authorization: Bearer $SMS_KEY" </dev/null)"
  echo "smoke sms: no key -> $S_NOKEY (expect 401), health -> $S_HEALTH (expect 200; 502 = login ok but no phone linked, or wrong login): $(head -c 400 /tmp/sms-health.json)"
  rm -f /tmp/sms-health.json
  if [[ "$S_NOKEY" != "401" || ( "$S_HEALTH" != "200" && "$S_HEALTH" != "502" ) ]]; then
    echo "--- recent functions logs ---"
    docker logs supabase-edge-functions --tail 40 2>&1 </dev/null | tail -40
    exit 1
  fi
  if [[ "$S_HEALTH" == "502" ]]; then
    echo "WARNING: sms-outbox is deployed but SMS Gate is not ready; see the health output above."
  fi
fi
echo "deployed: ${FUNCTIONS[*]}"
REMOTE
