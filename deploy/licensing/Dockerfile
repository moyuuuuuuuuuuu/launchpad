ARG NODE_IMAGE=node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ARG EDGE_IMAGE=nginx:stable-alpine@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3
FROM ${NODE_IMAGE} AS service
WORKDIR /app
COPY . /app
RUN node --input-type=module -e "import {verifyLicensingBundle} from './licensing-service/bundle-integrity.mjs'; await verifyLicensingBundle('/app');" \
    && npm ci --prefix licensing-service --omit=dev --ignore-scripts --no-audit --no-fund \
    && mkdir /config /data \
    && chown node:node /config /data \
    && chmod 0700 /config /data
USER node
ENV LAUNCHPAD_LICENSE_CONFIG=/config/service.json
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node","deploy/licensing/healthcheck.mjs"]
CMD ["node","start.mjs"]

FROM ${EDGE_IMAGE} AS edge
COPY deploy/licensing/nginx-tunnel.conf /etc/nginx/nginx.conf
USER nginx
ENTRYPOINT ["nginx"]
CMD ["-g","daemon off;"]
