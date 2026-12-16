import { useEffect, useRef, useState } from 'react';
import {
  PAGE_TEMPLATES,
  cleanDisplayText,
  displayArtist,
  type PageTemplate,
} from '@servidor-radio/shared';
import type {
  ChatMessage,
  ChatRole,
  NowPlaying,
  PublicTopTrack,
  PublicTrack,
  Radio,
  RadioStreamStatus,
  SongRequest,
  User,
} from '@servidor-radio/shared';
import { API_BASE, api, resolveCoverUrl } from './api';
import { useRadioRealtime } from './realtime';
import Library from './panel/Library';
import Playlists from './panel/Playlists';
import Djs from './panel/Djs';
import Community from './panel/Community';
import Stats from './panel/Stats';
import Status from './panel/Status';
import Commercial from './panel/Commercial';
import { Domains, Schedule } from './panel/ScheduleDomains';
import PrivateMessages from './panel/PrivateMessages';
import RadioSettings from './panel/RadioSettings';
import type { RadioStats } from '@servidor-radio/shared';


/** Ícones SVG inline (traço simples) — identidade sem emojis. */
const ICON_PATHS: Record<string, string> = {
  dashboard: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  biblioteca: 'M9 18V6l10-2v11M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3zm10-3a3 3 0 1 1-3-3 3 3 0 0 1 3 3z',
  playlists: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  locutores: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  pedidos: 'M4 6h16v12H4zM4 7l8 6 8-6',
  chat: 'M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z',
  estatisticas: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  grelha: 'M4 5h16v15H4zM4 10h16M8 3v4M16 3v4',
  dominios: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  mensagens: 'M21 5H3v11h6l3 4 3-4h6z',
  configuracao: 'M4 8h10M18 8h2M4 16h4M12 16h8M14 5v6M8 13v6',
  comercial: 'M3 7h18v11H3zM3 11h18M7 15h4',
  estado: 'M3 12h4l2-6 4 12 2-6h6',
  radio: 'M4 11a8 8 0 0 1 8-8M4 15a4 4 0 0 1 4-4M6 21l3-8M5 21h14M9 13l7-7',
  ouvintes: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H4zM17 14h3v6h-3zM20 20a4 4 0 0 1-4 2h-2',
  plano: 'M12 3l7 4v5c0 5-3 8-7 9-4-1-7-4-7-9V7z',
  pico: 'M3 17l6-6 4 4 8-9M15 6h6v6',
  relogio: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 3',
  disco: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  volume: 'M4 10v4h4l5 4V6l-5 4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
};

