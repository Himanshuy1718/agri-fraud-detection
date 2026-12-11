FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

# Install only production dependencies (cached unless package files change)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts

# Run as the unprivileged "node" user, not root
USER node

# Render provides $PORT; the app defaults to 8001
CMD ["node", "src/server.js"]
