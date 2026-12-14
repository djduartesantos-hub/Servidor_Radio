import type {
  DjSession,
  LibraryTrack,
  LibraryUsage,
  NowPlaying,
  PlaylistWithTracks,
  Radio,
  RadioDj,
  RadioStreamStatus,
  RotationRules,
  Track,
  User,
} from '@servidor-radio/shared';

const BASE = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}` : '/api';

/** Capas da biblioteca vêm como caminho da API; resolve para URL utilizável. */
export function resolveCoverUrl(coverUrl: string | null | undefined): string | null {
  if (!coverUrl) return null;
  if (coverUrl.startsWith('/public/')) return `${BASE}${coverUrl}`;
  return coverUrl;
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
  nowPlaying: (slug: string) => request<NowPlaying>(`/public/radios/${slug}/now-playing`),
  chat: (slug: string) =>
    request<{ messages: { id: string; authorName: string; body: string; createdAt: string }[] }>(
      `/public/radios/${slug}/chat`,
    ),
  sendChat: (slug: string, authorName: string, body: string) =>
    request(`/public/radios/${slug}/chat`, {
      method: 'POST',
      body: JSON.stringify({ authorName, body }),
    }),
  requestSong: (slug: string, requestedBy: string, dedication: string) =>
    request(`/public/radios/${slug}/requests`, {
      method: 'POST',
      body: JSON.stringify({ requestedBy, dedication: dedication || null }),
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
};
