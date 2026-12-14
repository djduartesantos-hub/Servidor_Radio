import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ChatMessage,
  ChatPresenceEntry,
  NowPlaying,
  PrivateMessage,
  Radio,
  RealtimeEvent,
  SongRequest,
} from '@servidor-radio/shared';
import { verifyToken } from './auth.js';
import {
  CommunityError,
  avatarColorFor,
  resolveChatIdentity,
  sanitizeName,
  sendChatMessage,
  type ChatIdentity,
} from './community.js';
import type { Config } from './config.js';
import type { Store } from './store.js';

/**
 * Tempo real (Fase 3/4): WebSocket com a biblioteca `ws` diretamente
 * sobre o servidor HTTP do Fastify — leve, sem acoplar a um plugin e
 * com controlo total de salas/presença/rate-limit.
 *
 * Ligação: GET /ws?slug=<radio>&name=<convidado>&token=<jwt opcional>
 * Cliente -> servidor: {type:'chat', body} · {type:'ping'}
 * Servidor -> cliente: hello, chat-history, chat-message, chat-deleted,
 * now-playing, presence, requests, error, pong (ver RealtimeEvent).
 * O polling HTTP continua como fallback (histórico/now-playing/pedidos).
 */

interface Client {
  socket: WebSocket;
  radioId: string;
  slug: string;
  identity: ChatIdentity;
  ip: string;
  alive: boolean;
  chatTimestamps: number[];
}

export interface RealtimeDeps {
  /** Now-playing atual da rádio (mesma forma do endpoint público). */
  nowPlayingFor: (radio: Radio) => NowPlaying;
  /** Fila de pedidos pública da rádio. */
  requestsFor: (radio: Radio) => Promise<SongRequest[]>;
  /** Envia uma PM (regras em commercial.ts); devolve a mensagem guardada. */
  onPrivateMessage?: (
    radio: Radio,
    identity: ChatIdentity,
    toUserId: string,
    body: string,
  ) => Promise<PrivateMessage>;
  /** PMs não lidas do utilizador nesta rádio. */
  pmUnreadFor?: (radio: Radio, userId: string) => Promise<number>;
}

const clientIp = (req: IncomingMessage): string => {
  const forwarded = req.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0];
  return (first?.trim() || req.socket.remoteAddress || '?').replace(/^::ffff:/, '');
};

