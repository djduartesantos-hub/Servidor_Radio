-- Servidor_Radio — Fase 2: biblioteca, uploads, playlists/rotação, locutores
-- Idempotente: pode correr mais do que uma vez sem erro.

-- Rádios: fuso horário (horários dos locutores) e regra fora-de-horário
ALTER TABLE radios ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Europe/Lisbon';
ALTER TABLE radios ADD COLUMN IF NOT EXISTS allow_dj_outside_schedule BOOLEAN NOT NULL DEFAULT false;

-- Biblioteca: tamanho/quota, formato, hash (duplicados), capa guardada
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS size_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS bitrate_kbps INT;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS format TEXT;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS content_hash TEXT;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS original_filename TEXT;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS cover_path TEXT;
CREATE INDEX IF NOT EXISTS idx_tracks_hash ON tracks(radio_id, content_hash);
CREATE INDEX IF NOT EXISTS idx_tracks_artist_title ON tracks(radio_id, lower(artist), lower(title));

-- Playlists: jingles, regras de rotação (JSON) e updated_at
ALTER TABLE playlists ADD COLUMN IF NOT EXISTS is_jingles BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playlists ADD COLUMN IF NOT EXISTS rotation JSONB NOT NULL DEFAULT
  '{"mode":"shuffle","weighted":true,"artistSeparationTracks":3,"trackSeparationTracks":10,"jingleEveryTracks":0,"jinglePlaylistId":null}'::jsonb;
ALTER TABLE playlists ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
-- No máximo uma playlist predefinida por rádio
CREATE UNIQUE INDEX IF NOT EXISTS idx_playlists_one_default
  ON playlists(radio_id) WHERE is_default = true;

-- Locutores: utilizador harbor, ativo/inativo, janelas de horário (JSON)
-- harbor_password_hash guarda o hash (scrypt) da password do locutor;
-- nunca há passwords em claro na base de dados.
ALTER TABLE radio_djs ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE radio_djs ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE radio_djs ADD COLUMN IF NOT EXISTS schedules JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE radio_djs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE radio_djs
SET username = lower(regexp_replace(display_name, '[^a-zA-Z0-9._-]+', '-', 'g'))
WHERE username IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_radio_djs_username
  ON radio_djs(radio_id, lower(username));

-- Histórico de emissões dos locutores (entrada/saída do harbor)
CREATE TABLE IF NOT EXISTS dj_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  dj_id UUID REFERENCES radio_djs(id) ON DELETE SET NULL,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  duration_seconds INT
);
CREATE INDEX IF NOT EXISTS idx_dj_sessions_radio ON dj_sessions(radio_id, started_at DESC);
