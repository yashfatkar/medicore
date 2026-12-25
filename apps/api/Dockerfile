FROM node:22-slim AS base
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Runs the test suite inside Docker, so you need nothing else installed.
FROM build AS test
CMD ["npm", "test"]

FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY migrations ./migrations
COPY knowledge ./knowledge
COPY evals ./evals
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]
