import { useCallback, useEffect, useState } from 'react';
import type { PlaylistWithTracks, Programme, Radio, RadioDj, RadioDomain } from '@servidor-radio/shared';
import { api } from '../api';

const DAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/** Grelha de programas semanal editável (Fase 6). */
export function Schedule({ radio }: { radio: Radio }) {
  const [programmes, setProgrammes] = useState<Programme[]>([]);
  const [now, setNow] = useState<Programme | null>(null);
  const [next, setNext] = useState<Programme | null>(null);
  const [playlists, setPlaylists] = useState<PlaylistWithTracks[]>([]);
  const [djs, setDjs] = useState<RadioDj[]>([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    dayOfWeek: 1, startTime: '09:00', endTime: '12:00', title: '',
    djId: '', playlistId: '', color: '#1db954',
  });

  const load = useCallback(async () => {
    try {
      const [prog, pls, djRes] = await Promise.all([
        api.programmes(radio.id),
        api.playlists(radio.id).catch(() => ({ playlists: [] })),
        api.djs(radio.id).catch(() => ({ djs: [], sessions: [], connection: null })),
      ]);
      setProgrammes(prog.programmes);
      setNow(prog.now);
      setNext(prog.next);
      setPlaylists(pls.playlists);
      setDjs(djRes.djs);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar a grelha');
    }
  }, [radio.id]);

  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro');
    }
  };

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      <section className="panel-card">
        <h2>Grelha de programas — {radio.name}</h2>
        <p className="muted">
          Agora: <strong>{now ? `${now.title} (${now.startTime}–${now.endTime})` : 'AutoDJ predefinido'}</strong>
          {next && <> · A seguir: <strong>{next.title}</strong> ({DAYS[next.dayOfWeek]} {next.startTime})</>}
          {' '}· fuso {radio.timezone}. Com playlist associada, o AutoDJ usa-a durante o programa.
        </p>
        {DAYS.map((day, dayIndex) => {
          const dayProgrammes = programmes.filter((p) => p.dayOfWeek === dayIndex);
          return (
            <div key={day}>
              <h3>{day}</h3>
              {dayProgrammes.length === 0 ? (
                <p className="muted small">Sem programas — AutoDJ o dia todo.</p>
              ) : (
                <ul className="request-list">
                  {dayProgrammes.map((programme) => (
                    <li key={programme.id}>
                      <span className="request-main">
                        <span className="badge" style={{ background: programme.color }}>
                          {programme.startTime}–{programme.endTime}
                        </span>{' '}
                        <strong>{programme.title}</strong>
                        {programme.djId && (
                          <> · {djs.find((d) => d.id === programme.djId)?.displayName ?? 'locutor'}</>
                        )}
                        {programme.playlistId && (
                          <> · {playlists.find((p) => p.id === programme.playlistId)?.name ?? 'playlist'}</>
                        )}
                      </span>
                      <span className="row-actions">
                        <button
                          className="ghost"
                          onClick={() =>
                            void act(() => api.deleteProgramme(radio.id, programme.id))
                          }
                        >
                          Apagar
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        <h3>Novo programa</h3>
        <div className="form-grid">
          <label>
            Dia
            <select value={form.dayOfWeek} onChange={(e) => setForm({ ...form, dayOfWeek: Number(e.target.value) })}>
              {DAYS.map((day, i) => <option key={day} value={i}>{day}</option>)}
            </select>
          </label>
          <label>Início<input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></label>
          <label>Fim<input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></label>
          <label>Título<input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label>
            Locutor
            <select value={form.djId} onChange={(e) => setForm({ ...form, djId: e.target.value })}>
              <option value="">— AutoDJ —</option>
              {djs.map((dj) => <option key={dj.id} value={dj.id}>{dj.displayName}</option>)}
            </select>
          </label>
          <label>
            Playlist do programa
            <select value={form.playlistId} onChange={(e) => setForm({ ...form, playlistId: e.target.value })}>
              <option value="">Predefinida</option>
              {playlists.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
            </select>
          </label>
          <label>Cor<input type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} /></label>
          <button
            className="primary"
            disabled={!form.title}
            onClick={() =>
              void act(() =>
                api.createProgramme(radio.id, {
                  ...form,
                  djId: form.djId || null,
                  playlistId: form.playlistId || null,
                }),
              )
            }
          >
            Adicionar programa
          </button>
        </div>
        <p className="muted small">Horários sobrepostos são recusados; fim antes do início atravessa a meia-noite.</p>
      </section>
    </div>
  );
}

/** Domínios próprios da rádio com verificação DNS TXT (Fase 6). */
export function Domains({ radio }: { radio: Radio }) {
  const [domains, setDomains] = useState<RadioDomain[]>([]);
  const [domain, setDomain] = useState('');
  const [instructions, setInstructions] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setDomains((await api.domains(radio.id)).domains);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar domínios');
    }
  }, [radio.id]);

  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro');
    }
  };

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      <section className="panel-card">
        <h2>Domínio próprio — {radio.name}</h2>
        <p className="muted">
          Com o domínio verificado, a página pública e o stream respondem pelo teu domínio
          (ex.: radio.aminhaempresa.pt). Requer plano com domínio próprio, registo DNS
          A/CNAME para a plataforma e certificado HTTPS no servidor (ver guia de produção).
        </p>
        {domains.length === 0 ? (
          <p className="muted">Sem domínios registados — a rádio responde em /radio/{radio.slug}.</p>
        ) : (
          <ul className="request-list">
            {domains.map((entry) => (
              <li key={entry.id}>
                <span className="request-main">
                  <strong>{entry.domain}</strong> —{' '}
                  {entry.status === 'verified' ? (<><span className="status-dot ok" aria-hidden="true" /> verificado</>) : (<><span className="status-dot warn" aria-hidden="true" /> por verificar</>)}
                  <span className="muted small">
                    {' '}· TXT <code>_servidor-radio.{entry.domain}</code> ={' '}
                    <code>{entry.verificationToken}</code>
                  </span>
                </span>
                <span className="row-actions">
                  {entry.status !== 'verified' && (
                    <button onClick={() => void act(() => api.verifyDomain(radio.id, entry.id))}>
                      Verificar DNS
                    </button>
                  )}
                  <button className="ghost" onClick={() => void act(() => api.deleteDomain(radio.id, entry.id))}>
                    Remover
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="form-grid">
          <label>
            Domínio
            <input
              placeholder="radio.aminhaempresa.pt"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
            />
          </label>
          <button
            className="primary"
            disabled={!domain}
            onClick={() =>
              void act(async () => {
                const res = await api.createDomain(radio.id, domain);
                setInstructions(res.instructions);
                setDomain('');
              })
            }
          >
            Registar domínio
          </button>
        </div>
        {instructions && <p className="notice">{instructions}</p>}
      </section>
    </div>
  );
}
