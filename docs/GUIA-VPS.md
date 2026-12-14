# Servidor_Radio — Guia para subir na VPS

Guia passo a passo para pôr o Servidor_Radio a tocar numa VPS com Docker,
com HTTPS, firewall, backups e uma lista de testes de validação.
Repositório: `djduartesantos-hub/Servidor_Radio` (privado), branch `main`.

---

## 1. Escolher a VPS

O que consome recursos é o streaming: um processo AutoDJ (Liquidsoap) por
rádio e a largura de banda dos ouvintes.

**Largura de banda** (a conta que manda): ouvintes × bitrate.
Exemplo a 128 kbps: 100 ouvintes = 12,8 Mbps contínuos ≈ 4 TB/mês se
estiver sempre cheio. 500 ouvintes = 64 Mbps ≈ 20 TB/mês. Escolhe um plano
com tráfego generoso ou ilimitado e porta de pelo menos 1 Gbps.

| Cenário | vCPU | RAM | Disco | Tráfego |
|---|---|---|---|---|
| Testar / 1–3 rádios pequenas | 2 | 4 GB | 40 GB | 2–4 TB/mês |
| Começar a vender (5–15 rádios) | 4 | 8 GB | 80–160 GB | 10–20 TB/mês |
| Crescer (20+ rádios) | 8 | 16 GB | 320 GB+ | ilimitado/1 Gbps |

Disco: conta ~4 MB por música a 128 kbps (≈ 250 músicas por GB) mais
backups. Sistema operativo: **Ubuntu 24.04 LTS**. Localização: perto dos
ouvintes (Europa Ocidental para Portugal).

## 2. Domínio e DNS

Precisas de um domínio (ex.: `aminharadio.pt`). Cria estes registos A a
apontar para o IP da VPS:

| Registo | Para quê |
|---|---|
| `painel.aminharadio.pt` | Painel e páginas das rádios (HTTPS) |
| `stream.aminharadio.pt` | Stream Icecast (HTTPS) |
| `live.aminharadio.pt` | Ligação dos locutores (harbor, sem HTTPS) |

Os domínios próprios dos clientes apontam depois para o mesmo IP.

## 3. Preparar o servidor

Entra por SSH e atualiza:

```bash
ssh root@IP_DA_VPS
apt update && apt upgrade -y
apt install -y ca-certificates curl git ufw fail2ban
```

Instala o Docker (script oficial):

```bash
curl -fsSL https://get.docker.com | sh
docker --version && docker compose version
```

Firewall — só o necessário aberto:

```bash
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 8001:8020/tcp   # harbor dos locutores (uma porta por rádio)
ufw enable
```

> **Não abras** 5432 (Postgres), 6379 (Redis), 3333 (API), 5173 (web) nem
> 18001+ (telnet interno de pedidos). No passo 6 prendemo-las ao localhost.

Recomendado: cria um utilizador normal com sudo e desliga o login root por
password; deixa o `fail2ban` a proteger o SSH.

## 4. Obter o código (repositório privado)

Opção A — chave de deploy só de leitura (recomendada):

```bash
ssh-keygen -t ed25519 -C "vps-servidor-radio" -f ~/.ssh/servidor_radio
cat ~/.ssh/servidor_radio.pub
```

Cola a chave pública em GitHub → repositório `Servidor_Radio` → Settings →
Deploy keys → Add deploy key (sem "Allow write access"). Depois:

```bash
cat >> ~/.ssh/config <<'EOF'
Host github-servidor-radio
  HostName github.com
  IdentityFile ~/.ssh/servidor_radio
  IdentitiesOnly yes
EOF
git clone git@github-servidor-radio:djduartesantos-hub/Servidor_Radio.git
cd Servidor_Radio
```

Opção B — GitHub CLI: `apt install gh && gh auth login && gh repo clone djduartesantos-hub/Servidor_Radio`.

## 5. Configurar o `.env`

```bash
cp .env.example .env
nano .env
```