export class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private clients = new Set<Client>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private chatByIp = new Map<string, number[]>();

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly deps: RealtimeDeps,
  ) {}

  /** Liga o hub ao servidor HTTP (upgrade em /ws). */
  attach(server: Server): void {
    this.wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      void this.accept(req, url)
        .then((client) => {
          if (!client) {
            socket.destroy();
            return;
          }
          this.wss?.handleUpgrade(req, socket, head, (ws) => {
            client.socket = ws;
            this.register(client);
          });
        })
        .catch(() => socket.destroy());
    });
    const heartbeatMs = this.config.realtime.heartbeatMs;
    if (heartbeatMs > 0) {
      this.heartbeatTimer = setInterval(() => this.heartbeat(), heartbeatMs);
      this.heartbeatTimer.unref?.();
    }
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const client of this.clients) client.socket.terminate();
    this.clients.clear();
    await new Promise<void>((resolvePromise) => {
      if (!this.wss) return resolvePromise();
      this.wss.close(() => resolvePromise());
    });
    this.wss = null;
  }

  /* ---------- ligação ---------- */

  private async accept(req: IncomingMessage, url: URL): Promise<Client | null> {
    const slug = url.searchParams.get('slug') ?? '';
    const radio = await this.store.findRadioBySlug(slug);
    if (!radio || radio.status !== 'active') return null;
    const ip = clientIp(req);
    const fromIp = [...this.clients].filter((c) => c.ip === ip).length;
    if (fromIp >= this.config.realtime.maxConnectionsPerIp) return null;

    const token = url.searchParams.get('token');
    const payload = token ? verifyToken(token, this.config.jwtSecret) : null;
    const user = payload ? await this.store.findUserById(payload.sub) : null;
    const identity = await resolveChatIdentity(
      this.store,
      radio,
      user,
      sanitizeName(url.searchParams.get('name')),
      ip,
    );
    // Banido (conta ou IP) nem entra na sala.
    const ban = await this.store.findActiveSanction(radio.id, 'ban', identity.userId, ip);
    if (ban && identity.role !== 'admin' && identity.role !== 'dono') return null;
    return {
      socket: null as unknown as WebSocket,
      radioId: radio.id,
      slug: radio.slug,
      identity,
      ip,
      alive: true,
      chatTimestamps: [],
    };
  }

  private register(client: Client): void {
    this.clients.add(client);
    const { socket } = client;
    socket.on('pong', () => {
      client.alive = true;
    });
    socket.on('message', (data) => {
      void this.onMessage(client, data.toString()).catch(() => undefined);
    });
    const leave = () => {
      if (this.clients.delete(client)) this.broadcastPresence(client.slug);
    };
    socket.on('close', leave);
    socket.on('error', leave);

    void (async () => {
      const radio = await this.store.findRadioById(client.radioId);
      if (!radio) return;
      this.send(client, {
        type: 'hello',
        slug: client.slug,
        you: this.presenceEntry(client),
        presence: this.presence(client.slug),
      });
      this.send(client, { type: 'now-playing', nowPlaying: this.deps.nowPlayingFor(radio) });
      this.send(client, {
        type: 'chat-history',
        messages: await this.store.listChat(radio.id, 50),
      });
      this.send(client, { type: 'requests', requests: await this.deps.requestsFor(radio) });
      if (client.identity.userId && this.deps.pmUnreadFor) {
        this.send(client, {
          type: 'pm-unread',
          unread: await this.deps.pmUnreadFor(radio, client.identity.userId),
        });
      }
      this.broadcastPresence(client.slug);
    })();
  }

  private async onMessage(client: Client, raw: string): Promise<void> {
    let parsed: { type?: string; body?: string; toUserId?: string };
    try {
      parsed = JSON.parse(raw) as { type?: string; body?: string; toUserId?: string };
    } catch {
      return;
    }
    if (parsed.type === 'ping') {
      this.send(client, { type: 'pong' });
      return;
    }
    if (parsed.type === 'pm') {
      if (typeof parsed.body !== 'string' || typeof parsed.toUserId !== 'string') return;
      if (!this.chatRateOk(client)) {
        this.send(client, { type: 'error', error: 'estás a escrever depressa demais' });
        return;
      }
      const radio = await this.store.findRadioById(client.radioId);
      if (!radio || !this.deps.onPrivateMessage) return;
      try {
        const message = await this.deps.onPrivateMessage(
          radio, client.identity, parsed.toUserId, parsed.body,
        );
        this.send(client, { type: 'pm-message', message });
        this.sendToUser(radio.id, message.toUserId, { type: 'pm-message', message });
        if (this.deps.pmUnreadFor) {
          this.sendToUser(radio.id, message.toUserId, {
            type: 'pm-unread',
            unread: await this.deps.pmUnreadFor(radio, message.toUserId),
          });
        }
      } catch (err) {
        this.send(client, {
          type: 'error',
          error: err instanceof Error ? err.message : 'não foi possível enviar a PM',
        });
      }
      return;
    }
    if (parsed.type !== 'chat' || typeof parsed.body !== 'string') return;
    if (!this.chatRateOk(client)) {
      this.send(client, { type: 'error', error: 'estás a escrever depressa demais' });
      return;
    }
    const radio = await this.store.findRadioById(client.radioId);
    if (!radio) return;
    try {
      // Identidade fresca: cargos/mutes podem ter mudado desde a ligação.
      const user = client.identity.userId
        ? await this.store.findUserById(client.identity.userId)
        : null;
      const identity = await resolveChatIdentity(
        this.store,
        radio,
        user,
        client.identity.name,
        client.ip,
      );
      client.identity = identity;
      const message = await sendChatMessage(this.store, radio, identity, parsed.body);
      this.broadcast(client.slug, { type: 'chat-message', message });
    } catch (err) {
      this.send(client, {
        type: 'error',
        error: err instanceof CommunityError ? err.message : 'não foi possível enviar',
      });
    }
  }

  /** Rate limit de chat por ligação e por IP (flood). */
  private chatRateOk(client: Client): boolean {
    const limit = this.config.realtime.chatMessagesPerMinute;
    if (limit <= 0) return true;
    const cutoff = Date.now() - 60_000;
    client.chatTimestamps = client.chatTimestamps.filter((t) => t > cutoff);
    const byIp = (this.chatByIp.get(client.ip) ?? []).filter((t) => t > cutoff);
    if (client.chatTimestamps.length >= limit || byIp.length >= limit) {
      this.chatByIp.set(client.ip, byIp);
      return false;
    }
    client.chatTimestamps.push(Date.now());
    byIp.push(Date.now());
    this.chatByIp.set(client.ip, byIp);
    return true;
  }

  private heartbeat(): void {
    for (const client of this.clients) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }

  /* ---------- presença e difusão ---------- */

  private presenceEntry(client: Client): ChatPresenceEntry {
    return {
      name: client.identity.name,
      role: client.identity.role,
      avatarColor: avatarColorFor(client.identity.name),
      userId: client.identity.userId,
    };
  }

  presence(slug: string): ChatPresenceEntry[] {
    const seen = new Map<string, ChatPresenceEntry>();
    for (const client of this.clients) {
      if (client.slug !== slug) continue;
      const key = client.identity.userId ?? `${client.identity.name.toLowerCase()}@${client.ip}`;
      seen.set(key, this.presenceEntry(client));
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private broadcastPresence(slug: string): void {
    this.broadcast(slug, { type: 'presence', presence: this.presence(slug) });
  }

  private send(client: Client, event: RealtimeEvent): void {
    if (client.socket.readyState === WebSocket.OPEN) {
      client.socket.send(JSON.stringify(event));
    }
  }

  broadcast(slug: string, event: RealtimeEvent): void {
    for (const client of this.clients) {
      if (client.slug === slug) this.send(client, event);
    }
  }

  /** Entrega um evento só às ligações de um utilizador numa rádio (PMs). */
  sendToUser(radioId: string, userId: string, event: RealtimeEvent): void {
    for (const client of this.clients) {
      if (client.radioId === radioId && client.identity.userId === userId) {
        this.send(client, event);
      }
    }
  }

  broadcastChat(slug: string, message: ChatMessage): void {
    this.broadcast(slug, { type: 'chat-message', message });
  }

  broadcastChatDeleted(slug: string, messageId: string): void {
    this.broadcast(slug, { type: 'chat-deleted', messageId });
  }

  broadcastNowPlaying(radio: Radio): void {
    this.broadcast(radio.slug, {
      type: 'now-playing',
      nowPlaying: this.deps.nowPlayingFor(radio),
    });
  }

  async broadcastRequests(radio: Radio): Promise<void> {
    this.broadcast(radio.slug, {
      type: 'requests',
      requests: await this.deps.requestsFor(radio),
    });
  }

  /** Expulsa ligações de uma conta/IP de uma sala (ban aplicado). */
  kick(radioId: string, userId: string | null, ip: string | null): void {
    for (const client of [...this.clients]) {
      if (client.radioId !== radioId) continue;
      if ((userId && client.identity.userId === userId) || (ip && client.ip === ip)) {
        this.send(client, { type: 'error', error: 'foste removido deste chat pela moderação' });
        client.socket.close(4003, 'banido');
      }
    }
  }

  /** Nº de ligações numa sala (testes/diagnóstico). */
  connectionCount(slug?: string): number {
    return [...this.clients].filter((c) => !slug || c.slug === slug).length;
  }
}
