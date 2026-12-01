# dokumenti-server: no npm dependencies, so no install step.
FROM node:24-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3200 \
    DB_PATH=/data/dokumenti.db

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY static ./static
COPY scripts ./scripts

# /data is the SQLite volume; owned by the unprivileged "node" user (uid 1000).
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3200

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3200/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.js"]
