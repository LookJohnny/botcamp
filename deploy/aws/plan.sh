#!/usr/bin/env bash
# Read-only AWS checks, then Terraform plan with state locking. No apply.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
case "${1:-}" in
  cn) region=cn-northwest-1; partition=aws-cn ;;
  us) region=us-east-1; partition=aws ;;
  *) echo "Usage: AWS_PROFILE=... STATE_BUCKET=... bash deploy/aws/plan.sh cn|us" >&2; exit 2 ;;
esac
: "${AWS_PROFILE:?Use the profile for this account}"
: "${STATE_BUCKET:?Use a private versioned state bucket in this region}"
[[ "$STATE_BUCKET" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]]
site=$1
export TF_WORKSPACE=default
config="$PWD/$site.tfvars.json"
account=$(python3 -I - "$config" "$site" <<'PY'
import json, re, sys
with open(sys.argv[1]) as f:
    cfg = json.load(f)
account = cfg["account_id"]
if cfg["site"] != sys.argv[2] or not re.fullmatch("[0-9]{12}", account):
    raise SystemExit("Unexpected site or account")
print(account)
PY
)
export AWS_REGION="$region" AWS_DEFAULT_REGION="$region" AWS_PAGER="" AWS_IGNORE_CONFIGURED_ENDPOINT_URLS=true
identity=$(aws sts get-caller-identity --query Arn --output text)
[[ "$identity" == "arn:$partition:"*":$account:"* ]] || { echo "Wrong partition or account" >&2; exit 1; }
bucket=(--bucket "$STATE_BUCKET" --expected-bucket-owner "$account")
location=$(aws s3api get-bucket-location "${bucket[@]}" --query LocationConstraint --output text)
[[ "$location" != None ]] || location=us-east-1
[[ "$location" == "$region" ]] || { echo 'State bucket region mismatch' >&2; exit 1; }
[[ "$(aws s3api get-bucket-versioning "${bucket[@]}" --query Status --output text)" == Enabled ]]
aws s3api get-public-access-block "${bucket[@]}" --output json | python3 -I -c '
import json,sys
p=json.load(sys.stdin)["PublicAccessBlockConfiguration"]
if not all(p.get(k) is True for k in ("BlockPublicAcls","IgnorePublicAcls","BlockPublicPolicy","RestrictPublicBuckets")):
    raise SystemExit("Block public access on the state bucket")
'
export TF_DATA_DIR="$PWD/.terraform/$site"
terraform -chdir=terraform init -input=false -reconfigure -lockfile=readonly \
  -backend-config="bucket=$STATE_BUCKET" -backend-config="region=$region" -backend-config="allowed_account_ids=[\"$account\"]" \
  -backend-config="key=botcamp/$site/pilot.tfstate" -backend-config="encrypt=true" -backend-config="use_lockfile=true"
terraform -chdir=terraform plan -input=false -var-file="$config" -out="$PWD/$site.tfplan"
