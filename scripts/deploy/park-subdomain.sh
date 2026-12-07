#!/bin/bash
# park-subdomain: put a <name>.itskilllab.com site online from /home/pranto/site/<name>.
#
# Installed on the VPS at /usr/local/sbin/park-subdomain (root:root, 755). The pranto
# user may run it through sudo and nothing else:
#     /etc/sudoers.d/pranto-park:  pranto ALL=(root) NOPASSWD: /usr/local/sbin/park-subdomain
#
#   sudo park-subdomain <name>           add the site and get its HTTPS certificate
#   sudo park-subdomain remove <name>    take a site added by this command offline
#   sudo park-subdomain list             show sites added by this command
#
# It only ever writes /etc/nginx/itskilllab-parked/<name>.conf, with a fixed template.
# The caller chooses nothing except <name>, which must be a single lowercase label.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 022

DOMAIN=itskilllab.com
SITE_ROOT=/home/pranto/site
OWNER=pranto
CONF_DIR=/etc/nginx/itskilllab-parked

die() { echo "park-subdomain: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run it with sudo: sudo park-subdomain <name>"

ACTION=add
case "${1:-}" in
  list) ACTION=list ;;
  remove) ACTION=remove; shift ;;
esac
[ "$ACTION" = list ] || [ $# -eq 1 ] || die "usage: sudo park-subdomain <name> | remove <name> | list"

if [ "$ACTION" = list ]; then
  for f in "$CONF_DIR"/*.conf; do [ -e "$f" ] && basename "$f" .conf | sed "s/\$/.$DOMAIN/"; done
  exit 0
fi

NAME=$1
[[ "$NAME" =~ ^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$ ]] \
  || die "name must be lowercase letters, digits and hyphens only (e.g. promptgen), without .$DOMAIN"
HOST="$NAME.$DOMAIN"
CONF="$CONF_DIR/$NAME.conf"
ROOT="$SITE_ROOT/$NAME"

exec 9>/run/park-subdomain.lock
flock -w 120 9 || die "another park-subdomain is running, try again in a minute"

reload_nginx() {
  nginx -t >/dev/null 2>&1 || return 1
  systemctl reload nginx
}

if [ "$ACTION" = remove ]; then
  [ -f "$CONF" ] || die "$HOST was not added by park-subdomain, nothing removed"
  rm -f "$CONF"
  reload_nginx || die "nginx config check failed after removal; tell the server admin"
  logger -t park-subdomain "removed $HOST (by ${SUDO_USER:-root})"
  echo "$HOST is offline. Its files in $ROOT were not touched."
  exit 0
fi

# --- add ---
[ -d "$ROOT" ] && [ ! -L "$ROOT" ] || die "folder $ROOT does not exist. Upload the site there first."
[ "$(stat -c %U "$ROOT")" = "$OWNER" ] || die "$ROOT must be owned by $OWNER"
[ -f "$ROOT/index.html" ] || die "$ROOT/index.html not found"

if [ ! -f "$CONF" ] && grep -RqsE "server_name[^;]*[[:space:]]$NAME\.$DOMAIN[[:space:];]" /etc/nginx/sites-enabled/; then
  echo "$HOST is already configured on this server. Nothing to do."
  exit 0
fi

write_conf() { # $1 = "http" or "https"
  {
    echo "# Written by park-subdomain. Do not edit; rerun the command instead."
    echo "server {"
    echo "    listen 80;"
    echo "    listen [::]:80;"
    if [ "$1" = https ]; then
      echo "    listen 443 ssl;"
      echo "    listen [::]:443 ssl;"
    fi
    echo "    server_name $HOST;"
    echo "    root $ROOT;"
    echo "    index index.html;"
    echo "    disable_symlinks if_not_owner from=$SITE_ROOT;"
    echo "    location / { try_files \$uri \$uri/ =404; }"
    echo "    location ~ /\\. { deny all; }"
    if [ "$1" = https ]; then
      echo "    ssl_certificate /etc/letsencrypt/live/$HOST/fullchain.pem;"
      echo "    ssl_certificate_key /etc/letsencrypt/live/$HOST/privkey.pem;"
      echo "    include /etc/letsencrypt/options-ssl-nginx.conf;"
      echo "    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"
    fi
    echo "}"
  } > "$CONF.new"
  mv -f "$CONF.new" "$CONF"
}

mkdir -p "$CONF_DIR"
HAD_CONF=0
[ -f "$CONF" ] && { HAD_CONF=1; cp -p "$CONF" "$CONF.prev"; }
restore() {
  if [ "$HAD_CONF" -eq 1 ]; then mv -f "$CONF.prev" "$CONF"; else rm -f "$CONF"; fi
  reload_nginx || true
}

if [ ! -f "/etc/letsencrypt/live/$HOST/fullchain.pem" ]; then
  write_conf http
  reload_nginx || { restore; die "nginx rejected the new site; nothing was changed. Tell the server admin."; }
  echo "Requesting HTTPS certificate for $HOST ..."
  if ! certbot certonly --nginx --non-interactive --cert-name "$HOST" -d "$HOST" >/tmp/park-subdomain.certbot.log 2>&1; then
    rm -f "$CONF.prev"
    logger -t park-subdomain "added $HOST http-only, certificate failed (by ${SUDO_USER:-root})"
    echo "The site is set up, but the HTTPS certificate could not be issued yet."
    echo "Usual cause: DNS for $HOST does not point to this server yet."
    echo "Add the DNS record, wait a few minutes, then run the same command again."
    exit 2
  fi
fi

write_conf https
reload_nginx || { restore; die "nginx rejected the HTTPS config; previous state restored. Tell the server admin."; }
rm -f "$CONF.prev"
logger -t park-subdomain "added $HOST -> $ROOT (by ${SUDO_USER:-root})"
echo "Done: https://$HOST now serves $ROOT"
