-- Servidor_Radio — Fase 5: estatísticas, eventos do sistema, segurança
-- Idempotente: pode correr mais do que uma vez sem erro.

-- Amostras periódicas de ouvintes por rádio (lidas do Icecast).
-- Retenção configurável: STATS_SAMPLE_RETENTION_DAYS (limpeza na API).
CREATE TABLE IF NOT EXISTS listener_samples (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  radio_id UUID NOT NULL REFERENCES radios(id) ON DELETE CASCADE,
  listeners INT NOT NULL DEFAULT 0 CHECK (listeners >= 0),
  sampled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_listener_samples_radio_time
  ON listener_samples(radio_id, sampled_at);

-- Registo de eventos do sistema (arranques, crashes, restarts, alertas),
-- consultável na página de estado do painel (admin).
CREATE TABLE IF NOT EXISTS system_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  radio_id UUID REFERENCES radios(id) ON DELETE SET NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_system_events_created
  ON system_events(created_at DESC);

-- Tentativas de login (bloqueio progressivo anti brute-force).
-- Sem passwords, só email/IP/resultado. Limpeza periódica na API.
CREATE TABLE IF NOT EXISTS login_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  ip TEXT NOT NULL,
  success BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_email_time
  ON login_attempts(email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time
  ON login_attempts(ip, created_at DESC);

-- Índices para os relatórios por período (estatísticas e CSV).
CREATE INDEX IF NOT EXISTS idx_play_history_radio_time
  ON play_history(radio_id, played_at);
CREATE INDEX IF NOT EXISTS idx_dj_sessions_radio_time
  ON dj_sessions(radio_id, started_at);
