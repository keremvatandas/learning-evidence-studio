# syntax=docker/dockerfile:1

# Build the UI bundle; only its dist/ output reaches the final image.
FROM node:26.14.0-trixie-slim AS ui
WORKDIR /ui
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# Install the locked runtime dependencies (no dev group) into /app/.venv.
FROM python:3.14.10-slim-trixie AS deps
COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_NO_DEV=1 \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    UV_PYTHON_DOWNLOADS=0
WORKDIR /src
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=backend/pyproject.toml,target=pyproject.toml \
    --mount=type=bind,source=backend/uv.lock,target=uv.lock \
    --mount=type=bind,source=backend/.python-version,target=.python-version \
    uv sync --locked --no-install-project

FROM python:3.14.10-slim-trixie
RUN useradd --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin studio \
    && install -d -o studio -g studio /data
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    STUDIO_DATABASE_URL=sqlite:////data/studio.db \
    STUDIO_STATIC_DIR=/app/ui
WORKDIR /app
COPY --from=deps /app/.venv /app/.venv
COPY --from=ui /ui/dist /app/ui
COPY backend/studio /app/studio
# The OpenAPI document takes its title and version from here.
COPY backend/pyproject.toml /app/pyproject.toml
USER studio
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2)"]
# One worker with 8 threads is a deployment choice, enough for a supervised single-device
# session. More workers would not add write throughput: SQLite serialises writers anyway.
CMD ["gunicorn", "--workers", "1", "--worker-class", "gthread", "--threads", "8", \
     "--bind", "0.0.0.0:8000", "--no-control-socket", "--access-logfile", "-", \
     "studio.app:create_app()"]
