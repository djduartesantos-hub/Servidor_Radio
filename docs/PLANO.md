# Servidor_Radio — Plano do produto

> Painel multi-rádio de alojamento e gestão de rádios online, tipo CentovaCast
> mas moderno e bonito. Decisão do Duarte, 2026-12-14: multi-rádio desde o início.

## Visão

Uma plataforma onde um administrador cria e gere várias rádios (clientes),
cada uma com o seu servidor de streaming, AutoDJ, locutores ao vivo, página
pública com player estilo Spotify, chat estilo xat.com e pedidos musicais —
tudo gerido num painel único, rápido e bonito.

## Papéis

- **Administrador** — dono da plataforma: cria contas/rádios, define limites,
  vê estatísticas globais, gere o servidor.
- **Cliente (dono da rádio)** — gere a sua rádio: músicas, playlists,
  locutores, grelha, página pública, chat.
- **Locutor** — entra ao vivo nos horários permitidos, com credenciais próprias.
- **Ouvinte** — ouve, pede músicas e participa no chat (convidado ou registado).

## Arquitetura proposta

```
                ┌─────────────────────────────────────────────┐
                │              Painel Web (React)             │
                │  admin · cliente · página pública da rádio  │
                └──────────────────┬──────────────────────────┘
                                   │ HTTPS / WebSocket
                ┌──────────────────▼──────────────────────────┐
                │           API (Node + TypeScript)           │
                │ contas · rádios · biblioteca · pedidos ·    │
                │ chat · estatísticas · provisionamento       │
                └───┬──────────────┬───────────────┬──────────┘
                    │              │               │
             ┌──────▼─────┐ ┌──────▼──────┐ ┌──────▼───────────────┐
             │ PostgreSQL │ │ Redis       │ │ Orquestrador         │
             │            │ │ (filas,     │ │ (Docker): por rádio  │
             │            │ │  presença)  │ │  Liquidsoap + mount  │
             └────────────┘ └─────────────┘ │  Icecast             │
                                            └──────┬───────────────┘
                                                   │ stream MP3/AAC
                                            ┌──────▼───────────────┐
                                            │ Ouvintes / players   │
                                            └──────────────────────┘
```

- **Streaming:** Icecast (mount por rádio, ex.: `/radio-x`), bitrates
  configuráveis (64/128/192/320 kbps), limites de ouvintes por plano.
- **AutoDJ:** Liquidsoap por rádio — playlists com rotação e regras
  (não repetir artista/música), jingles, vinhetas horárias, grelha de
  programas, crossfade, normalização de volume.
- **Locutor ao vivo:** entrada "harbor" no Liquidsoap; quando o locutor liga,
  o AutoDJ sai com fade; quando desliga, volta automaticamente. Contas de
  locutor com janelas de horário permitidas.
- **Metadados e capas:** leitura das tags dos ficheiros + enriquecimento
  (MusicBrainz / iTunes) para capa, artista e título — também com locutor
  ao vivo, a partir dos metadados que ele envia.
- **Tempo real:** WebSocket para "a tocar agora", ouvintes online, chat e
  fila de pedidos, sem refresh.
- **Isolamento multi-rádio:** cada rádio com a sua pasta de músicas, quotas
  (disco, ouvintes, bitrate), credenciais de fonte próprias e limites
  aplicados no servidor, não só na interface.

## Módulos

### 1. Painel de administração
- Contas de clientes e rádios: criar, suspender, apagar.
- Planos/limites: ouvintes máximos, bitrate, espaço em disco, nº de locutores.
- Estado do servidor: rádios no ar, ouvintes totais, CPU/disco, logs.
- (Mais tarde) faturação e revendedores.

### 2. Painel da rádio (cliente)
- Dashboard: a tocar agora, ouvintes, próximo programa, pedidos pendentes.
- Biblioteca: upload de músicas (arrastar e largar), pastas, pesquisa,
  edição de tags e capas, deteção de duplicados.
- Playlists e rotação: regras, pesos, horários, jingles e spots.
- Grelha de programas: quem está no ar e quando (AutoDJ ou locutor).
- Locutores: contas, horários, histórico de emissões.
- Definições: nome, logo, cores da página, redes sociais, fuso horário.

### 3. Página pública da rádio
- Player estilo Spotify: capa grande, artista/título, barra "ao vivo",
  volume, qualidade, ouvintes online, histórico das últimas músicas.
- Indicador "AO VIVO" com foto/nome do locutor, ou "AutoDJ".
- Grelha de programas, equipa de locutores, notícias/avisos da rádio.
- URL própria por rádio: `radio.servidor.pt/nome` (depois, domínio próprio).
- Responsiva e instalável (PWA), com Media Session (controlos no telemóvel).

### 4. Chat estilo xat.com
- Sala por rádio, integrada na página pública ao lado do player.
- Avatares, nomes com cores por cargo (dono, moderador, locutor, ouvinte),
  smileys/emojis, menções.
