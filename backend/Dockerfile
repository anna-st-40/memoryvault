# syntax=docker/dockerfile:1
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    POETRY_VIRTUALENVS_CREATE=false

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

RUN --mount=type=cache,target=/root/.cache/pip pip install poetry

WORKDIR /app

# Third-party dependencies first, so code changes don't reinstall them.
# The lockfile pins CPU-only torch (see pyproject.toml).
# poetry needs the shared path dependency to exist; a stub is enough here,
# the real package is installed below.
COPY backend/pyproject.toml backend/poetry.lock ./
COPY shared/pyproject.toml /shared/
RUN --mount=type=cache,target=/root/.cache/pypoetry \
    --mount=type=cache,target=/root/.cache/pip \
    mkdir -p /shared/memoryvault_shared && touch /shared/memoryvault_shared/__init__.py && \
    poetry install --no-root --only main

COPY shared/ /shared/
RUN pip install --no-cache-dir --no-deps --force-reinstall /shared/

COPY backend/ .

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
