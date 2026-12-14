# Servidor_Radio no Coolify — criar tudo no arranque

Se a tua VPS já tem [Coolify](https://coolify.io), não precisas do guia
manual ([`GUIA-VPS.md`](GUIA-VPS.md)): o ficheiro
[`docker-compose.coolify.yml`](../docker-compose.coolify.yml) na raiz do
repositório cria a stack completa num só deploy — Postgres, Redis, API com
orquestrador (Liquidsoap + Icecast), painel web e backups agendados — com
segredos gerados pelo Coolify, HTTPS automático e restart após reboot.

## Antes de começar

- Coolify v4 atualizado na VPS, com um domínio wildcard ou domínios
  próprios a apontar para o IP da VPS.
- Três subdomínios (registos A para o IP da VPS), por exemplo:
  `painel.exemplo.pt` (painel/páginas), `stream.exemplo.pt` (áudio) e
  `live.exemplo.pt` (locutores). Sem domínio próprio, podes usar os
  domínios gerados pelo Coolify para painel/stream e o IP da VPS para os
  locutores.
- Portas **8001–8020/tcp** abertas na firewall da VPS/fornecedor — são as
  portas harbor onde os locutores ligam (uma por rádio). O resto (80/443)
  o Coolify já usa; Postgres, Redis e API ficam internos, sem portas
  publicadas.

## Passo a passo

1. No Coolify: **+ New → Private Repository** e liga o GitHub (GitHub App
   ou deploy key) ao repositório `Servidor_Radio`, branch `main`.
2. Em **Build Pack** escolhe **Docker Compose** e em
   **Docker Compose Location** põe `/docker-compose.coolify.yml`
   (Base Directory: `/`).
3. Em **Environment Variables**, define apenas estas quatro — o Coolify
   marca-as como obrigatórias e não deixa fazer deploy sem elas:

   | Variável | Valor |
   |---|---|
   | `ADMIN_EMAIL` | o teu email de administrador |
   | `ADMIN_PASSWORD` | password forte (**12+ caracteres**, com letras e números — em produção a API recusa arrancar com menos) — é a password do admin; ainda não há troca no painel |
   | `HARBOR_PUBLIC_HOST` | `live.exemplo.pt` (ou o IP da VPS) |
   | `PLATFORM_DOMAIN` | `exemplo.pt` (domínio base, para instruções DNS dos clientes) |

   Todos os outros segredos (JWT, token interno, passwords do Postgres e
   do Icecast) são **gerados e guardados pelo Coolify** através das
   variáveis mágicas `SERVICE_PASSWORD_*` do Compose — não os inventes
   nem os ponhas no repositório.
4. Em **Domains**, atribui:
   - serviço **web** → `https://painel.exemplo.pt` (porta interna 80);
   - serviço **api** → `https://stream.exemplo.pt:8000` (o `:8000` diz ao
     proxy do Coolify que é a porta do Icecast; publicamente continua a
     ser HTTPS normal, sem porta).
5. **Deploy.** A primeira build demora uns minutos (imagem da API com
   Liquidsoap + Icecast). No arranque, a API aplica as migrations e faz o
   seed: conta admin, planos (Experimental/Base/Pro) e a rádio demo.
6. Abre `https://painel.exemplo.pt`, entra com o admin e corre os
   **8 testes de validação** do [`GUIA-VPS.md`](GUIA-VPS.md#9-testes-de-validação-faz-todos):
   upload com capa, ouvir no player, chat em dois browsers, pedido a
   tocar a seguir, locutor a interromper o AutoDJ (e recusado fora do
   horário), fluxo comercial, reboot e restauro de backup.
7. Depois de testar: muda `SEED_DEMO` para `false` nas variáveis e faz
   redeploy (senão a rádio demo volta se a apagares).

### Ainda não tens domínio?

Dá para testar já, sem comprar nada:

- `HARBOR_PUBLIC_HOST` = o **IP da VPS** (só os números, ex. `203.0.113.10`).
- `PLATFORM_DOMAIN` = `<IP>.sslip.io` (ex. `203.0.113.10.sslip.io`).
- Em **Domains**, usa os domínios gerados pelo Coolify para os serviços
  **web** e **api** (porta 8000) — são endereços temporários do tipo
  `....sslip.io`. Se não aparecerem gerados, adiciona-os manualmente
  nesse formato.
- O HTTPS pode não ficar válido nestes endereços temporários e o browser
  pode avisar — chega para testar tudo, mas não para vender.

Quando comprares um domínio (à volta de 10 €/ano): apontas
`painel.`/`stream.`/`live.` para o IP da VPS, trocas os domínios no
Coolify, atualizas `HARBOR_PUBLIC_HOST` e `PLATFORM_DOMAIN` e fazes
redeploy. Os dados e as rádios ficam onde estão.

## O que fica automático

- **HTTPS** (Let's Encrypt via proxy do Coolify) para painel e stream —
  o player nunca cai em "mixed content", porque
  `STREAM_PUBLIC_BASE_URL` vem do domínio HTTPS do serviço `api:8000`.
- **Restart após reboot** da VPS (`restart: unless-stopped` em tudo) e
  reconciliação das rádios ativas pelo orquestrador.
- **Backups** a cada 24h (variável `BACKUP_SERVICE_INTERVAL_HOURS`,
  mantém `BACKUP_KEEP`=7) para o volume `backups`: dump da BD + pastas
  das rádios. Copia-os para fora da VPS de vez em quando — backup na
  mesma máquina não protege de perder a máquina. Para os veres:
  **Persistent Storage** no Coolify ou, por SSH,
  `docker volume ls` + `docker run --rm -v <volume-backups>:/b alpine ls /b`.
- **Atualizações:** push para a `main` + **Redeploy** no Coolify (ou liga
  o webhook de auto-deploy do GitHub). As migrations correm no arranque.
  Faz backup antes de atualizações grandes.
- **Volumes persistentes** (`postgres-data`, `stream-data`, `backups`)
  sobrevivem a redeploys. Não os apagues sem backup.

## Domínios próprios dos clientes

Quando um cliente verificar o domínio dele no painel, acrescenta esse
domínio no Coolify em **Domains** apontado ao serviço **web** (porta 80) —
o Coolify emite o certificado HTTPS sozinho. O stream continua a vir do
domínio `stream.` da plataforma.

## Problemas comuns

| Sintoma | Causa provável |
|---|---|
| Deploy bloqueado por variáveis | Faltam `ADMIN_EMAIL`/`ADMIN_PASSWORD`/`HARBOR_PUBLIC_HOST`/`PLATFORM_DOMAIN` |
| API não arranca, erro de segredos | `ADMIN_PASSWORD` fraca/curta — em produção o mínimo é **12 caracteres** (a política de registo de utilizadores é 8+, mas o arranque da API exige 12+) |
| Domínio dá "No Available Server" | Serviço ainda a construir/arrancar, ou domínio do stream sem o `:8000` |
| Player não toca | Domínio do stream tem de ser o do serviço `api` porta 8000, em HTTPS |
| Locutor não liga | Portas 8001–8020 fechadas na firewall, `HARBOR_PUBLIC_HOST` errado, fora do horário ou password errada |
| Rádio demo voltou | `SEED_DEMO` continua `true` — muda para `false` e redeploy |
