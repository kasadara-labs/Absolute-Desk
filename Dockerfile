# syntax=docker/dockerfile:1
# Base images are pinned to exact versions. Override the registry (for example a mirror) with
# --build-arg NODE_IMAGE=... ; the default is the official Docker Hub image.
ARG NODE_IMAGE=node:24.23.0-alpine
ARG NODE_TEST_IMAGE=node:24.23.0-bookworm-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Optional build secret "extra_ca": an extra CA bundle for TLS-inspecting corporate proxies.
# It is only mounted for this step and never stored in an image layer.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig*.json vite.config.ts ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

# Test image: full sources and dev dependencies for unit, integration and browser tests.
# Never used in production.
FROM ${NODE_TEST_IMAGE} AS test
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --ignore-scripts --no-audit --no-fund && npx playwright install --with-deps chromium
COPY . .
RUN npm run build

# Local evaluation only: the test sign-in page (mock identity provider). Never used in production.
FROM ${NODE_IMAGE} AS mockidp
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json tsconfig.tests.json ./
COPY tests/support ./tests/support
USER node
CMD ["npx", "tsx", "tests/support/run-mock-idp.ts"]

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    ABSOLUTE_DESK_DATA_DIR=/data
WORKDIR /app
# Apply OS security updates (production default) and drop the npm/corepack CLIs, which the runtime
# never uses. OS_UPGRADE=false skips the upgrade, for local evaluation builds only.
ARG OS_UPGRADE=true
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ "$OS_UPGRADE" = "true" ]; then \
      if [ -s /run/secrets/extra_ca ]; then cat /etc/ssl/certs/ca-certificates.crt /run/secrets/extra_ca > /tmp/ca.pem; export SSL_CERT_FILE=/tmp/ca.pem; fi; \
      apk upgrade --no-cache && rm -f /tmp/ca.pem; \
    fi \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && mkdir -p /data/attachments /data/brand && chown -R node:node /data
COPY --from=build --chown=root:root /app/package.json ./package.json
COPY --from=build --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/build ./build
COPY --chown=root:root LICENSE THIRD_PARTY_NOTICES.md ./
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "build/server/main.js"]
