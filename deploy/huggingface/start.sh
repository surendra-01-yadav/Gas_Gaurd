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
import os, shutil
from huggingface_hub import snapshot_download
path = snapshot_download(repo_id=os.environ["GASGUARD_DATA_REPO"], repo_type="dataset",
                         token=os.environ["HF_TOKEN"], allow_patterns=["gasguard.db", "models/*.joblib"])
shutil.copy(os.path.join(path, "gasguard.db"), "data/gasguard.db")
for f in os.listdir(os.path.join(path, "models")):
    shutil.copy(os.path.join(path, "models", f), os.path.join("data/models", f))
print("data ready")
PY
fi

if [ -n "$EE_CREDENTIALS_JSON" ]; then
  mkdir -p "$HOME/.config/earthengine"
  printf '%s' "$EE_CREDENTIALS_JSON" > "$HOME/.config/earthengine/credentials"
  chmod 600 "$HOME/.config/earthengine/credentials"
fi

exec python -m uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-7860}"