Gera segredos fortes (um por linha, cola cada resultado no sítio certo):

```bash
openssl rand -hex 32   # JWT_SECRET
openssl rand -hex 32   # INTERNAL_TOKEN
openssl rand -hex 24   # POSTGRES_PASSWORD (acrescenta esta linha ao .env)
openssl rand -hex 16   # ICECAST_SOURCE_PASSWORD / ADMIN / RELAY (3 diferentes)
```

Valores a definir (troca `aminharadio.pt` pelo teu domínio):

```ini
POSTGRES_PASSWORD=<gerado>
JWT_SECRET=<gerado>
INTERNAL_TOKEN=<gerado>
ADMIN_EMAIL=o-teu@email.pt
ADMIN_PASSWORD=<password forte, 8+ com letras e números>
SEED_DEMO=true
HARBOR_PUBLIC_HOST=live.aminharadio.pt
ICECAST_HOSTNAME=stream.aminharadio.pt
STREAM_PUBLIC_BASE_URL=https://stream.aminharadio.pt
PLATFORM_DOMAIN=aminharadio.pt
TRUST_PROXY=true
ICECAST_SOURCE_PASSWORD=<gerado>
ICECAST_ADMIN_PASSWORD=<gerado>
ICECAST_RELAY_PASSWORD=<gerado>
# Backups: usa UM mecanismo. No guia é o serviço `backup` do Compose,
# por isso o agendamento interno da API fica desligado (0) para não duplicar.
BACKUP_INTERVAL_HOURS=0
BACKUP_SERVICE_INTERVAL_HOURS=24
BACKUP_KEEP=7
```

Notas:
- Em produção a API **recusa arrancar** com segredos por omissão/fracos —
  é intencional; se ela não subir, lê o erro, ele lista o que falta.
- `SEED_DEMO=true` só no primeiro arranque (cria a rádio demo para
  testares; os planos e o admin são criados sempre). Depois muda para
  `false`, senão a demo volta se a apagares.
- `STRIPE_WEBHOOK_SECRET`/`MBWAY_WEBHOOK_SECRET` ficam vazios até haver
  gateway contratado. `SMTP_*` só se quiseres lembretes por email.

## 6. Fechar as portas internas

O `docker-compose.yml` de desenvolvimento expõe Postgres/Redis/API/web.
Em produção, cria um override que as prende ao localhost (o Caddy, no
passo seguinte, é a única porta de entrada web):

```bash
cat > docker-compose.override.yml <<'EOF'
services:
  postgres:
    ports: !override
      - "127.0.0.1:5432:5432"
  redis:
    ports: !override
      - "127.0.0.1:6379:6379"
  api:
    ports: !override
      - "127.0.0.1:3333:3333"
      - "127.0.0.1:8000:8000"
      - "8001-8020:8001-8020"
  web:
    ports: !override
      - "127.0.0.1:5173:80"
EOF
```

O Icecast (8000) fica atrás do Caddy em HTTPS — importante para o player
não ser bloqueado por "mixed content" nas páginas HTTPS. Os locutores
ligam direto às portas harbor 8001–8020.

## 7. HTTPS com Caddy

O Caddy obtém certificados Let's Encrypt automaticamente.

```bash
apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt update && apt install -y caddy
```

`/etc/caddy/Caddyfile`:

```
painel.aminharadio.pt {
    reverse_proxy 127.0.0.1:5173
}

stream.aminharadio.pt {
    reverse_proxy 127.0.0.1:8000
}
```

```bash
systemctl reload caddy
```

Para domínios próprios de clientes: acrescenta um bloco por domínio
verificado a apontar para `127.0.0.1:5173` (o Caddy emite o certificado
sozinho) e recarrega. O stream continua a vir de `stream.aminharadio.pt`.

## 8. Arrancar

```bash
docker compose up -d --build
docker compose --profile backup up -d backup
docker compose ps
docker compose logs -f api
```

