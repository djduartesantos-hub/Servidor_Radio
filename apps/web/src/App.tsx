import { useEffect, useRef, useState } from 'react';
import { PAGE_TEMPLATES, type PageTemplate } from '@servidor-radio/shared';
import type {
  ChatMessage,
  ChatRole,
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
          <div className="brand big"><span className="brand-dot" /> Servidor_Radio</div>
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
          <span className="brand-dot" /> Servidor_Radio <Equalizer bars={4} className="brand-eq" />
        </div>
        <nav>
          {(
            [
              ['dashboard', '▦ Dashboard'],
              ['biblioteca', '♫ Biblioteca'],
              ['playlists', '☰ Playlists'],
              ['locutores', '🎙 Locutores'],
              ['pedidos', '✉ Pedidos'],
              ['chat', '💬 Chat'],
              ['estatisticas', '📊 Estatísticas'],
              ['grelha', '🗓️ Grelha'],
              ['dominios', '🌐 Domínios'],
              ['mensagens', '✉️ Mensagens'],
              ['configuracao', '⚙️ Configuração'],
              ['comercial', '💳 Plano e faturas'],
              ...(user.role === 'admin' ? [['estado', '🩺 Estado do servidor']] : []),
            ] as [PanelView, string][]
          ).map(([key, label]) => (
            <a
              key={key}
              className={view === key ? 'active' : ''}
              href="#"
              onClick={(e) => {
                e.preventDefault();
                setView(key);
              }}
            >
              {label}
            </a>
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
            <h1>Olá, {user.name.split(' ')[0]} 👋</h1>
            <p>O estado das tuas rádios, em tempo real.</p>
          </div>
        </header>

        <section className="stats">
          <div className="stat stat-violet"><span className="stat-icon" aria-hidden="true">📻</span><span>Rádios</span><strong>{radios.length}</strong></div>
          <div className="stat stat-live"><span className="stat-icon" aria-hidden="true">🔴</span><span>Em direto agora</span><strong>{liveCount}</strong></div>
          <div className="stat stat-cyan"><span className="stat-icon" aria-hidden="true">🎧</span><span>Ouvintes</span><strong>{totalListeners}</strong></div>
          <div className="stat stat-green"><span className="stat-icon" aria-hidden="true">💎</span><span>Plano</span><strong>{user.maxRadios} rádio(s) · {user.maxBitrateKbps} kbps</strong></div>
          {summary && (
            <>
              <div className="stat stat-amber">
                <span className="stat-icon" aria-hidden="true">📈</span>
                <span>Pico de ouvintes (24h)</span>
                <strong>{summary.peakListeners}</strong>
              </div>
              <div className="stat stat-pink">
                <span className="stat-icon" aria-hidden="true">⏱️</span>
                <span>Horas ouvidas (24h)</span>
                <strong>{String(summary.listeningHours).replace('.', ',')} h</strong>
              </div>
              <div className="stat stat-blue">
                <span className="stat-icon" aria-hidden="true">🎵</span>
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
                    <span className="radio-card-art" aria-hidden="true">🎵</span>
                  )}
                  <span className={radio.isLive ? 'badge live' : 'badge autodj'}>
                    {radio.isLive ? '● AO VIVO' : 'AutoDJ'}
                  </span>
                  {radio.currentTitle && <Equalizer bars={5} className="card-eq" />}
                </div>
                <h3>{radio.name}</h3>
                <p className="muted">{radio.description || 'Sem descrição'}</p>
                <p className="now">
                  {radio.currentArtist ? `${radio.currentArtist} — ${radio.currentTitle}` : 'Nada a tocar'}
                </p>
                <div className="radio-meta">
                  <span>🎧 {radio.listeners}/{radio.maxListeners}</span>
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
                    ♫ Gerir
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
  running: '🟢 No ar',
  starting: '🟡 A arrancar',
  restarting: '🟡 A reiniciar',
  stopped: '⚪ Parado',
  error: '🔴 Erro',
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
      <div className="login-orbs" aria-hidden="true"><span /><span /><span /></div>
      <form className="login-card" onSubmit={submit}>
        <Equalizer bars={9} className="login-eq" />
        <div className="brand big"><span className="brand-dot" /> Servidor_Radio</div>
        <p className="muted">Painel multi-rádio — streaming, AutoDJ, locutores, chat e pedidos.</p>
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

const ROLE_COLORS: Record<ChatRole, string> = {
  admin: '#ff4757',
  dono: '#f5c518',
  moderador: '#c0c0c0',
  locutor: '#38bdf8',
  ouvinte: '#1db954',
  convidado: '#a7a7a7',
};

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
  pending: '⏳ pendente',
  queued: '🎵 na fila',
  playing: '▶️ a tocar',
  played: '✅ tocado',
  rejected: '🚫 recusado',
  expired: '⌛ expirado',
};

function PublicRadio({ slug, navigate }: { slug: string; navigate: (to: string) => void }) {
  const [name, setName] = useState(() => localStorage.getItem('sr-name') ?? '');
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [team, setTeam] = useState<
    { displayName: string; schedules: { dayOfWeek: number; startTime: string; endTime: string }[] }[]
  >([]);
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
    document.title = `${now.title ?? now.radio.name} · ${now.radio.name}`;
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

  const [schedule, setSchedule] = useState<{
    now: { title: string; startTime: string; endTime: string } | null;
    next: { title: string; dayOfWeek: number; startTime: string } | null;
    programmes: { id: string; dayOfWeek: number; startTime: string; endTime: string; title: string; djName: string | null }[];
  } | null>(null);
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
      title: now.title ?? now.radio.name,
      artist: now.artist ?? (now.isLive ? (now.djName ?? 'Ao vivo') : 'AutoDJ'),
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

  return (
    <div
      className={`public template-${template}`}
      data-template={template}
      style={{ ['--accent' as string]: now.radio.accentColor }}
    >
      <div className="public-backdrop" aria-hidden="true">
        {(resolveCoverUrl(now.coverUrl) ?? now.radio.logoUrl) && (
          <img src={resolveCoverUrl(now.coverUrl) ?? now.radio.logoUrl ?? undefined} alt="" />
        )}
      </div>
      <button className="ghost back" onClick={() => navigate('/')}>← Painel</button>
      {previewTemplate && (
        <p className="preview-banner" role="status">
          👁️ Pré-visualização do modelo <strong>{previewTemplate}</strong> — ainda não está
          aplicado a esta rádio.{' '}
          <a href={`/radio/${slug}`}>Ver página atual</a>
        </p>
      )}
      <header className="public-header">
        <span className="public-logo" aria-hidden="true">
          {now.radio.logoUrl ? (
            <img src={now.radio.logoUrl} alt="" />
          ) : (
            <span>{now.radio.name.slice(0, 1).toUpperCase()}</span>
          )}
        </span>
        <span className="public-header-text">
          <strong>{now.radio.name}</strong>
          {now.radio.description && <span>{now.radio.description}</span>}
        </span>
        <span className={now.isLive ? 'badge live' : 'badge autodj'}>
          {now.isLive ? '● AO VIVO' : 'AutoDJ'}
        </span>
      </header>
      <div className="public-grid">
        <section className={`player-card${playing ? ' playing' : ''}`}>
          <div className="cover-wrap">
          <div className="cover">
            {resolveCoverUrl(now.coverUrl) ? (
              <img src={resolveCoverUrl(now.coverUrl)!} alt="Capa" />
            ) : now.radio.logoUrl ? (
              <img src={now.radio.logoUrl} alt={now.radio.name} />
            ) : (
              <span className="cover-fallback">🎵</span>
            )}
          </div>
          <span className="cover-disc" aria-hidden="true" />
          </div>
          <Equalizer bars={template === 'neon' ? 17 : 7} className={`player-eq${playing ? ' active' : ''}`} />
          <span className={now.isLive ? 'badge live' : 'badge autodj'}>
            {now.isLive ? `● AO VIVO${now.djName ? ` · ${now.djName}` : ''}` : 'AutoDJ'}
          </span>
          <h1>{now.title ?? 'A tocar agora'}</h1>
          <p className="artist">{now.artist ?? now.radio.name}</p>
          <p className="muted">
            {now.radio.name} · 🎧 {now.listeners} ouvintes · {now.bitrateKbps} kbps
            {' '}· {realtime.connected ? '🟢 tempo real' : '🟡 a reconectar…'}
          </p>
          <div className="player-controls">
            <button className="play" onClick={toggle} aria-label={playing ? 'Parar' : 'Ouvir'}>
              {playing ? '⏸' : '▶'}
            </button>
            <span className="volume-icon" aria-hidden="true">{volume === 0 ? '🔇' : volume < 0.5 ? '🔉' : '🔊'}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => {
                setVolume(Number(e.target.value));
                if (audioRef.current) audioRef.current.volume = Number(e.target.value);
              }}
              aria-label="Volume"
            />
          </div>
          <audio ref={audioRef} preload="none" />
          {team.length > 0 && (
            <div className="history">
              <h2>🎙️ Equipa e grelha</h2>
              <ul>
                {team.map((dj) => (
                  <li key={dj.displayName}>
                    <span className="history-fallback">🎙️</span>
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
            <div className="history">
              <h2>🗓️ Grelha de programas</h2>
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
                    <span className="history-fallback">🗓️</span>
                    <span>
                      <strong>{programme.title}</strong>
                      <span className="muted">
                        {' '}· {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][programme.dayOfWeek]}{' '}
                        {programme.startTime}–{programme.endTime}
                        {programme.djName ? ` · 🎙️ ${programme.djName}` : ''}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {history.length === 0 && (
            <div className="history">
              <h2>Últimas músicas</h2>
              <p className="muted empty-state">🎵 O histórico aparece aqui quando as músicas começarem a tocar.</p>
            </div>
          )}
          {history.length > 0 && (
            <div className="history">
              <h2>Últimas músicas</h2>
              <ul>
                {history.slice(0, 8).map((entry) => (
                  <li key={entry.id}>
                    {resolveCoverUrl(entry.coverUrl) ? (
                      <img src={resolveCoverUrl(entry.coverUrl)!} alt="" />
                    ) : (
                      <span className="history-fallback">🎵</span>
                    )}
                    <span>
                      <strong>{entry.title}</strong>
                      <span className="muted"> · {entry.artist}</span>
                    </span>
                    <span className="muted small">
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
          />
          <PrivateMessages
            radio={{ id: now.radio.id, slug } as Radio}
            presence={realtime.presence}
            liveMessages={realtime.pmMessages}
            unread={realtime.pmUnread}
          />
          <RequestBox
            slug={slug}
            name={name}
            realtime={realtime}
            requestsEnabled={now.requestsEnabled}
            requireAuth={now.requestsRequireAuth}
          />
        </aside>
      </div>
    </div>
  );
}

function ChatMessageLine({ message, myName }: { message: ChatMessage; myName: string }) {
  const mentioned =
    myName &&
    message.mentions.some((m) => m.toLowerCase() === myName.split(' ')[0].toLowerCase());
  const parts = message.body.split(/(@[\p{L}\p{N}_.-]+)/gu);
  return (
    <p className={`chat-line${message.isSystem ? ' system' : ''}${mentioned ? ' mentioned' : ''}`}>
      <span className="avatar" style={{ background: message.avatarColor }}>
        {message.authorName.slice(0, 2).toUpperCase()}
      </span>
      <span className="chat-bubble">
        <strong style={{ color: ROLE_COLORS[message.authorRole] }}>{message.authorName}</strong>{' '}
        <span className="muted small">({ROLE_LABEL[message.authorRole]})</span>{' '}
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
}: {
  slug: string;
  name: string;
  setName: (value: string) => void;
  realtime: ReturnType<typeof useRadioRealtime>;
  chatEnabled: boolean;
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
    <section className="panel-card chat">
      <h2>💬 Chat da rádio</h2>
      {!chatEnabled ? (
        <p className="muted">O chat está desligado nesta rádio.</p>
      ) : (
        <>
          <div className="presence">
            <span className="muted small">Na sala ({realtime.presence.length}):</span>{' '}
            {realtime.presence.map((person) => (
              <span key={`${person.userId ?? person.name}`} className="presence-chip">
                <span className="avatar small-avatar" style={{ background: person.avatarColor }}>
                  {person.name.slice(0, 2).toUpperCase()}
                </span>
                <span style={{ color: ROLE_COLORS[person.role] }}>{person.name}</span>
              </span>
            ))}
          </div>
          <div className="chat-messages" ref={listRef}>
            {realtime.messages.length === 0 && <p className="muted">Sê o primeiro a falar!</p>}
            {realtime.messages.map((message) => (
              <ChatMessageLine
                key={message.id}
                message={message}
                myName={realtime.you?.name ?? name}
              />
            ))}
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
}: {
  slug: string;
  name: string;
  realtime: ReturnType<typeof useRadioRealtime>;
  requestsEnabled: boolean;
  requireAuth: boolean;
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
          ? 'Pedido na fila! Toca a seguir à música atual. 🎵'
          : 'Pedido registado! O locutor decide no painel. 🎧',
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
    <section className="panel-card">
      <h2>🎵 Pedir música</h2>
      {!requestsEnabled ? (
        <p className="muted">Os pedidos estão desligados nesta rádio.</p>
      ) : (
        <form onSubmit={submit} className="stack-form">
          <input
            placeholder="Pesquisa na biblioteca (artista ou título)…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <ul className="library-results">
            {results.slice(0, 8).map((track) => (
              <li key={track.id}>
                <button
                  type="button"
                  className={selected?.id === track.id ? 'selected' : ''}
                  onClick={() => setSelected(track)}
                >
                  {resolveCoverUrl(track.coverUrl) ? (
                    <img src={resolveCoverUrl(track.coverUrl)!} alt="" />
                  ) : (
                    <span className="history-fallback">🎵</span>
                  )}
                  <span>
                    <strong>{track.title}</strong>
                    <span className="muted"> · {track.artist}</span>
                  </span>
                </button>
              </li>
            ))}
            {results.length === 0 && <li className="muted small">Sem músicas na biblioteca ainda.</li>}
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
            {selected ? `Pedir “${selected.title}”` : 'Escolhe uma música'}
          </button>
        </form>
      )}
      {active.length > 0 && (
        <div className="request-queue">
          <h3>Fila de pedidos</h3>
          <ul>
            {active.map((request) => (
              <li key={request.id}>
                <span>
                  <strong>{request.trackTitle ?? 'Pedido'}</strong>
                  <span className="muted">
                    {' '}· {request.trackArtist} · pedido por {request.requestedBy}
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
