export type UserRole = 'admin' | 'revendedor' | 'cliente' | 'locutor' | 'ouvinte';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  maxRadios: number;
  maxListenersPerRadio: number;
  maxBitrateKbps: number;
  maxDiskMb: number;
  /** Revendedor que gere este cliente (null = direto da plataforma). */
  resellerId: string | null;
  /** Plano da subscrição atual (null = quotas legadas/manuais). */
  planId: string | null;
  /** Override manual do admin: quotas acima ignoram os limites do plano. */
  quotaOverride: boolean;
  quotaOverrideBy: string | null;
  quotaOverrideAt: string | null;
  /** Teto agregado de um revendedor (null para os outros papéis). */
  resellerLimits: ResellerLimits | null;
  createdAt: string;
}

/** Modelos visuais da página pública da rádio (escolhidos no painel). */
export type PageTemplate =
  | 'imersivo'
  | 'classico'
  | 'neon'
  | 'claro'
  | 'pop'
  | 'dance'
  | 'noticias';

export const PAGE_TEMPLATES: readonly PageTemplate[] = [
  'imersivo',
  'classico',
  'neon',
  'claro',
  'pop',
  'dance',
  'noticias',
] as const;

/** Definições de chat/pedidos de uma rádio (editáveis pelo dono no painel). */
export interface RadioSettings {
  /** Modelo visual da página pública. */
  pageTemplate: PageTemplate;
  chatEnabled: boolean;
  /** Anunciar no chat cada música que começa a tocar. */
  chatAnnounceNowPlaying: boolean;
  /** Anunciar no chat quando um pedido toca / locutor entra no ar. */
  chatAnnounceRequests: boolean;
  /** Permitir links nas mensagens de ouvintes/convidados. */
  chatAllowLinks: boolean;
  /** Palavras/frases bloqueadas (substituídas por ***). */
  chatWordFilter: string[];
  /** Dias de retenção do histórico de chat (0 = guardar sempre). */
  chatRetentionDays: number;
  requestsEnabled: boolean;
  /** Exigir conta registada para pedir músicas. */
  requestsRequireAuth: boolean;
  /** Segundos mínimos entre pedidos do mesmo ouvinte/IP. */
  requestCooldownSeconds: number;
  /** Máximo de pedidos por hora por ouvinte/IP. */
  requestMaxPerHour: number;
  /** Não pedir faixa tocada/pedida nos últimos N minutos (0 = sem regra). */
  requestRecentBlockMinutes: number;
}

export const DEFAULT_RADIO_SETTINGS: RadioSettings = {
  pageTemplate: 'imersivo',
  chatEnabled: true,
  chatAnnounceNowPlaying: false,
  chatAnnounceRequests: true,
  chatAllowLinks: false,
  chatWordFilter: [],
  chatRetentionDays: 30,
  requestsEnabled: true,
  requestsRequireAuth: false,
  requestCooldownSeconds: 120,
  requestMaxPerHour: 5,
  requestRecentBlockMinutes: 60,
};

export interface Radio {
  id: string;
  ownerId: string;
  slug: string;
  name: string;
  description: string;
  logoUrl: string | null;
  accentColor: string;
  status: 'active' | 'suspended';
  maxListeners: number;
  bitrateKbps: number;
  diskQuotaMb: number;
  mount: string;
  /** Fuso horário da rádio (horários dos locutores), ex.: Europe/Lisbon. */
  timezone: string;
  /** Se true, locutores podem entrar fora da janela de horário definida. */
  allowDjOutsideSchedule: boolean;
  /** Porta harbor onde o locutor ao vivo liga (atribuída pelo orquestrador). */
  harborPort: number | null;
  /** Estado desejado do stream: false = parado manualmente pelo dono/admin. */
  streamEnabled: boolean;
  isLive: boolean;
  liveDjName: string | null;
  currentTitle: string | null;
  currentArtist: string | null;
  currentCoverUrl: string | null;
  listeners: number;
  /** Chat/pedidos: moderação, regras e anúncios (Fase 3/4). */
  settings: RadioSettings;
  createdAt: string;
  updatedAt: string;
}

