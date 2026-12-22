#!/usr/bin/env bash
# Run from Google Cloud Shell. No GitHub, school, or OAuth credentials in arguments.
set -Eeuo pipefail
set +x
umask 077
cd "$(dirname "$0")"
die(){ echo "停止部署：$*" >&2; exit 1; }
for x in gcloud docker python3 curl; do command -v "$x" >/dev/null || die "請在 Google Cloud Shell 執行，缺少 $x"; done
[[ -f service/server.js && -f oauth-gateway/index.js ]] || die "部署資料不完整"
region=asia-east1
backend=moodle-private-mcp
gateway=moodle-private-oauth
repo=moodle-private
label=moodle-private-v1
project=${1:-$(gcloud config get-value project 2>/dev/null || true)}
owner=${2:-${MOODLE_SETUP_ID:-}}
if [[ $# -lt 1 ]]; then
 read -rp "輸入你自己的 Google Cloud 專案 ID [$project]： " answer
 project=${answer:-$project}
fi
[[ $project =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || die "請輸入專案 ID，不是顯示名稱或專案編號"
if [[ -z $owner ]]; then read -rp '請輸入配對工具顯示的 Moodle 數字 ID（不是學號）： ' owner; fi
[[ $owner =~ ^[1-9][0-9]{0,15}$ ]] || die "Moodle 數字 ID 格式錯誤"
gc(){ gcloud --quiet --project="$project" "$@"; }
number=$(gc projects describe "$project" --format='value(projectNumber)')
[[ $number =~ ^[1-9][0-9]{5,19}$ ]] || die "找不到此專案"
[[ $(gc billing projects describe "$project" --format='value(billingEnabled)') == [Tt]rue ]] || die "請先為自己的專案開啟計費"
issuer="https://$gateway-$number.$region.run.app"
host="$backend-$number.$region.run.app"
bucket="moodle-private-$number-asia-east1"
registry="$region-docker.pkg.dev"
images="$registry/$project/$repo"
identity(){ echo "$1@$project.iam.gserviceaccount.com"; }
front=$(identity "$gateway")
back=$(identity "$backend")
echo "專案 $project（$number）｜台灣 $region ｜Moodle 擁有者 $owner"
echo "將啟用必要 API，建立或更新兩個 Cloud Run 服務、兩個服務帳戶、映像庫、私有儲存桶與兩把金鑰。"
echo "OAuth 入口可從網際網路存取，僅指定帳號可配對。雲端資源可能產生費用。"
read -rp "確認在此專案部署？輸入 YES 繼續： " answer
[[ $answer == YES ]] || die "已取消"
docker info >/dev/null || die "請先啟動 Cloud Shell 的 Docker"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
trap 'echo "部署在第 $LINENO 行未完成。排除錯誤後，使用同一專案及帳號重跑即可。" >&2' ERR
echo "[1/6] 啟用 Google Cloud API"
gc services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com iam.googleapis.com storage.googleapis.com cloudresourcemanager.googleapis.com
# Protect existing services and the owner's identity. Never adopt unrelated services.
services=$(gc run services list --region="$region" --format='value(metadata.name)')
for svc in "$backend" "$gateway";do
 if grep -Fxq "$svc" <<<"$services";then
   gc run services describe "$svc" --region="$region" --format=json | python3 -c '
import json,sys
s=json.load(sys.stdin)
if s["metadata"].get("labels",{}).get("managed-by")!=sys.argv[1]:sys.exit("同名服務不屬於本工具，請改用獨立專案。")
env={v["name"]:v.get("value") for v in s["spec"]["template"]["spec"]["containers"][0].get("env",[])}
if env.get("MOODLE_OWNER_ID")!=sys.argv[2]:sys.exit("此服務已綁定其他 Moodle ID，請核對。")
' "$label" "$owner"
 fi
done
echo "[2/6] 建立獨立服務帳戶、儲存桶和金鑰"
for svc in "$backend" "$gateway";do
 sa=$(identity "$svc")
 if gc iam service-accounts describe "$sa" --format='value(displayName)' >"$tmp/sa" 2>/dev/null;then
   [[ $(cat "$tmp/sa") == "$label-$svc" ]] || die "同名服務帳戶已存在"
 else
   gc iam service-accounts create "$svc" --display-name="$label-$svc"
 fi
done
if ! gc artifacts repositories describe "$repo" --location="$region" --format='value(description)' >"$tmp/repo" 2>/dev/null;then
 gc artifacts repositories create "$repo" --location="$region" --repository-format=docker --description="$label"
else
 [[ $(cat "$tmp/repo") == "$label" ]] || die "同名映像庫已存在"
fi
if gc storage buckets describe "gs://$bucket" --format='value(labels.managed_by)' >"$tmp/bucket" 2>/dev/null;then
 [[ $(cat "$tmp/bucket") == "$label" ]] || die "同名儲存桶已存在"
else
 gc storage buckets create "gs://$bucket" --location="$region" --uniform-bucket-level-access --public-access-prevention --labels="managed_by=$label"
fi
python3 -c 'import json;print(json.dumps({"rule":[{"action":{"type":"Delete"},"condition":{"age":32,"matchesPrefix":list("0123456789abcdef")}}]}))' >"$tmp/lifecycle.json"
gc storage buckets update "gs://$bucket" --lifecycle-file="$tmp/lifecycle.json" --public-access-prevention
retry(){ local delay; for delay in 2 4 8 16 32; do if "$@"; then return 0;fi; sleep "$delay";done; "$@"; }
retry gc storage buckets add-iam-policy-binding "gs://$bucket" --member="serviceAccount:$front" --role=roles/storage.objectUser >/dev/null
for secret in moodle-private-vault moodle-private-signing;do
 if gc secrets describe "$secret" --format='value(labels.managed_by)' >"$tmp/label" 2>/dev/null;then
   [[ $(cat "$tmp/label") == "$label" ]] || die "同名金鑰已存在"
 else
   python3 -c 'import secrets; print(secrets.token_urlsafe(32), end="")'  | gc secrets create "$secret" --replication-policy=automatic --labels="managed_by=$label" --data-file=-
 fi
 retry gc secrets add-iam-policy-binding "$secret" --member="serviceAccount:$front" --role=roles/secretmanager.secretAccessor >/dev/null
done
echo "[3/6] 建置個人映像"
export DOCKER_CONFIG="$tmp/docker"
mkdir "$DOCKER_CONFIG"
gc auth print-access-token | docker login -u oauth2accesstoken --password-stdin "https://$registry" >/dev/null
tag="$(date -u +%Y%m%d%H%M%S)-$RANDOM"
for part in service oauth-gateway;do
 docker build -q --platform linux/amd64 -t "$images/$part:$tag" "$part"
 docker push -q "$images/$part:$tag"
done
args=(--region="$region" --platform=managed --update-labels="managed-by=$label" --min-instances=0 --max-instances=3 --memory=512Mi --timeout=300 --concurrency=8 --port=8080)
echo "[4/6] 部署私有 MCP 後端"
gc run deploy "$backend" "${args[@]}" --service-account="$back" --image="$images/service:$tag" --no-allow-unauthenticated \
 --set-env-vars="MCP_CLOUD_HOST=$host,ISSUER=$issuer,MOODLE_OWNER_ID=$owner"
gc run services add-iam-policy-binding "$backend" --region="$region" --member="serviceAccount:$front" --role=roles/run.invoker >/dev/null
echo "[5/6] 部署個人 OAuth 入口"
gc run deploy "$gateway" "${args[@]}" --service-account="$front" --image="$images/oauth-gateway:$tag" --allow-unauthenticated \
 --set-env-vars="ISSUER=$issuer,UPSTREAM=https://$host,BUCKET=$bucket,MOODLE_OWNER_ID=$owner" \
 --set-secrets="VAULT_KEY=moodle-private-vault:latest,SIGNING_KEY=moodle-private-signing:latest"
echo "[6/6] 檢查公開網址、身分驗證與 47 個工具"
verify(){
 local status
 curl -fsS --max-time 15 "$issuer/.well-known/oauth-authorization-server" | python3 -c 'import json,sys;sys.exit(json.load(sys.stdin)["issuer"]!=sys.argv[1])' "$issuer" || return 1
 status=$(curl -sS --max-time 15 -X POST -o /dev/null -w '%{http_code}' "$issuer/mcp") || return 1
 [[ $status == 401 ]] || return 1
 status=$(curl -sS --max-time 15 -X POST -o /dev/null -w '%{http_code}' "https://$host/mcp") || return 1
 [[ $status == 403 ]] || return 1
}
retry verify || die "請檢查 OAuth 公開存取政策及私有後端 IAM"
gc auth print-identity-token | python3 -c 'import sys;print("Authorization: Bearer "+sys.stdin.read().strip())' >"$tmp/header"
curl -fsS --max-time 25 -H "@$tmp/header" -H 'Accept: application/json, text/event-stream' -H 'Content-Type: application/json' \
 -H 'x-moodle-subject: 1' -H 'x-moodle-credential: 00000000000000000000000000000000' \
 --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' "https://$host/mcp" | python3 -c 'import json,sys;tools=json.load(sys.stdin)["result"]["tools"];sys.exit(len({t["name"] for t in tools})!=47)'
echo "部署完成。請將以下網址貼入 MoodleCloudMCP.exe，再分別連接 ChatGPT 和 Claude。"
echo "$issuer/mcp"
