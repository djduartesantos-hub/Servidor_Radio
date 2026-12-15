import type {
  ChatMessage,
  ChatModerator,
  ChatPresenceEntry,
  ChatSanction,
  HealthReport,
  RadioStats,
  StatsPeriod,
  DjSession,
  LibraryTrack,
  LibraryUsage,
  NowPlaying,
  PlaylistWithTracks,
  PublicTopTrack,
  PublicTrack,
  Radio,
  RadioSettings,
  SongRequest,
  RadioDj,
  RadioStreamStatus,
  RotationRules,
  Track,
  User,
  BillingOverview,
  Invoice,
  Payment,
  Plan,
  PmConversation,
  PrivateMessage,
  Programme,
  ProgrammeNowNext,
  RadioDomain,
  ResellerUsage,
  Subscription,
} from '@servidor-radio/shared';

const BASE = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}` : '/api';

/** Capas da biblioteca vêm como caminho da API; resolve para URL utilizável. */
export function resolveCoverUrl(coverUrl: string | null | undefined): string | null {
  if (!coverUrl) return null;
  if (coverUrl.startsWith('/public/')) return `${BASE}${coverUrl}`;
  return coverUrl;
}

export const API_BASE = BASE;

/** URL do WebSocket de tempo real (mesma origem via /api, ou VITE_API_URL). */
export function wsUrl(slug: string, name: string, token: string | null): string {
  const params = new URLSearchParams({ slug });
  if (name.trim()) params.set('name', name.trim());
  if (token) params.set('token', token);
  if (BASE.startsWith('http')) {
    const url = new URL(BASE);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '/ws';
    url.search = params.toString();
    return url.toString();
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${BASE}/ws?${params.toString()}`;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem('sr-token');
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Erro ${res.status}`);
  return body as T;
}

export interface UploadResult {
  tracks: LibraryTrack[];
  errors: { filename: string; error: string }[];
  usage: LibraryUsage;
}

export interface DjConnection {
  host: string;
  port: number | null;
  mount: string;
  timezone: string;
  allowDjOutsideSchedule: boolean;
}

export const api = {
  logout: () => request('/auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined),
  login: (email: string, password: string) =>
    request<{ token: string; user: User }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  me: () => request<{ user: User }>('/auth/me'),
  radios: () => request<{ radios: Radio[] }>('/radios'),
  createRadio: (input: Record<string, unknown>) =>
    request<{ radio: Radio }>('/radios', { method: 'POST', body: JSON.stringify(input) }),
  updateRadio: (id: string, input: Record<string, unknown>) =>
    request<{ radio: Radio }>(`/radios/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  streamStatus: (id: string) => request<{ stream: RadioStreamStatus }>(`/radios/${id}/stream`),
  streamAction: (id: string, action: 'start' | 'stop' | 'restart') =>
    request<{ radio: Radio; stream: RadioStreamStatus }>(`/radios/${id}/stream/${action}`, {
      method: 'POST',
      body: '{}',
    }),
  streamLogs: (id: string) => request<{ logs: string[] }>(`/radios/${id}/stream/logs?limit=50`),
  streamSkip: (id: string) =>
    request<{ ok: boolean; stream: RadioStreamStatus }>(`/radios/${id}/stream/skip`, {
      method: 'POST',
      body: '{}',
    }),
  nowPlaying: (slug: string) => request<NowPlaying>(`/public/radios/${slug}/now-playing`),
  chat: (slug: string) =>
    request<{ messages: ChatMessage[]; presence: ChatPresenceEntry[] }>(
      `/public/radios/${slug}/chat`,
    ),
  sendChat: (slug: string, authorName: string, body: string) =>
    request<{ message: ChatMessage }>(`/public/radios/${slug}/chat`, {
      method: 'POST',
      body: JSON.stringify({ authorName, body }),
    }),
  publicLibrary: (slug: string, q = '') =>
    request<{ tracks: PublicTrack[] }>(
      `/public/radios/${slug}/library?q=${encodeURIComponent(q)}`,
    ),
  publicRequests: (slug: string) =>
    request<{ requests: SongRequest[] }>(`/public/radios/${slug}/requests`),
  requestSong: (
    slug: string,
    input: { trackId: string | null; requestedBy: string; dedication: string | null },
  ) =>
    request<{ request: SongRequest }>(`/public/radios/${slug}/requests`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  topTracks: (slug: string) =>
    request<{ topTracks: PublicTopTrack[] }>(`/public/radios/${slug}/top-tracks`),
  team: (slug: string) =>
    request<{
      team: {
        displayName: string;
        schedules: { dayOfWeek: number; startTime: string; endTime: string }[];
      }[];
      timezone: string;
    }>(`/public/radios/${slug}/team`),
  history: (slug: string) =>
    request<{
      history: {
        id: string;
        title: string;
        artist: string;
        coverUrl: string | null;
        wasLive: boolean;
        djName: string | null;
        playedAt: string;
      }[];
    }>(`/public/radios/${slug}/history`),

  /* Painel: pedidos, moderação e definições (Fase 3/4) */
  panelRequests: (radioId: string) =>
    request<{ requests: SongRequest[] }>(`/radios/${radioId}/requests`),
  requestAction: (radioId: string, requestId: string, action: 'accept' | 'reject') =>
    request<{ request: SongRequest }>(`/radios/${radioId}/requests/${requestId}/${action}`, {
      method: 'POST',
      body: '{}',
    }),
  panelChat: (radioId: string) =>
    request<{
      messages: ChatMessage[];
      presence: ChatPresenceEntry[];
      moderators: ChatModerator[];
      sanctions: ChatSanction[];
      settings: RadioSettings;
    }>(`/radios/${radioId}/chat`),
  deleteChatMessage: (radioId: string, messageId: string) =>
    request(`/radios/${radioId}/chat/messages/${messageId}`, { method: 'DELETE' }),
  createSanction: (radioId: string, input: Record<string, unknown>) =>
    request<{ sanction: ChatSanction }>(`/radios/${radioId}/chat/sanctions`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteSanction: (radioId: string, sanctionId: string) =>
    request(`/radios/${radioId}/chat/sanctions/${sanctionId}`, { method: 'DELETE' }),
  addModerator: (radioId: string, email: string) =>
    request<{ moderator: ChatModerator }>(`/radios/${radioId}/chat/moderators`, {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  removeModerator: (radioId: string, userId: string) =>
    request(`/radios/${radioId}/chat/moderators/${userId}`, { method: 'DELETE' }),
  updateSettings: (radioId: string, settings: Partial<RadioSettings>) =>
    request<{ radio: Radio; settings: RadioSettings }>(`/radios/${radioId}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(settings),
    }),

  /* Biblioteca */
  tracks: (radioId: string, q = '', sort = 'createdAt', order = 'asc') =>
    request<{ tracks: LibraryTrack[]; usage: LibraryUsage }>(
      `/radios/${radioId}/tracks?q=${encodeURIComponent(q)}&sort=${sort}&order=${order}`,
    ),
  /** Upload múltiplo com progresso (XMLHttpRequest: fetch não reporta upload). */
  uploadTracks: (
    radioId: string,
    files: File[],
    onProgress: (percent: number) => void,
  ): Promise<UploadResult> =>
    new Promise((resolvePromise, reject) => {
      const form = new FormData();
      for (const file of files) form.append('files', file);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${BASE}/radios/${radioId}/tracks/upload`);
      const token = localStorage.getItem('sr-token');
      if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      };
      xhr.onload = () => {
        let body: unknown = {};
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          /* resposta não-JSON */
        }
        const result = body as Partial<UploadResult> & { error?: string };
        if (xhr.status >= 200 && xhr.status < 300) {
          resolvePromise(result as UploadResult);
        } else if (result.errors) {
          // Tudo recusado (quota/formato): devolve os erros por ficheiro.
          resolvePromise(result as UploadResult);
        } else {
          reject(new Error(result.error ?? `Erro ${xhr.status}`));
        }
      };
      xhr.onerror = () => reject(new Error('falha de rede no upload'));
      xhr.send(form);
    }),
  updateTrack: (radioId: string, trackId: string, input: Record<string, unknown>) =>
    request<{ track: Track }>(`/radios/${radioId}/tracks/${trackId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  uploadCover: async (radioId: string, trackId: string, file: File) => {
    const form = new FormData();
    form.append('cover', file);
    const token = localStorage.getItem('sr-token');
    const res = await fetch(`${BASE}/radios/${radioId}/tracks/${trackId}/cover`, {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: form,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((body as { error?: string }).error ?? `Erro ${res.status}`);
    return body as { track: Track };
  },
  deleteTrack: (radioId: string, trackId: string) =>
    request(`/radios/${radioId}/tracks/${trackId}`, { method: 'DELETE' }),

  /* Playlists */
  playlists: (radioId: string) =>
    request<{ playlists: PlaylistWithTracks[] }>(`/radios/${radioId}/playlists`),
  createPlaylist: (radioId: string, input: Record<string, unknown>) =>
    request<{ playlist: PlaylistWithTracks }>(`/radios/${radioId}/playlists`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updatePlaylist: (
    radioId: string,
    playlistId: string,
    input: Partial<{
      name: string;
      isDefault: boolean;
      isJingles: boolean;
      rotation: RotationRules;
    }>,
  ) =>
    request<{ playlist: PlaylistWithTracks }>(`/radios/${radioId}/playlists/${playlistId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deletePlaylist: (radioId: string, playlistId: string) =>
    request(`/radios/${radioId}/playlists/${playlistId}`, { method: 'DELETE' }),
  setPlaylistTracks: (
    radioId: string,
    playlistId: string,
    tracks: { trackId: string; weight: number }[],
  ) =>
    request<{ playlist: PlaylistWithTracks }>(`/radios/${radioId}/playlists/${playlistId}/tracks`, {
      method: 'PUT',
      body: JSON.stringify({ tracks }),
    }),

  /* Locutores */
  djs: (radioId: string) =>
    request<{ djs: RadioDj[]; sessions: DjSession[]; connection: DjConnection }>(
      `/radios/${radioId}/djs`,
    ),
  createDj: (radioId: string, input: Record<string, unknown>) =>
    request<{ dj: RadioDj; connection: DjConnection }>(`/radios/${radioId}/djs`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateDj: (radioId: string, djId: string, input: Record<string, unknown>) =>
    request<{ dj: RadioDj }>(`/radios/${radioId}/djs/${djId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  resetDjPassword: (radioId: string, djId: string, password: string) =>
    request<{ dj: RadioDj; connection: DjConnection }>(
      `/radios/${radioId}/djs/${djId}/reset-password`,
      { method: 'POST', body: JSON.stringify({ password }) },
    ),
  deleteDj: (radioId: string, djId: string) =>
    request(`/radios/${radioId}/djs/${djId}`, { method: 'DELETE' }),
  /* Estatísticas, relatórios e estado (Fase 5) */
  radioStats: (radioId: string, period: StatsPeriod) =>
    request<{ stats: RadioStats }>(`/radios/${radioId}/stats?period=${period}`),
  statsSummary: (period: StatsPeriod) =>
    request<{ stats: RadioStats }>(`/stats/summary?period=${period}`),
  adminStats: (period: StatsPeriod) =>
    request<{ stats: RadioStats; totals: { radios: number; users: number } }>(
      `/admin/stats?period=${period}`,
    ),
  adminHealth: () => request<HealthReport>('/admin/health'),
  /** Descarrega um CSV autenticado (relatórios). */
  downloadCsv: async (path: string, filename: string) => {
    const token = localStorage.getItem('sr-token');
    const res = await fetch(`${BASE}${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error(`Erro ${res.status} ao exportar CSV`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  },

  /* Comercial, domínios, grelha e PMs (Fase 6) */
  plans: () => request<{ plans: Plan[] }>('/plans'),
  createPlan: (input: Record<string, unknown>) =>
    request<{ plan: Plan }>('/plans', { method: 'POST', body: JSON.stringify(input) }),
  updatePlan: (id: string, input: Record<string, unknown>) =>
    request<{ plan: Plan }>(`/plans/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deletePlan: (id: string) => request(`/plans/${id}`, { method: 'DELETE' }),
  subscriptions: () => request<{ subscriptions: Subscription[] }>('/subscriptions'),
  subscribe: (input: Record<string, unknown>) =>
    request<{ subscription: Subscription; invoice: Invoice | null }>('/subscriptions', {
      method: 'POST', body: JSON.stringify(input),
    }),
  cancelSubscription: (id: string, atPeriodEnd: boolean) =>
    request<{ subscription: Subscription }>(`/subscriptions/${id}/cancel`, {
      method: 'POST', body: JSON.stringify({ atPeriodEnd }),
    }),
  invoices: () => request<{ invoices: Invoice[]; payments: Payment[] }>('/invoices'),
  payInvoice: (id: string, input: Record<string, unknown> = {}) =>
    request<{ invoice: Invoice }>(`/invoices/${id}/pay`, {
      method: 'POST', body: JSON.stringify(input),
    }),
  voidInvoice: (id: string) =>
    request<{ invoice: Invoice }>(`/invoices/${id}/void`, { method: 'POST', body: '{}' }),
  billingMe: () => request<{ overview: BillingOverview }>('/billing/me'),
  adminUsers: () => request<{ users: User[] }>('/admin/users'),
  createReseller: (input: Record<string, unknown>) =>
    request<{ user: User }>('/admin/resellers', { method: 'POST', body: JSON.stringify(input) }),
  updateAdminUser: (id: string, input: Record<string, unknown>) =>
    request<{ user: User }>(`/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  resellerClients: () =>
    request<{ clients: User[]; usage: ResellerUsage }>('/reseller/clients'),
  createClient: (input: Record<string, unknown>) =>
    request<{ user: User }>('/reseller/clients', { method: 'POST', body: JSON.stringify(input) }),
  domains: (radioId: string) =>
    request<{ domains: RadioDomain[] }>(`/radios/${radioId}/domains`),
  createDomain: (radioId: string, domain: string) =>
    request<{ domain: RadioDomain; instructions: string }>(`/radios/${radioId}/domains`, {
      method: 'POST', body: JSON.stringify({ domain }),
    }),
  verifyDomain: (radioId: string, domainId: string) =>
    request<{ domain: RadioDomain }>(`/radios/${radioId}/domains/${domainId}/verify`, {
      method: 'POST', body: '{}',
    }),
  deleteDomain: (radioId: string, domainId: string) =>
    request(`/radios/${radioId}/domains/${domainId}`, { method: 'DELETE' }),
  programmes: (radioId: string) =>
    request<{ programmes: Programme[] } & ProgrammeNowNext>(`/radios/${radioId}/programmes`),
  createProgramme: (radioId: string, input: Record<string, unknown>) =>
    request<{ programme: Programme }>(`/radios/${radioId}/programmes`, {
      method: 'POST', body: JSON.stringify(input),
    }),
  updateProgramme: (radioId: string, programmeId: string, input: Record<string, unknown>) =>
    request<{ programme: Programme }>(`/radios/${radioId}/programmes/${programmeId}`, {
      method: 'PATCH', body: JSON.stringify(input),
    }),
  deleteProgramme: (radioId: string, programmeId: string) =>
    request(`/radios/${radioId}/programmes/${programmeId}`, { method: 'DELETE' }),
  schedule: (slug: string) =>
    request<ProgrammeNowNext & { timezone: string; programmes: (Programme & { djName: string | null })[] }>(
      `/public/radios/${slug}/schedule`,
    ),
  pmConversations: (radioId: string) =>
    request<{ conversations: PmConversation[]; unread: number }>(
      `/radios/${radioId}/pm/conversations`,
    ),
  pmThread: (radioId: string, userId: string) =>
    request<{ messages: PrivateMessage[]; other: { id: string; name: string } }>(
      `/radios/${radioId}/pm/${userId}`,
    ),
  sendPm: (radioId: string, userId: string, body: string) =>
    request<{ message: PrivateMessage }>(`/radios/${radioId}/pm/${userId}`, {
      method: 'POST', body: JSON.stringify({ body }),
    }),
  blockPm: (radioId: string, userId: string) =>
    request(`/radios/${radioId}/pm/${userId}/block`, { method: 'POST', body: '{}' }),
  unblockPm: (radioId: string, userId: string) =>
    request(`/radios/${radioId}/pm/${userId}/block`, { method: 'DELETE' }),
  reportPm: (radioId: string, messageId: string) =>
    request(`/radios/${radioId}/pm/messages/${messageId}/report`, { method: 'POST', body: '{}' }),
  pmReports: (radioId: string) =>
    request<{ conversations: { participants: string[]; messages: PrivateMessage[] }[] }>(
      `/radios/${radioId}/pm/reports`,
    ),

};