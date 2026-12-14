import { createHmac } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { DEFAULT_RADIO_SETTINGS, type PlanLimits, type Radio } from '@servidor-radio/shared';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import {
  BillingService,
  programmeConflicts,
  verifyWebhookSignature,
  type DnsResolver,
  type Mailer,
} from '../src/commercial.js';
import { loadConfig } from '../src/config.js';
import { Orchestrator, type ProcessExecutor, type ProcessHandle } from '../src/orchestrator.js';
import { MemoryStore, type UserRecord } from '../src/store.js';

const tmp = await mkdtemp(join(tmpdir(), 'sr-fase6-'));
const baseEnv = {
  JWT_SECRET: 'test-secret',
  INTERNAL_TOKEN: 'test-internal',
  SEED_DEMO: 'false',
  STREAM_DATA_DIR: join(tmp, 'data'),
  ORCHESTRATOR_ENABLED: 'false',
  BILLING_GRACE_DAYS: '7',
  BILLING_INVOICE_LEAD_DAYS: '3',
} as NodeJS.ProcessEnv;

const limits = (patch: Partial<PlanLimits> = {}): PlanLimits => ({
  maxRadios: 2,
  maxListenersPerRadio: 100,
  maxBitrateKbps: 128,
  maxDiskMb: 1024,
  maxDjs: 2,
  requestsEnabled: true,
  chatEnabled: true,
  customDomain: false,
  ...patch,
});

async function makeUser(
  store: MemoryStore,
  email: string,
  role: UserRecord['role'],
  patch: Partial<UserRecord> = {},
): Promise<UserRecord> {
  return store.createUser({
    email,
    name: email.split('@')[0],
    passwordHash: hashPassword('password123'),
    role,
    maxRadios: 5,
    maxListenersPerRadio: 1000,
    maxBitrateKbps: 320,
    maxDiskMb: 10240,
    ...patch,
  });
}

async function makeRadio(store: MemoryStore, ownerId: string, slug: string): Promise<Radio> {
  return store.createRadio({
    ownerId,
    slug,
    name: `Rádio ${slug}`,
    description: '',
    logoUrl: null,
    accentColor: '#1db954',
    status: 'active',
    maxListeners: 100,
    bitrateKbps: 128,
    diskQuotaMb: 1024,
    mount: `/${slug}`,
    timezone: 'Europe/Lisbon',
    allowDjOutsideSchedule: false,
    harborPort: null,
    streamEnabled: true,
    isLive: false,
    liveDjName: null,
    currentTitle: null,
    currentArtist: null,
    currentCoverUrl: null,
    listeners: 0,
    settings: { ...DEFAULT_RADIO_SETTINGS },
  });
}

