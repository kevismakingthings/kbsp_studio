# KBSP Sync: the service the desktop app and the phone exchange changes through.
# Build from the repository root: docker build -f server/Dockerfile .
FROM node:22-slim
WORKDIR /app
COPY server/ server/
COPY src/core/sync/ src/core/sync/
COPY src/core/schema.js src/core/util.js src/core/
RUN echo '{"type":"module","private":true}' > package.json
ENV KBSP_SYNC_DB=/data/sync.db PORT=8787 HOST=0.0.0.0 NODE_ENV=production
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server/index.js"]
