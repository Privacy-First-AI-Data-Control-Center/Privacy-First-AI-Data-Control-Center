FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY backend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY backend/tsconfig*.json backend/nest-cli.json ./
COPY backend/src/ ./src/
RUN npm run build && test -s dist/main.js && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY deploy/api.sh ./
RUN mkdir exports && chown node:node exports
USER node
CMD ["sh", "api.sh"]