type App = Awaited<ReturnType<typeof buildApp>>;
async function login(app: App, email: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { email, password: 'password123' },
  });
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body).token as string;
}
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('planos: limites aplicados e override do admin', () => {
  it('plano limita rádios/ouvintes/locutores; override registado liberta', async () => {
    const store = new MemoryStore();
    const config = loadConfig(baseEnv);
    const app = await buildApp(config, store);
    const admin = await makeUser(store, 'admin@exemplo.pt', 'admin');
    const cliente = await makeUser(store, 'cliente@exemplo.pt', 'cliente');
    const adminToken = await login(app, admin.email);
    const clienteToken = await login(app, cliente.email);

    const planRes = await app.inject({
      method: 'POST', url: '/plans', headers: auth(adminToken),
      payload: {
        name: 'Pequeno', priceMonthlyCents: 499, priceYearlyCents: 4990, trialDays: 0,
        limits: limits({ maxRadios: 1, maxListenersPerRadio: 50, maxDjs: 1 }),
      },
    });
    expect(planRes.statusCode).toBe(201);
    const plan = JSON.parse(planRes.body).plan;

    const subRes = await app.inject({
      method: 'POST', url: '/subscriptions', headers: auth(adminToken),
      payload: { userId: cliente.id, planId: plan.id, billingCycle: 'monthly' },
    });
    expect(subRes.statusCode).toBe(201);
    expect(JSON.parse(subRes.body).invoice.amountCents).toBe(499);

    // Ouvintes acima do plano: recusado no servidor.
    const tooBig = await app.inject({
      method: 'POST', url: '/radios', headers: auth(clienteToken),
      payload: { slug: 'radio-um', name: 'Rádio Um', maxListeners: 500 },
    });
    expect(tooBig.statusCode).toBe(403);
    const ok = await app.inject({
      method: 'POST', url: '/radios', headers: auth(clienteToken),
      payload: { slug: 'radio-um', name: 'Rádio Um', maxListeners: 50 },
    });
    expect(ok.statusCode).toBe(201);
    const radio = JSON.parse(ok.body).radio;

    // Segunda rádio excede maxRadios=1.
    const second = await app.inject({
      method: 'POST', url: '/radios', headers: auth(clienteToken),
      payload: { slug: 'radio-dois', name: 'Rádio Dois', maxListeners: 10 },
    });
    expect(second.statusCode).toBe(403);

    // Locutores: plano permite 1.
    const dj = (username: string) =>
      app.inject({
        method: 'POST', url: `/radios/${radio.id}/djs`, headers: auth(clienteToken),
        payload: { username, displayName: username, password: 'password123' },
      });
    expect((await dj('ana')).statusCode).toBe(201);
    expect((await dj('bruno')).statusCode).toBe(403);

    // Override manual do admin (registado) liberta as quotas.
    const override = await app.inject({
      method: 'PATCH', url: `/admin/users/${cliente.id}`, headers: auth(adminToken),
      payload: { quotaOverride: true, maxRadios: 5, maxListenersPerRadio: 1000 },
    });
    expect(override.statusCode).toBe(200);
    expect(JSON.parse(override.body).user.quotaOverrideBy).toBe(admin.id);
    const afterOverride = await app.inject({
      method: 'POST', url: '/radios', headers: auth(clienteToken),
      payload: { slug: 'radio-dois', name: 'Rádio Dois', maxListeners: 500 },
    });
    expect(afterOverride.statusCode).toBe(201);
    await app.close();
  });
});

