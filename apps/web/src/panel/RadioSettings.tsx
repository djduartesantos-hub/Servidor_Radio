import { useCallback, useEffect, useState } from 'react';
import {
  BITRATE_OPTIONS,
  cleanDisplayText,
  displayArtist,
  type PageTemplate,
  type Radio,
  type RadioStreamStatus,
} from '@servidor-radio/shared';
import { api } from '../api';

const TIMEZONES = [
  'Europe/Lisbon',
  'Atlantic/Azores',
  'Atlantic/Madeira',
  'Europe/London',
  'Europe/Madrid',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Rome',
  'Europe/Amsterdam',
  'Europe/Brussels',
  'Europe/Zurich',
  'Europe/Vienna',
  'Europe/Dublin',
  'Europe/Stockholm',
  'Europe/Warsaw',
  'Europe/Athens',
  'America/Sao_Paulo',
  'Africa/Luanda',
  'Africa/Maputo',
  'UTC',
];

const STATE_LABEL: Record<RadioStreamStatus['state'], string> = {
  stopped: 'Parado',
  starting: 'A arrancar…',
  running: 'No ar',
  restarting: 'A reiniciar…',
  error: 'Erro',
};

const PAGE_TEMPLATE_OPTIONS: { id: PageTemplate; name: string; description: string }[] = [
  {
    id: 'imersivo',
    name: 'Estúdio',
    description: 'Mesa de mistura broadcast: sinal ON AIR vermelho, VU meters e faders.',
  },
  {
    id: 'classico',
    name: 'Frequência',
    description: 'Sintonizador FM analógico em creme e tinta, com escala de 87,5 a 108 MHz.',
  },
  {
    id: 'neon',
    name: 'Palco',
    description: 'Cartaz de concerto: blocos sólidos de cor e tipografia gigante.',
  },
  {
    id: 'claro',
    name: 'Revista',
    description: 'Editorial a preto e branco, com serifas clássicas e colunas de jornal.',
  },
  {
    id: 'pop',
    name: 'Pop',
    description: 'Para rádios pop/jovens: app de música escura, capa grande e um acento.',
  },
  {
    id: 'dance',
    name: 'Dance',
    description: 'Para rádios dance/clube: noite com glow ciano/magenta e waveform.',
  },
  {
    id: 'noticias',
    name: 'Notícias',
    description: 'Para rádios de notícias/talk: portal claro, faixa ao vivo e grelha.',
  },
];

/** Mini-mockup estrutural de cada modelo, no espírito da sua identidade. */
function TemplateMock({ id }: { id: PageTemplate }) {
  return (
    <span className={`template-mock mock-${id}`} aria-hidden="true">
      {id === 'imersivo' && (
        <>
          <span className="mock-onair">ON AIR</span>
          <span className="mock-vu">
            <i /><i /><i /><i /><i /><i /><i /><i />
          </span>
          <span className="mock-faders">
            <i /><i /><i />
          </span>
          <span className="mock-play">▶</span>
        </>
      )}
      {id === 'classico' && (
        <>
          <span className="mock-dial">
            <span className="mock-needle" />
            <span className="mock-scale">88 92 96 100 104 108</span>
          </span>
          <span className="mock-knob" />
          <span className="mock-line wide" />
        </>
      )}
      {id === 'neon' && (
        <>
          <span className="mock-poster">AO VIVO</span>
          <span className="mock-ticker">MÚSICA • RÁDIO • MÚSICA • RÁDIO • MÚSICA • RÁDIO •</span>
          <span className="mock-block" />
        </>
      )}
      {id === 'claro' && (
        <>
          <span className="mock-masthead">A Rádio</span>
          <span className="mock-rule" />
          <span className="mock-cols">
            <i /><i /><i />
          </span>
          <span className="mock-line" />
        </>
      )}
      {id === 'pop' && (
        <>
          <span className="mock-pop-cover" />
          <span className="mock-pop-eyebrow">RÁDIO</span>
          <span className="mock-line wide" />
          <span className="mock-line" />
          <span className="mock-play mock-pop-play">▶</span>
          <span className="mock-pop-pill" />
        </>
      )}
      {id === 'dance' && (
        <>
          <span className="mock-dance-wave">
            <i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i />
          </span>
          <span className="mock-line wide" />
          <span className="mock-play mock-dance-play">▶</span>
        </>
      )}
      {id === 'noticias' && (
        <>
          <span className="mock-news-masthead">A Rádio</span>
          <span className="mock-news-bar">AO VIVO · A seguir: o programa da tarde</span>
          <span className="mock-news-cards">
            <i /><i /><i />
          </span>
        </>
      )}
    </span>
  );
}

