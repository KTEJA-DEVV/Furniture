FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/inventory.db \
    BACKUP_DIR=/data/backups \
    UPLOAD_DIR=/data/uploads \
    COOKIE_SECURE=true \
    TRUST_PROXY=true
# /data must be a persistent volume: it holds the database, backups and uploaded images
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
