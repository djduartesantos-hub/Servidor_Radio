FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm install --workspace=@servidor-radio/api --workspace=@servidor-radio/shared --include-workspace-root=false
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @servidor-radio/api

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/migrations ./apps/api/migrations
COPY apps/api/package.json apps/api/
EXPOSE 3333
# Aplica migrations (idempotente) e arranca a API.
CMD ["sh", "-c", "node --input-type=module -e \"import('./apps/api/dist/migrate.js')\" && node apps/api/dist/index.js"]