- Moderação: silenciar, expulsar, banir, filtro de palavras, anti-spam.
- Presença em tempo real: quem está na sala e a ouvir.
- (Mais tarde) mensagens privadas e salas extra.

### 5. Pedidos musicais
- Pesquisa na biblioteca da rádio e pedido com dedicatória.
- Regras: cooldown por ouvinte, limite por hora, música já tocada/pedida.
- Fila visível; o AutoDJ encaixa o pedido a seguir (ou o locutor aceita/recusa).
- Notificação no chat: "🎵 Pedido de Maria: ...".

### 6. Estatísticas
- Ouvintes ao longo do tempo, picos, países/cidades, leitores usados.
- Músicas mais tocadas/pedidas, horas de locutor.
- Relatórios exportáveis (útil para licenças de direitos de autor).

## Fases

- **Fase 0 — Fundação:** ✅ monorepo, Docker Compose (API, web, Postgres,
  Redis, Icecast), autenticação e papéis, design system do painel.
- **Fase 1 — Streaming a funcionar:** ✅ código completo com orquestrador
  (criar rádio → provisiona pasta/playlist/script, arranca Liquidsoap +
  mount Icecast, restart com backoff, reconciliação no arranque,
  now-playing real via webhook + estado do Icecast, controlo e logs no
  painel). Falta validar a stack numa máquina com Docker (Icecast/
  Liquidsoap reais a tocar e migration contra Postgres real).
- **Fase 2 — Painel multi-rádio:** ✅ biblioteca com upload (drag&drop,
  progresso, quota de disco no servidor), tags/capas extraídas com
  music-metadata, duplicados assinalados; playlists com pesos, regras de
  rotação (separação de artista/faixa) e jingles refletidos na fila do
  AutoDJ; locutores com contas próprias, janelas de horário no fuso da
  rádio aplicadas na autenticação do harbor, histórico de emissões e
  dados de ligação no painel. Falta validar com Docker (stack real).
- **Fase 3 — Página pública + player Spotify:** ✅ a tocar agora em tempo
  real (WebSocket, salas por rádio, presença, reconexão com backoff),
  histórico das últimas músicas, PWA por rádio (manifest + service worker
  sem cache do stream) e Media Session. Grelha/equipa ficam para quando
  houver dados de programas no painel.
- **Fase 4 — Chat + pedidos:** ✅ sala xat-style (cargos com cor, avatares,
  emojis, menções, presença, mensagens de sistema) com moderação completa
  (apagar, silenciar, banir por conta/IP, filtro de palavras, anti-spam,
  moderadores, retenção) e pedidos com regras no servidor integrados no
  AutoDJ (`request.queue` do Liquidsoap via telnet local, fallback na
  playlist) e anunciados no chat. Falta validar com Docker/Liquidsoap real.
- **Fase 5 — Estatísticas e polimento:** ✅ ouvintes amostrados do Icecast
  com agregações 24h/7d/30d, pico/média/horas ouvidas, tops de músicas/
  artistas/pedidos, horas de locutor, gráficos SVG no painel e CSV
  (histórico para direitos de autor + ouvintes); página de estado (API,
  BD, Icecast, rádios, disco, uptime) com alertas e eventos do sistema;
  segurança (headers, CORS restrito, rate limits, bloqueio progressivo de
  login, política de passwords, rotação/revogação de sessões, recusa de
  segredos fracos em produção); backups pg_dump + pastas das rádios com
  rotação, serviço no Compose e restauro documentado; polimento do painel
  (estatísticas/estado, cartões 24h no dashboard, 404, foco visível,
  skeletons, favicon/título por rádio). Falta validar com Docker/Postgres
  real e subir na VPS.
- **Fase 6 — Comercial:** ✅ planos (preço em cêntimos, trial, limites
  aplicados no servidor, override manual do admin registado), subscrições
  com ciclo trial → ativa → atraso/graça → suspensa (rádios param) →
  pagamento reativa, faturas numeradas sem buracos e pagamento manual;
  faturação agnóstica de gateway com webhooks Stripe/MB WAY prontos a
  ligar quando houver chaves (sem segredo = desativados); revendedores
  com carteira de clientes, teto agregado e isolamento testado; domínios
  próprios com verificação DNS TXT e resolução por Host; grelha de
  programas semanal editável (conflitos detetados, playlist programada no
  AutoDJ, agora/a seguir na página pública); mensagens privadas 1-1 em
  tempo real com bloqueio, não lidas e moderação só após denúncia.
  Por ligar/validar: gateway real (Stripe/MB WAY), faturação certificada
  AT, DNS/HTTPS reais, Docker/Postgres real e apps móveis.

## Decisões em aberto

1. Nome comercial da plataforma (o repositório é Servidor_Radio; o produto
   pode ter outra marca).
2. Onde vai correr: VPS próprio (recomendado para streaming) — tamanho e
   orçamento definem quantas rádios/ouvintes aguenta.
3. Formatos: MP3 chega para começar; AAC/Opus depois.
4. Direitos de autor das músicas: responsabilidade de cada cliente
   (termos de utilização claros desde o início).
