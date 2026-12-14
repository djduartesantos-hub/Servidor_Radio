export type UserRole = 'admin' | 'cliente' | 'locutor' | 'ouvinte';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  maxRadios: number;
  maxListenersPerRadio: number;
  maxBitrateKbps: number;
  maxDiskMb: number;
  createdAt: string;
}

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
  createdAt: string;
  updatedAt: string;
}

export interface NowPlaying {
  radio: Pick<Radio, 'slug' | 'name' | 'description' | 'logoUrl' | 'accentColor'>;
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
  /** Dados para o locutor ligar ao vivo (só para dono/admin). */
  harbor: { host: string; port: number | null; mount: string; user: string; password: string } | null;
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

export interface SongRequest {
  id: string;
  radioId: string;
  trackId: string | null;
  requestedBy: string;
  dedication: string | null;
  status: 'pending' | 'queued' | 'played' | 'rejected';
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  radioId: string;
  authorName: string;
  authorRole: UserRole;
  body: string;
  createdAt: string;
}

export const BITRATE_OPTIONS = [64, 96, 128, 192, 256, 320] as const;
export const RESERVED_SLUGS = ['admin', 'api', 'login', 'radio', 'radios', 'dashboard', 'health'];
