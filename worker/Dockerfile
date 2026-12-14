# syntax=docker/dockerfile:1
FROM python:3.13-slim

# To enable GPU: https://download.pytorch.org/whl/cu124 (set in compose.yml)
ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu

ENV PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Third-party dependencies first, so code changes don't reinstall them.
COPY worker/pyproject.toml ./
RUN --mount=type=cache,target=/root/.cache/pip \
    python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml','rb'))['project']['dependencies']))" > /tmp/requirements.txt && \
    pip install --extra-index-url ${TORCH_INDEX_URL} -r /tmp/requirements.txt

COPY shared/ /shared/
RUN pip install --no-cache-dir --no-deps /shared/

# Run from source (python -m app.main), no need to install the worker package.
COPY worker/ .

CMD ["python", "-m", "app.main"]
