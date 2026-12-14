# Servidor_Radio 📻

Painel **multi-rádio** de alojamento e gestão de rádios online — tipo
CentovaCast, mas moderno e bonito.

Cada rádio/cliente tem o seu servidor de streaming, **AutoDJ**, **locutores
ao vivo**, **pedidos musicais**, **chat estilo xat.com** e página pública com
**player estilo Spotify** (capa, artista e título mesmo com locutor ao vivo).

> Plano completo do produto: [`docs/PLANO.md`](docs/PLANO.md) ·
> Subir numa VPS: [`docs/GUIA-VPS.md`](docs/GUIA-VPS.md) ·
> Com Coolify (tudo no arranque): [`docs/COOLIFY.md`](docs/COOLIFY.md)

## Estado

**Fases 0–6** — fundação, streaming com orquestrador (criar uma rádio
provisiona pasta/playlist/script e arranca o AutoDJ Liquidsoap ligado ao
Icecast, com restart automático, logs e now-playing real), **biblioteca com
upload**, **playlists/rotação com jingles**, **locutores com horários**,
**tempo real por WebSocket**, **chat estilo xat.com com moderação**,
**pedidos musicais integrados no AutoDJ**, **página pública PWA** com
player estilo Spotify, **estatísticas com relatórios CSV**, **página de
estado com alertas**, **segurança endurecida**, **backups com rotação** e a **camada comercial**
(planos, subscrições/faturas, revendedores, domínios próprios, grelha de
programas e mensagens privadas).

## Arquitetura

```
Painel Web (React) ──HTTPS/WS──▶ API (Node + TypeScript + Fastify)
                                 ├── PostgreSQL (contas, rádios, biblioteca, chat…)
                                 ├── WebSocket /ws (salas por rádio: chat,
                                 │   presença, now-playing, fila de pedidos)
                                 ├── Redis (reservado: escala/filas futuras)
                                 └── Orquestrador de streaming (processos filhos)
                                     ├── Icecast partilhado (mount por rádio)
                                     └── Liquidsoap AutoDJ por rádio
                                         (locutor ao vivo via harbor, com fallback)
```

- **Multi-tenant desde o início:** papéis (admin, revendedor, cliente, locutor, ouvinte),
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
  `HARBOR_PUBLIC_HOST:<porta harbor>/<slug>` com a sua conta de locutor
  (ver secção seguinte). Sem contas ativas, aceita a credencial legada
  `source` + password mostrada no painel (derivada do `INTERNAL_TOKEN`,
  nunca guardada na BD).
- Sem Liquidsoap/Icecast instalados, a API continua a funcionar e o
  orquestrador reporta o erro com backoff — útil em desenvolvimento.
  `ORCHESTRATOR_ENABLED=false` desliga-o por completo.

## Biblioteca, playlists e locutores (Fase 2)

- **Upload de músicas** por rádio (arrastar e largar, múltiplo, com
  progresso): MP3, AAC/M4A, OGG, FLAC e WAV, validados por extensão **e**
  magic bytes; tamanho máximo `UPLOAD_MAX_FILE_MB`, quota de disco da rádio
  aplicada no servidor antes de aceitar. Ficheiros ficam isolados em
  `STREAM_DATA_DIR/radios/<slug>/media/` com nomes gerados (sem colisões
  nem path traversal).