describe('subscrição: ciclo completo com relógio fake', () => {
  it('trial expira → graça → suspensão pára rádios → pagamento reativa; faturas sem buracos', async () => {
    const store = new MemoryStore();
    const config = loadConfig(baseEnv);
    let clock = new Date('2026-12-14T10:00:00Z');
    const emails: string[] = [];
    const mailer: Mailer = { send: async (to) => { emails.push(to); } };
    const app = await buildApp(config, store, null, { now: () => clock, mailer });
    const admin = await makeUser(store, 'admin@exemplo.pt', 'admin');
    const cliente = await makeUser(store, 'cliente@exemplo.pt', 'cliente');
    const radio = await makeRadio(store, cliente.id, 'radio-cliente');
    const adminToken = await login(app, admin.email);

    const plan = await store.createPlan({
      ownerId: null, name: 'Base', description: '', priceMonthlyCents: 999,
      priceYearlyCents: 9990, trialDays: 14, limits: limits(), active: true,
    });
    const subRes = await app.inject({
      method: 'POST', url: '/subscriptions', headers: auth(adminToken),
      payload: { userId: cliente.id, planId: plan.id },
    });
    expect(subRes.statusCode).toBe(201);
    expect(JSON.parse(subRes.body).subscription.status).toBe('trial');
    expect(JSON.parse(subRes.body).invoice).toBeNull();

    // Trial expira: fatura emitida, estado past_due, email enviado.
    clock = new Date('2026-12-29T10:00:00Z');
    const tick1 = await app.billing.tick();
    expect(tick1).toMatchObject({ invoiced: 1, pastDue: 1, suspended: 0 });
    let sub = await store.findSubscriptionByUser(cliente.id);
    expect(sub?.status).toBe('past_due');
    expect(emails).toContain('cliente@exemplo.pt');
    const invoices = await store.listInvoices();
    expect(invoices).toHaveLength(1);
    expect(invoices[0].number).toBe(1);
    expect(invoices[0].amountCents).toBe(999);

    // Graça acaba: suspensão pára a rádio sem apagar dados.
    clock = new Date('2027-01-06T10:00:00Z');
    const tick2 = await app.billing.tick();
    expect(tick2.suspended).toBe(1);
    expect((await store.findRadioById(radio.id))?.status).toBe('suspended');
    expect((await store.findInvoiceById(invoices[0].id))?.status).toBe('overdue');

    // Pagamento manual reativa subscrição e rádio, com período novo.
    const payRes = await app.inject({
      method: 'POST', url: `/invoices/${invoices[0].id}/pay`, headers: auth(adminToken),
      payload: { method: 'transferencia', reference: 'TRF-1' },
    });
    expect(payRes.statusCode).toBe(200);
    sub = await store.findSubscriptionByUser(cliente.id);
    expect(sub?.status).toBe('active');
    expect(new Date(sub!.currentPeriodEnd) > clock).toBe(true);
    expect((await store.findRadioById(radio.id))?.status).toBe('active');

    // Renovação: fatura gerada com antecedência, numeração sequencial.
    clock = new Date(new Date(sub!.currentPeriodEnd).getTime() - 2 * 24 * 3600_000);
    await app.billing.tick();
    const all = await store.listInvoices();
    expect(all.map((i) => i.number)).toEqual([1, 2]);
    expect(all[1].status).toBe('pending');

    // Cliente não pode registar o próprio pagamento manual.
    const clienteToken = await login(app, cliente.email);
    const selfPay = await app.inject({
      method: 'POST', url: `/invoices/${all[1].id}/pay`, headers: auth(clienteToken),
      payload: {},
    });
    expect(selfPay.statusCode).toBe(403);

    // Vista do cliente: plano, uso, faturas e lembretes.
    const overview = await app.inject({
      method: 'GET', url: '/billing/me', headers: auth(clienteToken),
    });
    const body = JSON.parse(overview.body).overview;
    expect(body.plan.name).toBe('Base');
    expect(body.usage.radios).toBe(1);
    expect(body.invoices).toHaveLength(2);
    expect(body.reminders.some((r: { kind: string }) => r.kind === 'invoice_due')).toBe(true);
    await app.close();
  });
});

