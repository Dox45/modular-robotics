# Stage 1: Build Vite frontend (index.html + standalone phone.html)
FROM node:22-slim AS frontend-builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html phone.html tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts ./
COPY src ./src
RUN npm run build

# Stage 2: Python + MuJoCo CPU (OSMesa headless rendering) + FastAPI serving dist/ + /api + /ws
FROM python:3.12-slim
WORKDIR /app

# Install Mesa OSMesa + OpenGL libs for headless CPU MuJoCo rendering on Cloud Run
RUN apt-get update && apt-get install -y --no-install-recommends \
    libosmesa6 \
    libgl1 \
    libglib2.0-0 \
    libegl1 \
    libgles2 \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend ./backend
COPY --from=frontend-builder /app/dist ./dist

ENV MUJOCO_GL=osmesa
ENV PYOPENGL_PLATFORM=osmesa
ENV PORT=8080

WORKDIR /app/backend
EXPOSE 8080

CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8080}"]