function Icon({ name, className = '' }: { name: string; className?: string }) {
  return (
    <svg
      className={`icon ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICON_PATHS[name] ?? ICON_PATHS.radio} />
    </svg>
  );
}

/** Nomes de apresentação dos modelos (ids internos mantêm-se). */
const TEMPLATE_NAMES: Record<PageTemplate, string> = {
  imersivo: 'Estúdio',
  classico: 'Frequência',
  neon: 'Palco',
  claro: 'Revista',
  pop: 'Pop',
  dance: 'Dance',
  noticias: 'Notícias',
};

/** Equalizador decorativo em CSS (barras animadas), sem imagens externas. */
function Equalizer({ bars = 5, className = '' }: { bars?: number; className?: string }) {
  return (
    <span className={`equalizer ${className}`} aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} style={{ animationDelay: `${i * 0.13}s` }} />
      ))}
    </span>
  );
}

function useRoute() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = (to: string) => {
    window.history.pushState(null, '', to);
    setPath(to);
  };
  return { path, navigate };
}

export default function App() {
  const { path, navigate } = useRoute();
  const radioMatch = path.match(/^\/radio\/([a-z0-9-]+)$/);
  if (radioMatch) return <PublicRadio slug={radioMatch[1]} navigate={navigate} />;
  if (path !== '/' && path !== '/painel') {
    return (
      <div className="center-screen">
        <div className="login-card">
          <div className="brand big"><span className="brand-plate">ON AIR</span> Servidor_Radio</div>
          <h1>404 — página não encontrada</h1>
          <p className="muted">O endereço {path} não existe neste painel.</p>
          <button className="primary" onClick={() => navigate('/')}>← Voltar ao painel</button>
        </div>
      </div>
    );
  }
  return <Panel navigate={navigate} />;
}

/* ---------------- Painel ---------------- */

type PanelView =
  | 'dashboard'
  | 'biblioteca'
  | 'playlists'
  | 'locutores'
  | 'pedidos'
  | 'chat'
  | 'estatisticas'
  | 'estado'
  | 'comercial'
  | 'grelha'
  | 'dominios'
  | 'mensagens'
  | 'configuracao';

function Panel({ navigate }: { navigate: (to: string) => void }) {
  const [user, setUser] = useState<User | null>(null);
  const [radios, setRadios] = useState<Radio[]>([]);
  const [view, setView] = useState<PanelView>('dashboard');
  const [selectedRadioId, setSelectedRadioId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<RadioStats | null>(null);

  const load = async () => {
    try {
      const [{ user: me }, { radios: list }] = await Promise.all([api.me(), api.radios()]);
      setUser(me);
      setRadios(list);
      api.statsSummary('24h').then((r) => setSummary(r.stats)).catch(() => undefined);
      setSelectedRadioId((prev) => prev ?? list[0]?.id ?? null);
    } catch {
      localStorage.removeItem('sr-token');
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (localStorage.getItem('sr-token')) void load();
    else setLoading(false);
  }, []);

  // Painel em tempo real: título/ouvintes/estado refrescam sem recarregar
  // a página (o título vem do webhook do Liquidsoap via API).
  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  if (loading) return <div className="center-screen">A carregar…</div>;
  if (!user) return <Login onDone={load} />;

  const selectedRadio = radios.find((r) => r.id === selectedRadioId) ?? radios[0] ?? null;
  const totalListeners = radios.reduce((sum, r) => sum + r.listeners, 0);
  const liveCount = radios.filter((r) => r.isLive).length;

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-plate" aria-hidden="true">ON AIR</span>
          <span className="brand-name">Servidor_Radio<small>consola de broadcast</small></span>
          <Equalizer bars={4} className="brand-eq" />
        </div>
        <nav aria-label="Secções do painel">
          {(
            [
              ['Consola', [['dashboard', 'Dashboard']]],
              [
                'Programação',
                [
                  ['biblioteca', 'Biblioteca'],
                  ['playlists', 'Playlists'],
                  ['locutores', 'Locutores'],
                  ['grelha', 'Grelha'],
                ],
              ],
              [
                'Ouvintes',
                [
                  ['pedidos', 'Pedidos'],
                  ['chat', 'Chat'],
                  ['mensagens', 'Mensagens'],
                ],
              ],
              [
                'Gestão',
                [
                  ['estatisticas', 'Estatísticas'],
                  ['dominios', 'Domínios'],
                  ['configuracao', 'Configuração'],
                  ['comercial', 'Plano e faturas'],
                  ...(user.role === 'admin' ? [['estado', 'Estado do servidor']] : []),
                ],
              ],
            ] as [string, [PanelView, string][]][]
          ).map(([group, items]) => (
            <div className="nav-group" key={group}>
              <span className="nav-eyebrow" aria-hidden="true">{group}</span>
              {items.map(([key, label]) => (
                <a
                  key={key}
                  className={view === key ? 'active' : ''}
                  href="#"
                  aria-current={view === key ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    setView(key);
                  }}
                >
                  <Icon name={key} />
                  <span>{label}</span>
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-user">
          <strong>{user.name}</strong>
          <span>{user.email} · {user.role}</span>
          <button
            className="ghost"
            onClick={() => {
              void api.logout();
              localStorage.removeItem('sr-token');
              setUser(null);
            }}
          >
            Sair
          </button>
        </div>
      </aside>

      <main className="content">
        <header className="content-head">
          <div>
            <p className="content-kicker">Consola · {new Date().toLocaleDateString('pt-PT', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
            <h1>Olá, {user.name.split(' ')[0]}</h1>
            <p>O estado das tuas rádios, em tempo real.</p>
          </div>
        </header>

        <section className="stats">
          <div className="stat stat-violet"><span className="stat-icon" aria-hidden="true"><Icon name="radio" /></span><span>Rádios</span><strong>{radios.length}</strong></div>
          <div className="stat stat-live"><span className="stat-icon stat-icon-live" aria-hidden="true"><span className="live-dot" /></span><span>Em direto agora</span><strong>{liveCount}</strong></div>
          <div className="stat stat-cyan"><span className="stat-icon" aria-hidden="true"><Icon name="ouvintes" /></span><span>Ouvintes</span><strong>{totalListeners}</strong></div>
          <div className="stat stat-green"><span className="stat-icon" aria-hidden="true"><Icon name="plano" /></span><span>Plano</span><strong>{user.maxRadios} rádio(s) · {user.maxBitrateKbps} kbps</strong></div>
          {summary && (
            <>
              <div className="stat stat-amber">
                <span className="stat-icon" aria-hidden="true"><Icon name="pico" /></span>
                <span>Pico de ouvintes (24h)</span>
                <strong>{summary.peakListeners}</strong>
              </div>
              <div className="stat stat-pink">
                <span className="stat-icon" aria-hidden="true"><Icon name="relogio" /></span>
                <span>Horas ouvidas (24h)</span>
                <strong>{String(summary.listeningHours).replace('.', ',')} h</strong>
              </div>
              <div className="stat stat-blue">
                <span className="stat-icon" aria-hidden="true"><Icon name="disco" /></span>
                <span>Músicas tocadas (24h)</span>
                <strong>{summary.plays}</strong>
              </div>
            </>
          )}
        </section>

        {error && <p className="error">{error}</p>}

        {view !== 'dashboard' && view !== 'estado' && view !== 'comercial' && radios.length > 0 && (
          <label className="radio-selector">
            Rádio
            <select
              value={selectedRadioId ?? ''}
              onChange={(e) => setSelectedRadioId(e.target.value)}
            >
              {radios.map((radio) => (
                <option key={radio.id} value={radio.id}>
                  {radio.name} (/{radio.slug})
                </option>
              ))}
            </select>
          </label>
        )}
        {view !== 'dashboard' && view !== 'estado' && view !== 'comercial' && radios.length === 0 && (
          <p className="muted">Cria primeiro uma rádio no Dashboard.</p>
        )}
        {view === 'estatisticas' && (
          <Stats radio={selectedRadio} isAdmin={user.role === 'admin'} />
        )}
        {view === 'estado' && user.role === 'admin' && <Status />}
        {view === 'comercial' && <Commercial user={user} />}
        {view === 'grelha' && selectedRadio && <Schedule radio={selectedRadio} />}
        {view === 'dominios' && selectedRadio && <Domains radio={selectedRadio} />}
        {view === 'mensagens' && selectedRadio && <PrivateMessages radio={selectedRadio} />}
        {view === 'configuracao' && selectedRadio && (
          <RadioSettings radio={selectedRadio} onRadioChanged={load} />
        )}
        {view === 'biblioteca' && selectedRadio && <Library radio={selectedRadio} />}
        {view === 'playlists' && selectedRadio && <Playlists radio={selectedRadio} />}
        {view === 'locutores' && selectedRadio && (
          <Djs radio={selectedRadio} onRadioChanged={load} />
        )}
        {(view === 'pedidos' || view === 'chat') && selectedRadio && (
          <Community radio={selectedRadio} tab={view} />
        )}

        {view === 'dashboard' && (
        <>
        <section id="radios">
          <h2>As tuas rádios</h2>
          {radios.length === 0 && <p className="muted">Ainda não tens rádios. Cria a primeira abaixo.</p>}
          <div className="radio-grid">
            {radios.map((radio) => (
              <article
                key={radio.id}
                className={`radio-card${radio.currentTitle ? ' on-air' : ''}`}
                style={{ ['--radio-accent' as string]: radio.accentColor }}
              >
                <div className="radio-card-top" style={{ background: `linear-gradient(135deg, ${radio.accentColor}, #121212)` }}>
                  {radio.currentCoverUrl || radio.logoUrl ? (
                    <img
                      className="radio-card-cover"
                      src={resolveCoverUrl(radio.currentCoverUrl) ?? radio.logoUrl ?? undefined}
                      alt=""
                    />
                  ) : (
                    <StationCover name={radio.name} className="radio-card-station" />
                  )}
                  <span className={radio.isLive ? 'badge live' : 'badge autodj'}>
                    {radio.isLive ? '● AO VIVO' : 'AutoDJ'}
                  </span>
                  <span
                    className="listeners-pill"
                    title={`${radio.listeners} ouvintes agora`}
                    aria-label={`${radio.listeners} ouvintes agora`}
                  >
                    <Icon name="ouvintes" /> {radio.listeners}
                  </span>
                  {radio.currentTitle && <Equalizer bars={5} className="card-eq" />}
                </div>
                <h3>{radio.name}</h3>
                <p className="muted">{radio.description || 'Sem descrição'}</p>
                <p className="now" title={cleanDisplayText(radio.currentTitle) || undefined}>
                  {cleanDisplayText(radio.currentTitle)
                    ? `${displayArtist(radio.currentArtist) ? `${displayArtist(radio.currentArtist)} — ` : ''}${cleanDisplayText(radio.currentTitle)}`
                    : 'Nada a tocar'}
                </p>
                <div className="radio-meta">
                  <span>{radio.listeners}/{radio.maxListeners} ouvintes</span>
                  <span>{radio.bitrateKbps} kbps</span>
                  <span>/{radio.slug}</span>
                </div>
                <StreamControls radio={radio} />
                <div className="row-actions">
                  <button
                    onClick={() => {
                      setSelectedRadioId(radio.id);
                      setView('biblioteca');
                    }}
                  >
                    Gerir
                  </button>
                  <button onClick={() => navigate(`/radio/${radio.slug}`)}>Página pública →</button>
                </div>
              </article>
            ))}
          </div>
        </section>

        <CreateRadio
          onCreated={(radio) => {
            setRadios((prev) => [...prev, radio]);
            setSelectedRadioId(radio.id);
          }}
          onError={setError}
        />
        </>
        )}
      </main>
    </div>
  );
}

const STREAM_LABEL: Record<RadioStreamStatus['state'], string> = {
  running: 'No ar',
  starting: 'A arrancar',
  restarting: 'A reiniciar',
  stopped: 'Parado',
  error: 'Erro',
};

function StreamControls({ radio }: { radio: Radio }) {
  const [stream, setStream] = useState<RadioStreamStatus | null>(null);
  const [logs, setLogs] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () =>
    api.streamStatus(radio.id).then((r) => setStream(r.stream)).catch(() => undefined);
  useEffect(() => {
    void load();
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radio.id]);

  const act = async (action: 'start' | 'stop' | 'restart') => {
    setBusy(true);
    setError('');
    try {
      const res = await api.streamAction(radio.id, action);
      setStream(res.stream);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro no controlo do stream');
    } finally {
      setBusy(false);
    }
  };

  const toggleLogs = async () => {
    if (logs) {
      setLogs(null);
      return;
    }
    const res = await api.streamLogs(radio.id).catch(() => ({ logs: [] as string[] }));
    setLogs(res.logs);
  };

  if (!stream) return <p className="muted small">Stream: a verificar…</p>;
  return (
    <div className="stream-controls">
      <p className="stream-state">
        <span className={`status-dot state-${stream.state}`} aria-hidden="true" />
        {STREAM_LABEL[stream.state]}
        {stream.restartCount > 0 && <span className="muted"> · {stream.restartCount} reinício(s)</span>}
      </p>
      {stream.lastError && <p className="error small">{stream.lastError}</p>}
      <div className="stream-buttons">
        {stream.state === 'running' || stream.state === 'restarting' ? (
          <button disabled={busy} onClick={() => void act('stop')}>⏹ Parar</button>
        ) : (
          <button disabled={busy} onClick={() => void act('start')}>▶ Arrancar</button>
        )}
        <button disabled={busy} onClick={() => void act('restart')}>↻ Reiniciar</button>
        <button disabled={busy} onClick={() => void toggleLogs()}>{logs ? 'Esconder logs' : 'Logs'}</button>
      </div>
      {error && <p className="error small">{error}</p>}
      {stream.harbor && (
        <p className="muted small harbor-info">
          Locutor ao vivo: {stream.harbor.host}:{stream.harbor.port ?? '—'}{stream.harbor.mount}
          {' '}· user <code>{stream.harbor.user}</code> · password <code>{stream.harbor.password}</code>
        </p>
      )}
      {logs && (
        <pre className="stream-logs">{logs.length ? logs.join('\n') : 'Sem logs ainda.'}</pre>
      )}
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('admin@exemplo.pt');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const { token } = await api.login(email, password);
      localStorage.setItem('sr-token', token);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao entrar');
    }
  };
  return (
    <div className="center-screen login-hero">
      <form className="login-card" onSubmit={submit}>
        <span className="onair-plate" aria-hidden="true">ON AIR</span>
        <div className="brand big">Servidor_Radio</div>
        <p className="login-sub">Porta do estúdio — streaming, AutoDJ, locutores, chat e pedidos.</p>
        <Equalizer bars={9} className="login-eq" />
        <label>
          Email
          <input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label>
          Palavra-passe
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" type="submit">Entrar</button>
        <p className="muted small">Demo local: admin@exemplo.pt com a ADMIN_PASSWORD do .env.</p>
      </form>
    </div>
  );
}