describe('revendedores: isolamento e teto agregado', () => {
  it('revendedor A não vê nem toca em clientes do B; não vende acima do teto', async () => {
    const store = new MemoryStore();
    const config = loadConfig(baseEnv);
    const app = await buildApp(config, store);
    const admin = await makeUser(store, 'admin@exemplo.pt', 'admin');
    const adminToken = await login(app, admin.email);

    const makeReseller = async (email: string) => {
      const res = await app.inject({
        method: 'POST', url: '/admin/resellers', headers: auth(adminToken),
        payload: {
          email, name: email, password: 'password123',
          limits: { maxClients: 5, maxRadios: 2, maxListenersTotal: 200, maxDiskMb: 2048 },
        },
      });
      expect(res.statusCode).toBe(201);
      return JSON.parse(res.body).user;
    };
    const resellerA = await makeReseller('rev-a@exemplo.pt');
    const resellerB = await makeReseller('rev-b@exemplo.pt');
    const tokenA = await login(app, 'rev-a@exemplo.pt');
    const tokenB = await login(app, 'rev-b@exemplo.pt');

    const clientRes = await app.inject({
      method: 'POST', url: '/reseller/clients', headers: auth(tokenA),
      payload: { email: 'cli-a@exemplo.pt', name: 'Cliente A', password: 'password123' },
    });
    expect(clientRes.statusCode).toBe(201);
    const clientA = JSON.parse(clientRes.body).user;
    expect(clientA.resellerId).toBe(resellerA.id);

    // B não vê o cliente de A (lista, faturação, subscrição).
    const listB = await app.inject({ method: 'GET', url: '/reseller/clients', headers: auth(tokenB) });
    expect(JSON.parse(listB.body).clients).toHaveLength(0);
    const billingB = await app.inject({
      method: 'GET', url: `/billing/users/${clientA.id}`, headers: auth(tokenB),
    });
    expect(billingB.statusCode).toBe(403);

    // Plano próprio de A dentro do teto; plano grande demais é recusado.
    const planRes = await app.inject({
      method: 'POST', url: '/plans', headers: auth(tokenA),
      payload: {
        name: 'Plano A', priceMonthlyCents: 799, priceYearlyCents: 7990, trialDays: 0,
        limits: limits({ maxRadios: 2, maxListenersPerRadio: 100, maxDiskMb: 1024 }),
      },
    });
    expect(planRes.statusCode).toBe(201);
    const planA = JSON.parse(planRes.body).plan;
    const bigPlan = await app.inject({
      method: 'POST', url: '/plans', headers: auth(tokenA),
      payload: {
        name: 'Plano Enorme', priceMonthlyCents: 1, priceYearlyCents: 1, trialDays: 0,
        limits: limits({ maxRadios: 10, maxListenersPerRadio: 1000, maxDiskMb: 99999 }),
      },
    });
    expect(bigPlan.statusCode).toBe(403);

    // B não subscreve o cliente de A nem com o plano de A.
    const subB = await app.inject({
      method: 'POST', url: '/subscriptions', headers: auth(tokenB),
      payload: { userId: clientA.id, planId: planA.id },
    });
    expect(subB.statusCode).toBe(403);

    // A vende ao seu cliente: fatura do revendedor A, invisível para B.
    const subA = await app.inject({
      method: 'POST', url: '/subscriptions', headers: auth(tokenA),
      payload: { userId: clientA.id, planId: planA.id },
    });
    expect(subA.statusCode).toBe(201);
    const invoicesB = await app.inject({ method: 'GET', url: '/invoices', headers: auth(tokenB) });
    expect(JSON.parse(invoicesB.body).invoices).toHaveLength(0);
    const invoicesA = await app.inject({ method: 'GET', url: '/invoices', headers: auth(tokenA) });
    expect(JSON.parse(invoicesA.body).invoices).toHaveLength(1);

    // Teto agregado: já vendeu 2 rádios (teto), outra venda é recusada.
    const client2 = await app.inject({
      method: 'POST', url: '/reseller/clients', headers: auth(tokenA),
      payload: { email: 'cli-a2@exemplo.pt', name: 'Cliente A2', password: 'password123' },
    });
    const clientA2 = JSON.parse(client2.body).user;
    const overCap = await app.inject({
      method: 'POST', url: '/subscriptions', headers: auth(tokenA),
      payload: { userId: clientA2.id, planId: planA.id },
    });
    expect(overCap.statusCode).toBe(403);
    expect(JSON.parse(overCap.body).error).toContain('teto do revendedor');
    void resellerB;
    await app.close();
  });
});

