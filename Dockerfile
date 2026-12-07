FROM node:24-alpine

WORKDIR /app

COPY package.json ./
COPY index.html styles.css app.js taste-receipt.js analytics.js data.js sw.js manifest.json icon.svg icon-192.png icon-512.png og-cover.png ./
COPY scripts ./scripts
COPY covers ./covers
COPY data ./data

RUN chown -R node:node /app

ENV NODE_ENV=production
ENV PORT=4173

VOLUME ["/app/data", "/app/covers/cache"]

USER node
EXPOSE 4173

CMD ["node", "scripts/server.mjs"]