function CreateRadio({
  onCreated,
  onError,
}: {
  onCreated: (r: Radio) => void;
  onError: (msg: string) => void;
}) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [maxListeners, setMaxListeners] = useState(100);
  const [bitrateKbps, setBitrateKbps] = useState(128);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    onError('');
    try {
      const { radio } = await api.createRadio({ name, slug, description, maxListeners, bitrateKbps });
      onCreated(radio);
      setName('');
      setSlug('');
      setDescription('');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Erro ao criar rádio');
    }
  };

  return (
    <section className="panel-card">
      <h2>Criar nova rádio</h2>
      <form className="form-grid" onSubmit={submit}>
        <label>Nome<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Rádio Sol" required /></label>
        <label>
          Slug (URL)
          <input
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
            placeholder="radio-sol"
            required
          />
        </label>
        <label>Descrição<input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Os maiores hits" /></label>
        <label>
          Ouvintes máx.
          <input type="number" min={1} value={maxListeners} onChange={(e) => setMaxListeners(Number(e.target.value))} />
        </label>
        <label>
          Bitrate
          <select value={bitrateKbps} onChange={(e) => setBitrateKbps(Number(e.target.value))}>
            {[64, 96, 128, 192, 256, 320].map((b) => (
              <option key={b} value={b}>{b} kbps</option>
            ))}
          </select>
        </label>
        <button className="primary" type="submit">Criar rádio</button>
      </form>
      <p className="muted small">Ao criar, a rádio ganha mount Icecast próprio (/{slug || 'slug'}) e AutoDJ Liquidsoap gerado a partir destes dados.</p>
    </section>
  );
}

/* ---------------- Página pública da rádio ---------------- */

/* Cores de cargo contidas; o tom exato por tema vive no CSS (.role-*). */
const AVATAR_TONES = [
  '#b3543f', '#8a6d3b', '#5d6d5a', '#4f6272', '#7a5a72',
  '#96613a', '#64707d', '#7d3b34', '#6b7050', '#546a6a',
];
function avatarTone(name: string): string {
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}
function initialOf(text: string): string {
  return (cleanDisplayText(text).match(/[\p{L}\p{N}]/u)?.[0] ?? '♪').toUpperCase();
}

const ROLE_LABEL: Record<ChatRole, string> = {
  admin: 'admin',
  dono: 'dono',
  moderador: 'moderador',
  locutor: 'locutor',
  ouvinte: 'ouvinte',
  convidado: 'convidado',
};

const EMOJIS = ['😀', '😂', '😍', '🔥', '🎵', '🎧', '❤️', '👏', '🙌', '😎', '🥳', '💃', '🕺', '⭐', '👍', '🙏'];

const REQUEST_STATUS_LABEL: Record<SongRequest['status'], string> = {
  pending: 'pendente',
  queued: 'na fila',
  playing: 'a tocar',
  played: 'tocado',
  rejected: 'recusado',
  expired: 'expirado',
};

/** Rótulos das secções por identidade da página pública. */
const SECTION_LABELS: Record<
  PageTemplate,
  { chat: string; requests: string; history: string; team: string; schedule: string; top: string }
> = {
  imersivo: { chat: 'Linha dos ouvintes', requests: 'Pedidos à cabine', history: 'Últimas faixas', team: 'Equipa de estúdio', schedule: 'Grelha de emissão', top: 'Mais tocadas' },
  classico: { chat: 'Conversa com a rádio', requests: 'Peça a sua música', history: 'O que já passou', team: 'As vozes da casa', schedule: 'Programação', top: 'As mais tocadas' },
  neon: { chat: 'A pista fala', requests: 'Pede o próximo tema', history: 'Já bateu', team: 'Quem comanda', schedule: 'Cartaz da semana', top: 'Top da pista' },
  claro: { chat: 'Cartas dos ouvintes', requests: 'Discos pedidos', history: 'Arquivo sonoro', team: 'Redação e vozes', schedule: 'Programação da semana', top: 'Os discos mais tocados' },
  pop: { chat: 'Chat da rádio', requests: 'Pedir música', history: 'Últimas faixas', team: 'Locutores', schedule: 'Programação', top: 'Mais tocadas' },
  dance: { chat: 'Chat da pista', requests: 'Pede o teu tema', history: 'Últimos temas', team: 'DJs e locutores', schedule: 'Programação', top: 'Top dance' },
  noticias: { chat: 'Participação dos ouvintes', requests: 'Pedidos e dedicatórias', history: 'Últimas emissões', team: 'Equipa de antena', schedule: 'Grelha de programas', top: 'Mais ouvidas' },
};

/* ---------- Heroes da página pública: 4 identidades, 4 estruturas ---------- */

interface PublicSchedule {
  now: { title: string; startTime: string; endTime: string } | null;
  next: { title: string; dayOfWeek: number; startTime: string } | null;
  programmes: {
    id: string;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    title: string;
    djName: string | null;
  }[];
}

interface HeroProps {
  now: NowPlaying;
  playing: boolean;
  volume: number;
  connected: boolean;
  onToggle: () => void;
  onVolume: (value: number) => void;
  schedule?: PublicSchedule | null;
  team?: { displayName: string }[];
}

/**
 * Identidade da estação sem fotografia: quando não há logo (nem capa da
 * faixa), a "capa" é tipográfica — nome da rádio em peso forte sobre a
 * cor da estação, com padrão subtil. Usada no hero, painel e barra fixa.
 */
function StationCover({
  name,
  className = '',
  mini = false,
}: {
  name: string;
  className?: string;
  mini?: boolean;
}) {
  const clean = cleanDisplayText(name) || 'Rádio';
  const initials = clean
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');
  return (
    <span className={`station-cover${mini ? ' mini' : ''} ${className}`} aria-hidden="true">
      {mini ? (
        <span className="station-cover-initials">{initials || 'R'}</span>
      ) : (
        <>
          <span className="station-cover-eyebrow">Rádio</span>
          <span className="station-cover-name">{clean}</span>
          <span className="station-cover-rule" />
        </>
      )}
    </span>
  );
}

/**
 * Sinais de vida do hero: ouvintes ao vivo, quem está no ar e estado da
 * reprodução — pílulas com dados reais do now-playing.
 */
function LivePills({ now, playing }: { now: NowPlaying; playing: boolean }) {
  return (
    <span className="live-pills">
      <span className="live-pill listeners" title="Ouvintes ligados agora">
        <Icon name="ouvintes" />
        <strong>{now.listeners}</strong> {now.listeners === 1 ? 'ouvinte' : 'ouvintes'}
      </span>
      <span className={`live-pill mode${now.isLive ? ' is-live' : ''}`}>
        <span className="live-pill-dot" aria-hidden="true" />
        {now.isLive
          ? `Ao vivo${now.djName ? ` com ${cleanDisplayText(now.djName)}` : ''}`
          : 'AutoDJ'}
      </span>
      {playing ? (
        <span className="live-pill playing">
          <Equalizer bars={4} className="pill-eq" /> A ouvir agora
        </span>
      ) : (
        now.onAir && <span className="live-pill onair">A tocar agora</span>
      )}
    </span>
  );
}

