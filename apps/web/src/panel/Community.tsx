import { useCallback, useEffect, useState } from 'react';
import type {
  ChatMessage,
  ChatModerator,
  ChatPresenceEntry,
  ChatSanction,
  Radio,
  RadioSettings,
  SongRequest,
} from '@servidor-radio/shared';
import { api } from '../api';

const REQUEST_STATUS: Record<SongRequest['status'], string> = {
  pending: '⏳ Pendente',
  queued: '🎵 Na fila',
  playing: '▶️ A tocar',
  played: '✅ Tocado',
  rejected: '🚫 Recusado',
  expired: '⌛ Expirado',
};

/** Painel de pedidos + moderação de chat + definições da rádio. */
export default function Community({
  radio,
  tab,
}: {
  radio: Radio;
  tab: 'pedidos' | 'chat';
}) {
  const [requests, setRequests] = useState<SongRequest[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [presence, setPresence] = useState<ChatPresenceEntry[]>([]);
  const [moderators, setModerators] = useState<ChatModerator[]>([]);
  const [sanctions, setSanctions] = useState<ChatSanction[]>([]);
  const [settings, setSettings] = useState<RadioSettings>(radio.settings);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [moderatorEmail, setModeratorEmail] = useState('');
  const [sanctionIp, setSanctionIp] = useState('');
  const [sanctionKind, setSanctionKind] = useState<'mute' | 'ban'>('ban');
  const [filterText, setFilterText] = useState(radio.settings.chatWordFilter.join(', '));

  const load = useCallback(async () => {
    try {
      const [req, chat] = await Promise.all([api.panelRequests(radio.id), api.panelChat(radio.id)]);
      setRequests(req.requests);
      setMessages(chat.messages);
      setPresence(chat.presence);
      setModerators(chat.moderators);
      setSanctions(chat.sanctions);
      setSettings(chat.settings);
      setFilterText(chat.settings.chatWordFilter.join(', '));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar');
    }
  }, [radio.id]);

  useEffect(() => {
    void load();
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(ok);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro');
    }
  };

  const saveSettings = (patch: Partial<RadioSettings>) =>
    act(async () => {
      const res = await api.updateSettings(radio.id, patch);
      setSettings(res.settings);
    }, 'Definições guardadas.');

  const sanctionFromMessage = (message: ChatMessage, kind: 'mute' | 'ban') =>
    act(
      () =>
        api.createSanction(radio.id, {
          kind,
          userId: message.authorId,
          // Convidado sem conta: sanciona pelo nome fica registado; o ban
          // por IP faz-se com o IP indicado manualmente abaixo.
          ip: message.authorId ? null : undefined,
          name: message.authorName,
          durationMinutes: kind === 'mute' ? 60 : null,
          reason: kind === 'mute' ? 'silenciado pela moderação' : 'banido pela moderação',
        }),
      kind === 'mute' ? `${message.authorName} silenciado por 1h.` : `${message.authorName} banido.`,
    );

  return (
    <section className="panel-card">
      <h2>{tab === 'pedidos' ? '✉ Pedidos musicais' : '💬 Chat e moderação'} — {radio.name}</h2>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      {tab === 'pedidos' && (
        <>
          <div className="settings-grid">
            <label className="check">
              <input
                type="checkbox"
                checked={settings.requestsEnabled}
                onChange={(e) => void saveSettings({ requestsEnabled: e.target.checked })}
              />
              Pedidos ligados
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.requestsRequireAuth}
                onChange={(e) => void saveSettings({ requestsRequireAuth: e.target.checked })}
              />
              Exigir conta registada
            </label>
            <label>
              Cooldown (segundos)
              <input
                type="number"
                min={0}
                value={settings.requestCooldownSeconds}
                onChange={(e) => setSettings({ ...settings, requestCooldownSeconds: Number(e.target.value) })}
                onBlur={() => void saveSettings({ requestCooldownSeconds: settings.requestCooldownSeconds })}
              />
            </label>
            <label>
              Máx. pedidos/hora
              <input
                type="number"
                min={0}
                value={settings.requestMaxPerHour}
                onChange={(e) => setSettings({ ...settings, requestMaxPerHour: Number(e.target.value) })}
                onBlur={() => void saveSettings({ requestMaxPerHour: settings.requestMaxPerHour })}
              />
            </label>
            <label>
              Bloquear repetidas (min)
              <input
                type="number"
                min={0}
                value={settings.requestRecentBlockMinutes}
                onChange={(e) => setSettings({ ...settings, requestRecentBlockMinutes: Number(e.target.value) })}
                onBlur={() => void saveSettings({ requestRecentBlockMinutes: settings.requestRecentBlockMinutes })}
              />
            </label>
          </div>
          <p className="muted small">
            Em AutoDJ os pedidos entram logo na fila e tocam a seguir à música atual.
            Com locutor ao vivo ficam pendentes até aceitares aqui.
          </p>
          {requests.length === 0 && <p className="muted">Sem pedidos ainda.</p>}
          <ul className="request-list">
            {requests.map((request) => (
              <li key={request.id}>
                <span className="request-main">
                  <strong>
                    {request.trackArtist ? `${request.trackArtist} — ${request.trackTitle}` : 'Pedido livre'}
                  </strong>
                  <span className="muted">
                    {' '}· {request.requestedBy}
                    {request.dedication ? ` · “${request.dedication}”` : ''}
                  </span>
                </span>
                <span className="badge autodj">{REQUEST_STATUS[request.status]}</span>
                {(request.status === 'pending' || request.status === 'queued') && (
                  <span className="row-actions">
                    {request.status === 'pending' && (
                      <button
                        onClick={() =>
                          void act(
                            () => api.requestAction(radio.id, request.id, 'accept'),
                            'Pedido aceite e na fila.',
                          )
                        }
                      >
                        Aceitar
                      </button>
                    )}
                    <button
                      onClick={() =>
                        void act(
                          () => api.requestAction(radio.id, request.id, 'reject'),
                          'Pedido recusado.',
                        )
                      }
                    >
                      Recusar
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === 'chat' && (
        <>
          <div className="settings-grid">
            <label className="check">
              <input
                type="checkbox"
                checked={settings.chatEnabled}
                onChange={(e) => void saveSettings({ chatEnabled: e.target.checked })}
              />
              Chat ligado
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.chatAllowLinks}
                onChange={(e) => void saveSettings({ chatAllowLinks: e.target.checked })}
              />
              Permitir links
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.chatAnnounceNowPlaying}
                onChange={(e) => void saveSettings({ chatAnnounceNowPlaying: e.target.checked })}
              />
              Anunciar cada música
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.chatAnnounceRequests}
                onChange={(e) => void saveSettings({ chatAnnounceRequests: e.target.checked })}
              />
              Anunciar pedidos/locutor
            </label>
            <label>
              Retenção do histórico (dias)
              <input
                type="number"
                min={0}
                value={settings.chatRetentionDays}
                onChange={(e) => setSettings({ ...settings, chatRetentionDays: Number(e.target.value) })}
                onBlur={() => void saveSettings({ chatRetentionDays: settings.chatRetentionDays })}
              />
            </label>
          </div>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveSettings({
                chatWordFilter: filterText.split(',').map((w) => w.trim()).filter(Boolean),
              });
            }}
          >
            <input
              placeholder="Palavras bloqueadas, separadas por vírgulas"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
            <button className="primary" type="submit">Guardar filtro</button>
          </form>

          <h3>Na sala agora ({presence.length})</h3>
          <p className="muted">
            {presence.length
              ? presence.map((p) => `${p.name} (${p.role})`).join(' · ')
              : 'Ninguém ligado ao chat.'}
          </p>

          <h3>Mensagens recentes</h3>
          <div className="chat-messages panel-chat">
            {messages.length === 0 && <p className="muted">Sem mensagens.</p>}
            {messages.map((message) => (
              <p key={message.id} className={message.deleted ? 'deleted' : ''}>
                <strong>{message.authorName}</strong>{' '}
                <span className="muted small">({message.authorRole})</span>: {message.body}{' '}
                {!message.deleted && !message.isSystem && (
                  <span className="row-actions inline-actions">
                    <button
                      onClick={() =>
                        void act(
                          () => api.deleteChatMessage(radio.id, message.id),
                          'Mensagem apagada.',
                        )
                      }
                    >
                      Apagar
                    </button>
                    {message.authorId && (
                      <>
                        <button onClick={() => void sanctionFromMessage(message, 'mute')}>
                          Silenciar 1h
                        </button>
                        <button onClick={() => void sanctionFromMessage(message, 'ban')}>
                          Banir
                        </button>
                      </>
                    )}
                  </span>
                )}
              </p>
            ))}
          </div>

          <h3>Moderadores</h3>
          {moderators.length === 0 && <p className="muted">Sem moderadores atribuídos.</p>}
          <ul className="request-list">
            {moderators.map((moderator) => (
              <li key={moderator.id}>
                <span className="request-main">
                  <strong>{moderator.userName}</strong>{' '}
                  <span className="muted">{moderator.userEmail}</span>
                </span>
                <button
                  onClick={() =>
                    void act(
                      () => api.removeModerator(radio.id, moderator.userId),
                      'Moderador removido.',
                    )
                  }
                >
                  Remover
                </button>
              </li>
            ))}
          </ul>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await api.addModerator(radio.id, moderatorEmail.trim());
                setModeratorEmail('');
              }, 'Moderador adicionado.');
            }}
          >
            <input
              type="email"
              placeholder="Email da conta registada do moderador"
              value={moderatorEmail}
              onChange={(e) => setModeratorEmail(e.target.value)}
              required
            />
            <button className="primary" type="submit">Adicionar moderador</button>
          </form>

          <h3>Silêncios e banimentos</h3>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await api.createSanction(radio.id, {
                  kind: sanctionKind,
                  ip: sanctionIp.trim(),
                  durationMinutes: sanctionKind === 'mute' ? 60 : null,
                  reason: 'sanção manual por IP',
                });
                setSanctionIp('');
              }, 'Sanção aplicada ao IP.');
            }}
          >
            <input
              placeholder="IP a sancionar (ex.: 203.0.113.7)"
              value={sanctionIp}
              onChange={(e) => setSanctionIp(e.target.value)}
              required
            />
            <select
              value={sanctionKind}
              onChange={(e) => setSanctionKind(e.target.value as 'mute' | 'ban')}
            >
              <option value="ban">Banir IP</option>
              <option value="mute">Silenciar IP 1h</option>
            </select>
            <button className="primary" type="submit">Aplicar</button>
          </form>
          {sanctions.length === 0 && <p className="muted">Sem sanções.</p>}
          <ul className="request-list">
            {sanctions.map((sanction) => (
              <li key={sanction.id}>
                <span className="request-main">
                  <strong>{sanction.kind === 'mute' ? '🔇 Silêncio' : '🚫 Ban'}</strong>{' '}
                  {sanction.name ?? sanction.userId ?? sanction.ip}
                  <span className="muted">
                    {sanction.reason ? ` · ${sanction.reason}` : ''}
                    {sanction.expiresAt
                      ? ` · até ${new Date(sanction.expiresAt).toLocaleString('pt-PT')}`
                      : ' · permanente'}
                  </span>
                </span>
                <button
                  onClick={() =>
                    void act(
                      () => api.deleteSanction(radio.id, sanction.id),
                      'Sanção levantada.',
                    )
                  }
                >
                  Levantar
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