export interface NowPlaying {
  radio: Pick<Radio, 'id' | 'slug' | 'name' | 'description' | 'logoUrl' | 'accentColor'>;
  isLive: boolean;
  mode: 'live' | 'autodj';
  djName: string | null;
  title: string | null;
  artist: string | null;
  coverUrl: string | null;
  listeners: number;
  bitrateKbps: number;
  streamUrl: string;
  /** true quando o processo AutoDJ da rádio está a correr. */
  onAir: boolean;
  chatEnabled: boolean;
  requestsEnabled: boolean;
  requestsRequireAuth: boolean;
  /** Modelo visual escolhido para a página pública. */
  pageTemplate: PageTemplate;
}

export type StreamState = 'stopped' | 'starting' | 'running' | 'restarting' | 'error';

/** Estado do processo de streaming (Liquidsoap) de uma rádio. */
export interface RadioStreamStatus {
  radioId: string;
  slug: string;
  state: StreamState;
  pid: number | null;
  startedAt: string | null;
  restartCount: number;
  lastError: string | null;
  mount: string;
  streamUrl: string;
  /** Música atual (webhook Liquidsoap/poll Icecast), para o painel refrescar. */
  currentTitle: string | null;
  currentArtist: string | null;
  isLive: boolean;
  listeners: number;
  /** Dados para o locutor ligar ao vivo (só para dono/admin). */
  harbor: { host: string; port: number | null; mount: string; user: string; password: string } | null;
}

/** Faixa mais tocada da rádio (ranking público, agregado do histórico). */
export interface PublicTopTrack {
  title: string;
  artist: string;
  plays: number;
  coverUrl: string | null;
}

export interface PlayHistoryEntry {
  id: string;
  radioId: string;
  title: string;
  artist: string;
  coverUrl: string | null;
  wasLive: boolean;
  djName: string | null;
  playedAt: string;
}

export interface Track {
  id: string;
  radioId: string;
  title: string;
  artist: string;
  album: string | null;
  coverUrl: string | null;
  /** Caminho da capa guardada, relativo à pasta da rádio (ex.: covers/<id>.jpg). */
  coverPath: string | null;
  /** Nome do ficheiro na pasta media/ da rádio (nunca um caminho do utilizador). */
  filePath: string;
  originalFilename: string | null;
  durationSeconds: number | null;
  /** Tamanho em disco (áudio + capa), para a quota da rádio. */
  sizeBytes: number;
  bitrateKbps: number | null;
  format: string | null;
  /** SHA-256 do ficheiro, para deteção de duplicados. */
  contentHash: string | null;
  createdAt: string;
}

/** Faixa da biblioteca com a marca de duplicado calculada pela API. */
export interface LibraryTrack extends Track {
  isDuplicate: boolean;
  duplicateOf: string | null;
}

export interface LibraryUsage {
  usedBytes: number;
  quotaBytes: number;
  trackCount: number;
}

/** Regras de rotação do AutoDJ para uma playlist. */
export interface RotationRules {
  mode: 'shuffle' | 'sequential';
  /** Em shuffle, faixas com peso maior tocam mais vezes. */
  weighted: boolean;
  /** Não repetir o mesmo artista nas últimas N faixas (0 = sem regra). */
  artistSeparationTracks: number;
  /** Não repetir a mesma faixa nas últimas N faixas (0 = sem regra). */
  trackSeparationTracks: number;
  /** Inserir um jingle a cada N músicas (0 = sem jingles). */
  jingleEveryTracks: number;
  /** Playlist de onde vêm os jingles. */
  jinglePlaylistId: string | null;
}