describe('domínios próprios', () => {
  it('verifica por TXT (fake DNS) e resolve a rádio pelo Host', async () => {
    const store = new MemoryStore();
    const config = loadConfig(baseEnv);
    const txt = new Map<string, string[]>();
    const dns: DnsResolver = {
      resolveTxt: async (name) => {
        const values = txt.get(name);
        if (!values) throw new Error('ENOTFOUND');
        return values.map((v) => [v]);
      },
    };
    const app = await buildApp(config, store, null, { dns });
    const cliente = await makeUser(store, 'dono@exemplo.pt', 'cliente');
    const radio = await makeRadio(store, cliente.id, 'radio-dominio');
    const token = await login(app, cliente.email);

    // Sem plano com domínio próprio: recusado.
    const denied = await app.inject({
      method: 'POST', url: `/radios/${radio.id}/domains`, headers: auth(token),
      payload: { domain: 'radio.exemplo.pt' },
    });
    expect(denied.statusCode).toBe(403);

    const plan = await store.createPlan({
      ownerId: null, name: 'Pro', description: '', priceMonthlyCents: 2499,
      priceYearlyCents: 24990, trialDays: 0,
      limits: limits({ customDomain: true }), active: true,
    });
    const billing = new BillingService({ store, config });
    await billing.subscribe({ user: cliente, plan, seller: null, cycle: 'monthly' });

    const created = await app.inject({
      method: 'POST', url: `/radios/${radio.id}/domains`, headers: auth(token),
      payload: { domain: 'radio.exemplo.pt' },
    });
    expect(created.statusCode).toBe(201);
    const domain = JSON.parse(created.body).domain;
    expect(domain.status).toBe('pending');

    // Host ainda não verificado: 404.
    const before = await app.inject({
      method: 'GET', url: '/public/host/now-playing', headers: { host: 'radio.exemplo.pt' },
    });
    expect(before.statusCode).toBe(404);

    // TXT errado: verificação falha; TXT certo: verifica.
    txt.set('_servidor-radio.radio.exemplo.pt', ['token-errado']);
    const wrong = await app.inject({
      method: 'POST', url: `/radios/${radio.id}/domains/${domain.id}/verify`, headers: auth(token),
      payload: {},
    });
    expect(wrong.statusCode).toBe(400);
    txt.set('_servidor-radio.radio.exemplo.pt', [`servidor-radio=${domain.verificationToken}`]);
    const verified = await app.inject({
      method: 'POST', url: `/radios/${radio.id}/domains/${domain.id}/verify`, headers: auth(token),
      payload: {},
    });
    expect(verified.statusCode).toBe(200);
    expect(JSON.parse(verified.body).domain.status).toBe('verified');

    const byHost = await app.inject({
      method: 'GET', url: '/public/host/now-playing', headers: { host: 'radio.exemplo.pt' },
    });
    expect(byHost.statusCode).toBe(200);
    const body = JSON.parse(byHost.body);
    expect(body.slug).toBe('radio-dominio');
    expect(body.streamUrl).toBe('http://radio.exemplo.pt/radio-dominio');
    await app.close();
  });
});

