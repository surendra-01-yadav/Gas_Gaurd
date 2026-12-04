#!/bin/sh
# GasGuard AI container start-up (Hugging Face Space).
# Secrets / variables (set in the Space settings, never in the repository):
#   HF_TOKEN             read token for the private data dataset
#   GASGUARD_DATA_REPO   e.g. <user>/gasguard-data (private dataset with gasguard.db and models/*.joblib)
#   EE_CREDENTIALS_JSON  contents of an Earth Engine credentials file (optional; live investigations need it)
#   GEE_PROJECT          Google Cloud project registered for Earth Engine
#   OPENAQ_API_KEY, DATA_GOV_IN_API_KEY, NASA_EARTHDATA_TOKEN  (optional providers)
set -e
cd /home/user/app/backend
mkdir -p data/models

if [ -n "$HF_TOKEN" ] && [ -n "$GASGUARD_DATA_REPO" ] && [ ! -f data/gasguard.db ]; then
  echo "Downloading database and models from the private dataset $GASGUARD_DATA_REPO ..."
  python - <<'PY'
import os
from huggingface_hub import snapshot_download
# download straight into data/ (no second copy in the cache; the free hosts have little disk)
snapshot_download(repo_id=os.environ["GASGUARD_DATA_REPO"], repo_type="dataset", token=os.environ["HF_TOKEN"],
                  allow_patterns=["gasguard.db", "models/*.joblib"], local_dir="data")
print("data ready")
PY
fi
# SQLite needs write access to the database file and its directory (journal files); cached files can arrive read-only
chmod -R u+w data 2>/dev/null || true
echo "running as $(id -un); $(ls -ld data/gasguard.db 2>/dev/null || echo 'no database')"

# Earth Engine, preferred: a service-account key (JSON) restricted to Earth Engine in the GEE_PROJECT project
if [ -n "$EE_SERVICE_ACCOUNT_JSON" ]; then
  mkdir -p "$HOME/.config/earthengine"
  printf '%s' "$EE_SERVICE_ACCOUNT_JSON" > "$HOME/.config/earthengine/service-account.json"
  chmod 600 "$HOME/.config/earthengine/service-account.json"
  export GEE_CREDENTIALS_PATH="$HOME/.config/earthengine/service-account.json"
  echo "Earth Engine: service account configured"
fi

# Earth Engine, alternative: the contents of a personal `earthengine authenticate` credentials file
if [ -n "$EE_CREDENTIALS_JSON" ]; then
  mkdir -p "$HOME/.config/earthengine"
  printf '%s' "$EE_CREDENTIALS_JSON" > "$HOME/.config/earthengine/credentials"
  chmod 600 "$HOME/.config/earthengine/credentials"
fi

exec python -m uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-7860}"
