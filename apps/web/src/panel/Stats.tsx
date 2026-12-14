import { useEffect, useState } from 'react';
import type { Radio, RadioStats, StatsPeriod } from '@servidor-radio/shared';
import { api } from '../api';

const PERIODS: [StatsPeriod, string][] = [
  ['24h', '24 horas'],
  ['7d', '7 dias'],
  ['30d', '30 dias'],
];

const fmtHours = (seconds: number) => `${(seconds / 3600).toFixed(1).replace('.', ',')} h`;
const fmtMb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;

/** Gráfico de ouvintes em SVG próprio (sem biblioteca de gráficos). */
function ListenerChart({ stats }: { stats: RadioStats }) {
  const points = stats.series;
  const width = 720;
  const height = 180;
  const padding = 28;
  const max = Math.max(1, ...points.map((p) => p.peakListeners));
  const x = (i: number) =>
    padding + (points.length <= 1 ? 0 : (i / (points.length - 1)) * (width - padding * 2));
  const y = (v: number) => height - padding - (v / max) * (height - padding * 2);
  const line = (pick: (p: (typeof points)[0]) => number) =>
    points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(pick(p)).toFixed(1)}`).join(' ');
  const label = (iso: string) =>
    stats.period === '24h'
      ? new Date(iso).toLocaleTimeString('pt-PT', { hour: '2-digit' })
      : new Date(iso).toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit' });

  if (stats.samples === 0) {
    return (
      <p className="muted">
        Ainda sem amostras de ouvintes neste período. As amostras são gravadas a cada minuto com a
        rádio no ar — volta daqui a pouco.
      </p>
    );
  }
  return (
    <figure className="chart" aria-label={`Ouvintes ao longo do tempo, pico de ${stats.peakListeners}`}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img">
        <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} className="chart-axis" />
        <text x={4} y={y(max) + 4} className="chart-label">{max}</text>
        <text x={4} y={height - padding + 4} className="chart-label">0</text>
        <path d={line((p) => p.peakListeners)} className="chart-peak" fill="none" />
        <path d={line((p) => p.avgListeners)} className="chart-avg" fill="none" />
        {points.length > 1 && (
          <>
            <text x={padding} y={height - 6} className="chart-label">{label(points[0].t)}</text>
            <text x={width - padding - 34} y={height - 6} className="chart-label">
              {label(points[points.length - 1].t)}
            </text>
          </>
        )}
      </svg>
      <figcaption className="muted small">
        <span className="legend-peak">— pico</span> · <span className="legend-avg">— média</span> de
        ouvintes por intervalo
      </figcaption>
    </figure>
  );
}

function TopList({
  title,
  rows,
  empty,
}: {
  title: string;
  rows: { label: string; value: string }[];
  empty: string;
}) {
  return (
    <section className="panel-card">
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ol className="top-list">
          {rows.map((row, i) => (
            <li key={`${row.label}-${i}`}>
              <span>{row.label}</span>
              <strong>{row.value}</strong>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default function Stats({ radio, isAdmin }: { radio: Radio | null; isAdmin: boolean }) {
  const [period, setPeriod] = useState<StatsPeriod>('7d');
  const [scope, setScope] = useState<'radio' | 'global'>('radio');
  const [stats, setStats] = useState<RadioStats | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!radio && scope === 'radio') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    const load =
      scope === 'global' ? api.adminStats(period) : api.radioStats(radio!.id, period);
    load
      .then((r) => setStats(r.stats))
      .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao carregar estatísticas'))
      .finally(() => setLoading(false));
  }, [radio?.id, period, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportCsv = (type: 'history' | 'listeners') => {
    const path =
      scope === 'global'
        ? `/admin/stats/export.csv?type=${type}&period=${period}`
        : `/radios/${radio!.id}/stats/export.csv?type=${type}&period=${period}`;
    void api.downloadCsv(path, `${scope === 'global' ? 'todas-as-radios' : radio!.slug}-${type}-${period}.csv`);
  };

  return (
    <div className="stack">
      <div className="row-actions wrap" role="group" aria-label="Período das estatísticas">
        {PERIODS.map(([key, label]) => (
          <button
            key={key}
            className={period === key ? 'primary' : ''}
            aria-pressed={period === key}
            onClick={() => setPeriod(key)}
          >
            {label}
          </button>
        ))}
        {isAdmin && (
          <button
            className={scope === 'global' ? 'primary' : ''}
            aria-pressed={scope === 'global'}
            onClick={() => setScope(scope === 'global' ? 'radio' : 'global')}
          >
            🌍 Todas as rádios
          </button>
        )}
        <span className="spacer" />
        <button onClick={() => exportCsv('history')}>⬇ CSV histórico (direitos de autor)</button>
        <button onClick={() => exportCsv('listeners')}>⬇ CSV ouvintes</button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {loading && (
        <div className="skeleton-grid" aria-busy="true" aria-label="A carregar estatísticas">
          <div className="skeleton" />
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      )}

      {!loading && stats && (
        <>
          <section className="stats">
            <div className="stat"><span>Ouvintes agora</span><strong>{stats.currentListeners}</strong></div>
            <div className="stat"><span>Pico no período</span><strong>{stats.peakListeners}</strong></div>
            <div className="stat"><span>Média de ouvintes</span><strong>{String(stats.avgListeners).replace('.', ',')}</strong></div>
            <div className="stat"><span>Horas ouvidas (est.)</span><strong>{String(stats.listeningHours).replace('.', ',')} h</strong></div>
            <div className="stat"><span>Músicas tocadas</span><strong>{stats.plays}</strong></div>
            <div className="stat">
              <span>Pedidos</span>
              <strong>{stats.requests.total}</strong>
              <span className="muted small">
                {stats.requests.played} tocados · {stats.requests.rejected} recusados/expirados
              </span>
            </div>
            <div className="stat">
              <span>Biblioteca</span>
              <strong>{stats.library.tracks} faixas</strong>
              <span className="muted small">
                +{stats.library.addedInPeriod} no período · {fmtMb(stats.library.usedBytes)}
              </span>
            </div>
          </section>

          <section className="panel-card">
            <h3>Ouvintes ao longo do tempo</h3>
            <ListenerChart stats={stats} />
          </section>

          <div className="two-col">
            <TopList
              title="🎵 Músicas mais tocadas"
              empty="Ainda nada tocou neste período."
              rows={stats.topTracks.map((t) => ({
                label: `${t.artist} — ${t.title}`,
                value: `${t.plays}×`,
              }))}
            />
            <TopList
              title="🎤 Artistas mais tocados"
              empty="Ainda nada tocou neste período."
              rows={stats.topArtists.map((a) => ({ label: a.artist, value: `${a.plays}×` }))}
            />
            <TopList
              title="✉ Mais pedidas"
              empty="Sem pedidos neste período."
              rows={stats.mostRequested.map((t) => ({
                label: `${t.artist} — ${t.title}`,
                value: `${t.requests} pedido(s)`,
              }))}
            />
            <TopList
              title="🎙 Horas de locutor"
              empty="Sem emissões de locutores neste período."
              rows={stats.djHours.map((d) => ({
                label: `${d.displayName} (${d.sessions} emissão(ões))`,
                value: fmtHours(d.seconds),
              }))}
            />
          </div>
        </>
      )}
    </div>
  );
}
