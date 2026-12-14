# Servidor_Radio 📻

Painel **multi-rádio** de alojamento e gestão de rádios online — tipo
CentovaCast, mas moderno e bonito.

Cada rádio/cliente tem o seu servidor de streaming, **AutoDJ**, **locutores
ao vivo**, **pedidos musicais**, **chat estilo xat.com** e página pública com
**player estilo Spotify** (capa, artista e título mesmo com locutor ao vivo).

> Plano completo do produto: [`docs/PLANO.md`](docs/PLANO.md)

## Estado

**Fase 0 (fundação) + Fase 1 (streaming) com orquestrador** — monorepo, API
com autenticação e quotas, painel web, página pública com player, schema
completo da base de dados e o **orquestrador de streaming**: criar uma rádio
no painel provisiona a pasta/playlist/script e arranca o AutoDJ (Liquidsoap)
ligado ao Icecast, com restart automático, logs e now-playing real.

## Arquitetura

```
Painel Web (React) ──HTTPS──▶ API (Node + TypeScript + Fastify)
                                 ├── PostgreSQL (contas, rádios, biblioteca, chat…)
                                 ├── Redis (filas/presença — fases seguintes)
                                 └── Orquestrador de streaming (processos filhos)
                                     ├── Icecast partilhado (mount por rádio)
                                     └── Liquidsoap AutoDJ por rádio
                                         (locutor ao vivo via harbor, com fallback)
```

- **Multi-tenant desde o início:** papéis (admin, cliente, locutor, ouvinte),
  isolamento e quotas por rádio (ouvintes, bitrate, disco) aplicadas no servidor.
- **AutoDJ:** playlist em rotação com crossfade e normalização; o locutor ao
  vivo tem prioridade e o AutoDJ volta sozinho quando ele sai.
- **A tocar agora:** endpoint público por slug que alimenta o player,
  alimentado por metadados reais (webhook do Liquidsoap + estado do Icecast).

## Orquestrador de streaming

Vive dentro do processo da API e gere processos filhos — um **Liquidsoap por
rádio** e um **Icecast partilhado** (mount por rádio). É o desenho mais
simples e robusto para um servidor/VPS; o executor de processos está isolado
atrás de uma interface, por isso migrar para contentores por rádio ou um
serviço separado não muda o resto do sistema.

- **Criar/ativar rádio** → provisiona `STREAM_DATA_DIR/radios/<slug>/`
  (playlist a partir da biblioteca/playlist predefinida, script AutoDJ com
  permissões 600), atribui porta harbor, regenera a config do Icecast e
  arranca o processo. **Desativar** para o processo; **apagar** limpa a pasta
  e o mount.
- **Limites novos** (ouvintes) recarregam o Icecast com `SIGHUP`, sem derrubar
  ouvintes; **playlist nova** é apanhada pelo `reload_mode="watch"` do
  Liquidsoap; **bitrate/nome novos** reiniciam só essa rádio.
- **Crash** → restart automático com backoff exponencial
  (`STREAM_RESTART_BASE_MS`/`STREAM_RESTART_MAX_MS`); estado, PID, contador
  de reinícios e logs recentes (com passwords escondidas) no painel e na API.
- **Reconciliação no arranque:** rádios ativas e ligadas voltam a tocar após
  reboot; rádios paradas manualmente (`stream_enabled=false`) ficam paradas.
- **Now-playing real:** o script do Liquidsoap chama
  `POST /internal/metadata` (token `INTERNAL_TOKEN`) a cada música e quando o
  locutor liga/desliga no harbor; em paralelo, a API lê
  `/status-json.xsl` do Icecast para ouvintes e título. Mudanças de música
  entram no histórico (`GET /public/radios/:slug/history`).
- **Locutor ao vivo:** liga como fonte Icecast para
  `HARBOR_PUBLIC_HOST:<porta harbor>/<slug>`, user `source`, password
  mostrada no painel (derivada do `INTERNAL_TOKEN`, nunca guardada na BD).
- Sem Liquidsoap/Icecast instalados, a API continua a funcionar e o
  orquestrador reporta o erro com backoff — útil em desenvolvimento.
  `ORCHESTRATOR_ENABLED=false` desliga-o por completo.

