FROM node:22-bookworm-slim

WORKDIR /app

# Prisma needs OpenSSL in the runtime image.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npx prisma generate --schema prisma/schema.prisma

COPY backend ./backend
COPY frontend ./frontend

RUN npm run build:api && npm run build:web

ENV NODE_ENV=production \
    PORT=4000 \
    USE_BULLMQ=false

EXPOSE 4000

# Schema is pushed on boot; demo data is seeded explicitly with
# `docker compose exec api npm run seed` to avoid resetting data on restart.
CMD ["sh", "-c", "npm run prisma:push && npm run start:api"]
