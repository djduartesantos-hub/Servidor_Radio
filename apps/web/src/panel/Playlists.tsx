import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_ROTATION,
  type LibraryTrack,
  type PlaylistWithTracks,
  type Radio,
  type RotationRules,
} from '@servidor-radio/shared';
import { api } from '../api';

export default function Playlists({ radio }: { radio: Radio }) {
  const [playlists, setPlaylists] = useState<PlaylistWithTracks[]>([]);
  const [library, setLibrary] = useState<LibraryTrack[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newJingles, setNewJingles] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [{ playlists: list }, { tracks }] = await Promise.all([
        api.playlists(radio.id),
        api.tracks(radio.id),
      ]);
      setPlaylists(list);
      setLibrary(tracks);
      setSelectedId((prev) => prev ?? list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar playlists');
    }
  }, [radio.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = playlists.find((p) => p.id === selectedId) ?? null;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const { playlist } = await api.createPlaylist(radio.id, {
        name: newName,
        isJingles: newJingles,
        isDefault: playlists.length === 0 && !newJingles,
        rotation: DEFAULT_ROTATION,
      });
      setNewName('');
      setNewJingles(false);
      await load();
      setSelectedId(playlist.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar playlist');
    }
  };

  return (
    <section className="panel-card">
      <h2>Playlists e rotação — {radio.name}</h2>
      <p className="muted small">
        A playlist <strong>predefinida</strong> é a rotação do AutoDJ. Sem playlist predefinida,
        o AutoDJ toca toda a biblioteca em shuffle. Mudanças entram sem derrubar ouvintes.
      </p>
      {error && <p className="error">{error}</p>}

      <form className="inline-form" onSubmit={create}>
        <input
          placeholder="Nome da playlist (ex.: Hits, Jingles)"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          required
        />
        <label className="check">
          <input
            type="checkbox"
            checked={newJingles}
            onChange={(e) => setNewJingles(e.target.checked)}
          />{' '}
          Playlist de jingles
        </label>
        <button className="primary" type="submit">Criar</button>
      </form>

      {playlists.length === 0 ? (
        <p className="muted">Ainda não há playlists. Cria a primeira acima.</p>
      ) : (
        <>
          <div className="playlist-tabs">
            {playlists.map((playlist) => (
              <button
                key={playlist.id}
                className={playlist.id === selectedId ? 'tab active' : 'tab'}
                onClick={() => setSelectedId(playlist.id)}
              >
                {playlist.name}
                {playlist.isDefault && ' ★'}
                {playlist.isJingles && ' (jingles)'}
                <span className="muted"> ({playlist.tracks.length})</span>
              </button>
            ))}
          </div>
          {selected && (
            <PlaylistEditor
              key={selected.id}
              radio={radio}
              playlist={selected}
              playlists={playlists}
              library={library}
              onChanged={load}
              onError={setError}
            />
          )}
        </>
      )}
    </section>
  );
}

