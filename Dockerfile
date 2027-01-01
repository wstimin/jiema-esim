FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
COPY package.json server.js site-layout.js public-receipt.js task-billing.js configuration.js maintenance.js backup-check.js providers.js store.js appearance.js settings-audit.js team.js accounting.js review-desk.js launcher.js updates.js market.js orders.js directory.js projects.js gpt.js tools.js sentinel-runner.js sentinel-sdk.js ./
COPY public/ ./public/
USER node
EXPOSE 3000
HEALTHCHECK --interval=20s --timeout=5s --start-period=5s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","launcher.js"]
