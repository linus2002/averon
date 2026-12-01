# Averon server image (hosted sandbox). Zero npm dependencies: the image only needs Node and the app.
# Node 24: node:sqlite and the rest of the server need Node 22.13+.
FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public

# The database and sandbox secrets live in DATA_DIR. On a host, mount a persistent volume there,
# otherwise every restart or redeploy starts a fresh sandbox bank.
ENV NODE_ENV=production \
    APP_MODE=sandbox \
    DATA_DIR=/data \
    PORT=8080 \
    TRUST_PROXY=1
RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:${PORT}/api/config >/dev/null || exit 1
CMD ["node", "server/index.js"]
