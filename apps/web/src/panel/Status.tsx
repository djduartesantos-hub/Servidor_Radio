import { useEffect, useState } from 'react';
import type { HealthReport } from '@servidor-radio/shared';
import { api } from '../api';

const STATE_LABEL: Record<string, string> = {
  running: 'No ar',
  starting: 'A arrancar',
  restarting: 'A reiniciar',
  stopped: 'Parado',
  error: 'Erro',
};

const fmtUptime = (seconds: number) => {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
};

const fmtBytes = (bytes: number | null) =>
  bytes === null ? '—' : `${(bytes / 1024 / 1024 / 1024).toFixed(2).replace('.', ',')} GB`;

/** Página de estado do servidor (só administrador). */
export default function Status() {
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [error, setError] = useState('');

  const load = () =>
    api
      .adminHealth()
      .then(setHealth)
      .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao carregar o estado'));

  useEffect(() => {
    void load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, []);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!health) {
    return (
      <div className="skeleton-grid" aria-busy="true" aria-label="A carregar estado do servidor">
        <div className="skeleton" />
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
    );
  }

  return (
    <div className="stack">
      {health.alerts.length > 0 && (
        <section className="panel-card alerts" aria-label="Alertas">
          <h3>Alertas</h3>
          <ul>
            {health.alerts.map((alert, i) => (
              <li key={i} className={alert.level === 'error' ? 'error' : 'warn'}>
                <span className={`status-dot ${alert.level === 'error' ? 'bad' : 'warn'}`} aria-hidden="true" /> {alert.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="stats">
        <div className="stat">
          <span>Estado geral</span>
          <strong><span className={`status-dot ${health.status === 'ok' ? 'ok' : 'warn'}`} aria-hidden="true" /> {health.status === 'ok' ? 'OK' : 'Degradado'}</strong>
          <span className="muted small">uptime {fmtUptime(health.uptimeSeconds)}</span>
        </div>
        <div className="stat">
          <span>Base de dados</span>
          <strong><span className={`status-dot ${health.database.ok ? 'ok' : 'bad'}`} aria-hidden="true" /> {health.database.ok ? 'A responder' : 'Sem resposta'}</strong>
          <span className="muted small">{health.api.store} · Node {health.api.nodeVersion}</span>
        </div>
        <div className="stat">
          <span>Icecast</span>
          <strong>
            <span
              className={`status-dot ${!health.icecast.enabled ? 'off' : health.icecast.running ? 'ok' : 'bad'}`}
              aria-hidden="true"
            />{' '}
            {!health.icecast.enabled
              ? 'Desativado'
              : health.icecast.running
                ? 'A correr'
                : 'Parado'}
          </strong>
          <span className="muted small">
            {health.icecast.pid ? `pid ${health.icecast.pid} · ` : ''}
            {health.icecast.restarts} reinício(s)
            {health.icecast.reachable === false ? ' · não responde ao estado' : ''}
          </span>
          {health.icecast.lastError && <span className="error small">{health.icecast.lastError}</span>}
        </div>
        <div className="stat">
          <span>Disco (bibliotecas)</span>
          <strong>{fmtBytes(health.disk.usedBytes)}</strong>
          <span className="muted small">
            volume {fmtBytes(health.disk.totalBytes)}
            {health.disk.usedPercent !== null
              ? ` · ${String(health.disk.usedPercent).replace('.', ',')}% usado`
              : ''}
          </span>
        </div>
      </section>

      <section className="panel-card">
        <h3>Rádios</h3>
        {health.radios.length === 0 ? (
          <p className="muted">Ainda não há rádios criadas.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Rádio</th>
                  <th>Estado</th>
                  <th>Mount</th>
                  <th>Ouvintes</th>
                  <th>Biblioteca</th>
                </tr>
              </thead>
              <tbody>
                {health.radios.map((radio) => (
                  <tr key={radio.id}>
                    <td>
                      {radio.name} <span className="muted">/{radio.slug}</span>
                      {radio.isLive && <span className="badge live"> AO VIVO</span>}
                      {radio.lastError && <div className="error small">{radio.lastError}</div>}
                    </td>
                    <td>{STATE_LABEL[radio.state] ?? radio.state}</td>
                    <td><code>{radio.mount}</code></td>
                    <td>{radio.listeners}</td>
                    <td>
                      {fmtBytes(radio.diskUsedBytes)} / {fmtBytes(radio.diskQuotaBytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel-card">
        <h3>Eventos recentes do sistema</h3>
        {health.recentEvents.length === 0 ? (
          <p className="muted">Sem eventos registados ainda.</p>
        ) : (
          <ul className="event-list">
            {health.recentEvents.map((event) => (
              <li key={event.id}>
                <span className={`status-dot ${event.level === 'error' ? 'bad' : event.level === 'warn' ? 'warn' : 'off'}`} aria-hidden="true" />
                <span className="muted small">
                  {new Date(event.createdAt).toLocaleString('pt-PT')}
                </span>
                <span>{event.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
