# AviAtlas API. Models (Docling, embeddings) download on first use into /data/models.
FROM node:24-bookworm-slim AS node

FROM python:3.12-slim-bookworm

# Docling's PDF rendering and OCR need these system libraries.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

# Node.js runs the Notion MCP server (npx), see docs/design/integrations.md.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

WORKDIR /app
# CPU-only PyTorch: the CUDA build is several GB and unused here. torchvision must come
# from the same index, or PyPI pairs it with a different torch and Docling fails to load.
RUN pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu
COPY pyproject.toml ./
COPY src ./src
RUN pip install --no-cache-dir .

RUN useradd --create-home --uid 1000 aviatlas && mkdir -p /data && chown aviatlas /data
USER aviatlas
ENV AVIATLAS_DATA_DIR=/data \
    HF_HOME=/data/models \
    npm_config_cache=/data/npm \
    PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/ready', timeout=4)"
# One worker: background processing and the index guard are in-process (docs/design/backend-progress.md).
CMD ["uvicorn", "aviatlas.api.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