function CoverArt({ now, className = '' }: { now: NowPlaying; className?: string }) {
  const cover = resolveCoverUrl(now.coverUrl) ?? now.radio.logoUrl;
  return (
    <div className={`cover ${className}`}>
      {cover ? (
        <>
          {/* Fundo desfocado da própria capa: capas 16:9 preenchem o
              quadrado sem barras pretas (object-fit: cover). */}
          <img className="cover-backdrop" src={cover} alt="" aria-hidden="true" />
          <img className="cover-main" src={cover} alt="Capa da música atual" />
        </>
      ) : (
        <StationCover name={now.radio.name} className="cover-station" />
      )}
    </div>
  );
}

function VolumeControl({ volume, onVolume }: Pick<HeroProps, 'volume' | 'onVolume'>) {
  return (
    <span className="volume-wrap">
      <Icon name="volume" className="volume-icon" />
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={volume}
        onChange={(e) => onVolume(Number(e.target.value))}
        aria-label="Volume"
      />
    </span>
  );
}

function PlayButton({ playing, onToggle, className = '' }: { playing: boolean; onToggle: () => void; className?: string }) {
  return (
    <button className={`play ${className}`} onClick={onToggle} aria-label={playing ? 'Parar' : 'Ouvir'}>
      {playing ? '❚❚' : '▶'}
    </button>
  );
}

function TrackHeading({ now, titleClass = '', artistClass = '' }: { now: NowPlaying; titleClass?: string; artistClass?: string }) {
  const title = cleanDisplayText(now.title);
  const artist = displayArtist(now.artist);
  return (
    <>
      <h1 key={title || 'sem-titulo'} className={`track-title ${titleClass}`} title={title || undefined}>
        {title || 'A tocar agora'}
      </h1>
      {artist && <p className={`artist ${artistClass}`}>{artist}</p>}
    </>
  );
}

/** VU meters de mesa de mistura: segmentos que sobem quando está a tocar. */
function VuMeters({ playing }: { playing: boolean }) {
  return (
    <div className={`vu-meters${playing ? ' active' : ''}`} aria-hidden="true">
      {['L', 'R'].map((channel) => (
        <div className="vu-row" key={channel}>
          <span className="vu-label">{channel}</span>
          <span className="vu-scale">
            {Array.from({ length: 18 }, (_, i) => (
              <i key={i} className={i > 14 ? 'hot' : i > 11 ? 'warm' : ''} style={{ animationDelay: `${(i % 6) * 0.09 + (channel === 'R' ? 0.05 : 0)}s` }} />
            ))}
          </span>
        </div>
      ))}
      <div className="vu-numbers" aria-hidden="true"><span>-20</span><span>-10</span><span>-5</span><span>0</span><span>+3</span></div>
    </div>
  );
}

/** ESTÚDIO — mesa de mistura: módulos, placa ON AIR, VU, faders. */
function HeroEstudio(props: HeroProps) {
  const { now, playing, connected } = props;
  return (
    <section className={`player-card hero hero-estudio${playing ? ' playing' : ''}`}>
      <div className="console-strip">
        <span className="console-brand">
          {now.radio.logoUrl && <img src={now.radio.logoUrl} alt="" />}
          <span>
            <strong>{now.radio.name}</strong>
            {now.radio.description && <small>{now.radio.description}</small>}
          </span>
        </span>
        <span className={`onair-plate${now.isLive || playing ? ' lit' : ''}`} role="status">
          {now.isLive ? `ON AIR${now.djName ? ` · ${cleanDisplayText(now.djName)}` : ''}` : 'AUTO DJ'}
        </span>
      </div>
      <div className="console-grid">
        <div className="console-module cover-module">
          <span className="module-label">Fonte</span>
          <CoverArt now={now} />
        </div>
        <div className="console-module main-module">
          <span className="module-label">A tocar agora</span>
          <TrackHeading now={now} />
          <VuMeters playing={playing} />
          <LivePills now={now} playing={playing} />
          <p className="console-meta">
            {now.bitrateKbps} kbps · {connected ? 'ligação em tempo real' : 'a reconectar…'}
          </p>
        </div>
        <div className="console-module control-module">
          <span className="module-label">Saída principal</span>
          <div className="faders" aria-hidden="true">
            <span className="fader"><i style={{ bottom: '62%' }} /></span>
            <span className="fader"><i style={{ bottom: '44%' }} /></span>
            <span className="fader master"><i style={{ bottom: `${Math.round(props.volume * 82)}%` }} /></span>
          </div>
          <PlayButton {...props} className="play-console" />
          <VolumeControl {...props} />
        </div>
      </div>
    </section>
  );
}

/** Frequência determinística a partir do slug (88–107 MHz). */
function radioFrequency(slug: string): number {
  let hash = 0;
  for (const ch of slug) hash = (hash * 31 + ch.charCodeAt(0)) % 997;
  return 88 + (hash % 190) / 10;
}

/** FREQUÊNCIA — sintonizador FM analógico: mostrador, agulha, botões metálicos. */
function HeroFrequencia(props: HeroProps) {
  const { now, playing, connected } = props;
  const freq = radioFrequency(now.radio.slug);
  const needle = ((freq - 87.5) / (108 - 87.5)) * 100;
  return (
    <section className={`player-card hero hero-frequencia${playing ? ' playing' : ''}`}>
      <div className="tuner-head">
        <span className="tuner-band">FM ESTÉREO</span>
        <strong>{now.radio.name}</strong>
        <span className="tuner-band">PORTUGAL</span>
      </div>
      {now.radio.description && <p className="tuner-desc">{now.radio.description}</p>}
      <div className="tuner-glass" aria-hidden="true">
        <div className="tuner-scale">
          {[88, 92, 96, 100, 104, 108].map((mark) => (
            <span key={mark} style={{ left: `${((mark - 87.5) / 20.5) * 100}%` }}>{mark}</span>
          ))}
        </div>
        <div className="tuner-ticks" />
        <div
          className="tuner-needle"
          style={{ left: `calc(var(--tuner-inset) + (100% - 2 * var(--tuner-inset)) * ${needle / 100})` }}
        />
        <div className="tuner-reflection" />
      </div>
      <div className="tuner-body">
        <CoverArt now={now} className="tuner-cover" />
        <div className="tuner-now">
          <span className="tuner-freq">{freq.toFixed(1).replace('.', ',')} <small>MHz</small></span>
          <TrackHeading now={now} />
          <p className="tuner-meta">
            <LivePills now={now} playing={playing} />
            <span>{now.bitrateKbps} kbps{connected ? '' : ' · a reconectar…'}</span>
          </p>
        </div>
        <div className="tuner-controls">
          <PlayButton {...props} className="play-knob" />
          <VolumeControl {...props} />
          <span className="tuner-knob-label">volume</span>
        </div>
      </div>
    </section>
  );
}