export const DEFAULT_ROTATION: RotationRules = {
  mode: 'shuffle',
  weighted: true,
  artistSeparationTracks: 3,
  trackSeparationTracks: 10,
  jingleEveryTracks: 0,
  jinglePlaylistId: null,
};

export interface Playlist {
  id: string;
  radioId: string;
  name: string;
  isDefault: boolean;
  /** Playlist de jingles/vinhetas (não é a rotação principal). */
  isJingles: boolean;
  rotation: RotationRules;
  createdAt: string;
  updatedAt: string;
}

export interface PlaylistTrackEntry {
  track: Track;
  position: number;
  weight: number;
}

export interface PlaylistWithTracks extends Playlist {
  tracks: PlaylistTrackEntry[];
}

/** Janela de horário de um locutor. dayOfWeek: 0=domingo … 6=sábado.
 *  endTime <= startTime significa que a janela atravessa a meia-noite. */
export interface DjScheduleWindow {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export interface RadioDj {
  id: string;
  radioId: string;
  /** Utilizador de ligação ao harbor (único por rádio). */
  username: string;
  displayName: string;
  active: boolean;
  /** Janelas permitidas no fuso da rádio. Vazio = sem restrição de horário. */
  schedules: DjScheduleWindow[];
  createdAt: string;
  updatedAt: string;
}

/** Emissão de um locutor (entrada/saída do harbor). */
export interface DjSession {
  id: string;
  radioId: string;
  djId: string | null;
  username: string;
  displayName: string;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
}

export type SongRequestStatus =
  | 'pending'
  | 'queued'
  | 'playing'
  | 'played'
  | 'rejected'
  | 'expired';

export interface SongRequest {
  id: string;
  radioId: string;
  trackId: string | null;
  /** Título/artista denormalizados (a faixa pode ser apagada depois). */
  trackTitle: string | null;
  trackArtist: string | null;
  requestedBy: string;
  /** Conta registada que pediu (null = convidado). */
  requestedByUserId: string | null;
  /** Hash de quem pediu (conta ou IP+nome) para cooldown/limites. */
  requesterKey: string | null;
  dedication: string | null;
  status: SongRequestStatus;
  createdAt: string;
  updatedAt: string;
  playedAt: string | null;
}

/** Cargo no chat da rádio (cor do nome, estilo xat.com). */
export type ChatRole = 'admin' | 'dono' | 'moderador' | 'locutor' | 'ouvinte' | 'convidado';

export interface ChatMessage {
  id: string;
  radioId: string;
  authorName: string;
  authorRole: ChatRole;
  /** Conta registada do autor (null = convidado/sistema). */
  authorId: string | null;
  /** Cor do avatar (iniciais sobre fundo colorido). */
  avatarColor: string;
  body: string;
  /** Mensagem automática (locutor no ar, pedido a tocar, a tocar agora). */
  isSystem: boolean;
  /** Nomes mencionados com @nome (destaque no cliente). */
  mentions: string[];
  /** Apagada pela moderação (corpo substituído, registo mantido). */
  deleted: boolean;
  createdAt: string;
}

/** Moderador de chat atribuído pelo dono da rádio. */
export interface ChatModerator {
  id: string;
  radioId: string;
  userId: string;
  userName: string;
  userEmail: string;
  createdAt: string;
}

/** Silêncio temporário ou banimento de chat (por conta e/ou IP). */
export interface ChatSanction {
  id: string;
  radioId: string;
  kind: 'mute' | 'ban';
  userId: string | null;
  ip: string | null;
  name: string | null;
  reason: string | null;
  /** null = permanente (ban) / até ser levantado. */
  expiresAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

/** Quem está na sala de chat (presença em tempo real). */
export interface ChatPresenceEntry {
  name: string;
  role: ChatRole;
  avatarColor: string;
  userId: string | null;
}

/** Faixa tal como aparece na pesquisa pública de pedidos. */
export interface PublicTrack {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  coverUrl: string | null;
  durationSeconds: number | null;
}

/* ---------- Eventos WebSocket (salas por rádio: /ws?slug=<slug>) ---------- */

export type RealtimeEvent =
  | { type: 'hello'; slug: string; you: ChatPresenceEntry; presence: ChatPresenceEntry[] }
  | { type: 'now-playing'; nowPlaying: NowPlaying }
  | { type: 'chat-history'; messages: ChatMessage[] }
  | { type: 'chat-message'; message: ChatMessage }
  | { type: 'chat-deleted'; messageId: string }
  | { type: 'presence'; presence: ChatPresenceEntry[] }
  | { type: 'requests'; requests: SongRequest[] }
  | { type: 'pm-message'; message: PrivateMessage }
  | { type: 'pm-unread'; unread: number }
  | { type: 'error'; error: string }
  | { type: 'pong' };

export const BITRATE_OPTIONS = [64, 96, 128, 192, 256, 320] as const;
export const RESERVED_SLUGS = ['admin', 'api', 'login', 'radio', 'radios', 'dashboard', 'health'];

/* ---------- Estatísticas, estado e eventos (Fase 5) ---------- */

export type StatsPeriod = '24h' | '7d' | '30d';

/** Amostra periódica de ouvintes de uma rádio (lida do Icecast). */
export interface ListenerSample {
  id: string;
  radioId: string;
  listeners: number;
  sampledAt: string;
}

/** Ponto da série temporal de ouvintes (média e pico do intervalo). */
export interface ListenerSeriesPoint {
  /** Início do intervalo (ISO). */
  t: string;
  avgListeners: number;
  peakListeners: number;
}

export interface TopTrack {
  title: string;
  artist: string;
  plays: number;
}

export interface TopArtist {
  artist: string;
  plays: number;
}

export interface DjHours {
  username: string;
  displayName: string;
  sessions: number;
  seconds: number;
}

/** Estatísticas agregadas de uma rádio (ou de várias, no global do admin). */
export interface RadioStats {
  period: StatsPeriod;
  from: string;
  to: string;
  radioIds: string[];
  currentListeners: number;
  peakListeners: number;
  avgListeners: number;
  /** Horas ouvidas estimadas a partir das amostras. */
  listeningHours: number;
  samples: number;
  series: ListenerSeriesPoint[];
  plays: number;
  topTracks: TopTrack[];
  topArtists: TopArtist[];
  mostRequested: { title: string; artist: string; requests: number }[];
  requests: { total: number; played: number; rejected: number; pending: number };
  djHours: DjHours[];
  library: { tracks: number; addedInPeriod: number; usedBytes: number };
}

/** Evento do sistema (arranques, crashes, restarts, alertas). */
export interface SystemEvent {
  id: string;
  kind: string;
  level: 'info' | 'warn' | 'error';
  radioId: string | null;
  message: string;
  createdAt: string;
}

export interface HealthAlert {
  level: 'warn' | 'error';
  message: string;
  radioId: string | null;
}

/** Relatório de saúde detalhado (só admin). */
export interface HealthReport {
  status: 'ok' | 'degraded';
  time: string;
  uptimeSeconds: number;
  api: { ok: true; store: 'memory' | 'postgres'; nodeVersion: string };
  database: { ok: boolean; error: string | null };
  icecast: {
    enabled: boolean;
    running: boolean;
    pid: number | null;
    restarts: number;
    lastError: string | null;
    reachable: boolean | null;
  };
  disk: { dataDir: string; usedBytes: number; totalBytes: number | null; usedPercent: number | null };
  radios: {
    id: string;
    slug: string;
    name: string;
    state: StreamState;
    mount: string;
    listeners: number;
    isLive: boolean;
    lastError: string | null;
    diskUsedBytes: number;
    diskQuotaBytes: number;
  }[];
  alerts: HealthAlert[];
  recentEvents: SystemEvent[];
}

/* ---------- Comercial: planos, subscrições, faturas (Fase 6) ---------- */
/* Dinheiro SEMPRE em cêntimos inteiros (EUR), nunca floats. */

export interface PlanLimits {
  maxRadios: number;
  maxListenersPerRadio: number;
  maxBitrateKbps: number;
  maxDiskMb: number;
  /** Locutores por rádio. */
  maxDjs: number;
  requestsEnabled: boolean;
  chatEnabled: boolean;
  customDomain: boolean;
}

export interface Plan {
  id: string;
  /** null = plano da plataforma (admin); senão, plano próprio do revendedor. */
  ownerId: string | null;
  name: string;
  description: string;
  priceMonthlyCents: number;
  priceYearlyCents: number;
  /** Dias de trial ao subscrever (0 = sem trial). */
  trialDays: number;
  limits: PlanLimits;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export type SubscriptionStatus = 'trial' | 'active' | 'past_due' | 'suspended' | 'cancelled';
export type BillingCycle = 'monthly' | 'yearly';

export interface Subscription {
  id: string;
  userId: string;
  planId: string;
  /** Quem vendeu: admin ou revendedor (null = auto-registo/plataforma). */
  sellerId: string | null;
  status: SubscriptionStatus;
  billingCycle: BillingCycle;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  trialEndsAt: string | null;
  /** Fim do período de graça em atraso (depois suspende). */
  graceEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  suspendedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type InvoiceStatus = 'pending' | 'paid' | 'overdue' | 'void';

export interface Invoice {
  id: string;
  /** Número sequencial sem buracos (contador transacional na BD). */
  number: number;
  userId: string;
  subscriptionId: string;
  planId: string;
  sellerId: string | null;
  amountCents: number;
  currency: 'EUR';
  status: InvoiceStatus;
  periodStart: string;
  periodEnd: string;
  dueAt: string;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PaymentMethod = 'manual' | 'transferencia' | 'mbway' | 'stripe' | 'outro';

export interface Payment {
  id: string;
  invoiceId: string;
  amountCents: number;
  method: PaymentMethod;
  reference: string | null;
  /** Quem registou (admin/revendedor; null = webhook de gateway). */
  recordedBy: string | null;
  createdAt: string;
}

/** Teto agregado de um revendedor: não pode vender mais do que isto. */
export interface ResellerLimits {
  maxClients: number;
  /** Soma dos maxRadios dos planos vendidos. */
  maxRadios: number;
  /** Soma de (ouvintes/rádio × rádios) dos planos vendidos. */
  maxListenersTotal: number;
  /** Soma de (disco/rádio × rádios) dos planos vendidos, em MB. */
  maxDiskMb: number;
}

export interface ResellerUsage extends ResellerLimits {
  clients: number;
  radiosSold: number;
  listenersSold: number;
  diskSoldMb: number;
}

/** Lembrete comercial no painel (vencimento, trial a acabar, suspensão). */
export interface BillingReminder {
  kind: 'invoice_due' | 'invoice_overdue' | 'trial_ending' | 'suspended' | 'past_due';
  message: string;
  invoiceId: string | null;
  dueAt: string | null;
}

/** Vista comercial do cliente: plano, uso vs limites, faturas, lembretes. */
export interface BillingOverview {
  plan: Plan | null;
  subscription: Subscription | null;
  limits: PlanLimits;
  quotaOverride: boolean;
  usage: { radios: number; diskUsedMb: number; listeners: number };
  invoices: Invoice[];
  payments: Payment[];
  reminders: BillingReminder[];
}

/* ---------- Domínios próprios (Fase 6) ---------- */

export interface RadioDomain {
  id: string;
  radioId: string;
  domain: string;
  /** Token a publicar num registo TXT _servidor-radio.<domínio>. */
  verificationToken: string;
  status: 'pending' | 'verified';
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/* ---------- Grelha de programas (Fase 6) ---------- */

export interface Programme {
  id: string;
  radioId: string;
  /** 0=domingo … 6=sábado, no fuso da rádio. */
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  title: string;
  djId: string | null;
  /** Playlist que o AutoDJ usa durante o programa (null = predefinida). */
  playlistId: string | null;
  color: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProgrammeNowNext {
  now: Programme | null;
  next: Programme | null;
  programmes: Programme[];
}

/* ---------- Mensagens privadas do chat (Fase 6) ---------- */
/*
 * Privacidade: PMs são entre dois utilizadores registados da mesma rádio.
 * Dono/admin/moderador NÃO lê PMs por omissão; só acede a uma conversa
 * quando um participante a denuncia (report), e só a essa conversa.
 * Convidados não iniciam nem recebem PMs (sem conta não há identidade).
 */
export interface PrivateMessage {
  id: string;
  radioId: string;
  fromUserId: string;
  fromName: string;
  toUserId: string;
  toName: string;
  body: string;
  readAt: string | null;
  reportedAt: string | null;
  reportedBy: string | null;
  createdAt: string;
}

export interface PmConversation {
  userId: string;
  name: string;
  unread: number;
  lastMessage: PrivateMessage | null;
}

export interface PmBlock {
  id: string;
  radioId: string;
  userId: string;
  blockedUserId: string;
  createdAt: string;
}


/* ---------- Texto de metadados (Icecast/Liquidsoap) ---------- */
/*
 * O Icecast/Liquidsoap devolve frequentemente títulos com entidades HTML
 * ("Brazilian Latin &#127463;&#127479; x Dembow", "Rock &amp; Roll").
 * Estas funções descodificam e limpam o texto para apresentação — usadas
 * no servidor ao gravar metadados e defensivamente no cliente ao mostrar.
 */
const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  bull: '•', middot: '·', deg: '°', euro: '€', pound: '£', cent: '¢',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä',
  egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü',
  ccedil: 'ç', ntilde: 'ñ', Agrave: 'À', Aacute: 'Á', Acirc: 'Â',
  Atilde: 'Ã', Eacute: 'É', Ecirc: 'Ê', Iacute: 'Í', Oacute: 'Ó',
  Ocirc: 'Ô', Otilde: 'Õ', Uacute: 'Ú', Ccedil: 'Ç', Ntilde: 'Ñ',
};

/** Descodifica entidades HTML numéricas (decimais/hex) e nomeadas comuns. */
export function decodeHtmlEntities(text: string): string {
  let out = text;
  // Até 3 passagens: cobre dupla codificação ("&amp;#127463;").
  for (let pass = 0; pass < 3; pass += 1) {
    const next = out.replace(
      /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g,
      (whole, body: string) => {
        if (body.startsWith('#x') || body.startsWith('#X')) {
          const code = parseInt(body.slice(2), 16);
          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
        }
        if (body.startsWith('#')) {
          const code = parseInt(body.slice(1), 10);
          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
        }
        return NAMED_HTML_ENTITIES[body] ?? whole;
      },
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Limpa texto de faixa para apresentação: descodifica entidades, troca
 * underscores de nomes de ficheiro por espaços e normaliza espaços.
 */
export function cleanDisplayText(text: string | null | undefined): string {
  if (!text) return '';
  return decodeHtmlEntities(text)
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—·|]+|[\s\-–—·|]+$/g, '')
    .trim();
}

const UNKNOWN_ARTISTS = new Set([
  'desconhecido', 'artista desconhecido', 'unknown', 'unknown artist',
  'various artists', 'vários artistas', 'sem artista', 'n/a', '-',
]);

/** Artista apresentável, ou null quando é "Desconhecido"/vazio. */
export function displayArtist(text: string | null | undefined): string | null {
  const cleaned = cleanDisplayText(text);
  if (!cleaned || UNKNOWN_ARTISTS.has(cleaned.toLowerCase())) return null;
  return cleaned;
}
