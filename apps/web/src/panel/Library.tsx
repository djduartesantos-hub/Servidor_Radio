import { useCallback, useEffect, useRef, useState } from 'react';
import type { LibraryTrack, LibraryUsage, Radio } from '@servidor-radio/shared';
import { api, resolveCoverUrl } from '../api';

const formatDuration = (seconds: number | null) =>
  seconds === null ? '—' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const formatMb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export default function Library({ radio }: { radio: Radio }) {
  const [tracks, setTracks] = useState<LibraryTrack[]>([]);
  const [usage, setUsage] = useState<LibraryUsage | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('createdAt');
  const [error, setError] = useState('');
  const [uploadErrors, setUploadErrors] = useState<{ filename: string; error: string }[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState<LibraryTrack | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.tracks(radio.id, query, sort);
      setTracks(res.tracks);
      setUsage(res.usage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar biblioteca');
    }
  }, [radio.id, query, sort]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (files: FileList | File[]) => {
    const list = [...files];
    if (list.length === 0) return;
    setError('');
    setUploadErrors([]);
    setProgress(0);
    try {
      const result = await api.uploadTracks(radio.id, list, setProgress);
      setUploadErrors(result.errors);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro no upload');
    } finally {
      setProgress(null);
    }
  };

  const remove = async (track: LibraryTrack) => {
    if (!window.confirm(`Apagar "${track.artist} — ${track.title}" da biblioteca?`)) return;
    await api.deleteTrack(radio.id, track.id).catch((err) =>
      setError(err instanceof Error ? err.message : 'Erro ao apagar'),
    );
    await load();
  };

  const usedPercent = usage ? Math.min(100, (usage.usedBytes / usage.quotaBytes) * 100) : 0;
  const duplicates = tracks.filter((t) => t.isDuplicate).length;

  return (
    <section className="panel-card">
      <h2>Biblioteca — {radio.name}</h2>
      {usage && (
        <div className="usage">
          <div className="usage-bar">
            <div style={{ width: `${usedPercent}%` }} className={usedPercent > 90 ? 'full' : ''} />
          </div>
          <span className="muted small">
            {formatMb(usage.usedBytes)} de {formatMb(usage.quotaBytes)} · {usage.trackCount} faixa(s)
            {duplicates > 0 && ` · ${duplicates} duplicada(s)`}
          </span>
        </div>
      )}

      <div
        className={dragging ? 'dropzone dragging' : 'dropzone'}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void upload(e.dataTransfer.files);
        }}
        onClick={() => fileInput.current?.click()}
      >
        <strong>Arrasta músicas para aqui</strong>
        <span className="muted small">ou clica para escolher · MP3, AAC/M4A, OGG, FLAC, WAV</span>
        <input
          ref={fileInput}
          type="file"
          accept=".mp3,.aac,.m4a,.ogg,.oga,.flac,.wav,audio/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void upload(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {progress !== null && (
        <div className="usage-bar upload-progress">
          <div style={{ width: `${progress}%` }} />
          <span className="small">A enviar… {progress}%</span>
        </div>
      )}
      {uploadErrors.map((e) => (
        <p key={e.filename} className="error small">
          {e.filename}: {e.error}
        </p>
      ))}
      {error && <p className="error">{error}</p>}

      <div className="library-tools">
        <input
          placeholder="Pesquisar artista, título, álbum…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Ordenar">
          <option value="createdAt">Mais recentes</option>
          <option value="artist">Artista</option>
          <option value="title">Título</option>
          <option value="duration">Duração</option>
        </select>
      </div>

      {tracks.length === 0 ? (
        <p className="muted empty-state">Biblioteca vazia. Arrasta os primeiros MP3 para a zona acima — o AutoDJ começa a tocar a partir deles e os ouvintes passam a poder pedi-los.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th aria-label="Capa" />
                <th>Título</th>
                <th>Artista</th>
                <th>Álbum</th>
                <th>Duração</th>
                <th>Formato</th>
                <th aria-label="Ações" />
              </tr>
            </thead>
            <tbody>
              {tracks.map((track) => (
                <tr key={track.id} className={track.isDuplicate ? 'duplicate' : ''}>
                  <td>
                    {resolveCoverUrl(track.coverUrl) ? (
                      <img className="track-cover" src={resolveCoverUrl(track.coverUrl)!} alt="" />
                    ) : (
                      <span className="track-cover fallback">♫</span>
                    )}
                  </td>
                  <td>
                    {track.title}
                    {track.isDuplicate && <span className="badge-duplicate">duplicado</span>}
                  </td>
                  <td>{track.artist}</td>
                  <td className="muted">{track.album ?? '—'}</td>
                  <td>{formatDuration(track.durationSeconds)}</td>
                  <td className="muted">
                    {track.format ?? '—'}
                    {track.bitrateKbps ? ` · ${track.bitrateKbps}k` : ''}
                  </td>
                  <td className="row-actions">
                    <button onClick={() => setEditing(track)}>Editar</button>
                    <button onClick={() => void remove(track)}>Apagar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <EditTrack
          radio={radio}
          track={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </section>
  );
}

function EditTrack({
  radio,
  track,
  onClose,
  onSaved,
}: {
  radio: Radio;
  track: LibraryTrack;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState(track.artist);
  const [album, setAlbum] = useState(track.album ?? '');
  const [error, setError] = useState('');
  const coverInput = useRef<HTMLInputElement | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.updateTrack(radio.id, track.id, { title, artist, album: album || null });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao guardar');
    }
  };

  const changeCover = async (file: File) => {
    try {
      await api.uploadCover(radio.id, track.id, file);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar capa');
    }
  };

  return (
    <form className="edit-card" onSubmit={save}>
      <h3>Editar faixa</h3>
      <div className="form-grid">
        <label>Título<input value={title} onChange={(e) => setTitle(e.target.value)} required /></label>
        <label>Artista<input value={artist} onChange={(e) => setArtist(e.target.value)} required /></label>
        <label>Álbum<input value={album} onChange={(e) => setAlbum(e.target.value)} /></label>
      </div>
      {error && <p className="error small">{error}</p>}
      <div className="row-actions">
        <button className="primary" type="submit">Guardar</button>
        <button type="button" onClick={() => coverInput.current?.click()}>Trocar capa</button>
        <button type="button" className="ghost" onClick={onClose}>Cancelar</button>
        <input
          ref={coverInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void changeCover(file);
            e.target.value = '';
          }}
        />
      </div>
    </form>
  );
}
