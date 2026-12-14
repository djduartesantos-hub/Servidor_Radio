import { useEffect, useRef, useState } from 'react';
import type { NowPlaying, Radio, RadioStreamStatus, User } from '@servidor-radio/shared';
import { api, resolveCoverUrl } from './api';
import Library from './panel/Library';
import Playlists from './panel/Playlists';
import Djs from './panel/Djs';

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
  return <Panel navigate={navigate} />;
}

/* ---------------- Painel ---------------- */

type PanelView = 'dashboard' | 'biblioteca' | 'playlists' | 'locutores';

function Panel({ navigate }: { navigate: (to: string) => void }) {
  const [user, setUser] = useState<User | null>(null);
  const [radios, setRadios] = useState<Radio[]>([]);
  const [view, setView] = useState<PanelView>('dashboard');
  const [selectedRadioId, setSelectedRadioId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const [{ user: me }, { radios: list }] = await Promise.all([api.me(), api.radios()]);
      setUser(me);
      setRadios(list);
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

  if (loading) return <div className="center-screen">A carregar…</div>;
  if (!user) return <Login onDone={load} />;

  const selectedRadio = radios.find((r) => r.id === selectedRadioId) ?? radios[0] ?? null;
  const totalListeners = radios.reduce((sum, r) => sum + r.listeners, 0);
  const liveCount = radios.filter((r) => r.isLive).length;

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-dot" /> Servidor_Radio
        </div>
        <nav>
          {(
            [
              ['dashboard', '▦ Dashboard'],
              ['biblioteca', '♫ Biblioteca'],
              ['playlists', '☰ Playlists'],
              ['locutores', '🎙 Locutores'],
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
          <a className="soon" href="#" onClick={(e) => e.preventDefault()}>✉ Pedidos <em>em breve</em></a>
          <a className="soon" href="#" onClick={(e) => e.preventDefault()}>💬 Chat <em>em breve</em></a>
          <a className="soon" href="#" onClick={(e) => e.preventDefault()}>📊 Estatísticas <em>em breve</em></a>
        </nav>
        <div className="sidebar-user">
          <strong>{user.name}</strong>
          <span>{user.email} · {user.role}</span>
          <button
            className="ghost"
            onClick={() => {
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
          <div className="stat"><span>Rádios</span><strong>{radios.length}</strong></div>
          <div className="stat"><span>Em direto agora</span><strong>{liveCount}</strong></div>
          <div className="stat"><span>Ouvintes</span><strong>{totalListeners}</strong></div>
          <div className="stat"><span>Plano</span><strong>{user.maxRadios} rádio(s) · {user.maxBitrateKbps} kbps</strong></div>
        </section>

        {error && <p className="error">{error}</p>}

        {view !== 'dashboard' && radios.length > 0 && (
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
        {view !== 'dashboard' && radios.length === 0 && (
          <p className="muted">Cria primeiro uma rádio no Dashboard.</p>
        )}
        {view === 'biblioteca' && selectedRadio && <Library radio={selectedRadio} />}
        {view === 'playlists' && selectedRadio && <Playlists radio={selectedRadio} />}
        {view === 'locutores' && selectedRadio && (
          <Djs radio={selectedRadio} onRadioChanged={load} />
        )}

        {view === 'dashboard' && (
        <>
        <section id="radios">
          <h2>As tuas rádios</h2>
          {radios.length === 0 && <p className="muted">Ainda não tens rádios. Cria a primeira abaixo.</p>}
          <div className="radio-grid">
            {radios.map((radio) => (
              <article key={radio.id} className="radio-card">
                <div className="radio-card-top" style={{ background: `linear-gradient(135deg, ${radio.accentColor}, #121212)` }}>
                  <span className={radio.isLive ? 'badge live' : 'badge autodj'}>
                    {radio.isLive ? '● AO VIVO' : 'AutoDJ'}
                  </span>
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
    <div className="center-screen">
      <form className="login-card" onSubmit={submit}>
        <div className="brand big"><span className="brand-dot" /> Servidor_Radio</div>
        <p className="muted">Painel multi-rádio — streaming, AutoDJ, locutores, chat e pedidos.</p>
        <label>Email<input value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label>
          Palavra-passe
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="error">{error}</p>}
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

function PublicRadio({ slug, navigate }: { slug: string; navigate: (to: string) => void }) {
  const [now, setNow] = useState<NowPlaying | null>(null);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const load = () =>
      api.nowPlaying(slug).then(setNow).catch((e) => setError(e instanceof Error ? e.message : 'Erro'));
    void load();
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [slug]);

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
      void audio.play().then(() => setPlaying(true)).catch(() => setError('Stream indisponível de momento'));
    }
  };

  if (error && !now) {
    return (
      <div className="center-screen">
        <div className="login-card">
          <h1>Rádio não encontrada</h1>
          <p className="muted">{error}</p>
          <button className="primary" onClick={() => navigate('/')}>← Voltar ao painel</button>
        </div>
      </div>
    );
  }
  if (!now) return <div className="center-screen">A sintonizar…</div>;

  return (
    <div className="public" style={{ ['--accent' as string]: now.radio.accentColor }}>
      <button className="ghost back" onClick={() => navigate('/')}>← Painel</button>
      <div className="public-grid">
        <section className="player-card">
          <div className="cover">
            {resolveCoverUrl(now.coverUrl) ? <img src={resolveCoverUrl(now.coverUrl)!} alt="Capa" /> : <span className="cover-fallback">🎵</span>}
          </div>
          <span className={now.isLive ? 'badge live' : 'badge autodj'}>
            {now.isLive ? `● AO VIVO${now.djName ? ` · ${now.djName}` : ''}` : 'AutoDJ'}
          </span>
          <h1>{now.title ?? 'A tocar agora'}</h1>
          <p className="artist">{now.artist ?? now.radio.name}</p>
          <p className="muted">{now.radio.name} · 🎧 {now.listeners} ouvintes · {now.bitrateKbps} kbps</p>
          <div className="player-controls">
            <button className="play" onClick={toggle} aria-label={playing ? 'Parar' : 'Ouvir'}>
              {playing ? '⏸' : '▶'}
            </button>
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
          {error && <p className="error">{error}</p>}
          <audio ref={audioRef} preload="none" />
        </section>

        <aside className="side-stack">
          <ChatBox slug={slug} />
          <RequestBox slug={slug} />
        </aside>
      </div>
    </div>
  );
}

function ChatBox({ slug }: { slug: string }) {
  const [messages, setMessages] = useState<{ id: string; authorName: string; body: string }[]>([]);
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const load = () => api.chat(slug).then((r) => setMessages(r.messages)).catch(() => undefined);
  useEffect(() => {
    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !body.trim()) return;
    await api.sendChat(slug, name.trim(), body.trim()).catch(() => undefined);
    setBody('');
    void load();
  };
  return (
    <section className="panel-card chat">
      <h2>💬 Chat da rádio</h2>
      <div className="chat-messages">
        {messages.length === 0 && <p className="muted">Sê o primeiro a falar!</p>}
        {messages.map((m) => (
          <p key={m.id}><strong>{m.authorName}:</strong> {m.body}</p>
        ))}
      </div>
      <form onSubmit={send} className="chat-form">
        <input placeholder="O teu nome" value={name} onChange={(e) => setName(e.target.value)} />
        <input placeholder="Mensagem…" value={body} onChange={(e) => setBody(e.target.value)} />
        <button className="primary" type="submit">Enviar</button>
      </form>
      <p className="muted small">Versão base — salas, cargos e moderação estilo xat.com chegam na Fase 4.</p>
    </section>
  );
}

function RequestBox({ slug }: { slug: string }) {
  const [name, setName] = useState('');
  const [dedication, setDedication] = useState('');
  const [done, setDone] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.requestSong(slug, name, dedication).catch(() => undefined);
    setDone(true);
  };
  return (
    <section className="panel-card">
      <h2>🎵 Pedir música</h2>
      {done ? (
        <p>Pedido registado! O AutoDJ/locutor trata do resto. 🎧</p>
      ) : (
        <form onSubmit={submit} className="stack-form">
          <input placeholder="O teu nome" value={name} onChange={(e) => setName(e.target.value)} required />
          <input placeholder="Dedicatória (opcional)" value={dedication} onChange={(e) => setDedication(e.target.value)} />
          <button className="primary" type="submit">Enviar pedido</button>
        </form>
      )}
      <p className="muted small">Pesquisa na biblioteca e fila em tempo real chegam na Fase 4.</p>
    </section>
  );
}