interface FormState {
  name: string;
  description: string;
  accentColor: string;
  logoUrl: string;
  maxListeners: number;
  bitrateKbps: number;
  timezone: string;
  allowDjOutsideSchedule: boolean;
  chatEnabled: boolean;
  requestsEnabled: boolean;
  requestsRequireAuth: boolean;
  requestCooldownSeconds: number;
  requestMaxPerHour: number;
  chatAnnounceNowPlaying: boolean;
  chatAnnounceRequests: boolean;
  chatAllowLinks: boolean;
  pageTemplate: PageTemplate;
}

const formFromRadio = (radio: Radio): FormState => ({
  name: radio.name,
  description: radio.description,
  accentColor: radio.accentColor,
  logoUrl: radio.logoUrl ?? '',
  maxListeners: radio.maxListeners,
  bitrateKbps: radio.bitrateKbps,
  timezone: radio.timezone,
  allowDjOutsideSchedule: radio.allowDjOutsideSchedule,
  chatEnabled: radio.settings.chatEnabled,
  requestsEnabled: radio.settings.requestsEnabled,
  requestsRequireAuth: radio.settings.requestsRequireAuth,
  requestCooldownSeconds: radio.settings.requestCooldownSeconds,
  requestMaxPerHour: radio.settings.requestMaxPerHour,
  chatAnnounceNowPlaying: radio.settings.chatAnnounceNowPlaying,
  chatAnnounceRequests: radio.settings.chatAnnounceRequests,
  chatAllowLinks: radio.settings.chatAllowLinks,
  pageTemplate: radio.settings.pageTemplate ?? 'imersivo',
});