A primeira build demora uns minutos (imagem da API com Liquidsoap +
Icecast). Quando a API disser que está a ouvir, abre
`https://painel.aminharadio.pt` e entra com o `ADMIN_EMAIL`/
`ADMIN_PASSWORD` do `.env`.

## 9. Testes de validação (faz todos)

1. **Painel e demo:** entra como admin, vê a rádio demo e os planos
   (Experimental/Base/Pro). Estado do servidor sem alertas vermelhos.
2. **Upload e AutoDJ:** na Biblioteca da rádio demo, carrega 2–3 MP3 com
   capa. Confirma artista/título/capa lidos e a rádio com estado 🟢.
3. **Ouvir:** abre a página pública da rádio (link no painel), prime
   play e ouve. Confirma capa e título a mudar entre músicas.
4. **Chat e pedidos:** abre a página em dois browsers (um em janela
   anónima), conversa no chat, pede uma música com dedicatória e confirma
   que toca a seguir com anúncio no chat.
5. **Locutor ao vivo:** cria um locutor com horário que inclua agora.
   Liga com um encoder (BUTT, Mixxx ou RadioBOSS) como fonte Icecast:
   servidor `live.aminharadio.pt`, porta harbor da rádio (vê no painel),
   mount `/<slug>`, utilizador e password do locutor. Confirma que
   interrompe o AutoDJ, aparece "AO VIVO" com o nome, e ao desligar o
   AutoDJ volta sozinho. Testa também fora do horário: deve recusar.
6. **Comercial:** cria um cliente de teste, atribui o plano Experimental,
   confirma limites aplicados; regista um pagamento manual numa fatura e
   vê a subscrição ativa.
7. **Reboot:** `reboot` à VPS e confirma que tudo volta sozinho e as
   rádios ativas voltam a tocar (reconciliação do orquestrador).
8. **Backup:** o serviço `backup` corre logo ao arrancar e depois de
   24 em 24h; os backups ficam num volume Docker (não numa pasta da VPS):
   `docker compose --profile backup exec backup ls -la /backups`.
   Testa o restauro num ambiente de teste antes de precisares dele.

Se algum passo falhar, guarda os logs (`docker compose logs api`) e o
estado no painel — é com isso que se diagnostica.

## 10. Depois do arranque

- Muda `SEED_DEMO=false` no `.env`, recria a API
  (`docker compose up -d api`) e apaga a rádio demo se não a quiseres.
- A password do admin é a do `.env` no primeiro arranque (ainda não há
  troca de password no painel) — guarda-a num gestor de passwords e
  limita quem tem papel `admin`.
- **Backups fora da VPS:** sincroniza a pasta/volume de backups para
  outro sítio (outro servidor, S3, etc.) — backup na mesma máquina não
  protege de perder a máquina.
- **Atualizações:** `git pull && docker compose up -d --build` (as
  migrations correm no arranque da API). Faz backup antes de atualizar.
- **Monitorização:** página de estado do painel + alertas de disco;
  revê `ICECAST_MAX_CLIENTS` e quotas por cliente face à banda contratada.
- **Antes de vender a sério:** gateway de pagamento (Stripe/MB WAY),
  faturação certificada AT, termos de utilização (direitos de autor das
  músicas são responsabilidade de cada cliente) e política de privacidade.

## Problemas comuns

| Sintoma | Causa provável |
|---|---|
| API não arranca, erro de segredos | `.env` com valores por omissão — gera segredos novos (passo 5) |
| Rádio em 🟡 a reiniciar | Vê os logs da rádio no painel; sem músicas na biblioteca o AutoDJ não tem o que tocar |
| Player não toca na página HTTPS | `STREAM_PUBLIC_BASE_URL` tem de ser `https://stream.…` (mixed content) |
| Locutor não liga | Porta harbor errada/fechada na firewall, fora do horário, ou password errada |
| Chat não liga | Caddy tem de passar WebSocket (faz por omissão); confirma `TRUST_PROXY=true` |
| Certificado não emite | DNS ainda não propagou ou portas 80/443 fechadas |