function PlaylistEditor({
  radio,
  playlist,
  playlists,
  library,
  onChanged,
  onError,
}: {
  radio: Radio;
  playlist: PlaylistWithTracks;
  playlists: PlaylistWithTracks[];
  library: LibraryTrack[];
  onChanged: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [entries, setEntries] = useState(
    playlist.tracks.map((e) => ({ trackId: e.track.id, weight: e.weight })),
  );
  const [rotation, setRotation] = useState<RotationRules>(playlist.rotation);
  const [addTrackId, setAddTrackId] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [saved, setSaved] = useState('');

  const trackById = new Map(library.map((t) => [t.id, t]));
  const available = library.filter((t) => !entries.some((e) => e.trackId === t.id));

  const saveEntries = async (next: { trackId: string; weight: number }[]) => {
    setEntries(next);
    try {
      await api.setPlaylistTracks(radio.id, playlist.id, next);
      setSaved('Guardado — rotação atualizada no AutoDJ.');
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Erro ao guardar playlist');
    }
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= entries.length) return;
    const next = [...entries];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    void saveEntries(next);
  };

  const saveRotation = async () => {
    try {
      await api.updatePlaylist(radio.id, playlist.id, { rotation });
      setSaved('Regras de rotação guardadas.');
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Erro ao guardar regras');
    }
  };

  return (
    <div className="playlist-editor">
      <div className="row-actions spread">
        <strong>
          {playlist.name}
          {playlist.isDefault && <span className="badge autodj"> ★ predefinida</span>}
          {playlist.isJingles && <span className="badge">jingles</span>}
        </strong>
        <span className="row-actions">
          {!playlist.isDefault && !playlist.isJingles && (
            <button
              onClick={async () => {
                await api.updatePlaylist(radio.id, playlist.id, { isDefault: true });
                await onChanged();
              }}
            >
              ★ Tornar predefinida
            </button>
          )}
          <button
            onClick={async () => {
              if (!window.confirm(`Apagar a playlist "${playlist.name}"?`)) return;
              await api.deletePlaylist(radio.id, playlist.id);
              await onChanged();
            }}
          >
            Apagar playlist
          </button>
        </span>
      </div>

      <div className="inline-form">
        <select value={addTrackId} onChange={(e) => setAddTrackId(e.target.value)}>
          <option value="">Adicionar faixa da biblioteca…</option>
          {available.map((track) => (
            <option key={track.id} value={track.id}>
              {track.artist} — {track.title}
            </option>
          ))}
        </select>
        <button
          disabled={!addTrackId}
          onClick={() => {
            void saveEntries([...entries, { trackId: addTrackId, weight: 1 }]);
            setAddTrackId('');
          }}
        >
          Adicionar
        </button>
      </div>
      {library.length === 0 && (
        <p className="muted small">A biblioteca está vazia — faz upload de músicas primeiro.</p>
      )}

      <ol className="playlist-entries">
        {entries.map((entry, index) => {
          const track = trackById.get(entry.trackId);
          return (
            <li
              key={entry.trackId}
              draggable
              onDragStart={() => setDragIndex(index)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIndex !== null) move(dragIndex, index);
                setDragIndex(null);
              }}
            >
              <span className="drag-handle" title="Arrastar para reordenar">⠿</span>
              <span className="entry-name">
                {track ? `${track.artist} — ${track.title}` : entry.trackId}
              </span>
              <label className="weight">
                peso
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={entry.weight}
                  onChange={(e) => {
                    const next = [...entries];
                    next[index] = { ...entry, weight: Number(e.target.value) || 1 };
                    setEntries(next);
                  }}
                  onBlur={() => void saveEntries(entries)}
                />
              </label>
              <span className="row-actions">
                <button onClick={() => move(index, index - 1)} aria-label="Subir">↑</button>
                <button onClick={() => move(index, index + 1)} aria-label="Descer">↓</button>
                <button
                  onClick={() => void saveEntries(entries.filter((_, i) => i !== index))}
                  aria-label="Remover"
                >
                  ✕
                </button>
              </span>
            </li>
          );
        })}
      </ol>
      {entries.length === 0 && <p className="muted">Playlist vazia.</p>}

      {!playlist.isJingles && (
        <div className="rotation-card">
          <h3>Regras de rotação</h3>
          <div className="form-grid">
            <label>
              Modo
              <select
                value={rotation.mode}
                onChange={(e) =>
                  setRotation({ ...rotation, mode: e.target.value as RotationRules['mode'] })
                }
              >
                <option value="shuffle">Aleatório (shuffle)</option>
                <option value="sequential">Sequencial (ordem da playlist)</option>
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={rotation.weighted}
                onChange={(e) => setRotation({ ...rotation, weighted: e.target.checked })}
              />{' '}
              Usar pesos das faixas
            </label>
            <label>
              Não repetir artista em (faixas)
              <input
                type="number"
                min={0}
                max={100}
                value={rotation.artistSeparationTracks}
                onChange={(e) =>
                  setRotation({ ...rotation, artistSeparationTracks: Number(e.target.value) || 0 })
                }
              />
            </label>
            <label>
              Não repetir faixa em (faixas)
              <input
                type="number"
                min={0}
                max={500}
                value={rotation.trackSeparationTracks}
                onChange={(e) =>
                  setRotation({ ...rotation, trackSeparationTracks: Number(e.target.value) || 0 })
                }
              />
            </label>
            <label>
              Jingle a cada (músicas, 0 = nunca)
              <input
                type="number"
                min={0}
                max={100}
                value={rotation.jingleEveryTracks}
                onChange={(e) =>
                  setRotation({ ...rotation, jingleEveryTracks: Number(e.target.value) || 0 })
                }
              />
            </label>
            <label>
              Playlist de jingles
              <select
                value={rotation.jinglePlaylistId ?? ''}
                onChange={(e) =>
                  setRotation({ ...rotation, jinglePlaylistId: e.target.value || null })
                }
              >
                <option value="">— nenhuma —</option>
                {playlists
                  .filter((p) => p.id !== playlist.id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.isJingles ? ' (jingles)' : ''}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <button className="primary" onClick={() => void saveRotation()}>
            Guardar regras
          </button>
        </div>
      )}
      {saved && <p className="muted small">{saved}</p>}
    </div>
  );
}
