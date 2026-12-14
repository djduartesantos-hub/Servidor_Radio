import { useCallback, useEffect, useState } from 'react';
import type { ChatPresenceEntry, PmConversation, PrivateMessage, Radio } from '@servidor-radio/shared';
import { api } from '../api';

/**
 * Mensagens privadas (Fase 6): conversa 1-1 entre utilizadores registados
 * da rádio. Convidados não iniciam nem recebem. A moderação só vê uma
 * conversa se um participante a denunciar.
 */
export default function PrivateMessages({
  radio,
  presence,
  liveMessages,
  unread,
}: {
  radio: Radio;
  /** Presença do chat (para iniciar conversa com quem está na sala). */
  presence?: ChatPresenceEntry[];
  /** PMs recebidas em tempo real (página pública). */
  liveMessages?: PrivateMessage[];
  unread?: number;
}) {
  const [conversations, setConversations] = useState<PmConversation[]>([]);
  const [otherId, setOtherId] = useState<string | null>(null);
  const [thread, setThread] = useState<PrivateMessage[]>([]);
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const hasToken = Boolean(localStorage.getItem('sr-token'));

  const loadConversations = useCallback(async () => {
    if (!hasToken) return;
    try {
      setConversations((await api.pmConversations(radio.id)).conversations);
    } catch {
      /* sem sessão válida: a caixa mostra o aviso de login */
    }
  }, [radio.id, hasToken]);

  const loadThread = useCallback(
    async (userId: string) => {
      try {
        setThread((await api.pmThread(radio.id, userId)).messages);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Erro ao abrir a conversa');
      }
    },
    [radio.id],
  );

  useEffect(() => { void loadConversations(); }, [loadConversations, unread]);

  // PMs em tempo real entram na conversa aberta (e refrescam a lista).
  useEffect(() => {
    if (!liveMessages?.length) return;
    const last = liveMessages[liveMessages.length - 1];
    if (otherId && (last.fromUserId === otherId || last.toUserId === otherId)) {
      setThread((prev) => (prev.some((m) => m.id === last.id) ? prev : [...prev, last]));
    }
    void loadConversations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveMessages]);

  if (!hasToken) {
    return (
      <section className="panel-card">
        <h2>✉️ Mensagens privadas</h2>
        <p className="muted">Entra na tua conta para enviar e receber mensagens privadas.</p>
      </section>
    );
  }

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setError('');
    try {
      await fn();
      if (ok) setNotice(ok);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro');
    }
  };

  const startable = (presence ?? []).filter((entry) => entry.userId);

  return (
    <section className="panel-card">
      <h2>✉️ Mensagens privadas{unread ? ` (${unread} por ler)` : ''}</h2>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
      <div className="form-grid">
        <label>
          Conversas
          <select
            value={otherId ?? ''}
            onChange={(e) => {
              setOtherId(e.target.value || null);
              if (e.target.value) void loadThread(e.target.value);
            }}
          >
            <option value="">Escolher…</option>
            {conversations.map((conversation) => (
              <option key={conversation.userId} value={conversation.userId}>
                {conversation.name}
                {conversation.unread ? ` (${conversation.unread} por ler)` : ''}
              </option>
            ))}
          </select>
        </label>
        {startable.length > 0 && (
          <label>
            Nova conversa (na sala)
            <select
              value=""
              onChange={(e) => {
                if (!e.target.value) return;
                setOtherId(e.target.value);
                void loadThread(e.target.value);
              }}
            >
              <option value="">Escolher…</option>
              {startable.map((entry) => (
                <option key={entry.userId} value={entry.userId!}>{entry.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      {otherId && (
        <>
          <div className="chat-messages">
            {thread.length === 0 && <p className="muted">Sem mensagens ainda. Diz olá 👋</p>}
            {thread.map((message) => (
              <p key={message.id} className="chat-line">
                <span>
                  <strong>{message.fromName}</strong>{' '}
                  <span className="muted small">
                    {new Date(message.createdAt).toLocaleTimeString('pt-PT', {
                      hour: '2-digit', minute: '2-digit',
                    })}
                  </span>{' '}
                  {message.body}{' '}
                  <button
                    className="ghost small"
                    title="Denunciar (a moderação passa a poder ver esta conversa)"
                    onClick={() =>
                      void act(
                        () => api.reportPm(radio.id, message.id),
                        'Denúncia registada. A moderação pode agora ver esta conversa.',
                      )
                    }
                  >
                    ⚑
                  </button>
                </span>
              </p>
            ))}
          </div>
          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!body.trim()) return;
              void act(async () => {
                const res = await api.sendPm(radio.id, otherId, body.trim());
                setThread((prev) => [...prev, res.message]);
                setBody('');
                await loadConversations();
              });
            }}
          >
            <input
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Mensagem privada…"
              maxLength={1000}
              aria-label="Mensagem privada"
            />
            <button className="primary" type="submit">Enviar</button>
            <button
              type="button"
              className="ghost"
              onClick={() => void act(() => api.blockPm(radio.id, otherId), 'Utilizador bloqueado.')}
            >
              Bloquear
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => void act(() => api.unblockPm(radio.id, otherId), 'Bloqueio removido.')}
            >
              Desbloquear
            </button>
          </form>
        </>
      )}
      <p className="muted small">
        As PMs são privadas: a moderação só vê uma conversa se um participante a denunciar.
      </p>
    </section>
  );
}