export default function RadioSettings({
  radio,
  onRadioChanged,
}: {
  radio: Radio;
  onRadioChanged: () => Promise<void>;
}) {
  const [form, setForm] = useState<FormState>(() => formFromRadio(radio));
  const [stream, setStream] = useState<RadioStreamStatus | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState('');

  // Trocar de rádio no seletor repõe o formulário com os valores dela.
  useEffect(() => {
    setForm(formFromRadio(radio));
    setError('');
    setNotice('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radio.id]);

  const loadStream = useCallback(async () => {
    try {
      const res = await api.streamStatus(radio.id);
      setStream(res.stream);
    } catch {
      setStream(null);
    }
  }, [radio.id]);

  useEffect(() => {
    void loadStream();
    const timer = setInterval(() => void loadStream(), 5000);
    return () => clearInterval(timer);
  }, [loadStream]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await api.updateRadio(radio.id, {
        name: form.name.trim(),
        description: form.description,
        accentColor: form.accentColor,
        logoUrl: form.logoUrl.trim() ? form.logoUrl.trim() : null,
        maxListeners: form.maxListeners,
        bitrateKbps: form.bitrateKbps,
        timezone: form.timezone,
        allowDjOutsideSchedule: form.allowDjOutsideSchedule,
        settings: {
          chatEnabled: form.chatEnabled,
          requestsEnabled: form.requestsEnabled,
          requestsRequireAuth: form.requestsRequireAuth,
          requestCooldownSeconds: form.requestCooldownSeconds,
          requestMaxPerHour: form.requestMaxPerHour,
          chatAnnounceNowPlaying: form.chatAnnounceNowPlaying,
          chatAnnounceRequests: form.chatAnnounceRequests,
          chatAllowLinks: form.chatAllowLinks,
          pageTemplate: form.pageTemplate,
        },
      });
      setNotice('Configuração guardada.');
      await onRadioChanged();
      await loadStream();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao guardar a configuração');
    } finally {
      setSaving(false);
    }
  };

  const streamControl = async (action: 'start' | 'stop' | 'restart' | 'skip') => {
    setBusyAction(action);
    setError('');
    setNotice('');
    try {
      if (action === 'skip') {
        const res = await api.streamSkip(radio.id);
        setStream(res.stream);
        setNotice('Música saltada.');
      } else {
        const res = await api.streamAction(radio.id, action);
        setStream(res.stream);
        setNotice(
          action === 'start'
            ? 'AutoDJ a arrancar.'
            : action === 'stop'
              ? 'AutoDJ parado.'
              : 'AutoDJ a reiniciar.',
        );
        await onRadioChanged();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro no controlo do AutoDJ');
      await loadStream();
    } finally {
      setBusyAction('');
    }
  };

  const timezones = TIMEZONES.includes(form.timezone) ? TIMEZONES : [form.timezone, ...TIMEZONES];
  const running = stream?.state === 'running';

  return (
    <section className="panel-card">
      <h2>Configuração — {radio.name}</h2>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <form className="stack-form" onSubmit={save}>
        <h3>Identidade</h3>
        <div className="form-grid">
          <label>
            Nome da rádio
            <input
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              minLength={2}
              maxLength={80}
              required
            />
          </label>
          <label>
            Descrição
            <input
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              maxLength={300}
            />
          </label>
          <label>
            Cor de destaque
            <input
              type="color"
              value={form.accentColor}
              onChange={(e) => set('accentColor', e.target.value)}
            />
          </label>
          <label>
            Logo (URL)
            <input
              type="url"
              value={form.logoUrl}
              onChange={(e) => set('logoUrl', e.target.value)}
              placeholder="https://…/logo.png"
            />
          </label>
          <label>
            Ouvintes máximos
            <input
              type="number"
              min={1}
              max={100000}
              value={form.maxListeners}
              onChange={(e) => set('maxListeners', Number(e.target.value))}
              required
            />
          </label>
          <label>
            Bitrate
            <select
              value={form.bitrateKbps}
              onChange={(e) => set('bitrateKbps', Number(e.target.value))}
            >
              {BITRATE_OPTIONS.map((kbps) => (
                <option key={kbps} value={kbps}>
                  {kbps} kbps
                </option>
              ))}
            </select>
          </label>
          <label>
            Fuso horário
            <select value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={form.allowDjOutsideSchedule}
            onChange={(e) => set('allowDjOutsideSchedule', e.target.checked)}
          />{' '}
          Permitir locutores fora do horário definido
        </label>
        <p className="muted small">
          Mudar nome ou bitrate reinicia só o AutoDJ desta rádio (os ouvintes reconectam);
          os restantes campos aplicam-se sem interrupção.
        </p>


        <h3>Modelo da página pública</h3>
        <p className="muted small">
          Escolhe o visual da página dos ouvintes. Clica num modelo para o selecionar e guarda
          com o botão abaixo; usa <strong>Ver preview</strong> para o veres ao vivo antes de
          aplicar. Modelo ativo agora:{' '}
          <strong>
            {PAGE_TEMPLATE_OPTIONS.find((t) => t.id === (radio.settings.pageTemplate ?? 'imersivo'))
              ?.name ?? 'Estúdio'}
          </strong>
          .
        </p>
        <div className="template-grid" role="radiogroup" aria-label="Modelo da página pública">
          {PAGE_TEMPLATE_OPTIONS.map((option) => {
            const selected = form.pageTemplate === option.id;
            const active = (radio.settings.pageTemplate ?? 'imersivo') === option.id;
            return (
              <div
                key={option.id}
                className={`template-card${selected ? ' selected' : ''}`}
              >
                <button
                  type="button"
                  className="template-pick"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => set('pageTemplate', option.id)}
                >
                  <TemplateMock id={option.id} />
                  <span className="template-name">
                    {option.name}
                    {active && <span className="badge autodj">ativo</span>}
                    {selected && !active && <span className="badge live">selecionado</span>}
                  </span>
                  <span className="template-desc">{option.description}</span>
                </button>
                <a
                  className="template-preview-link"
                  href={`/radio/${radio.slug}?preview=${option.id}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Ver preview
                </a>
              </div>
            );
          })}
        </div>

        <h3>Chat e pedidos</h3>
        <div className="form-grid">
          <label className="check">
            <input
              type="checkbox"
              checked={form.chatEnabled}
              onChange={(e) => set('chatEnabled', e.target.checked)}
            />{' '}
            Chat ativo
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.requestsEnabled}
              onChange={(e) => set('requestsEnabled', e.target.checked)}
            />{' '}
            Pedidos musicais ativos
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.requestsRequireAuth}
              onChange={(e) => set('requestsRequireAuth', e.target.checked)}
            />{' '}
            Pedidos só para utilizadores registados
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.chatAnnounceNowPlaying}
              onChange={(e) => set('chatAnnounceNowPlaying', e.target.checked)}
            />{' '}
            Anunciar no chat cada música
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.chatAnnounceRequests}
              onChange={(e) => set('chatAnnounceRequests', e.target.checked)}
            />{' '}
            Anunciar pedidos/locutor no chat
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.chatAllowLinks}
              onChange={(e) => set('chatAllowLinks', e.target.checked)}
            />{' '}
            Permitir links no chat
          </label>
          <label>
            Espera entre pedidos (segundos)
            <input
              type="number"
              min={0}
              max={86400}
              value={form.requestCooldownSeconds}
              onChange={(e) => set('requestCooldownSeconds', Number(e.target.value))}
            />
          </label>
          <label>
            Máx. pedidos por hora (0 = sem limite prático)
            <input
              type="number"
              min={0}
              max={1000}
              value={form.requestMaxPerHour}
              onChange={(e) => set('requestMaxPerHour', Number(e.target.value))}
            />
          </label>
        </div>

        <div className="row-actions">
          <button className="primary" type="submit" disabled={saving}>
            {saving ? 'A guardar…' : 'Guardar configuração'}
          </button>
        </div>
      </form>

      <h3>AutoDJ / stream</h3>
      <div className="stream-controls">
        <p className="stream-state">
          {stream ? STATE_LABEL[stream.state] : 'Estado desconhecido'}
          {stream?.lastError ? ` · ${stream.lastError}` : ''}
          {(stream?.isLive ?? radio.isLive) ? ` · ${radio.liveDjName ?? 'Locutor'} ao vivo` : ''}
          {cleanDisplayText(stream?.currentTitle ?? radio.currentTitle)
            ? ` · ${displayArtist(stream?.currentArtist ?? radio.currentArtist) ? `${displayArtist(stream?.currentArtist ?? radio.currentArtist)} — ` : ''}${cleanDisplayText(stream?.currentTitle ?? radio.currentTitle)}`
            : ''}
        </p>
        <div className="stream-buttons">
          <button
            type="button"
            disabled={busyAction !== '' || running}
            onClick={() => void streamControl('start')}
          >
            ▶ Arrancar
          </button>
          <button
            type="button"
            disabled={busyAction !== '' || stream?.state === 'stopped'}
            onClick={() => void streamControl('stop')}
          >
            ⏹ Parar
          </button>
          <button
            type="button"
            disabled={busyAction !== ''}
            onClick={() => void streamControl('restart')}
          >
            ↻ Reiniciar
          </button>
          <button
            type="button"
            disabled={busyAction !== '' || !running}
            onClick={() => void streamControl('skip')}
          >
            ⏭ Saltar música
          </button>
          <button type="button" className="ghost" onClick={() => void loadStream()}>
            Atualizar estado
          </button>
        </div>
        <p className="muted small">
          Saltar música avança para a próxima faixa da rotação/pedidos sem derrubar ouvintes.
          Com locutor ao vivo, o skip não interrompe a emissão dele.
        </p>
      </div>

      <h3>Informação</h3>
      <p className="muted small harbor-info">
        Slug: <code>{radio.slug}</code> · Mount: <code>{radio.mount}</code> · Ouvintes agora:{' '}
        {radio.listeners}/{radio.maxListeners}
        <br />
        Página pública:{' '}
        <a href={`/radio/${radio.slug}`} target="_blank" rel="noreferrer">
          /radio/{radio.slug}
        </a>
        {stream?.streamUrl && (
          <>
            {' '}· Stream: <code>{stream.streamUrl}</code>
          </>
        )}
        {stream?.harbor && (
          <>
            <br />
            Locutor ao vivo: <code>{stream.harbor.host}:{stream.harbor.port ?? '—'}{stream.harbor.mount}</code>{' '}
            · utilizador <code>{stream.harbor.user}</code> (contas de locutor na página Locutores)
          </>
        )}
      </p>
    </section>
  );
}