- **Tags e capas** extraídas com [`music-metadata`](https://github.com/Borewit/music-metadata)
  (MIT, puro JS — sem ffprobe nem binários externos): artista, título,
  álbum, duração, bitrate e capa embebida, servida em
  `/public/radios/:slug/covers/:trackId` para o player/now-playing.
  Edição manual de tags e troca de capa no painel; biblioteca pesquisável
  e ordenável; **duplicados** (mesmo hash ou artista+título) assinalados.
  Apagar uma faixa remove ficheiro, capa e referências em playlists.
- **Playlists e rotação:** CRUD por rádio, adicionar/remover/reordenar
  (drag&drop ou botões), pesos por faixa, playlist predefinida (a rotação
  do AutoDJ) e playlists de jingles. Regras: shuffle com pesos ou
  sequencial, não repetir artista/faixa em N faixas, jingle a cada N
  músicas. A fila é calculada pela API para a `playlist.m3u` e o
  Liquidsoap apanha-a com `reload_mode="watch"` — sem derrubar ouvintes.
- **Locutores:** contas por rádio (utilizador, nome no ar, password com
  hash scrypt — nunca em claro na BD), ativar/desativar, repor password,
  **janelas de horário** (dias/horas no fuso da rádio, incluindo
  atravessar a meia-noite) aplicadas na autenticação do harbor: o
  Liquidsoap chama `POST /internal/dj-auth` e fora do horário a ligação
  é recusada, salvo se a rádio ativar "permitir fora do horário" ou o
  locutor não tiver janelas. **Histórico de emissões** (entrada/saída/
  duração) e dados de ligação prontos a copiar no painel.

## Tempo real, chat e pedidos (Fase 3/4)

- **WebSocket** com a biblioteca `ws` sobre o servidor HTTP do Fastify
  (leve, sem acoplar a plugin): salas por rádio em
  `/ws?slug=<radio>&name=<convidado>&token=<jwt opcional>`. Convidado entra
  com nome; utilizador registado entra com a identidade e o cargo da conta.
  Heartbeat ping/pong, reconexão automática com backoff no cliente, limite
  de ligações por IP (`WS_MAX_CONNECTIONS_PER_IP`) e rate limit de chat
  (`CHAT_MESSAGES_PER_MINUTE`). O polling HTTP fica como fallback
  (histórico/now-playing/pedidos).
  - Cliente → servidor: `{type:'chat', body}`, `{type:'ping'}`.
  - Servidor → cliente: `hello`, `chat-history`, `chat-message`,
    `chat-deleted`, `now-playing`, `presence`, `requests`, `error`, `pong`.
  - Atrás do nginx, `/api/ws` faz proxy com upgrade para `/ws` na API.
- **Chat estilo xat.com** por rádio: avatares com iniciais/cor, nomes com
  cor por cargo (admin, dono, moderador, locutor, ouvinte, convidado),
  seletor de emojis, menções `@nome` com destaque, histórico recente,
  lista de presença e mensagens de sistema configuráveis (locutor entrou
  no ar, pedido a tocar, cada música). **Moderação** no painel: apagar
  mensagens, silenciar temporariamente, banir por conta/IP (expulsa a
  ligação e impede reentrar), filtro de palavras por rádio, anti-spam
  (flood, links, maiúsculas), moderadores atribuídos pelo dono (por email
  de conta registada) e retenção do histórico configurável.
- **Pedidos musicais:** o ouvinte pesquisa na biblioteca pública da rádio e
  pede com dedicatória. Regras no servidor por rádio: ligar/desligar,
  exigir registo, cooldown, máximo por hora e bloqueio de faixa
  tocada/pedida recentemente. Estados: `pending → queued → playing →
  played` (ou `rejected`/`expired`). Em AutoDJ o pedido entra logo na
  fila; com locutor ao vivo fica pendente para aceitar/recusar no painel.
  - **Mecanismo no Liquidsoap:** fila `request.queue(id="pedidos")` com
    prioridade sobre a rotação; a API empurra pedidos aceites pelo
    servidor telnet local do Liquidsoap (`pedidos.push annotate:…`,
    só `127.0.0.1`, porta `REQUEST_TELNET_BASE_PORT` + índice da rádio —
    nunca expor publicamente), por isso tocam a seguir à música atual sem
    reiniciar o AutoDJ nem derrubar ouvintes. Fallback: pedidos em fila
    vão à frente da `playlist.m3u` no provisionamento (pós-reinício). O
    `annotate` leva `sr_request_id`, por isso o webhook de metadados marca
    o pedido como a tocar/tocado e anuncia no chat:
    "🎵 Pedido de Maria: Artista — Título".
- **Página pública PWA:** manifest por rádio
  (`/public/radios/:slug/manifest.webmanifest`, nome/cores/logo da rádio),
  service worker com shell offline (nunca faz cache do stream nem da API),
  Media Session (capa/artista/título nos controlos e ecrã de bloqueio),
  player + chat lado a lado em desktop e empilhado no telemóvel, e
  histórico das últimas músicas.

## Estatísticas, estado, segurança e backups (Fase 5)

- **Estatísticas** por rádio e globais (admin): ouvintes amostrados a cada
  minuto a partir do Icecast (`STATS_SAMPLE_INTERVAL_SECONDS`, retenção
  `STATS_SAMPLE_RETENTION_DAYS`), pico/média/horas ouvidas estimadas,
  gráfico no painel (SVG próprio), músicas/artistas mais tocados, mais
  pedidas, horas de locutor, pedidos aceites/recusados e crescimento da
  biblioteca. Períodos 24h/7d/30d e **exportação CSV** do histórico de
  reprodução (para relatórios de direitos de autor) e dos ouvintes.
- **Página de estado** (admin): API, base de dados, Icecast, cada rádio
  (processo, mount, ouvintes, disco vs quota), uptime, **alertas** (rádio
  em erro/a reiniciar, disco acima de `DISK_ALERT_PERCENT`, BD/Icecast em
  baixo) e registo de **eventos do sistema** (arranques, crashes, restarts,
  backups). `GET /health` público continua mínimo; o detalhado é
  `GET /admin/health` (alias `/health/detailed`), só admin.
- **Segurança:** headers de segurança (CSP fechada na API, nosniff,
  frame-ancestors, HSTS em produção), **CORS restrito** (`CORS_ORIGINS`;
  em produção sem lista = só mesma origem), **rate limiting** global e por
  rota sensível (login, registo, upload, pedidos, chat — `429` com
  `Retry-After`), **bloqueio progressivo de login** por conta/IP
  (`LOGIN_MAX_FAILURES`/`LOGIN_LOCKOUT_MINUTES`, sucesso repõe a contagem),
  política de passwords (8+ com letras e números), sessões JWT curtas com
  **rotação** (`POST /auth/refresh` revoga o token anterior) e **logout**
  com revogação, erros sem detalhes internos e **recusa de arranque em
  produção com segredos por omissão/fracos** (JWT, token interno, admin,
  Icecast, password do Postgres). Contadores em memória: com várias
  instâncias da API, passar rate-limit/revogação para Redis.
- **Backups:** pasta datada com `database.sql` (pg_dump) + pastas das
  rádios (media/capas/configs, sem logs) + `manifest.json`, com rotação
  (`BACKUP_KEEP`). Manual: `npm run backup -w @servidor-radio/api`
  (`-- --list`, `-- --restore <pasta> [--force]`). Automático: serviço
  `backup` do Compose (`docker compose --profile backup up -d backup`,
  pg_dump da mesma versão do Postgres) ou `BACKUP_INTERVAL_HOURS > 0` na API.

### Restauro de um backup

1. Para a API (e o serviço `backup`, se estiver a correr).
2. Base de dados: `psql "$DATABASE_URL" < backups/backup-.../database.sql`
   (numa base vazia/limpa; o dump é SQL simples sem owner).
3. Pastas das rádios:
   `npm run backup -w @servidor-radio/api -- --restore backups/backup-... --force`
   (ou copia `radios/` do backup para `STREAM_DATA_DIR/radios/`).
4. Arranca a stack e confirma na página de estado: rádios no ar, mounts
   e ouvintes. Testa um restauro antes de precisares dele a sério.

### Checklist de produção (VPS)

Guia passo a passo completo: [`docs/GUIA-VPS.md`](docs/GUIA-VPS.md).

- [ ] `.env` com segredos fortes e únicos (a API recusa valores por
      omissão em `NODE_ENV=production`): `JWT_SECRET`, `INTERNAL_TOKEN`,
      `ADMIN_PASSWORD`, passwords Icecast e `POSTGRES_PASSWORD`.
- [ ] `SEED_DEMO=false` depois de testares a rádio demo (recria a API);
      a password do admin é a do `.env` do primeiro arranque (ainda sem
      troca no painel) — guarda-a bem e limita quem tem papel `admin`.
- [ ] HTTPS com reverse proxy (Caddy/nginx/Traefik) à frente do painel e
      da API; `TRUST_PROXY=true` só atrás desse proxy; descomenta o HSTS
      no `infra/docker/nginx.conf`; `CORS_ORIGINS` só se houver origens
      externas legítimas.
- [ ] Portas: expõe 80/443 (painel/API), 8000 (Icecast/ouvintes) e
      8001–8020 (harbor dos locutores). **Não** exponhas Postgres (5432),
      Redis (6379), API direta (3333) nem o telnet de pedidos (18001+,
      só loopback). Firewall a fechar o resto.
- [ ] `STREAM_PUBLIC_BASE_URL` e `HARBOR_PUBLIC_HOST` com o domínio real;
      `ICECAST_HOSTNAME` idem.
- [ ] Backups ligados — um só mecanismo: serviço `backup`
      (`BACKUP_SERVICE_INTERVAL_HOURS`) ou agendamento da API
      (`BACKUP_INTERVAL_HOURS`), não os dois —, cópia fora da VPS e um
      restauro testado.
- [ ] Limites revistos: quotas por cliente (ouvintes/bitrate/disco),
      `ICECAST_MAX_CLIENTS`, rate limits e `DISK_ALERT_PERCENT`.
- [ ] Atualizações: `npm audit` e imagens Docker em dia; monitoriza a
      página de estado/alertas.
- [ ] Comercial: revê planos/preços e tetos de revendedores; define
      `PLATFORM_DOMAIN`, `BILLING_GRACE_DAYS` e, se quiseres lembretes por
      email, `SMTP_*`. Webhooks Stripe/MB WAY só com chaves reais
      (`STRIPE_WEBHOOK_SECRET`/`MBWAY_WEBHOOK_SECRET`).
- [ ] Domínios próprios: o reverse proxy tem de aceitar qualquer Host
      verificado (`server_name _;` já o faz), emitir HTTPS por domínio
      (Let's Encrypt/Caddy faz isto automaticamente) e encaminhar o mount
      do stream (`/<slug>`) para o Icecast na porta 8000 — ou mantém
      `STREAM_PUBLIC_BASE_URL` no domínio da plataforma.

## Comercial, domínios, grelha e PMs (Fase 6)

- **Planos** (admin ou revendedor): preço mensal/anual em **cêntimos
  inteiros**, trial configurável e limites (rádios, ouvintes, bitrate,
  disco, locutores, chat/pedidos, domínio próprio). Atribuir um plano
  aplica os limites às rádios do cliente no servidor; o admin pode ativar
  um **override manual de quotas** (registado em eventos do sistema) que
  ganha aos limites do plano. Planos iniciais criados no seed:
  Experimental (14 dias grátis), Base e Pro — editáveis no painel.
- **Subscrições e faturas:** ciclo `trial → ativa → em atraso (graça) →
  suspensa → cancelada`, com renovação automática de período, faturas por
  período com **numeração sequencial sem buracos** (contador com lock na
  BD), estados pendente/paga/vencida/anulada, pagamentos parciais que
  somam e **registo de pagamento manual** pelo admin/revendedor.
  Suspensão por falta de pagamento pára as rádios do cliente (orquestrador)
  sem apagar dados; o pagamento reativa tudo. Lembretes de vencimento no
  painel e por email se houver SMTP configurado (sem SMTP, só painel —
  nunca falha por falta de email). O cliente vê plano, uso vs limites,
  faturas e histórico em **Plano e faturas**.
- **Revendedores:** papel próprio com carteira de clientes e **teto
  agregado** definido pelo admin (clientes, rádios, ouvintes e disco
  vendidos). Criam clientes e planos próprios dentro do teto, vendem
  subscrições e veem estatísticas/faturas dos seus clientes. Isolamento
  rigoroso: um revendedor não vê nem toca em clientes de outro.
- **Domínios próprios:** planos que o incluam permitem registar um domínio
  por rádio; o sistema gera um token e instruções DNS (TXT
  `_servidor-radio.<domínio>`), verifica por consulta DNS e, depois de
  verificado, a página/stream respondem pelo domínio
  (`GET /public/host/now-playing` resolve pelo Host). Sem domínio, continua
  o slug. HTTPS/Let's Encrypt é do reverse proxy (ver checklist).
- **Grelha de programas:** programas semanais por rádio (dia, horas,
  título, locutor ou playlist AutoDJ, cor) com vista semanal no painel,
  deteção de conflitos (inclui atravessar a meia-noite) e "agora/a seguir"
  na página pública. Com playlist associada, o AutoDJ usa-a nesse horário
  (o orquestrador verifica transições a cada minuto e regenera a fila sem
  derrubar ouvintes).
- **Mensagens privadas:** conversa 1-1 entre utilizadores registados da
  mesma rádio, em tempo real, com histórico, não lidas e bloqueio.
  Convidados não iniciam nem recebem. **Privacidade:** dono/admin/
  moderador não lê PMs por omissão — só acede a uma conversa quando um
  participante a denuncia (⚑), e só a essa conversa.

### Ligar Stripe / MB WAY depois (sem gateway escolhido)

Não há gateway escolhido nem chaves, e nenhuma conta foi criada. A
faturação é **agnóstica de gateway** e funciona já com pagamento manual.
Os webhooks estão prontos: sem segredo configurado respondem `503`
(desativados); com segredo, verificam a assinatura e rejeitam inválidas.

- **Stripe:** cria a conta/produtos no Stripe, configura um webhook para
  `POST /webhooks/stripe` (evento `checkout.session.completed`), define
  `STRIPE_WEBHOOK_SECRET=whsec_…` no `.env` e, ao criar a sessão de
  checkout, passa `metadata.invoiceId=<id da fatura>` e o montante em
  cêntimos. Falta só a criação da sessão de checkout (botão "Pagar")
  quando houver chaves.
- **MB WAY (via Ifthenpay ou similar):** contrato com o gateway,
  `MBWAY_WEBHOOK_SECRET` no `.env` e callback para `POST /webhooks/mbway`
  com JSON `{ invoiceId, amountCents, reference }` e header
  `x-mbway-signature` = HMAC-SHA256 hex do corpo com o segredo
  (confirmar o formato exato com o contrato do gateway). Falta gerar a
  referência/pedido MB WAY quando houver chaves.

> ⚠️ **Nota legal (Portugal):** as faturas deste sistema são documentos
> internos de controlo — **não substituem faturação certificada pela AT**.
> Para vender legalmente é preciso integrar um software de faturação
> certificado (emissão com ATCUD/QR, SAF-T) como passo futuro; os dados
> aqui (numeração sequencial, montantes em cêntimos, períodos) foram
> desenhados para alimentar essa integração.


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
docs/GUIA-VPS.md  guia passo a passo para subir numa VPS
docs/COOLIFY.md   deploy completo num clique no Coolify
docker-compose.coolify.yml  stack pronta para o Coolify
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
| GET/POST | `/radios/:id/tracks` | Biblioteca da rádio (pesquisa/ordenação/duplicados/uso) |
| POST | `/radios/:id/tracks/upload` | Upload múltiplo de músicas (multipart, quota) |
| PATCH/DELETE | `/radios/:id/tracks/:trackId` | Editar tags / apagar faixa |
| POST | `/radios/:id/tracks/:trackId/cover` | Trocar capa da faixa |
| GET | `/public/radios/:slug/covers/:trackId` | Capa pública da faixa |
| GET/POST | `/radios/:id/playlists` | Playlists da rádio |
| PATCH/DELETE | `/radios/:id/playlists/:playlistId` | Editar (regras/predefinida) / apagar |
| PUT | `/radios/:id/playlists/:playlistId/tracks` | Faixas e pesos da playlist |
| GET/POST | `/radios/:id/djs` | Locutores + histórico + dados de ligação |
| PATCH/DELETE | `/radios/:id/djs/:djId` | Editar (ativo/horários) / apagar locutor |
| POST | `/radios/:id/djs/:djId/reset-password` | Repor password do locutor |
| POST | `/internal/dj-auth` | Autenticação harbor Liquidsoap → API (token interno) |
| GET | `/public/radios/:slug/library?q=` | Pesquisa pública na biblioteca |
| GET/POST | `/public/radios/:slug/requests` | Fila de pedidos / pedir música |
| GET/POST | `/public/radios/:slug/chat` | Histórico+presença / enviar (fallback HTTP) |
| GET | `/public/radios/:slug/manifest.webmanifest` | Manifest PWA da rádio |
| WS | `/ws?slug=&name=&token=` | Tempo real: chat, presença, now-playing, pedidos |
| GET | `/radios/:id/requests` | Pedidos no painel (dono/admin/moderador) |
| POST | `/radios/:id/requests/:requestId/accept·reject` | Aceitar/recusar pedido |
| GET | `/radios/:id/chat` | Moderação: mensagens, presença, sanções, definições |
| DELETE | `/radios/:id/chat/messages/:messageId` | Apagar mensagem (moderação) |
| POST/DELETE | `/radios/:id/chat/sanctions[/:sanctionId]` | Silenciar/banir e levantar |
| POST/DELETE | `/radios/:id/chat/moderators[/:userId]` | Atribuir/remover moderador (dono/admin) |
| PATCH | `/radios/:id/settings` | Definições de chat/pedidos da rádio (dono/admin) |
| POST | `/auth/refresh` · `/auth/logout` | Rotação/revogação de sessão |
| GET | `/radios/:id/stats?period=24h\|7d\|30d` | Estatísticas da rádio (dono/admin) |
| GET | `/stats/summary` | Resumo do dashboard (rádios do utilizador) |
| GET | `/admin/stats` | Estatísticas globais (admin) |
| GET | `/radios/:id/stats/export.csv?type=history\|listeners` | CSV histórico/ouvintes |
| GET | `/admin/stats/export.csv` | CSV de todas as rádios (admin) |
| GET | `/admin/health` · `/health/detailed` | Saúde detalhada + alertas (admin) |
| GET | `/admin/events` · `/radios/:id/events` | Eventos do sistema |
| GET/POST/PATCH/DELETE | `/plans[/:id]` | Planos (admin/revendedor) |
| GET/POST | `/subscriptions` · POST `/subscriptions/:id/cancel` | Subscrições |
| GET | `/invoices` · POST `/invoices/:id/pay·void` | Faturas e pagamento manual |
| GET | `/billing/me` · `/billing/users/:id` | Plano, uso, faturas, lembretes |
| POST | `/admin/resellers` · PATCH `/admin/users/:id` | Revendedores, tetos, override |
| GET/POST | `/reseller/clients` · GET `/reseller/usage·stats` | Carteira do revendedor |
| POST | `/webhooks/stripe` · `/webhooks/mbway` | Webhooks de gateway (assinatura) |
| GET/POST/DELETE | `/radios/:id/domains[/:domainId]` · POST `…/verify` | Domínios próprios |
| GET | `/public/host/now-playing` | Rádio pelo domínio verificado (Host) |
| GET/POST/PATCH/DELETE | `/radios/:id/programmes[/:programmeId]` | Grelha de programas |
| GET | `/public/radios/:slug/schedule` | Grelha pública (agora/a seguir) |
| GET/POST | `/radios/:id/pm/conversations·unread·:userId` | Mensagens privadas |
| POST/DELETE | `/radios/:id/pm/:userId/block` | Bloquear/desbloquear PMs |
| POST | `/radios/:id/pm/messages/:messageId/report` · GET `/radios/:id/pm/reports` | Denúncia e moderação de PMs |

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
- **Fase 2 — Painel multi-rádio:** ✅ biblioteca com upload/tags/capas e
  duplicados, playlists/rotação com jingles, locutores com horários e
  histórico (validar a stack numa máquina com Docker)
- **Fase 3 — Página pública + player:** ✅ tempo real (WebSocket com salas
  por rádio, presença e reconexão), histórico, PWA por rádio + Media Session
- **Fase 4 — Chat + pedidos:** ✅ sala estilo xat.com com cargos, emojis,
  menções e moderação (apagar/silenciar/banir/filtro/anti-spam); pedidos
  com regras no servidor, fila em tempo real e encaixe no AutoDJ via
  `request.queue` + telnet local do Liquidsoap (validar com Docker)
- **Fase 5 — Estatísticas e polimento:** ✅ estatísticas por rádio/globais
  com amostragem de ouvintes, gráficos e CSV (histórico para direitos de
  autor), página de estado com alertas e eventos, segurança endurecida
  (headers, CORS, rate limits, bloqueio de login, rotação de sessões,
  segredos obrigatórios em produção) e backups com rotação/restauro
  documentado (validar a stack numa máquina com Docker)
- **Fase 6 — Comercial:** ✅ planos com limites aplicados e override do
  admin, subscrições/faturas com ciclo completo (trial/graça/suspensão/
  reativação) e pagamento manual, webhooks Stripe/MB WAY prontos a ligar
  (sem chaves), revendedores com teto agregado e isolamento, domínios
  próprios com verificação DNS TXT, grelha de programas editável ligada
  ao AutoDJ e mensagens privadas com denúncia/moderação (validar DNS/
  HTTPS reais e a stack numa máquina com Docker)

## Notas

- Nunca coloques segredos no repositório: usa `.env` (ver `.env.example`).
- Os direitos de autor das músicas emitidas são responsabilidade de cada
  cliente/rádio.