describe('grelha de programas', () => {
  it('deteta conflitos (incl. meia-noite) e a playlist programada entra no AutoDJ', async () => {
    // Conflitos puros.
    const existing = [{
      id: 'p1', radioId: 'r', dayOfWeek: 1, startTime: '22:00', endTime: '02:00',
      title: 'Noite', djId: null, playlistId: null, color: '#fff', createdAt: '', updatedAt: '',
    }];
    expect(programmeConflicts({ dayOfWeek: 2, startTime: '01:00', endTime: '03:00' }, existing)?.id).toBe('p1');
    expect(programmeConflicts({ dayOfWeek: 2, startTime: '03:00', endTime: '04:00' }, existing)).toBeNull();

    const store = new MemoryStore();
    const config = loadConfig(baseEnv);
    // Segunda-feira 2026-12-14 10:00 UTC = 10:00 em Lisboa (inverno).
    let clock = new Date('2026-12-14T10:00:00Z');
    const app = await buildApp(config, store, null, { now: () => clock });
    const cliente = await makeUser(store, 'grelha@exemplo.pt', 'cliente');
    const radio = await makeRadio(store, cliente.id, 'radio-grelha');
    const token = await login(app, cliente.email);

    const create = (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/radios/${radio.id}/programmes`, headers: auth(token), payload });
    expect((await create({ dayOfWeek: 1, startTime: '09:00', endTime: '12:00', title: 'Manhãs' })).statusCode).toBe(201);
    const conflict = await create({ dayOfWeek: 1, startTime: '11:00', endTime: '13:00', title: 'Sobreposto' });
    expect(conflict.statusCode).toBe(409);

    const schedule = await app.inject({ method: 'GET', url: '/public/radios/radio-grelha/schedule' });
    const scheduleBody = JSON.parse(schedule.body);
    expect(scheduleBody.now.title).toBe('Manhãs');
    await app.close();

    // Orquestrador: playlist do programa no ar ganha à predefinida.
    const dataDir = await mkdtemp(join(tmpdir(), 'sr-grelha-'));
    const orchConfig = loadConfig({ ...baseEnv, STREAM_DATA_DIR: dataDir });
    const mkTrack = (title: string) =>
      store.createTrack({
        radioId: radio.id, title, artist: 'Artista', album: null, coverUrl: null,
        coverPath: null, filePath: `${title}.mp3`, originalFilename: null,
        durationSeconds: 180, sizeBytes: 1000, bitrateKbps: 128, format: 'mp3', contentHash: null,
      });
    const trackDefault = await mkTrack('predefinida');
    const trackMorning = await mkTrack('manhas');
    const { DEFAULT_ROTATION } = await import('@servidor-radio/shared');
    const defaultPlaylist = await store.createPlaylist({
      radioId: radio.id, name: 'Predefinida', isDefault: true, isJingles: false,
      rotation: { ...DEFAULT_ROTATION, mode: 'sequential' },
    });
    await store.setPlaylistTracks(defaultPlaylist.id, [{ trackId: trackDefault.id, weight: 1 }]);
    const morningPlaylist = await store.createPlaylist({
      radioId: radio.id, name: 'Manhãs', isDefault: false, isJingles: false,
      rotation: { ...DEFAULT_ROTATION, mode: 'sequential' },
    });
    await store.setPlaylistTracks(morningPlaylist.id, [{ trackId: trackMorning.id, weight: 1 }]);
    const programmes = await store.listProgrammes(radio.id);
    await store.updateProgramme(programmes[0].id, { playlistId: morningPlaylist.id });

    class FakeHandle implements ProcessHandle {
      pid = 4242;
      kill() {}
      onExit() {}
      onError() {}
      onOutput() {}
    }
    const executor: ProcessExecutor = { spawn: () => new FakeHandle() };
    const orchestrator = new Orchestrator(orchConfig, store, {
      executor,
      now: () => clock,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });
    await orchestrator.syncRadio(radio);
    let m3u = await readFile(join(dataDir, 'radios', radio.slug, 'playlist.m3u'), 'utf8');
    expect(m3u).toContain('manhas.mp3');
    expect(m3u).not.toContain('predefinida.mp3');

    // Programa acaba (13:00): checkProgrammes regenera para a predefinida.
    clock = new Date('2026-12-14T13:00:00Z');
    const changed = await orchestrator.checkProgrammes();
    expect(changed).toContain(radio.slug);
    m3u = await readFile(join(dataDir, 'radios', radio.slug, 'playlist.m3u'), 'utf8');
    expect(m3u).toContain('predefinida.mp3');
    await orchestrator.shutdown();
  });
});

describe('mensagens privadas', () => {
  it('tempo real, não lidas, bloqueio, convidado recusado e privacidade da moderação', async () => {
    const store = new MemoryStore();
    const config = loadConfig(baseEnv);
    const app = await buildApp(config, store);
    const dono = await makeUser(store, 'dono@exemplo.pt', 'cliente');
    const maria = await makeUser(store, 'maria@exemplo.pt', 'ouvinte');
    const joao = await makeUser(store, 'joao@exemplo.pt', 'ouvinte');
    const radio = await makeRadio(store, dono.id, 'radio-pm');
    const mariaToken = await login(app, maria.email);
    const joaoToken = await login(app, joao.email);
    const donoToken = await login(app, dono.email);

    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const wsJoao = new WebSocket(
      `ws://127.0.0.1:${port}/ws?slug=${radio.slug}&token=${joaoToken}`,
    );
    const received: { type: string; message?: { body: string }; unread?: number }[] = [];
    wsJoao.on('message', (data) => received.push(JSON.parse(data.toString())));
    await new Promise<void>((resolvePromise, reject) => {
      wsJoao.on('open', () => resolvePromise());
      wsJoao.on('error', reject);
    });
    await new Promise((r) => setTimeout(r, 150));

    // Maria envia por HTTP; João recebe em tempo real + contador de não lidas.
    const sent = await app.inject({
      method: 'POST', url: `/radios/${radio.id}/pm/${joao.id}`, headers: auth(mariaToken),
      payload: { body: 'Olá João!' },
    });
    expect(sent.statusCode).toBe(201);
    await new Promise((r) => setTimeout(r, 200));
    expect(received.some((e) => e.type === 'pm-message' && e.message?.body === 'Olá João!')).toBe(true);
    expect(received.some((e) => e.type === 'pm-unread' && e.unread === 1)).toBe(true);

    // Convidado (sem token) não envia PM.
    const guest = await app.inject({
      method: 'POST', url: `/radios/${radio.id}/pm/${joao.id}`,
      payload: { body: 'sou convidado' },
    });
    expect(guest.statusCode).toBe(401);

    // Privacidade: dono não vê PMs sem denúncia.
    const reportsBefore = await app.inject({
      method: 'GET', url: `/radios/${radio.id}/pm/reports`, headers: auth(donoToken),
    });
    expect(JSON.parse(reportsBefore.body).conversations).toHaveLength(0);

    // João lê (marca lidas) e denuncia; só então a moderação vê a conversa.
    const thread = await app.inject({
      method: 'GET', url: `/radios/${radio.id}/pm/${maria.id}`, headers: auth(joaoToken),
    });
    const messages = JSON.parse(thread.body).messages;
    expect(messages).toHaveLength(1);
    const unread = await app.inject({
      method: 'GET', url: `/radios/${radio.id}/pm/unread`, headers: auth(joaoToken),
    });
    expect(JSON.parse(unread.body).unread).toBe(0);
    await app.inject({
      method: 'POST', url: `/radios/${radio.id}/pm/messages/${messages[0].id}/report`,
      headers: auth(joaoToken), payload: {},
    });
    const reportsAfter = await app.inject({
      method: 'GET', url: `/radios/${radio.id}/pm/reports`, headers: auth(donoToken),
    });
    expect(JSON.parse(reportsAfter.body).conversations).toHaveLength(1);

    // Bloqueio: João bloqueia Maria; Maria deixa de conseguir enviar.
    await app.inject({
      method: 'POST', url: `/radios/${radio.id}/pm/${maria.id}/block`,
      headers: auth(joaoToken), payload: {},
    });
    const blocked = await app.inject({
      method: 'POST', url: `/radios/${radio.id}/pm/${joao.id}`, headers: auth(mariaToken),
      payload: { body: 'ainda aí?' },
    });
    expect(blocked.statusCode).toBe(403);

    wsJoao.close();
    await app.close();
  });
});

