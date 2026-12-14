-- Servidor_Radio — schema inicial (Fase 0)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE user_role AS ENUM ('admin', 'cliente', 'locutor', 'ouvinte');
CREATE TYPE radio_status AS ENUM ('active', 'suspended');
CREATE TYPE request_status AS ENUM ('pending', 'queued', 'played', 'rejected');

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role user_role NOT NULL DEFAULT 'ouvinte',
  -- Quotas do plano (aplicadas no servidor, não só na interface)
  max_radios INT NOT NULL DEFAULT 1,
  max_listeners_per_radio INT NOT NULL DEFAULT 100,
  max_bitrate_kbps INT NOT NULL DEFAULT 128,
  max_disk_mb INT NOT NULL DEFAULT 1024,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE radios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  logo_url TEXT,
  accent_color TEXT NOT NULL DEFAULT '#1db954',
  status radio_status NOT NULL DEFAULT 'active',
  max_listeners INT NOT NULL DEFAULT 100 CHECK (max_listeners > 0),
  bitrate_kbps INT NOT NULL DEFAULT 128 CHECK (bitrate_kbps IN (64, 96, 128, 192, 256, 320)),
  disk_quota_mb INT NOT NULL DEFAULT 1024 CHECK (disk_quota_mb > 0),
  mount TEXT NOT NULL UNIQUE,
  -- Estado "a tocar agora" (atualizado pelo AutoDJ/locutor)
  is_live BOOLEAN NOT NULL DEFAULT false,
  live_dj_name TEXT,
  current_title TEXT,
  current_artist TEXT,
  current_cover_url TEXT,
  listeners INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_radios_owner ON radios(owner_id);

-- Locutores por rádio, com janela de horário permitida (opcional)
CREATE TABLE radio_djs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  display_name TEXT NOT NULL,
  harbor_password_hash TEXT NOT NULL,
  allowed_from TIME,
  allowed_until TIME,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (radio_id, display_name)
);

CREATE TABLE tracks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  album TEXT,
  cover_url TEXT,
  file_path TEXT NOT NULL,
  duration_seconds INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_tracks_radio ON tracks(radio_id);

CREATE TABLE playlists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE playlist_tracks (
  playlist_id UUID NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id UUID NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position INT NOT NULL DEFAULT 0,
  weight INT NOT NULL DEFAULT 1,
  PRIMARY KEY (playlist_id, track_id)
);

CREATE TABLE song_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  track_id UUID REFERENCES tracks(id) ON DELETE SET NULL,
  requested_by TEXT NOT NULL,
  dedication TEXT,
  status request_status NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_requests_radio ON song_requests(radio_id, created_at DESC);

CREATE TABLE chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  author_name TEXT NOT NULL,
  author_role user_role NOT NULL DEFAULT 'ouvinte',
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_chat_radio ON chat_messages(radio_id, created_at DESC);

CREATE TABLE play_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  cover_url TEXT,
  was_live BOOLEAN NOT NULL DEFAULT false,
  dj_name TEXT,
  played_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_history_radio ON play_history(radio_id, played_at DESC);
