#!/bin/zsh
# Read-only: prints Store submission status for the three Dokumenti apps.
set -e
ENVF="${MSSTORE_ENV_FILE:?set MSSTORE_ENV_FILE to the file holding MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID, MSSTORE_CLIENT_SECRET}"
get() { grep -E "^$1=" "$ENVF" | head -1 | cut -d= -f2- | sed -E 's/^["'\'']//; s/["'\'']$//'; }
TENANT=$(get MSSTORE_TENANT_ID); CID=$(get MSSTORE_CLIENT_ID); SEC=$(get MSSTORE_CLIENT_SECRET)
TOKEN=$(curl -s -X POST "https://login.microsoftonline.com/$TENANT/oauth2/token" \
  --data-urlencode "grant_type=client_credentials" --data-urlencode "client_id=$CID" \
  --data-urlencode "client_secret=$SEC" --data-urlencode "resource=https://manage.devcenter.microsoft.com" \
  | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("access_token") or ("ERR "+d.get("error","")+" "+d.get("error_description","")[:200]))')
case "$TOKEN" in ERR*) echo "token: $TOKEN"; exit 1;; esac
for pair in Tabele:9N4XXQHW7JCB Slova:9MZWB85HBBD1 Skripta:9P3V3X2WBDMK XMLPrikaz:9PDWGCZ4VXXW; do
  name=${pair%%:*}; id=${pair##*:}
  app=$(curl -s -H "Authorization: Bearer $TOKEN" "https://manage.devcenter.microsoft.com/v1.0/my/applications/$id")
  sub=$(print -r -- "$app" | python3 -c 'import sys,json
d=json.load(sys.stdin)
p=d.get("pendingApplicationSubmission") or {}; l=d.get("lastPublishedApplicationSubmission") or {}
print(p.get("id",""), l.get("id",""), d.get("code",""), (d.get("message","") or "")[:150])' 2>/dev/null || echo "? ? parse")
  pend=${sub%% *}; rest=${sub#* }
  echo "== $name ($id): pending=${pend:-none} | published/other: $rest"
  if [ -n "$pend" ]; then
    curl -s -H "Authorization: Bearer $TOKEN" "https://manage.devcenter.microsoft.com/v1.0/my/applications/$id/submissions/$pend/status" \
    | python3 -c 'import sys,json
d=json.load(sys.stdin); print("   status:", d.get("status"), "|", json.dumps(d.get("statusDetails",{}))[:600])'
  fi
done
