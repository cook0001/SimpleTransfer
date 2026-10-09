# Production Dockerfile for SimpleTransfer
FROM node:22-alpine AS runner

WORKDIR /app

# Install production dependencies
COPY package*.json ./
RUN npm ci --only=production

# Copy application source
COPY server.js ./
COPY public/ ./public/

ENV PORT=3000
ENV NODE_ENV=production

EXPOSE 3000

# Run as non-root node user for security
USER node

CMD ["node", "server.js"]
