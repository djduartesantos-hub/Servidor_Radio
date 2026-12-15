import { isAbsolute, join } from 'node:path';
import { cleanDisplayText, displayArtist, type Radio, type Track } from '@servidor-radio/shared';

export interface IcecastOptions {
  hostname: string;
  port: number;
  sourcePassword: string;
  adminPassword: string;
  relayPassword: string;
  maxClients: number;
  /** Caminhos da instalação do Icecast (variam entre distros/imagens). */
  baseDir?: string;
  logDir?: string;
  webRoot?: string;
  adminRoot?: string;
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Gera a configuração do Icecast com um mount por rádio e limites por rádio. */
export function generateIcecastConfig(radios: Radio[], opts: IcecastOptions): string {
  const active = radios.filter((r) => r.status === 'active');
  const mounts = active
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
    <sources>${Math.max(active.length * 2, 4)}</sources>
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
    <basedir>${xmlEscape(opts.baseDir ?? '/usr/share/icecast')}</basedir>
    <logdir>${xmlEscape(opts.logDir ?? '/var/log/icecast')}</logdir>
    <webroot>${xmlEscape(opts.webRoot ?? '/usr/share/icecast/web')}</webroot>
    <adminroot>${xmlEscape(opts.adminRoot ?? '/usr/share/icecast/admin')}</adminroot>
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
  /**
   * Webhook interno de metadados: quando definido, o script avisa a API
   * a cada música e quando o locutor liga/desliga (now-playing real).
   */
  metadataWebhook?: { url: string; token: string };
  /**
   * Porta telnet local do Liquidsoap para empurrar pedidos musicais
   * (comando `pedidos.push <uri>`). Só 127.0.0.1: nunca exposta.
   */
  requestTelnetPort?: number;
}

const liqEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * Script Liquidsoap de AutoDJ por rádio:
 * playlist em rotação, fallback de silêncio, e locutor ao vivo via harbor
 * com prioridade — quando o locutor liga, o AutoDJ sai; quando desliga, volta.
 * Com metadataWebhook, reporta música atual e entrada/saída do locutor à API.
 */
export function generateLiquidsoapScript(radio: Radio, opts: LiquidsoapOptions): string {
  const hook = opts.metadataWebhook;
  // Com webhook, o harbor autentica cada locutor contra a API
  // (POST /internal/dj-auth: conta ativa + password + janela de horário
  // no fuso da rádio). Sem contas de locutor, a API aceita a credencial
  // legada source/<password derivada>. O utilizador autenticado fica em
  // sr_current_dj para o live-start/live-stop identificarem o locutor.
  const djAuthUrl = hook ? hook.url.replace(/\/internal\/metadata$/, '/internal/dj-auth') : '';
  const webhookDefs = hook
    ? `
# --- Webhook interno: now-playing real + autenticação de locutores ---
# json.stringify de um registo {..} gera objeto JSON; uma lista
# associativa [(k,v)] seria exportada como lista na 2.x, não objeto.
sr_current_dj = ref("")
def sr_notify(event, title, artist, dj, request_id) =
  ignore(http.post(
    headers=[("Content-Type", "application/json"), ("x-internal-token", "${liqEscape(hook.token)}")],
    data=json.stringify({slug="${liqEscape(radio.slug)}", event=event, title=title, artist=artist, djUsername=dj, requestId=request_id}),
    "${liqEscape(hook.url)}"
  ))
end
# Liquidsoap 2.x: auth recebe um registo {user, password, address};
# http.post devolve o corpo (string com .status_code), não um tuplo;
# string.contains pede o argumento rotulado substring=.
def sr_dj_auth(params) =
  user = params.user
  body = http.post(
    headers=[("Content-Type", "application/json"), ("x-internal-token", "${liqEscape(hook.token)}")],
    data=json.stringify({slug="${liqEscape(radio.slug)}", username=user, password=params.password}),
    "${liqEscape(djAuthUrl)}"
  )
  ok = body.status_code == 200 and string.contains(substring="\\"ok\\":true", body)
  if ok then sr_current_dj := user end
  ok
end
`
    : '';
  const harborCallbacks = hook
    ? `,
  auth=sr_dj_auth,
  on_connect=fun (_) -> sr_notify("live-start", "", "", !sr_current_dj, ""),
  on_disconnect=fun () -> sr_notify("live-stop", "", "", !sr_current_dj, "")`
    : '';
  const metadataHook = hook
    ? `
radio = source.on_metadata(radio, fun (m) -> sr_notify("metadata", m["title"], m["artist"], "", m["sr_request_id"]))
`
    : '';
  const telnetDefs = opts.requestTelnetPort
    ? `
# Servidor de comandos local (fila de pedidos): só loopback, nunca público.
settings.server.telnet.set(true)
settings.server.telnet.bind_addr.set("127.0.0.1")
settings.server.telnet.port.set(${opts.requestTelnetPort})
`
    : '';

  return `#!/usr/bin/liquidsoap
# AutoDJ da rádio "${liqEscape(radio.name)}" (${radio.slug}) — gerado pelo Servidor_Radio.
# Contém passwords: ficheiro com permissões 600, nunca vai para o repositório.

settings.log.level.set(3)
settings.harbor.bind_addrs.set(["0.0.0.0"])
${telnetDefs}${webhookDefs}
# --- AutoDJ: fila de rotação gerada pela API (pesos, separação, jingles) ---
# A ordem já vem calculada na playlist.m3u; o Liquidsoap toca-a em ciclo
# e o reload_mode="watch" apanha filas novas sem reiniciar nem derrubar ouvintes.
autodj = playlist(
  mode="normal",
  reload_mode="watch",
  "${liqEscape(opts.playlistFile)}"
)
autodj = crossfade(duration=2.0, fade_out=2.0, fade_in=1.0, autodj)
autodj = normalize(target=-14.0, autodj)

# --- Pedidos musicais: fila com prioridade sobre a rotação ---
# A API empurra pedidos aceites com o comando telnet local
# "pedidos.push annotate:...:<ficheiro>" e eles tocam a seguir à
# música atual, sem reiniciar o AutoDJ nem derrubar ouvintes.
pedidos = request.queue(id="pedidos")
pedidos = normalize(target=-14.0, pedidos)
autodj = fallback(track_sensitive=true, [pedidos, autodj])

# --- Locutor ao vivo (harbor): tem prioridade sobre o AutoDJ ---
live = input.harbor(
  "${liqEscape(radio.slug)}",
  port=${opts.harborPort},
  password="${liqEscape(opts.harborPassword)}",
  icy=true${harborCallbacks}
)

# --- Cadeia final: ao vivo > AutoDJ > silêncio de segurança ---
radio = fallback(track_sensitive=false, [live, autodj, blank(duration=5.0)])
radio = mksafe(radio)
${metadataHook}
# id="saida": comando telnet local "saida.skip" salta a música atual
# (comando de skip da fonte de saída, documentado no Liquidsoap 2.x).
output.icecast(
  %mp3(bitrate=${radio.bitrateKbps}, samplerate=44100, stereo=true),
  id="saida",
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

/**
 * Playlist .m3u do AutoDJ a partir das faixas da biblioteca.
 * Usa URIs annotate: para o Liquidsoap emitir artista/título certos
 * mesmo quando o ficheiro não tem tags.
 */
export function generatePlaylist(
  tracks: Track[],
  mediaDir: string,
  /** Pedidos em fila para tocar primeiro (fallback após reinício do AutoDJ). */
  priority: { track: Track; requestId: string }[] = [],
): string {
  const lines = ['#EXTM3U'];
  for (const { track, requestId } of priority) {
    const path = isAbsolute(track.filePath) ? track.filePath : join(mediaDir, track.filePath);
    const annotate = (v: string) =>
      v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/:/g, '\\:');
    lines.push(`#EXTINF:${track.durationSeconds ?? -1},${track.artist} - ${track.title}`);
    lines.push(
      `annotate:title="${annotate(track.title)}",artist="${annotate(track.artist)}",sr_request_id="${requestId}":${path}`,
    );
  }
  for (const track of tracks) {
    const path = isAbsolute(track.filePath) ? track.filePath : join(mediaDir, track.filePath);
    const annotate = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/:/g, '\\:');
    lines.push(`#EXTINF:${track.durationSeconds ?? -1},${track.artist} - ${track.title}`);
    lines.push(
      `annotate:title="${annotate(track.title)}",artist="${annotate(track.artist)}":${path}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Divide "Artista - Título" (formato típico do Icecast) nas duas partes. */
export function parseStreamTitle(raw: string | null | undefined): {
  artist: string | null;
  title: string | null;
} {
  // Icecast devolve entidades HTML ("&#127463;"); descodificar já aqui.
  const text = cleanDisplayText(raw);
  if (!text) return { artist: null, title: null };
  const idx = text.indexOf(' - ');
  if (idx <= 0) return { artist: null, title: text };
  return {
    artist: displayArtist(text.slice(0, idx)),
    title: cleanDisplayText(text.slice(idx + 3)) || null,
  };
}

export interface IcecastSourceStatus {
  mount: string;
  listeners: number;
  title: string | null;
  artist: string | null;
}

/**
 * Lê o JSON de /status-json.xsl do Icecast e devolve o estado por mount.
 * Tolerante a formatos: source pode ser objeto ou lista; campos em falta
 * resultam em valores neutros (nunca lança).
 */
export function parseIcecastStatus(payload: unknown): IcecastSourceStatus[] {
  const root = payload as { icestats?: { source?: unknown } } | null;
  const source = root?.icestats?.source;
  const list = Array.isArray(source) ? source : source ? [source] : [];
  const out: IcecastSourceStatus[] = [];
  for (const item of list) {
    const s = item as Record<string, unknown>;
    const listenUrl = typeof s.listenurl === 'string' ? s.listenurl : '';
    let mount = typeof s.mount === 'string' ? s.mount : '';
    if (!mount && listenUrl) {
      try {
        mount = new URL(listenUrl).pathname;
      } catch {
        mount = '';
      }
    }
    if (!mount) continue;
    const { artist, title } = parseStreamTitle(
      typeof s.title === 'string' ? s.title : typeof s.yp_currently_playing === 'string' ? s.yp_currently_playing : null,
    );
    out.push({
      mount,
      listeners: typeof s.listeners === 'number' ? s.listeners : Number(s.listeners ?? 0) || 0,
      title,
      artist: typeof s.artist === 'string' && s.artist ? displayArtist(s.artist) : artist,
    });
  }
  return out;
}
