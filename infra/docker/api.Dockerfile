FROM node:22-bookworm-slim AS build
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
# O pacote shared é importado em runtime (constantes); compila-o para JS,
# porque o package.json aponta para src/index.ts (só serve em dev/tsc).
RUN npx tsc packages/shared/src/index.ts --outDir packages/shared/dist \
      --module nodenext --target es2022 --moduleResolution nodenext

# Runtime: API + orquestrador no mesmo contentor. O orquestrador gere
# processos filhos Liquidsoap (um AutoDJ por rádio) e o Icecast partilhado,
# por isso os binários vivem aqui. Debian fixa o Liquidsoap 2.1.x, cuja
# sintaxe o gerador de scripts usa (on_metadata, input.harbor on_connect).
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# liquidsoap-plugin-all já não existe no Debian bookworm: os plugins
# (ffmpeg/lame/flac) vêm como dependências do pacote liquidsoap.
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends liquidsoap icecast2 ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --uid 10001 radio \
  && mkdir -p /data /backups \
  && chown radio:radio /data /backups
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/migrations ./apps/api/migrations
COPY apps/api/package.json apps/api/
# node_modules/@servidor-radio/shared é um symlink para packages/shared:
# sem esta cópia a API cai no arranque com ERR_MODULE_NOT_FOUND.
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY packages/shared/package.json packages/shared/
RUN sed -i 's#src/index.ts#dist/index.js#g' packages/shared/package.json
RUN chown -R radio:radio /app
USER radio
# API, Icecast e portas harbor dos locutores (uma por rádio, a partir de 8001)
EXPOSE 3333 8000 8001-8100
# Aplica migrations (idempotente) e arranca a API + orquestrador.
CMD ["sh", "-c", "node --input-type=module -e \"import('./apps/api/dist/migrate.js')\" && node apps/api/dist/index.js"]
