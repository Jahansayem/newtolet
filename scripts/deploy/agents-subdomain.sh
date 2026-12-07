#!/usr/bin/env bash
# Serve the field agent portal at https://agents.DOMAIN (run on the VPS as root).
#
#   scp scripts/deploy/agents-subdomain.sh scripts/deploy/nginx-newtolet-agents.conf root@HOST:/root/
#   ssh root@HOST 'bash /root/agents-subdomain.sh newtolet.com'
#
# Prerequisites: Cloudflare A record "agents" -> this server (proxied), same as "admin", and
# supabase/migrations/20261210090000_field_agents.sql applied. Steps:
#   1. install the nginx vhost agents.DOMAIN (same static root as www, "/" -> /agent/)
#   2. add agents.DOMAIN to the Let's Encrypt certificate, keeping every name already on it
#   3. allow https://agents.DOMAIN/** as an auth redirect target (Google sign-in, password reset)
# Safe to re-run. Backup: /opt/supabase/.env.bak-*
set -euo pipefail

DOMAIN="${1:?usage: agents-subdomain.sh DOMAIN}"
AGENTS="https://agents.$DOMAIN"
ENV=/opt/supabase/.env
CERT="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"
CONF_SRC="$(dirname "$0")/nginx-newtolet-agents.conf"
CONF_DST=/etc/nginx/sites-available/newtolet-agents
TS=$(date +%Y%m%d-%H%M%S)

echo "== 0. DNS check"
if ! getent hosts "agents.$DOMAIN" >/dev/null; then
  echo "agents.$DOMAIN does not resolve yet; add the Cloudflare A record first" >&2
  exit 1
fi

echo "== 1. nginx vhost agents.$DOMAIN"
# The vhost references the existing certificate files, so nginx loads it before certbot adds
# the new name; browsers only trust it after step 2.
sed "s/DOMAIN/$DOMAIN/g" "$CONF_SRC" > "$CONF_DST"
ln -sfn "$CONF_DST" /etc/nginx/sites-enabled/newtolet-agents
nginx -t -q && systemctl reload nginx

echo "== 2. certificate: add agents.$DOMAIN"
# Keep every name the certificate already covers (www, api, admin, ...): asking certbot for a
# shorter list would drop the missing ones.
NAMES=()
while IFS= read -r name; do
  [ -n "$name" ] && NAMES+=("$name")
done < <(openssl x509 -in "$CERT" -noout -ext subjectAltName 2>/dev/null | tr ',' '\n' | sed -n 's/^ *DNS://p')
if [ "${#NAMES[@]}" -eq 0 ]; then
  echo "could not read the names on $CERT; not touching the certificate" >&2
  exit 1
fi
if printf '%s\n' "${NAMES[@]}" | grep -qx "agents.$DOMAIN"; then
  echo "already on the certificate"
else
  ARGS=()
  for name in "${NAMES[@]}" "agents.$DOMAIN"; do ARGS+=(-d "$name"); done
  certbot certonly --nginx --expand --non-interactive --agree-tos \
    --register-unsafely-without-email --cert-name "$DOMAIN" \
    "${ARGS[@]}" \
    --deploy-hook "systemctl reload nginx" </dev/null
  nginx -t -q && systemctl reload nginx
fi

echo "== 3. auth redirect allow-list"
if grep -q "agents.$DOMAIN" "$ENV"; then
  echo "already allowed"
else
  cp -a "$ENV" "$ENV.bak-$TS"
  sed -i -E "s|^ADDITIONAL_REDIRECT_URLS=(.*)$|ADDITIONAL_REDIRECT_URLS=\1,$AGENTS/**|" "$ENV"
  grep -E "^ADDITIONAL_REDIRECT_URLS=" "$ENV"
  (cd /opt/supabase && docker compose up -d auth </dev/null 2>&1 | grep -E "Recreat|Start|Creat|Error" || true)
fi

echo "== 4. smoke"
sleep 3
curl -s -o /dev/null -m 15 -w "root redirect: %{http_code} -> %{redirect_url} (want 302 -> $AGENTS/agent/)\n" "$AGENTS/" </dev/null
curl -s -o /dev/null -m 15 -w "referral link: %{http_code} -> %{redirect_url} (want 302 -> $AGENTS/agent/?ref=ATEST22)\n" "$AGENTS/?ref=ATEST22" </dev/null
curl -s -o /dev/null -m 15 -w "portal page: %{http_code} (want 200)\n" "$AGENTS/agent/" </dev/null
curl -s -o /dev/null -m 15 -w "login page: %{http_code} (want 200)\n" "$AGENTS/login/" </dev/null
echo "done: field agent portal at $AGENTS"
