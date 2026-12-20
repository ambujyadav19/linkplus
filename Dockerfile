FROM node:22-alpine AS base

WORKDIR /app

# Install production dependencies first for optimal layer caching
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy source code
COPY src ./src

ENV NODE_ENV=production
EXPOSE 3000

# Run as non-root user provided by the official Node image
USER node

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health > /dev/null || exit 1

CMD ["node", "src/server.js"]
