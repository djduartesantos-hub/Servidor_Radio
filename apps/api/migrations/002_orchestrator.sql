-- Servidor_Radio — orquestrador de streaming
-- Porta harbor do locutor por rádio e estado desejado do stream
-- (false = parado manualmente; a reconciliação no arranque respeita-o).
ALTER TABLE radios ADD COLUMN IF NOT EXISTS harbor_port INT UNIQUE;
ALTER TABLE radios ADD COLUMN IF NOT EXISTS stream_enabled BOOLEAN NOT NULL DEFAULT true;
