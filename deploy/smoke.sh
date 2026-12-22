#!/usr/bin/env bash
# Run inside a disposable Linux container with no network or cloud credentials.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export PATH="$tmp:$PATH" STATE="$tmp"
cat >"$tmp/gcloud" <<'GC'
#!/bin/bash
set -eu
shift 2
case "$1 $2" in
 "projects describe") echo 123456789012;;
 "billing projects") echo True;;
 "services enable") :;;
 "auth print-access-token"|"auth print-identity-token") echo fake;;
 "run services")
 if [[ $3 == list && -f $STATE/again ]];then echo moodle-private-mcp; echo moodle-private-oauth;fi
 if [[ $3 == describe ]];then echo '{"metadata":{"labels":{"managed-by":"moodle-private-v1"}},"spec":{"template":{"spec":{"containers":[{"env":[{"name":"MOODLE_OWNER_ID","value":"451"}]}]}}}}';fi;;
 "run deploy")
 [[ "$*" == *"ISSUER=https://moodle-private-oauth-123456789012.asia-east1.run.app"* ]]
 if [[ $3 == moodle-private-mcp ]];then
 [[ "$*" == *--no-allow-unauthenticated* ]]
 else
 [[ "$*" == *--allow-unauthenticated* && "$*" == *--set-secrets=* ]]
 fi
 echo "$3" >>"$STATE/services";;
 "iam service-accounts")
 if [[ $3 == describe ]];then
 [[ -f $STATE/again ]] || exit 1
 echo "moodle-private-v1-${4%%@*}"
 fi;;
 "secrets describe"|"storage buckets"|"artifacts repositories")
 if [[ $2 == describe || $3 == describe ]];then [[ -f $STATE/again ]] || exit 1;echo moodle-private-v1;fi;;
 "secrets create") [[ $(wc -c) == 43 ]];echo "$3" >>"$STATE/keys";;
 "secrets add-iam-policy-binding") :;;
 *) echo "missing mock: $1 $2" >&2;exit 1;;
esac
GC
cat >"$tmp/docker" <<'DOCKER'
#!/bin/bash
case $1 in
 login) cat >/dev/null;;
 build) test -r "${!#}/Dockerfile";;
esac
DOCKER
cat >"$tmp/curl" <<'CURL'
#!/bin/bash
case "${!#}" in
 */.well-known/*) echo '{"issuer":"https://moodle-private-oauth-123456789012.asia-east1.run.app"}';;
 *oauth*/mcp) echo 401;;
 */mcp) if [[ "$*" == *tools/list* ]]; then python3 -c 'import json;print(json.dumps({"result":{"tools":[{"name":str(i)}for i in range(47)]}}))';else echo 403;fi;;
 *) exit 1;;
esac
CURL
chmod +x "$tmp/gcloud" "$tmp/docker" "$tmp/curl"
printf 'fake-project\nYES\n' | MOODLE_SETUP_ID=451 bash dist/MoodleDeploy.sh >"$tmp/first"
grep -Fq 'https://moodle-private-oauth-123456789012.asia-east1.run.app/mcp' "$tmp/first"
touch "$tmp/again"
bash dist/MoodleDeploy.sh fake-project 451 <<<YES >"$tmp/second"
if bash dist/MoodleDeploy.sh fake-project 452 <<<YES >"$tmp/other" 2>&1; then exit 1;fi
grep -q '其他 Moodle ID' "$tmp/other"
[[ $(wc -l <"$tmp/keys") == 2 && $(wc -l <"$tmp/services") == 4 ]]
echo 'PASS: packaged install, repeat update, key reuse, owner mismatch refusal'
