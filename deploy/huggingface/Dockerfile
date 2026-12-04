# GasGuard AI: single container for a Hugging Face Docker Space.
# FastAPI serves the API (/api/...) and the built React app (/) on port 7860.
# The SQLite database and model files are NOT in the image. start.sh downloads them at start-up from a PRIVATE
# Hugging Face dataset (Space secrets HF_TOKEN + GASGUARD_DATA_REPO). Credentials come only from Space secrets.

# ---------- 1. build the React app
FROM node:20-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
# The Cesium ion token is optional and would be visible in the public JavaScript; leave unset unless you
# deliberately want Terrain 3D / Buildings / Night (and restrict the token to this Space URL in Cesium ion).
ARG VITE_CESIUM_ION_TOKEN=""
ENV VITE_CESIUM_ION_TOKEN=${VITE_CESIUM_ION_TOKEN}
RUN npm run build

# ---------- 2. Python runtime
FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
# Hugging Face runs the container as uid 1000
RUN useradd -m -u 1000 user
WORKDIR /home/user/app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt "huggingface_hub>=0.24"
COPY --chown=user backend/ backend/
COPY --chown=user --from=web /web/dist/ frontend_dist/
COPY --chown=user start.sh start.sh
RUN chmod +x start.sh
USER user
ENV HOME=/home/user \
    PYTHONUNBUFFERED=1 \
    FRONTEND_DIST=/home/user/app/frontend_dist \
    GASGUARD_SCHEDULER=0 \
    PORT=7860
EXPOSE 7860
CMD ["./start.sh"]
