# One image runs all three app processes (Drift, the mock backend, the
# traffic generator); docker-compose.yml picks the command for each.

# ---- build: compile the server (tsc) and the dashboard (vite) ----
FROM node:22-alpine AS build
WORKDIR /app

# mongodb-memory-server is a test-only dependency; don't let it download a
# MongoDB binary into the build.
ENV MONGOMS_DISABLE_POSTINSTALL=1

# Install dependencies first, so editing source code doesn't redo npm ci.
COPY package.json package-lock.json ./
RUN npm ci
COPY dashboard-ui/package.json dashboard-ui/package-lock.json ./dashboard-ui/
RUN npm --prefix dashboard-ui ci

COPY . .
RUN npm run build && npm run build:ui

# ---- runtime: only production dependencies and compiled output ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=build /app/dashboard-ui/dist ./dashboard-ui/dist
COPY drift.config.json ./

USER node
EXPOSE 4000
CMD ["node", "dist/src/index.js"]
