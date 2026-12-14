import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatMessage,
  ChatPresenceEntry,
  NowPlaying,
  PrivateMessage,
  RealtimeEvent,
  SongRequest,
} from '@servidor-radio/shared';
import { api, wsUrl } from './api';

/**
 * Cliente de tempo real da página pública: WebSocket com reconexão
 * automática (backoff), heartbeat aplicacional e fallback HTTP para o
 * estado inicial (now-playing/chat/pedidos) se o WS falhar.
 */
export interface RadioRealtime {
  connected: boolean;
  nowPlaying: NowPlaying | null;
  messages: ChatMessage[];
  presence: ChatPresenceEntry[];
  requests: SongRequest[];
  you: ChatPresenceEntry | null;
  error: string;
  sendChat: (body: string) => void;
  pmMessages: PrivateMessage[];
  pmUnread: number;
  sendPm: (toUserId: string, body: string) => void;
  refreshRequests: () => void;
}

export function useRadioRealtime(slug: string, guestName: string): RadioRealtime {
  const [connected, setConnected] = useState(false);
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [presence, setPresence] = useState<ChatPresenceEntry[]>([]);
  const [requests, setRequests] = useState<SongRequest[]>([]);
  const [you, setYou] = useState<ChatPresenceEntry | null>(null);
  const [error, setError] = useState('');
  const [pmMessages, setPmMessages] = useState<PrivateMessage[]>([]);
  const [pmUnread, setPmUnread] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const nameRef = useRef(guestName);
  nameRef.current = guestName;

  const refreshRequests = useCallback(() => {
    api.publicRequests(slug).then((r) => setRequests(r.requests)).catch(() => undefined);
  }, [slug]);

  useEffect(() => {
    let closed = false;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    // Estado inicial por HTTP (fallback se o WS demorar/falhar).
    api.nowPlaying(slug).then(setNowPlaying).catch((e) =>
      setError(e instanceof Error ? e.message : 'Erro ao carregar a rádio'),
    );
    api.chat(slug).then((r) => {
      setMessages(r.messages);
      setPresence(r.presence ?? []);
    }).catch(() => undefined);
    refreshRequests();

    const connect = () => {
      if (closed) return;
      const token = localStorage.getItem('sr-token');
      const socket = new WebSocket(wsUrl(slug, nameRef.current, token));
      socketRef.current = socket;
      socket.onopen = () => {
        attempt = 0;
        setConnected(true);
        setError('');
        pingTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping' }));
        }, 25000);
      };
      socket.onmessage = (event) => {
        let data: RealtimeEvent;
        try {
          data = JSON.parse(event.data as string) as RealtimeEvent;
        } catch {
          return;
        }
        switch (data.type) {
          case 'hello':
            setYou(data.you);
            setPresence(data.presence);
            break;
          case 'now-playing':
            setNowPlaying(data.nowPlaying);
            break;
          case 'chat-history':
            setMessages(data.messages);
            break;
          case 'chat-message':
            setMessages((prev) =>
              prev.some((m) => m.id === data.message.id) ? prev : [...prev.slice(-99), data.message],
            );
            break;
          case 'chat-deleted':
            setMessages((prev) =>
              prev.map((m) =>
                m.id === data.messageId
                  ? { ...m, deleted: true, body: '🚫 mensagem removida pela moderação' }
                  : m,
              ),
            );
            break;
          case 'presence':
            setPresence(data.presence);
            break;
          case 'requests':
            setRequests(data.requests);
            break;
          case 'pm-message':
            setPmMessages((prev) =>
              prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message],
            );
            break;
          case 'pm-unread':
            setPmUnread(data.unread);
            break;
          case 'error':
            setError(data.error);
            break;
          default:
            break;
        }
      };
      socket.onclose = (event) => {
        setConnected(false);
        if (pingTimer) clearInterval(pingTimer);
        if (closed) return;
        if (event.code === 4003) {
          setError('Foste removido deste chat pela moderação.');
          return;
        }
        // Reconexão com backoff exponencial (1s → 30s) + jitter.
        attempt += 1;
        const delay = Math.min(30000, 1000 * 2 ** (attempt - 1)) + Math.random() * 500;
        reconnectTimer = setTimeout(connect, delay);
      };
      socket.onerror = () => socket.close();
    };
    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      socketRef.current?.close();
      socketRef.current = null;
    };
    // guestName entra na ligação inicial; mudar de nome usa o botão "Entrar".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, refreshRequests]);

  const sendChat = useCallback(
    (body: string) => {
      const socket = socketRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'chat', body }));
      } else {
        // Fallback HTTP enquanto o WS reconecta.
        api
          .sendChat(slug, nameRef.current || 'Convidado', body)
          .then((r) =>
            setMessages((prev) =>
              prev.some((m) => m.id === r.message.id) ? prev : [...prev, r.message],
            ),
          )
          .catch((e) => setError(e instanceof Error ? e.message : 'Erro ao enviar'));
      }
    },
    [slug],
  );

  const sendPm = useCallback((toUserId: string, body: string) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'pm', toUserId, body }));
    }
  }, []);

  return {
    connected,
    pmMessages,
    pmUnread,
    sendPm,
    nowPlaying,
    messages,
    presence,
    requests,
    you,
    error,
    sendChat,
    refreshRequests,
  };
}