## Como correr

### Com Docker (recomendado)

```bash
cp .env.example .env   # troca passwords e JWT_SECRET
docker compose up --build
```

- Painel: http://localhost:5173
- Página da rádio demo: http://localhost:5173/radio/radio-demo
- API: http://localhost:3333/health
- Icecast: http://localhost:8000 (mount por rádio, ex.: `/radio-demo`)
- Locutor ao vivo: portas harbor 8001–8020 (uma por rádio, ver painel)

Login inicial: `ADMIN_EMAIL` / `ADMIN_PASSWORD` definidos no `.env`
(a API cria o administrador e a rádio demo no primeiro arranque).

### Sem Docker (desenvolvimento)

Requer Node ≥ 20. Sem `DATABASE_URL`, a API usa armazenamento em memória
(dados perdem-se ao reiniciar — só para desenvolver/testar).

```bash
npm install
npm run dev:api    # http://localhost:3333
npm run dev:web    # http://localhost:5173
```

Com PostgreSQL próprio: define `DATABASE_URL` no `.env` e corre
`npm run migrate` antes de arrancar a API.

## Estrutura

```
apps/
  api/            Node + TypeScript + Fastify
    src/          auth, rádios/quotas, now-playing, orquestrador de streaming,
                  geradores Icecast/Liquidsoap
    migrations/   schema PostgreSQL
    test/         testes dos endpoints e geradores
  web/            React + Vite + TypeScript (painel + página pública)
packages/
  shared/         tipos partilhados (User, Radio, NowPlaying…)
infra/
  icecast/        template de configuração do Icecast
  liquidsoap/     template do AutoDJ por rádio
  docker/         Dockerfiles e nginx
docs/PLANO.md     plano do produto e roadmap
docker-compose.yml
```

## API (principais endpoints)

| Método | Rota | Descrição |
|---|---|---|
| GET | `/health` | Estado da API |
| POST | `/auth/register` · `/auth/login` | Registo e login (JWT) |
| GET | `/auth/me` | Utilizador atual |
| GET/POST | `/radios` | Listar / criar rádios (com quotas) |
| PATCH/DELETE | `/radios/:id` | Editar / apagar rádio |
| GET | `/public/radios/:slug/now-playing` | A tocar agora + streamUrl |
| GET | `/public/radios/:slug/history` | Últimas músicas tocadas |
| GET | `/radios/:id/stream` | Estado do AutoDJ + dados harbor (dono/admin) |
| POST | `/radios/:id/stream/start·stop·restart` | Controlo do stream (dono/admin) |
| GET | `/radios/:id/stream/logs` | Logs recentes do AutoDJ (dono/admin) |
| POST | `/internal/metadata` | Webhook Liquidsoap → API (token interno) |
| GET/POST | `/radios/:id/tracks` | Biblioteca da rádio |
| POST | `/public/radios/:slug/requests` | Pedido musical |
| GET/POST | `/public/radios/:slug/chat` | Chat da rádio |

## Testes e validação

```bash
npm run typecheck   # TypeScript limpo (api + web)
npm test            # testes da API + orquestrador (executor fake, sem binários)
npm run build       # build da API e do frontend
```

## Roadmap

- **Fase 0 — Fundação** ✅ monorepo, Docker Compose, autenticação/papéis, painel
- **Fase 1 — Streaming** ✅ orquestrador: Icecast + Liquidsoap por rádio,
  restart automático, now-playing real (validar a stack numa máquina com Docker)
- **Fase 2 — Painel multi-rádio:** biblioteca com upload/tags/capas, playlists
  e rotação, locutores com horários
- **Fase 3 — Página pública + player:** tempo real (WebSocket), histórico, PWA
- **Fase 4 — Chat + pedidos:** salas estilo xat.com com moderação, fila de pedidos
- **Fase 5 — Estatísticas e polimento:** relatórios, alertas, backups, segurança
- **Fase 6 — Comercial:** planos pagos, faturação, revendedores, domínios próprios

## Notas

- Nunca coloques segredos no repositório: usa `.env` (ver `.env.example`).
- Os direitos de autor das músicas emitidas são responsabilidade de cada
  cliente/rádio.
