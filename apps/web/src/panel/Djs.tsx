import { useCallback, useEffect, useState } from 'react';
import type { DjScheduleWindow, DjSession, Radio, RadioDj } from '@servidor-radio/shared';
import { api, type DjConnection } from '../api';

const DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

const formatWindow = (w: DjScheduleWindow) => `${DAYS[w.dayOfWeek]} ${w.startTime}–${w.endTime}`;
const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const formatDuration = (seconds: number | null) =>
  seconds === null ? 'a decorrer' : `${Math.floor(seconds / 3600)}h${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}`;

export default function Djs({
  radio,
  onRadioChanged,
}: {
  radio: Radio;
  onRadioChanged: () => Promise<void>;
}) {
  const [djs, setDjs] = useState<RadioDj[]>([]);
  const [sessions, setSessions] = useState<DjSession[]>([]);
  const [connection, setConnection] = useState<DjConnection | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.djs(radio.id);
      setDjs(res.djs);
      setSessions(res.sessions);
      setConnection(res.connection);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar locutores');
    }
  }, [radio.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const copyConnection = async (dj: RadioDj) => {
    if (!connection) return;
    const text = [
      `Servidor: ${connection.host}`,
      `Porta: ${connection.port ?? '—'}`,
      `Mount: ${connection.mount}`,
      `Utilizador: ${dj.username}`,
      'Password: (a definida no painel)',
    ].join('\n');
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setNotice(`Dados de ligação de ${dj.displayName} copiados.`);
  };

  return (
    <section className="panel-card">
      <h2>Locutores — {radio.name}</h2>
      <p className="muted small">
        Cada locutor liga ao harbor com o seu utilizador e password. Fora da janela de horário
        (fuso {radio.timezone}) a ligação é recusada, salvo se permitires abaixo. Sem janelas
        definidas, o locutor pode entrar a qualquer hora.
      </p>
      {error && <p className="error">{error}</p>}
      {notice && <p className="muted small">{notice}</p>}

      <label className="check">
        <input
          type="checkbox"
          checked={radio.allowDjOutsideSchedule}
          onChange={async (e) => {
            await api.updateRadio(radio.id, { allowDjOutsideSchedule: e.target.checked });
            await onRadioChanged();
            await load();
          }}
        />{' '}
        Permitir locutores fora do horário
      </label>

      <CreateDj radio={radio} onCreated={load} onError={setError} />

      {djs.length === 0 ? (
        <p className="muted">
          Sem locutores ainda. Enquanto não houver contas ativas, a ligação usa a credencial
          legada <code>source</code> mostrada no cartão da rádio.
        </p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Locutor</th>
                <th>Utilizador</th>
                <th>Horário ({radio.timezone})</th>
                <th>Estado</th>
                <th aria-label="Ações" />
              </tr>
            </thead>
            <tbody>
              {djs.map((dj) => (
                <tr key={dj.id}>
                  <td>{dj.displayName}</td>
                  <td><code>{dj.username}</code></td>
                  <td className="muted">
                    {dj.schedules.length ? dj.schedules.map(formatWindow).join(' · ') : 'sem restrição'}
                  </td>
                  <td><span className={`status-dot ${dj.active ? 'ok' : 'off'}`} aria-hidden="true" /> {dj.active ? 'ativo' : 'desativado'}</td>
                  <td className="row-actions">
                    <button onClick={() => void copyConnection(dj)}>Copiar ligação</button>
                    <button
                      onClick={async () => {
                        await api.updateDj(radio.id, dj.id, { active: !dj.active });
                        await load();
                      }}
                    >
                      {dj.active ? 'Desativar' : 'Ativar'}
                    </button>
                    <button
                      onClick={async () => {
                        const password = window.prompt(
                          `Nova password para ${dj.displayName} (mín. 8 caracteres):`,
                        );
                        if (!password) return;
                        try {
                          await api.resetDjPassword(radio.id, dj.id, password);
                          setNotice(`Password de ${dj.displayName} reposta.`);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Erro ao repor password');
                        }
                      }}
                    >
                      Repor password
                    </button>
                    <button
                      onClick={async () => {
                        if (!window.confirm(`Apagar o locutor ${dj.displayName}?`)) return;
                        await api.deleteDj(radio.id, dj.id);
                        await load();
                      }}
                    >
                      Apagar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3>Histórico de emissões</h3>
      {sessions.length === 0 ? (
        <p className="muted">Ainda sem emissões registadas.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Locutor</th>
                <th>Entrada</th>
                <th>Saída</th>
                <th>Duração</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.id}>
                  <td>{session.displayName} <span className="muted">({session.username})</span></td>
                  <td>{formatDateTime(session.startedAt)}</td>
                  <td>{session.endedAt ? formatDateTime(session.endedAt) : '—'}</td>
                  <td>{formatDuration(session.durationSeconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CreateDj({
  radio,
  onCreated,
  onError,
}: {
  radio: Radio;
  onCreated: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [startTime, setStartTime] = useState('18:00');
  const [endTime, setEndTime] = useState('20:00');
  const [restrict, setRestrict] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const schedules: DjScheduleWindow[] = restrict
      ? days.map((dayOfWeek) => ({ dayOfWeek, startTime, endTime }))
      : [];
    try {
      await api.createDj(radio.id, {
        username: username.toLowerCase(),
        displayName,
        password,
        active: true,
        schedules,
      });
      setUsername('');
      setDisplayName('');
      setPassword('');
      await onCreated();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Erro ao criar locutor');
    }
  };

  return (
    <form className="edit-card" onSubmit={submit}>
      <h3>Novo locutor</h3>
      <div className="form-grid">
        <label>
          Nome no ar
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="DJ Duarte" required />
        </label>
        <label>
          Utilizador (ligação)
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ''))}
            placeholder="dj-duarte"
            required
          />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={8}
            required
          />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={restrict} onChange={(e) => setRestrict(e.target.checked)} />{' '}
        Restringir a uma janela de horário
      </label>
      {restrict && (
        <div className="schedule-editor">
          <div className="day-picker">
            {DAYS.map((day, index) => (
              <button
                key={day}
                type="button"
                className={days.includes(index) ? 'tab active' : 'tab'}
                onClick={() =>
                  setDays((prev) =>
                    prev.includes(index) ? prev.filter((d) => d !== index) : [...prev, index],
                  )
                }
              >
                {day}
              </button>
            ))}
          </div>
          <label>Das<input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} /></label>
          <label>Às<input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} /></label>
          <span className="muted small">Fuso {radio.timezone}; fim antes do início atravessa a meia-noite.</span>
        </div>
      )}
      <button className="primary" type="submit">Criar locutor</button>
    </form>
  );
}
