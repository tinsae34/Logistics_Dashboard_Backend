# Base image
FROM node:20-alpine AS base


WORKDIR /app

# Install dependencies
FROM base AS deps
COPY package.json package-lock.json* ./
# Temporary: Use npm install instead of npm ci to handle new packages
RUN npm install --omit=dev

# Final runtime image
FROM base AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

# Security: non-root user
RUN addgroup -S nodejs && adduser -S nodejs -G nodejs
USER nodejs

# Copy app
COPY --from=deps --chown=nodejs:nodejs /app/node_modules ./node_modules
COPY --chown=nodejs:nodejs . .

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s \
  CMD wget --quiet --tries=1 --spider http://localhost:8080/api/health || exit 1

CMD ["node", "server.js"]