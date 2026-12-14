import type { NowPlaying, Radio, RadioStreamStatus, User } from '@servidor-radio/shared';

const BASE = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}` : '/api';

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
};
