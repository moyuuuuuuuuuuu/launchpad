#!/bin/sh
# Run inside the shared gateway. Only read public status and policy endpoints.
set -eu
check(){
 host=$1;uri=$2;status=$3;marker=$4;origin=$5
 result=$(curl -sS --max-time 8 -D - -H "Host: $host" -H 'X-Forwarded-Proto: https' -H 'CF-Connecting-IP: 192.0.2.91' -H "Origin: $origin" -w '\ncode%{http_code}' "http://127.0.0.1$uri")
 echo "$result"|grep -q "^code$status$" || { echo "Verification failed $host $uri" >&2;exit 1; }
 echo "$result"|grep -qi "^X-Gateway-Route: lp-direct-$marker" || exit 1
}
api=launchpad-api.moyuu.ink
admin=launcher-manager.moyuu.ink
check "$api" /healthz 200 api ""
check "$api" /v1/account 401 api ""
check "$api" /v1/metadata 403 api https://blocked.example.test
check "$admin" /readyz 200 manager ""
check "$admin" /api/auth/me 401 manager ""
check "$admin" / 200 manager ""
echo "$result"|grep -q '<div id="app">'
echo "$result"|grep -Eq '/assets/index-[-_[:alnum:]]+\.js'
check "$api" /v1/metadata 200 api ""
curl -fsS --max-time 6 -H "Host: $api" -H 'X-Forwarded-Proto: https' -H 'CF-Connecting-IP: 192.0.2.91' http://127.0.0.1/v1/metadata
