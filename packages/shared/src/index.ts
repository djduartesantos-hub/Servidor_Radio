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
}

export interface Track {
  id: string;
  radioId: string;
  title: string;
  artist: string;
  album: string | null;
  coverUrl: string | null;
  filePath: string;
  durationSeconds: number | null;
  createdAt: string;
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
