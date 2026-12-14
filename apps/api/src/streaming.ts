import type { Radio } from '@servidor-radio/shared';

export interface IcecastOptions {
  hostname: string;
  port: number;
  sourcePassword: string;
  adminPassword: string;
  relayPassword: string;
  maxClients: number;
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Gera a configuração do Icecast com um mount por rádio e limites por rádio. */
export function generateIcecastConfig(radios: Radio[], opts: IcecastOptions): string {
  const mounts = radios
    .filter((r) => r.status === 'active')
    .map(
      (r) => `  <mount type="normal">
    <mount-name>${xmlEscape(r.mount)}</mount-name>
    <max-listeners>${r.maxListeners}</max-listeners>
    <stream-name>${xmlEscape(r.name)}</stream-name>
    <stream-description>${xmlEscape(r.description)}</stream-description>
    <bitrate>${r.bitrateKbps}</bitrate>
    <type>audio/mpeg</type>
  </mount>`,
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- Gerado pelo Servidor_Radio. Não editar à mão: regenerar a partir do painel. -->
<icecast>
  <location>Servidor_Radio</location>
  <admin>admin@${xmlEscape(opts.hostname)}</admin>
  <limits>
    <clients>${opts.maxClients}</clients>
    <sources>${Math.max(radios.length * 2, 4)}</sources>
    <queue-size>524288</queue-size>
    <burst-on-connect>1</burst-on-connect>
    <burst-size>65536</burst-size>
  </limits>
  <authentication>
    <source-password>${xmlEscape(opts.sourcePassword)}</source-password>
    <relay-password>${xmlEscape(opts.relayPassword)}</relay-password>
    <admin-user>admin</admin-user>
    <admin-password>${xmlEscape(opts.adminPassword)}</admin-password>
  </authentication>
  <hostname>${xmlEscape(opts.hostname)}</hostname>
  <listen-socket>
    <port>${opts.port}</port>
  </listen-socket>
${mounts}
  <fileserve>1</fileserve>
  <paths>
    <basedir>/usr/share/icecast</basedir>
    <logdir>/var/log/icecast</logdir>
    <webroot>/usr/share/icecast/web</webroot>
    <adminroot>/usr/share/icecast/admin</adminroot>
  </paths>
  <logging>
    <accesslog>access.log</accesslog>
    <errorlog>error.log</errorlog>
    <loglevel>3</loglevel>
  </logging>
  <security>
    <chroot>0</chroot>
  </security>
</icecast>
`;
}

export interface LiquidsoapOptions {
  icecastHost: string;
  icecastPort: number;
  sourcePassword: string;
  /** Porta do harbor onde o locutor ao vivo liga (ex.: 8001 + índice). */
  harborPort: number;
  harborPassword: string;
  mediaDir: string;
  playlistFile: string;
}

const liqEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * Script Liquidsoap de AutoDJ por rádio:
 * playlist em rotação, fallback de silêncio, e locutor ao vivo via harbor
 * com prioridade — quando o locutor liga, o AutoDJ sai; quando desliga, volta.
 */
export function generateLiquidsoapScript(radio: Radio, opts: LiquidsoapOptions): string {
  return `#!/usr/bin/liquidsoap
# AutoDJ da rádio "${liqEscape(radio.name)}" (${radio.slug}) — gerado pelo Servidor_Radio.

settings.log.level := 3
settings.harbor.bind_addrs := ["0.0.0.0"]

# --- AutoDJ: playlist gerada a partir da biblioteca da rádio ---
autodj = playlist(
  mode="randomize",
  reload_mode="watch",
  "${liqEscape(opts.playlistFile)}"
)
autodj = crossfade(start_next=2.0, fade_out=2.0, fade_in=1.0, autodj)
autodj = normalize(target=-14.0, autodj)

# --- Locutor ao vivo (harbor): tem prioridade sobre o AutoDJ ---
live = input.harbor(
  "${liqEscape(radio.slug)}",
  port=${opts.harborPort},
  password="${liqEscape(opts.harborPassword)}",
  icy=true
)

# --- Cadeia final: ao vivo > AutoDJ > silêncio de segurança ---
radio = fallback(track_sensitive=false, [live, autodj, blank(duration=5.0)])
radio = mksafe(radio)

output.icecast(
  %mp3(bitrate=${radio.bitrateKbps}, samplerate=44100, stereo=true),
  host="${liqEscape(opts.icecastHost)}",
  port=${opts.icecastPort},
  password="${liqEscape(opts.sourcePassword)}",
  mount="${liqEscape(radio.mount)}",
  name="${liqEscape(radio.name)}",
  description="${liqEscape(radio.description)}",
  genre="Radio",
  radio
)
`;
}
