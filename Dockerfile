# Ibossbad — production container image.
# Build:  docker build -t ibossbad .
# Run:    docker run --rm -p 8080:8080 --env-file .env ibossbad
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
# Run as the unprivileged node user shipped with the base image.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts
USER node
EXPOSE 8080
# server.js handles SIGTERM/SIGINT for graceful shutdown (drains connections,
# flushes queued cloud logs, disconnects relay tunnels).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