/** PALCO — cartaz de concerto: ticker, tipografia gigante, blocos sólidos. */
function HeroPalco(props: HeroProps) {
  const { now, playing } = props;
  const palcoArtist = displayArtist(now.artist);
  const ticker = `${now.radio.name} — ${now.isLive ? 'AO VIVO' : 'AUTO DJ'} — ${cleanDisplayText(now.title) || 'A tocar agora'}${palcoArtist ? ` · ${palcoArtist}` : ''} — `;
  return (
    <section className={`player-card hero hero-palco${playing ? ' playing' : ''}`}>
      <div className="palco-ticker" aria-hidden="true">
        <div className="palco-ticker-track">
          <span>{ticker.repeat(3)}</span>
          <span>{ticker.repeat(3)}</span>
        </div>
      </div>
      <div className="palco-grid">
        <div className="palco-text">
          <span className="palco-kicker">{now.isLive ? `Ao vivo${now.djName ? ` com ${now.djName}` : ''}` : 'AutoDJ em contínuo'}</span>
          <p className="palco-radio">{now.radio.name}</p>
          <TrackHeading now={now} titleClass="palco-title" artistClass="palco-artist" />
          <div className="palco-controls">
            <PlayButton {...props} className="play-palco" />
            <VolumeControl {...props} />
            <span className="palco-meta">{now.bitrateKbps} kbps</span>
          </div>
          <LivePills now={now} playing={playing} />
        </div>
        <div className="palco-cover-wrap">
          <CoverArt now={now} className="palco-cover" />
          <span className="palco-stamp" aria-hidden="true">{playing ? 'A TOCAR' : 'CARREGA PLAY'}</span>
        </div>
      </div>
      <Equalizer bars={24} className={`palco-eq${playing ? ' active' : ''}`} />
    </section>
  );
}