describe('webhooks de gateway', () => {
  it('sem segredo desativado; com segredo rejeita assinatura inválida e aceita válida', async () => {
    const store = new MemoryStore();
    const cliente = await makeUser(store, 'hook@exemplo.pt', 'cliente');
    const plan = await store.createPlan({
      ownerId: null, name: 'Base', description: '', priceMonthlyCents: 999,
      priceYearlyCents: 9990, trialDays: 0, limits: limits(), active: true,
    });

    // Sem segredo: 503 desativado.
    const appOff = await buildApp(loadConfig(baseEnv), store);
    const off = await appOff.inject({
      method: 'POST', url: '/webhooks/stripe',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({}),
    });
    expect(off.statusCode).toBe(503);
    await appOff.close();
    expect(verifyWebhookSignature('stripe', '', '{}', 't=1,v1=abc')).toBe('disabled');

    const secret = 'whsec_teste';
    const config = loadConfig({ ...baseEnv, STRIPE_WEBHOOK_SECRET: secret });
    const app = await buildApp(config, store);
    const billing = new BillingService({ store, config });
    const { invoice } = await billing.subscribe({ user: cliente, plan, seller: null, cycle: 'monthly' });
    expect(invoice).not.toBeNull();

    const payload = JSON.stringify({
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_123', amount_total: 999, metadata: { invoiceId: invoice!.id } } },
    });
    const invalid = await app.inject({
      method: 'POST', url: '/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=123,v1=deadbeef' },
      payload,
    });
    expect(invalid.statusCode).toBe(401);

    const t = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
    const valid = await app.inject({
      method: 'POST', url: '/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${signature}` },
      payload,
    });
    expect(valid.statusCode).toBe(200);
    expect((await store.findInvoiceById(invoice!.id))?.status).toBe('paid');
    const payments = await store.listPayments();
    expect(payments[0]).toMatchObject({ method: 'stripe', reference: 'cs_123', recordedBy: null });
    await app.close();
  });
});
