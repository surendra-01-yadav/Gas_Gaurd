# GasGuard AI: single container for Render (build context = repository root).
# FastAPI serves the API (/api/...) and the built React app (/) on $PORT.
# The SQLite database and model files are NOT in the repository or the image. start.sh downloads them at start-up
# from the PRIVATE Hugging Face dataset (env HF_TOKEN + GASGUARD_DATA_REPO, set in the Render dashboard).

# ---------- 1. build the React app
FROM node:20-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
ARG VITE_CESIUM_ION_TOKEN=""
ENV VITE_CESIUM_ION_TOKEN=${VITE_CESIUM_ION_TOKEN}
RUN npm run build

# ---------- 2. Python runtime
FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 1000 user
WORKDIR /home/user/app
COPY backend/requirements.txt backend/requirements.txt
# ML libraries pinned to the versions the stored models were trained and saved with
RUN pip install --no-cache-dir -r backend/requirements.txt "huggingface_hub>=0.24" \
    scikit-learn==1.9.1 xgboost==3.4.1 numpy==2.5.4 pandas==3.1.0 joblib==1.6.0 scipy==1.18.1
COPY --chown=user backend/ backend/
COPY --chown=user --from=web /web/dist/ frontend_dist/
COPY --chown=user deploy/huggingface/start.sh start.sh
RUN sed -i 's/\r$//' start.sh && chmod +x start.sh
USER user
ENV HOME=/home/user \
    PYTHONUNBUFFERED=1 \
    FRONTEND_DIST=/home/user/app/frontend_dist \
    GASGUARD_SCHEDULER=0 \
    PORT=10000
EXPOSE 10000
CMD ["./start.sh"]