/** REVISTA — editorial: manchete serifada, filetes, colunas, capitular. */
function HeroRevista(props: HeroProps) {
  const { now, playing, connected } = props;
  const today = new Date().toLocaleDateString('pt-PT', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  return (
    <section className={`player-card hero hero-revista${playing ? ' playing' : ''}`}>
      <div className="revista-dateline">
        <span>{today}</span>
        <span>{now.isLive ? 'Edição ao vivo' : 'Edição contínua'}</span>
        <span>{now.listeners} leitores-ouvintes</span>
      </div>
      <p className="revista-masthead">{now.radio.name}</p>
      <div className="revista-rule" aria-hidden="true" />
      {now.radio.description && <p className="revista-standfirst">{now.radio.description}</p>}
      <div className="revista-article">
        <figure className="revista-figure">
          <CoverArt now={now} className="revista-cover" />
          <figcaption>
            {cleanDisplayText(now.title)
              ? `“${cleanDisplayText(now.title)}”${displayArtist(now.artist) ? `, de ${displayArtist(now.artist)}` : ''}, a soar agora.`
              : 'A emissão decorre.'}
          </figcaption>
        </figure>
        <div className="revista-story">
          <span className="revista-section">{now.isLive ? 'Em direto' : 'Agora a tocar'}</span>
          <TrackHeading now={now} titleClass="revista-headline" artistClass="revista-byline" />
          {(() => {
            const lede = now.isLive
              ? `${cleanDisplayText(now.djName) || 'O locutor'} está ao microfone. Carregue no play e entre na emissão sem sair desta página.`
              : 'O AutoDJ mantém a emissão a correr, faixa após faixa. Carregue no play e ouça sem sair desta página.';
            return (
              <p className="revista-lede">
                <span className="revista-dropcap" aria-hidden="true">{lede.slice(0, 1)}</span>
                {lede.slice(1)}
                {connected ? '' : ' A ligação em tempo real está a ser restabelecida.'}
              </p>
            );
          })()}
          <div className="revista-player">
            <PlayButton {...props} className="play-revista" />
            <span className="revista-player-label">{playing ? 'A ouvir — toque para parar' : 'Ouvir a emissão'}</span>
            <VolumeControl {...props} />
          </div>
          <LivePills now={now} playing={playing} />
          <p className="revista-meta">{now.bitrateKbps} kbps · transmissão contínua</p>
        </div>
      </div>
    </section>
  );
}


/** POP — app de música jovem: capa grande, um acento, listas limpas. */
function HeroPop(props: HeroProps) {
  const { now, playing } = props;
  return (
    <section className={`player-card hero hero-pop${playing ? ' playing' : ''}`}>
      <div className="pop-top">
        <span className="pop-eyebrow">Rádio</span>
        <LivePills now={now} playing={playing} />
      </div>
      <div className="pop-grid">
        <CoverArt now={now} className="pop-cover" />
        <div className="pop-body">
          <p className="pop-radio">{now.radio.name}</p>
          {now.radio.description && <p className="pop-desc">{now.radio.description}</p>}
          <span className="pop-now-label">{now.isLive ? 'Ao vivo agora' : 'A tocar agora'}</span>
          <TrackHeading now={now} titleClass="pop-title" artistClass="pop-artist" />
          <div className="pop-controls">
            <PlayButton {...props} className="play-pop" />
            <a className="pop-secondary" href="#pedidos">
              Pedir música
            </a>
            <VolumeControl {...props} />
          </div>
          <p className="pop-meta">
            {playing ? 'A ouvir em direto' : 'Carrega play para ouvir'} · {now.bitrateKbps} kbps
          </p>
        </div>
      </div>
    </section>
  );
}

/** Waveform decorativa do Dance: barras com alturas fixas, animam a tocar. */
function Waveform({ playing }: { playing: boolean }) {
  const heights = [38, 62, 45, 80, 55, 95, 70, 42, 88, 60, 100, 52, 76, 44, 92, 66, 48, 84, 58, 72, 40, 90, 64, 50];
  return (
    <div className={`dance-wave${playing ? ' active' : ''}`} aria-hidden="true">
      {heights.map((h, i) => (
        <span key={i} style={{ height: `${h}%`, animationDelay: `${(i % 8) * 0.09}s` }} />
      ))}
    </div>
  );
}

/** DANCE — clube noturno utilizável: glow contido, waveform, vidro escuro. */
function HeroDance(props: HeroProps) {
  const { now, playing } = props;
  return (
    <section className={`player-card hero hero-dance${playing ? ' playing' : ''}`}>
      <div className="dance-top">
        <span className="dance-eyebrow">
          {now.isLive ? `Ao vivo${now.djName ? ` · ${cleanDisplayText(now.djName)}` : ''}` : 'Dance · AutoDJ'}
        </span>
        <LivePills now={now} playing={playing} />
      </div>
      <div className="dance-grid">
        <CoverArt now={now} className="dance-cover" />
        <div className="dance-body">
          <p className="dance-radio">{now.radio.name}</p>
          <TrackHeading now={now} titleClass="dance-title" artistClass="dance-artist" />
          <Waveform playing={playing} />
          <div className="dance-controls">
            <PlayButton {...props} className="play-dance" />
            <VolumeControl {...props} />
            <span className="dance-meta">{now.bitrateKbps} kbps · {now.listeners} na pista</span>
          </div>
        </div>
      </div>
    </section>
  );
}

/** NOTÍCIAS — portal talk: masthead, faixa ao vivo, grelha em destaque. */
function HeroNoticias(props: HeroProps) {
  const { now, playing, schedule, team } = props;
  const today = new Date().toLocaleDateString('pt-PT', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  const tickerParts = [
    now.isLive
      ? `Ao vivo${now.djName ? ` com ${cleanDisplayText(now.djName)}` : ''}`
      : 'Emissão contínua',
    schedule?.now ? `Agora: ${schedule.now.title} (${schedule.now.startTime}–${schedule.now.endTime})` : null,
    schedule?.next
      ? `A seguir: ${schedule.next.title} (${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][schedule.next.dayOfWeek]} ${schedule.next.startTime})`
      : null,
    cleanDisplayText(now.title) ? `A tocar: ${cleanDisplayText(now.title)}` : null,
  ].filter(Boolean) as string[];
  const programmes = (schedule?.programmes ?? []).slice(0, 4);
  return (
    <section className={`player-card hero hero-noticias${playing ? ' playing' : ''}`}>
      <div className="noticias-dateline">
        <span>{today}</span>
        <span>{now.listeners} {now.listeners === 1 ? 'ouvinte' : 'ouvintes'} agora</span>
      </div>
      <div className="noticias-masthead">
        {now.radio.logoUrl && <img src={now.radio.logoUrl} alt="" />}
        <div>
          <p className="noticias-name">{now.radio.name}</p>
          {now.radio.description && <p className="noticias-desc">{now.radio.description}</p>}
        </div>
      </div>
      <div className="noticias-livebar" role="status">
        <span className="noticias-live-badge">{now.isLive ? 'AO VIVO' : 'EM EMISSÃO'}</span>
        <span className="noticias-ticker">
          <span className="noticias-ticker-track">
            <span>{tickerParts.join('  ·  ')}</span>
            <span aria-hidden="true">{tickerParts.join('  ·  ')}</span>
          </span>
        </span>
      </div>
      <div className="noticias-grid">
        <div className="noticias-main">
          <span className="noticias-kicker">{now.isLive ? 'Em direto' : 'Agora na emissão'}</span>
          <TrackHeading now={now} titleClass="noticias-title" artistClass="noticias-artist" />
          <div className="noticias-player">
            <PlayButton {...props} className="play-noticias" />
            <span className="noticias-player-label">
              {playing ? 'A ouvir a emissão' : 'Ouvir a emissão'}
            </span>
            <VolumeControl {...props} />
          </div>
          <LivePills now={now} playing={playing} />
        </div>
        <CoverArt now={now} className="noticias-cover" />
      </div>
      {(programmes.length > 0 || (team && team.length > 0)) && (
        <div className="noticias-cards">
          {programmes.map((programme) => (
            <article className="noticias-card" key={programme.id}>
              <span className="noticias-card-time">
                {['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'][programme.dayOfWeek]}{' '}
                {programme.startTime}–{programme.endTime}
              </span>
              <strong>{programme.title}</strong>
              {programme.djName && <span>com {programme.djName}</span>}
            </article>
          ))}
          {programmes.length === 0 &&
            team?.slice(0, 4).map((dj) => (
              <article className="noticias-card" key={dj.displayName}>
                <span className="noticias-card-time">Equipa de antena</span>
                <strong>{dj.displayName}</strong>
              </article>
            ))}
        </div>
      )}
    </section>
  );
}

const HEROES: Record<PageTemplate, (props: HeroProps) => React.ReactElement> = {
  imersivo: HeroEstudio,
  classico: HeroFrequencia,
  neon: HeroPalco,
  claro: HeroRevista,
  pop: HeroPop,
  dance: HeroDance,
  noticias: HeroNoticias,
};

function PublicRadio({ slug, navigate }: { slug: string; navigate: (to: string) => void }) {
  const [name, setName] = useState(() => localStorage.getItem('sr-name') ?? '');
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [team, setTeam] = useState<
    { displayName: string; schedules: { dayOfWeek: number; startTime: string; endTime: string }[] }[]
  >([]);
  const [topTracks, setTopTracks] = useState<PublicTopTrack[]>([]);
  const [history, setHistory] = useState<
    { id: string; title: string; artist: string; coverUrl: string | null; playedAt: string }[]
  >([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const realtime = useRadioRealtime(slug, name);
  const now = realtime.nowPlaying;
  // ?preview=<modelo> força o tema só nesta visita (pré-visualização do
  // dono antes de aplicar); valor inválido é ignorado.
  const previewParam = new URLSearchParams(window.location.search).get('preview');
  const previewTemplate = PAGE_TEMPLATES.includes(previewParam as PageTemplate)
    ? (previewParam as PageTemplate)
    : null;
  const template: PageTemplate = previewTemplate ?? now?.pageTemplate ?? 'imersivo';

  // PWA: manifest por rádio + service worker (shell offline, sem stream).
  useEffect(() => {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = `${API_BASE}/public/radios/${slug}/manifest.webmanifest`;
    document.head.appendChild(link);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
    return () => {
      link.remove();
    };
  }, [slug]);

  useEffect(() => {
    if (!now) return;
    document.title = `${cleanDisplayText(now.title) || now.radio.name} · ${now.radio.name}`;
    const theme = document.querySelector('meta[name="theme-color"]');
    if (theme) theme.setAttribute('content', now.radio.accentColor);
    if (now.radio.logoUrl) {
      let icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!icon) {
        icon = document.createElement('link');
        icon.rel = 'icon';
        document.head.appendChild(icon);
      }
      icon.href = now.radio.logoUrl;
    }
  }, [now]);

  // Histórico: atualiza quando a música muda.
  useEffect(() => {
    api.history(slug).then((r) => setHistory(r.history)).catch(() => undefined);
  }, [slug, now?.title, now?.artist]);

  useEffect(() => {
    api.team(slug).then((r) => setTeam(r.team)).catch(() => undefined);
  }, [slug]);

  // Ranking "Mais tocadas": histórico real agregado pela API.
  useEffect(() => {
    api.topTracks(slug).then((r) => setTopTracks(r.topTracks)).catch(() => undefined);
  }, [slug, now?.title, now?.artist]);

  const [schedule, setSchedule] = useState<PublicSchedule | null>(null);
  useEffect(() => {
    api.schedule(slug).then(setSchedule).catch(() => undefined);
  }, [slug, now?.title]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio || !now) return;
    if (playing) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      setPlaying(false);
    } else {
      audio.src = now.streamUrl;
      audio.volume = volume;
      void audio.play().then(() => setPlaying(true)).catch(() => undefined);
    }
  };

  // Media Session: capa/artista/título no ecrã de bloqueio do telemóvel.
  useEffect(() => {
    if (!now || !('mediaSession' in navigator)) return;
    const artwork = resolveCoverUrl(now.coverUrl) ?? now.radio.logoUrl;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: cleanDisplayText(now.title) || now.radio.name,
      artist: displayArtist(now.artist) ?? (now.isLive ? (cleanDisplayText(now.djName) || 'Ao vivo') : 'AutoDJ'),
      album: now.radio.name,
      artwork: artwork ? [{ src: artwork, sizes: '512x512' }] : [],
    });
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    navigator.mediaSession.setActionHandler('play', () => {
      if (!playing) toggle();
    });
    navigator.mediaSession.setActionHandler('pause', () => {
      if (playing) toggle();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, playing]);

  if (!now) {
    return (
      <div className="center-screen">
        <div className="login-card">
          <h1>{realtime.error ? 'Rádio não encontrada' : 'A sintonizar…'}</h1>
          {realtime.error && <p className="muted">{realtime.error}</p>}
          <button className="primary" onClick={() => navigate('/')}>← Voltar ao painel</button>
        </div>
      </div>
    );
  }

  const Hero = HEROES[template];
  const labels = SECTION_LABELS[template];
  const currentTitleKey = cleanDisplayText(now.title).toLowerCase();
  const currentArtistKey = (displayArtist(now.artist) ?? '').toLowerCase();
  let skippedCurrent = false;
  let lastHistoryKey = '';
  const recentHistory = history.filter((entry) => {
    // Mesma faixa repetida em entradas consecutivas (registos antigos
    // duplicados): mostrar uma só vez.
    const entryKey = `${cleanDisplayText(entry.title).toLowerCase()}|${(displayArtist(entry.artist) ?? '').toLowerCase()}`;
    if (entryKey === lastHistoryKey) return false;
    lastHistoryKey = entryKey;

    if (
      !skippedCurrent &&
      currentTitleKey &&
      cleanDisplayText(entry.title).toLowerCase() === currentTitleKey &&
      (displayArtist(entry.artist) ?? '').toLowerCase() === currentArtistKey
    ) {
      skippedCurrent = true;
      return false;
    }
    return true;
  });
  return (
    <div
      className={`public template-${template}`}
      data-template={template}
      style={{
        ['--accent' as string]: now.radio.accentColor,
        ['--station-accent' as string]: now.radio.accentColor,
      }}
    >
      <button className="ghost back" onClick={() => navigate('/')}>← Painel</button>
      {previewTemplate && (
        <p className="preview-banner" role="status">
          Pré-visualização do modelo <strong>{TEMPLATE_NAMES[previewTemplate]}</strong> — ainda
          não está aplicado a esta rádio.{' '}
          <a href={`/radio/${slug}`}>Ver página atual</a>
        </p>
      )}
      <Hero
        now={now}
        playing={playing}
        volume={volume}
        connected={realtime.connected}
        onToggle={toggle}
        onVolume={(value) => {
          setVolume(value);
          if (audioRef.current) audioRef.current.volume = value;
        }}
        schedule={schedule}
        team={team}
      />
      <audio ref={audioRef} preload="none" />
      <div className={`public-grid layout-${template}`}>
        <section className="info-stack">
        {team.length > 0 && (
          <div className="history sec sec-team">
            <h2>{labels.team}</h2>
            <ul>
              {team.map((dj) => (
                <li key={dj.displayName}>
                  <span
                    className="history-fallback history-initial"
                    style={{ background: avatarTone(dj.displayName) }}
                    aria-hidden="true"
                  >
                    {initialOf(dj.displayName)}
                  </span>
                  <span>
                    <strong>{dj.displayName}</strong>
                    <span className="muted">
                      {dj.schedules.length
                        ? ` · ${dj.schedules
                            .map(
                              (w) =>
                                `${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][w.dayOfWeek]} ${w.startTime}–${w.endTime}`,
                            )
                            .join(' · ')}`
                        : ' · horário flexível'}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {schedule && schedule.programmes.length > 0 && (
          <div className="history sec sec-schedule">
            <h2>{labels.schedule}</h2>
            <p className="muted">
              Agora: <strong>{schedule.now ? schedule.now.title : 'AutoDJ'}</strong>
              {schedule.next && (
                <> · A seguir: <strong>{schedule.next.title}</strong> (
                  {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][schedule.next.dayOfWeek]}{' '}
                  {schedule.next.startTime})</>
              )}
            </p>
            <ul>
              {schedule.programmes.map((programme) => (
                <li key={programme.id}>
                  <span className="history-fallback history-initial programme-initial" aria-hidden="true">
                    {initialOf(programme.title)}
                  </span>
                  <span>
                    <strong>{programme.title}</strong>
                    <span className="muted">
                      {' '}· {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][programme.dayOfWeek]}{' '}
                      {programme.startTime}–{programme.endTime}
                      {programme.djName ? ` · ${programme.djName}` : ''}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {recentHistory.length === 0 && (
          <div className="history sec sec-history">
            <h2>{labels.history}</h2>
            <p className="muted empty-state">
              Ainda não há faixas anteriores nesta sessão — o que tocar a seguir
              fica registado aqui.
            </p>
          </div>
        )}
        {recentHistory.length > 0 && (
          <div className="history sec sec-history">
            <h2>{labels.history}</h2>
            <ul>
              {recentHistory.slice(0, 5).map((entry) => (
                <li key={entry.id}>
                  {resolveCoverUrl(entry.coverUrl) ? (
                    <img src={resolveCoverUrl(entry.coverUrl)!} alt="" />
                  ) : (
                    <span
                      className="history-fallback history-initial"
                      style={{ background: avatarTone(entry.title) }}
                      aria-hidden="true"
                    >
                      {initialOf(entry.title)}
                    </span>
                  )}
                  <span className="history-text">
                    <strong title={cleanDisplayText(entry.title)}>{cleanDisplayText(entry.title)}</strong>
                    {displayArtist(entry.artist) && (
                      <span className="muted" title={displayArtist(entry.artist)!}>
                        {' '}· {displayArtist(entry.artist)}
                      </span>
                    )}
                  </span>
                  <span className="muted small history-time">
                    {new Date(entry.playedAt).toLocaleTimeString('pt-PT', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="history top-tracks sec sec-top">
          <h2>{labels.top}</h2>
          {topTracks.length === 0 ? (
            <p className="muted empty-state">
              O ranking nasce do que a rádio toca — assim que houver
              reproduções registadas, as faixas mais tocadas aparecem aqui.
            </p>
          ) : (
            <ol className="top-list-public">
              {topTracks.slice(0, 5).map((track, index) => {
                return (
                  <li key={`${track.artist}|${track.title}`}>
                    <span className="top-rank" aria-hidden="true">{index + 1}</span>
                    {resolveCoverUrl(track.coverUrl) ? (
                      <img src={resolveCoverUrl(track.coverUrl)!} alt="" />
                    ) : (
                      <span
                        className="history-fallback history-initial"
                        style={{ background: avatarTone(track.title) }}
                        aria-hidden="true"
                      >
                        {initialOf(track.title)}
                      </span>
                    )}
                    <span className="top-text">
                      <strong title={cleanDisplayText(track.title)}>
                        {cleanDisplayText(track.title)}
                      </strong>
                      {displayArtist(track.artist) && (
                        <span className="muted" title={displayArtist(track.artist)!}>
                          {displayArtist(track.artist)}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
        </section>

        <aside className="side-stack">
          <ChatBox
            slug={slug}
            name={name}
            setName={(value) => {
              setName(value);
              localStorage.setItem('sr-name', value);
            }}
            realtime={realtime}
            chatEnabled={now.chatEnabled}
            heading={labels.chat}
          />
          <div className="sec sec-pm">
          <PrivateMessages
            radio={{ id: now.radio.id, slug } as Radio}
            presence={realtime.presence}
            liveMessages={realtime.pmMessages}
            unread={realtime.pmUnread}
          />
          </div>
          <RequestBox
            slug={slug}
            name={name}
            realtime={realtime}
            requestsEnabled={now.requestsEnabled}
            requireAuth={now.requestsRequireAuth}
            heading={labels.requests}
          />
        </aside>
      </div>
      <div className="sticky-player" role="region" aria-label="Player">
        <span className="sticky-cover" aria-hidden="true">
          {resolveCoverUrl(now.coverUrl) ?? now.radio.logoUrl ? (
            <img src={(resolveCoverUrl(now.coverUrl) ?? now.radio.logoUrl)!} alt="" />
          ) : (
            <StationCover name={now.radio.name} mini />
          )}
        </span>
        <span className="sticky-text">
          <strong>{now.radio.name}</strong>
          <span>
            {cleanDisplayText(now.title) || 'A tocar agora'}
            {displayArtist(now.artist) ? ` · ${displayArtist(now.artist)}` : ''}
          </span>
        </span>
        <span
          className="listeners-pill sticky-listeners"
          title={`${now.listeners} ouvintes agora`}
          aria-label={`${now.listeners} ouvintes agora`}
        >
          <Icon name="ouvintes" /> {now.listeners}
        </span>
        <span className={now.isLive ? 'badge live sticky-badge' : 'badge autodj sticky-badge'}>
          {now.isLive ? 'AO VIVO' : 'AutoDJ'}
        </span>
        <PlayButton playing={playing} onToggle={toggle} className="play-sticky" />
        <span className="sticky-volume">
          <VolumeControl
            volume={volume}
            onVolume={(value) => {
              setVolume(value);
              if (audioRef.current) audioRef.current.volume = value;
            }}
          />
        </span>
      </div>
    </div>
  );
}

/** Texto de sistema limpo: sem emoji inicial nem artista vazio/desconhecido. */
function cleanSystemText(body: string): string {
  return cleanDisplayText(body)
    .replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '')
    .replace(
      /(A tocar agora:|Pedido de [^:]+:)\s*(artista desconhecido|desconhecido|unknown artist)?\s*[—-]\s*/i,
      '$1 ',
    )
    .trim();
}

function ChatMessageLine({
  message,
  myName,
  collapsedCount = 0,
}: {
  message: ChatMessage;
  myName: string;
  collapsedCount?: number;
}) {
  if (message.isSystem) {
    // Mensagens do sistema: linha discreta única, truncada com ellipsis.
    const text = cleanSystemText(message.body);
    return (
      <p className="chat-line system" title={text}>
        <span className="system-text">{text}</span>
        {collapsedCount > 0 && (
          <span className="system-collapsed" title={`${collapsedCount} avisos anteriores agrupados`}>
            +{collapsedCount}
          </span>
        )}
      </p>
    );
  }
  const mentioned =
    myName &&
    message.mentions.some((m) => m.toLowerCase() === myName.split(' ')[0].toLowerCase());
  const parts = message.body.split(/(@[\p{L}\p{N}_.-]+)/gu);
  return (
    <p className={`chat-line${mentioned ? ' mentioned' : ''}`}>
      <span className="avatar" style={{ background: avatarTone(message.authorName) }} aria-hidden="true">
        {message.authorName.slice(0, 2).toUpperCase()}
      </span>
      <span className="chat-bubble">
        <strong className={`chat-author role-${message.authorRole}`}>{message.authorName}</strong>{' '}
        {message.authorRole !== 'ouvinte' && message.authorRole !== 'convidado' && (
          <span className="muted small">({ROLE_LABEL[message.authorRole]}) </span>
        )}
        {parts.map((part, i) =>
          part.startsWith('@') ? (
            <mark key={i} className="mention">{part}</mark>
          ) : (
            <span key={i}>{part}</span>
          ),
        )}
      </span>
    </p>
  );
}

function ChatBox({
  name,
  setName,
  realtime,
  chatEnabled,
  heading = 'Chat da rádio',
}: {
  slug: string;
  name: string;
  setName: (value: string) => void;
  realtime: ReturnType<typeof useRadioRealtime>;
  chatEnabled: boolean;
  heading?: string;
}) {
  const [body, setBody] = useState('');
  const [showEmojis, setShowEmojis] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const registered = realtime.you && realtime.you.role !== 'convidado';

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [realtime.messages.length]);

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    if (!registered && !name.trim()) return;
    realtime.sendChat(body.trim());
    setBody('');
    setShowEmojis(false);
  };

  return (
    <section className="panel-card chat sec sec-chat">
      <h2>{heading}</h2>
      {!chatEnabled ? (
        <p className="muted empty-state">
          O chat está desligado nesta rádio. A emissão continua — usa os pedidos
          ou volta mais tarde para conversar com a sala.
        </p>
      ) : (
        <>
          <div className="presence">
            <span className="muted small">Na sala ({realtime.presence.length}):</span>{' '}
            {realtime.presence.map((person) => (
              <span key={`${person.userId ?? person.name}`} className="presence-chip">
                <span className="avatar small-avatar" style={{ background: avatarTone(person.name) }} aria-hidden="true">
                  {person.name.slice(0, 2).toUpperCase()}
                </span>
                <span className={`chat-author role-${person.role}`}>{person.name}</span>
              </span>
            ))}
          </div>
          <div className="chat-messages" ref={listRef}>
            {realtime.messages.length === 0 && (
              <p className="muted empty-state">A sala está a aquecer. Sê o primeiro a falar!</p>
            )}
            {(() => {
              // Avisos automáticos consecutivos ("A tocar agora"…) colapsam
              // numa linha única — a mais recente, com contagem dos restantes
              // — para não enterrarem as mensagens reais. Nada é apagado.
              const collapsed: { message: ChatMessage; hidden: number }[] = [];
              for (const message of realtime.messages) {
                const last = collapsed[collapsed.length - 1];
                if (message.isSystem && last?.message.isSystem) {
                  collapsed[collapsed.length - 1] = {
                    message,
                    hidden: last.hidden + 1,
                  };
                } else {
                  collapsed.push({ message, hidden: 0 });
                }
              }
              return collapsed.map(({ message, hidden }) => (
                <ChatMessageLine
                  key={message.id}
                  message={message}
                  myName={realtime.you?.name ?? name}
                  collapsedCount={hidden}
                />
              ));
            })()}
          </div>
          {realtime.error && <p className="error small">{realtime.error}</p>}
          {showEmojis && (
            <div className="emoji-picker">
              {EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => setBody((prev) => `${prev}${emoji}`)}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          <form onSubmit={send} className="chat-form">
            {registered ? (
              <span className="chat-as muted small">como {realtime.you?.name}</span>
            ) : (
              <input
                placeholder="O teu nome"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            )}
            <input
              placeholder="Mensagem… (@nome para mencionar)"
              value={body}
              maxLength={500}
              onChange={(e) => setBody(e.target.value)}
            />
            <button type="button" onClick={() => setShowEmojis((v) => !v)} aria-label="Emojis">
              😀
            </button>
            <button className="primary" type="submit">Enviar</button>
          </form>
        </>
      )}
    </section>
  );
}

function RequestBox({
  slug,
  name,
  realtime,
  requestsEnabled,
  requireAuth,
  heading = 'Pedir música',
}: {
  slug: string;
  name: string;
  realtime: ReturnType<typeof useRadioRealtime>;
  requestsEnabled: boolean;
  requireAuth: boolean;
  heading?: string;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicTrack[]>([]);
  const [selected, setSelected] = useState<PublicTrack | null>(null);
  const [dedication, setDedication] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const hasToken = Boolean(localStorage.getItem('sr-token'));

  useEffect(() => {
    const timer = setTimeout(() => {
      api.publicLibrary(slug, query).then((r) => setResults(r.tracks)).catch(() => undefined);
    }, 300);
    return () => clearTimeout(timer);
  }, [slug, query]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (!selected) {
      setError('Escolhe uma música da biblioteca.');
      return;
    }
    try {
      const { request } = await api.requestSong(slug, {
        trackId: selected.id,
        requestedBy: name.trim() || 'Ouvinte',
        dedication: dedication.trim() || null,
      });
      setNotice(
        request.status === 'queued'
          ? 'Pedido na fila! Toca a seguir à música atual.'
          : 'Pedido registado! O locutor decide no painel.',
      );
      setSelected(null);
      setDedication('');
      realtime.refreshRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao pedir');
    }
  };

  const active = realtime.requests.filter((r) =>
    ['pending', 'queued', 'playing'].includes(r.status),
  );

  return (
    <section className="panel-card sec sec-requests" id="pedidos">
      <h2>{heading}</h2>
      {!requestsEnabled ? (
        <p className="muted empty-state">
          Os pedidos estão desligados nesta rádio neste momento. O AutoDJ e o
          locutor mantêm a emissão — tenta outra vez mais tarde.
        </p>
      ) : (
        <form onSubmit={submit} className="stack-form">
          <input
            placeholder="Pesquisa na biblioteca (artista ou título)…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <ul className="library-results">
            {results.slice(0, 5).map((track) => (
              <li key={track.id}>
                <button
                  type="button"
                  className={selected?.id === track.id ? 'selected' : ''}
                  onClick={() => setSelected(track)}
                >
                  {resolveCoverUrl(track.coverUrl) ? (
                    <img src={resolveCoverUrl(track.coverUrl)!} alt="" />
                  ) : (
                    <span
                      className="history-fallback history-initial"
                      style={{ background: avatarTone(track.title) }}
                      aria-hidden="true"
                    >
                      {initialOf(track.title)}
                    </span>
                  )}
                  <span className="history-text">
                    <strong title={cleanDisplayText(track.title)}>
                      {cleanDisplayText(track.title)}
                    </strong>
                    {displayArtist(track.artist) && (
                      <span className="muted" title={displayArtist(track.artist)!}>
                        {' '}· {displayArtist(track.artist)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
            {results.length === 0 && (
              <li className="muted small empty-state">
                {query.trim()
                  ? `Nada encontrado para “${query.trim()}”. Tenta outro artista ou título.`
                  : 'A biblioteca ainda está vazia — quando a rádio carregar músicas, podes pedi-las aqui.'}
              </li>
            )}
          </ul>
          <input
            placeholder="Dedicatória (opcional)"
            value={dedication}
            maxLength={200}
            onChange={(e) => setDedication(e.target.value)}
          />
          {requireAuth && !hasToken && (
            <p className="muted small">Esta rádio exige conta registada para pedir músicas.</p>
          )}
          {error && <p className="error small">{error}</p>}
          {notice && <p className="notice small">{notice}</p>}
          <button className="primary" type="submit" disabled={!selected}>
            {selected ? `Pedir “${cleanDisplayText(selected.title)}”` : 'Escolhe uma música acima'}
          </button>
          {!selected && results.length > 0 && (
            <p className="muted small">Toca numa música da lista para a selecionar e enviar o pedido.</p>
          )}
        </form>
      )}
      {active.length > 0 && (
        <div className="request-queue">
          <h3>Fila de pedidos</h3>
          <ul>
            {active.map((request) => (
              <li key={request.id}>
                <span>
                  <strong>{cleanDisplayText(request.trackTitle) || 'Pedido'}</strong>
                  <span className="muted">
                    {displayArtist(request.trackArtist)
                      ? ` · ${displayArtist(request.trackArtist)}`
                      : ''}{' '}
                    · pedido por {request.requestedBy}
                  </span>
                </span>
                <span className="badge autodj">{REQUEST_STATUS_LABEL[request.status]}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
