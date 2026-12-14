-- Servidor_Radio — Fase 3/4: tempo real, chat xat-style, pedidos no AutoDJ
-- Idempotente: pode correr mais do que uma vez sem erro.

-- Definições de chat/pedidos por rádio (regras, filtro, retenção, anúncios)
ALTER TABLE radios ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT
  '{"chatEnabled":true,"chatAnnounceNowPlaying":false,"chatAnnounceRequests":true,"chatAllowLinks":false,"chatWordFilter":[],"chatRetentionDays":30,"requestsEnabled":true,"requestsRequireAuth":false,"requestCooldownSeconds":120,"requestMaxPerHour":5,"requestRecentBlockMinutes":60}'::jsonb;

-- Chat: cargos próprios (admin/dono/moderador/locutor/ouvinte/convidado),
-- autor registado, avatar, mensagens de sistema, menções e soft-delete.
-- author_role passa de enum user_role para TEXT (novos cargos de chat).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'chat_messages' AND column_name = 'author_role'
      AND udt_name = 'user_role'
  ) THEN
    ALTER TABLE chat_messages
      ALTER COLUMN author_role TYPE TEXT USING author_role::text;
  END IF;
END $$;
ALTER TABLE chat_messages ALTER COLUMN author_role SET DEFAULT 'ouvinte';
UPDATE chat_messages SET author_role = 'dono' WHERE author_role = 'cliente';
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS author_id UUID
  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS avatar_color TEXT NOT NULL DEFAULT '#1db954';
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS mentions JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted BOOLEAN NOT NULL DEFAULT false;

-- Moderadores de chat atribuídos pelo dono da rádio
CREATE TABLE IF NOT EXISTS chat_moderators (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  user_email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (radio_id, user_id)
);

-- Silêncios temporários e banimentos (por conta e/ou IP)
CREATE TABLE IF NOT EXISTS chat_sanctions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('mute', 'ban')),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ip TEXT,
  name TEXT,
  reason TEXT,
  expires_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_sanctions_radio
  ON chat_sanctions(radio_id, kind, expires_at);

-- Pedidos: estados novos (playing/expired), quem pediu (conta), título
-- denormalizado e carimbos de atualização/reprodução. status passa de
-- enum request_status para TEXT (estados novos sem ALTER TYPE).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'song_requests' AND column_name = 'status'
      AND udt_name = 'request_status'
  ) THEN
    ALTER TABLE song_requests
      ALTER COLUMN status TYPE TEXT USING status::text;
  END IF;
END $$;
ALTER TABLE song_requests ALTER COLUMN status SET DEFAULT 'pending';
ALTER TABLE song_requests ADD COLUMN IF NOT EXISTS track_title TEXT;
ALTER TABLE song_requests ADD COLUMN IF NOT EXISTS track_artist TEXT;
ALTER TABLE song_requests ADD COLUMN IF NOT EXISTS requested_by_user_id UUID
  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE song_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE song_requests ADD COLUMN IF NOT EXISTS played_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_requests_radio_status
  ON song_requests(radio_id, status, created_at);
