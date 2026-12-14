# Servidor_Radio 📻

Painel **multi-rádio** de alojamento e gestão de rádios online — tipo
CentovaCast, mas moderno e bonito.

Cada rádio/cliente tem o seu servidor de streaming, **AutoDJ**, **locutores
ao vivo**, **pedidos musicais**, **chat estilo xat.com** e página pública com
**player estilo Spotify** (capa, artista e título mesmo com locutor ao vivo).

> Plano completo do produto: [`docs/PLANO.md`](docs/PLANO.md)

## Estado

**Fase 0 (fundação) + início da Fase 1 (streaming)** — monorepo, API com
autenticação e quotas, painel web, página pública com player, schema completo
da base de dados e geradores de configuração Icecast/Liquidsoap por rádio.

## Arquitetura

```
Painel Web (React) ──HTTPS──▶ API (Node + TypeScript + Fastify)
                                 ├── PostgreSQL (contas, rádios, biblioteca, chat…)
                                 ├── Redis (filas/presença — fases seguintes)
                                 └── Streaming: Icecast (mount por rádio)
                                     + Liquidsoap AutoDJ por rádio
                                     (locutor ao vivo via harbor, com fallback)
```

- **Multi-tenant desde o início:** papéis (admin, cliente, locutor, ouvinte),
  isolamento e quotas por rádio (ouvintes, bitrate, disco) aplicadas no servidor.
- **AutoDJ:** playlist em rotação com crossfade e normalização; o locutor ao
  vivo tem prioridade e o AutoDJ volta sozinho quando ele sai.
- **A tocar agora:** endpoint público por slug que alimenta o player.

## Como correr

### Com Docker (recomendado)

```bash
cp .env.example .env   # troca passwords e JWT_SECRET
docker compose up --build
```

- Painel: http://localhost:5173
- Página da rádio demo: http://localhost:5173/radio/radio-demo
- API: http://localhost:3333/health
- Icecast: http://localhost:8000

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
    src/          auth, rádios/quotas, now-playing, geradores Icecast/Liquidsoap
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
| GET/POST | `/radios/:id/tracks` | Biblioteca da rádio |
| POST | `/public/radios/:slug/requests` | Pedido musical |
| GET/POST | `/public/radios/:slug/chat` | Chat da rádio |

## Testes e validação

```bash
npm run typecheck   # TypeScript limpo (api + web)
npm test            # testes da API (auth, quotas, now-playing, geradores)
npm run build       # build da API e do frontend
```

## Roadmap

- **Fase 0 — Fundação** ✅ monorepo, Docker Compose, autenticação/papéis, painel
- **Fase 1 — Streaming** 🔄 Icecast + Liquidsoap por rádio, ouvir no browser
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
