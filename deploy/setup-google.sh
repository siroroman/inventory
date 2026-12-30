#!/usr/bin/env bash
# Stores the Google sign-in client secret in Secret Manager and lets the Cloud Run service read it.
# Run once after creating the OAuth client (deploy/README.md, "Google sign-in"); again to replace
# the secret. The secret is read from the terminal without echo and never printed.
# GOOGLE_CLIENT_ID itself is not secret: it goes into deploy/config.sh.
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh

exists() { "$@" >/dev/null 2>&1; }

gcloud services enable --project="$PROJECT_ID" secretmanager.googleapis.com
read -rsp "Google OAuth client secret: " client_secret; echo
if [[ -z "$client_secret" ]]; then
  echo "No secret entered" >&2
  exit 1
fi

if exists gcloud secrets describe "$SECRET_GOOGLE" --project="$PROJECT_ID"; then
  printf '%s' "$client_secret" | gcloud secrets versions add "$SECRET_GOOGLE" --project="$PROJECT_ID" --data-file=- >/dev/null
  echo "Added a new version of secret $SECRET_GOOGLE"
else
  printf '%s' "$client_secret" | gcloud secrets create "$SECRET_GOOGLE" --project="$PROJECT_ID" \
    --replication-policy=automatic --data-file=- >/dev/null
  echo "Created secret $SECRET_GOOGLE"
fi
unset client_secret

# Only the service reads it, like its other secrets.
gcloud secrets add-iam-policy-binding "$SECRET_GOOGLE" --project="$PROJECT_ID" \
  --member="serviceAccount:$RUN_SA" --role=roles/secretmanager.secretAccessor >/dev/null
echo "Granted $RUN_SA access. Next: set GOOGLE_CLIENT_ID in deploy/config.sh and deploy."
