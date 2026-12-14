import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type {
  BillingCycle,
  BillingOverview,
  BillingReminder,
  Invoice,
  PaymentMethod,
  Plan,
  PlanLimits,
  PrivateMessage,
  Programme,
  Radio,
  RadioDomain,
  ResellerUsage,
  Subscription,
} from '@servidor-radio/shared';
import { antiSpamError, applyWordFilter, type ChatIdentity } from './community.js';
import type { Config } from './config.js';
import type { Store, UserRecord } from './store.js';

/**
 * Comercial (Fase 6): planos, subscrições, faturas, revendedores,
 * domínios próprios, grelha de programas e mensagens privadas.
 *
 * Faturação agnóstica de gateway: não há gateway escolhido nem chaves.
 * O fluxo completo funciona com pagamento manual registado pelo
 * admin/revendedor; os webhooks Stripe/MB WAY estão prontos a ligar
 * quando o Duarte tiver chaves (ver README > Ligar Stripe / MB WAY).
 * Dinheiro sempre em cêntimos inteiros.
 */

export class CommercialError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface DnsResolver {
  resolveTxt(name: string): Promise<string[][]>;
}

export const systemDnsResolver: DnsResolver = {
  resolveTxt: (name) => resolveTxt(name),
};

export interface Mailer {
  send(to: string, subject: string, text: string): Promise<void>;
}

/**
 * Cliente SMTP mínimo (sem dependências): EHLO, AUTH LOGIN opcional,
 * MAIL/RCPT/DATA. Só é usado se SMTP_HOST estiver configurado; sem SMTP
 * os lembretes ficam só no painel e nada falha por falta de email.
 */
export function createSmtpMailer(config: Config): Mailer | null {
  const smtp = config.commercial.smtp;
  if (!smtp.host || !smtp.from) return null;
  return {
    send(to, subject, text) {
      return new Promise((resolvePromise, reject) => {
        const socket = smtp.secure
          ? tlsConnect(smtp.port, smtp.host)
          : netConnect(smtp.port, smtp.host);
        socket.setTimeout(15000, () => socket.destroy(new Error('SMTP timeout')));
        let buffer = '';
        const steps: { expect: number; send?: string }[] = [
          { expect: 220 },
          { expect: 250, send: `EHLO ${config.commercial.platformDomain}` },
          ...(smtp.user
            ? [
                { expect: 334, send: 'AUTH LOGIN' },
                { expect: 334, send: Buffer.from(smtp.user).toString('base64') },
                { expect: 235, send: Buffer.from(smtp.password).toString('base64') },
              ]
            : []),
          { expect: 250, send: `MAIL FROM:<${smtp.from}>` },
          { expect: 250, send: `RCPT TO:<${to}>` },
          { expect: 354, send: 'DATA' },
          {
            expect: 250,
            send:
              `From: ${smtp.from}\r\nTo: ${to}\r\nSubject: ${subject}\r\n` +
              `Content-Type: text/plain; charset=utf-8\r\n\r\n${text.replace(/\n\./g, '\n..')}\r\n.`,
          },
          { expect: 221, send: 'QUIT' },
        ];
        let step = 0;
        socket.on('error', reject);
        socket.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          const lines = buffer.split('\r\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!/^\d{3} /.test(line)) continue;
            const code = Number(line.slice(0, 3));
            const current = steps[step];
            if (!current) return;
            if (code !== current.expect) {
              socket.destroy();
              reject(new Error(`SMTP: esperava ${current.expect}, recebi ${line}`));
              return;
            }
            step += 1;
            const next = steps[step];
            if (!next) {
              socket.end();
              resolvePromise();
              return;
            }
            if (next.send) socket.write(`${next.send}\r\n`);
            else if (step >= steps.length) resolvePromise();
          }
        });
      });
    },
  };
}

export interface CommercialHooks {
  /** Rádios suspensas/reativadas por faturação: sincronizar streaming. */
  onRadioStatusChanged?: (radio: Radio) => Promise<void> | void;
}

export interface CommercialDeps {
  store: Store;
  config: Config;
  now?: () => Date;
  dns?: DnsResolver;
  mailer?: Mailer | null;
  hooks?: CommercialHooks;
}

const DAY_MS = 24 * 3600_000;
export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);

export function addCycle(date: Date, cycle: BillingCycle): Date {
  const next = new Date(date);
  if (cycle === 'monthly') next.setUTCMonth(next.getUTCMonth() + 1);
  else next.setUTCFullYear(next.getUTCFullYear() + 1);
  return next;
}

export const planPriceCents = (plan: Plan, cycle: BillingCycle) =>
  cycle === 'monthly' ? plan.priceMonthlyCents : plan.priceYearlyCents;

/** Limites legados (contas sem plano): quotas guardadas no utilizador. */
export function legacyLimits(user: UserRecord): PlanLimits {
  return {
    maxRadios: user.maxRadios,
    maxListenersPerRadio: user.maxListenersPerRadio,
    maxBitrateKbps: user.maxBitrateKbps,
    maxDiskMb: user.maxDiskMb,
    maxDjs: 100,
    requestsEnabled: true,
    chatEnabled: true,
    customDomain: user.quotaOverride,
  };
}

/**
 * Limites efetivos de um cliente: override manual do admin ganha ao plano;
 * com plano, mandam os limites do plano; sem plano, as quotas legadas.
 */
export async function effectiveLimits(store: Store, user: UserRecord): Promise<PlanLimits> {
  if (user.role === 'admin') {
    return {
      maxRadios: 100000,
      maxListenersPerRadio: 100000,
      maxBitrateKbps: 320,
      maxDiskMb: 1024000,
      maxDjs: 1000,
      requestsEnabled: true,
      chatEnabled: true,
      customDomain: true,
    };
  }
  if (user.quotaOverride) return { ...legacyLimits(user), customDomain: true };
  if (user.planId) {
    const plan = await store.findPlanById(user.planId);
    if (plan) return plan.limits;
  }
  return legacyLimits(user);
}

/** Aplica o plano ao cliente (copia quotas, salvo override manual). */
export async function applyPlanToUser(
  store: Store,
  user: UserRecord,
  plan: Plan,
): Promise<UserRecord> {
  const patch: Partial<UserRecord> = { planId: plan.id };
  if (!user.quotaOverride) {
    patch.maxRadios = plan.limits.maxRadios;
    patch.maxListenersPerRadio = plan.limits.maxListenersPerRadio;
    patch.maxBitrateKbps = plan.limits.maxBitrateKbps;
    patch.maxDiskMb = plan.limits.maxDiskMb;
  }
  const updated = (await store.updateUser(user.id, patch)) ?? user;
  if (!user.quotaOverride) {
    // Rádios existentes ficam dentro do plano: limites cortados para o
    // teto e funcionalidades (chat/pedidos) conforme o plano.
    for (const radio of await store.listRadios(user.id)) {
      await store.updateRadio(radio.id, {
        maxListeners: Math.min(radio.maxListeners, plan.limits.maxListenersPerRadio),
        bitrateKbps: Math.min(radio.bitrateKbps, plan.limits.maxBitrateKbps),
        diskQuotaMb: Math.min(radio.diskQuotaMb, plan.limits.maxDiskMb),
        settings: {
          ...radio.settings,
          chatEnabled: plan.limits.chatEnabled,
          requestsEnabled: plan.limits.requestsEnabled,
        },
      });
    }
  }
  return updated;
}

/* ---------------- visibilidade / isolamento ---------------- */

/** Admin vê tudo; revendedor só os seus clientes; cada um vê-se a si. */
export function canSeeUser(actor: UserRecord, target: UserRecord): boolean {
  if (actor.role === 'admin') return true;
  if (actor.id === target.id) return true;
  return actor.role === 'revendedor' && target.resellerId === actor.id;
}

export async function visibleUsers(store: Store, actor: UserRecord): Promise<UserRecord[]> {
  const users = await store.listUsers();
  return users.filter((u) => canSeeUser(actor, u));
}

/** Planos que o ator pode ver/vender: admin todos; revendedor os seus + plataforma. */
export function canSellPlan(actor: UserRecord, plan: Plan): boolean {
  if (actor.role === 'admin') return true;
  return actor.role === 'revendedor' && (plan.ownerId === actor.id || plan.ownerId === null);
}

const DEFAULT_RESELLER_LIMITS = {
  maxClients: 10,
  maxRadios: 20,
  maxListenersTotal: 2000,
  maxDiskMb: 20480,
};

/** Uso agregado de um revendedor vs o teto definido pelo admin. */
export async function resellerUsage(
  store: Store,
  reseller: UserRecord,
): Promise<ResellerUsage> {
  const caps = reseller.resellerLimits ?? DEFAULT_RESELLER_LIMITS;
  const clients = (await store.listUsers()).filter((u) => u.resellerId === reseller.id);
  const subscriptions = (await store.listSubscriptions()).filter(
    (s) => s.sellerId === reseller.id && s.status !== 'cancelled',
  );
  let radiosSold = 0;
  let listenersSold = 0;
  let diskSoldMb = 0;
  for (const sub of subscriptions) {
    const plan = await store.findPlanById(sub.planId);
    if (!plan) continue;
    radiosSold += plan.limits.maxRadios;
    listenersSold += plan.limits.maxListenersPerRadio * plan.limits.maxRadios;
    diskSoldMb += plan.limits.maxDiskMb * plan.limits.maxRadios;
  }
  return { ...caps, clients: clients.length, radiosSold, listenersSold, diskSoldMb };
}

/**
 * Um revendedor não pode vender mais do que o teto que o admin lhe deu.
 * `excludeUserId` ignora a subscrição atual desse cliente (troca de plano).
 */
export async function assertResellerCapacity(
  store: Store,
  reseller: UserRecord,
  adding: Plan,
  excludeUserId?: string,
): Promise<void> {
  const caps = reseller.resellerLimits ?? DEFAULT_RESELLER_LIMITS;
  const subscriptions = (await store.listSubscriptions()).filter(
    (s) =>
      s.sellerId === reseller.id && s.status !== 'cancelled' && s.userId !== excludeUserId,
  );
  let radios = adding.limits.maxRadios;
  let listeners = adding.limits.maxListenersPerRadio * adding.limits.maxRadios;
  let disk = adding.limits.maxDiskMb * adding.limits.maxRadios;
  for (const sub of subscriptions) {
    const plan = await store.findPlanById(sub.planId);
    if (!plan) continue;
    radios += plan.limits.maxRadios;
    listeners += plan.limits.maxListenersPerRadio * plan.limits.maxRadios;
    disk += plan.limits.maxDiskMb * plan.limits.maxRadios;
  }
  if (radios > caps.maxRadios) {
    throw new CommercialError(403, `teto do revendedor excedido: rádios (${radios}/${caps.maxRadios})`);
  }
  if (listeners > caps.maxListenersTotal) {
    throw new CommercialError(
      403,
      `teto do revendedor excedido: ouvintes (${listeners}/${caps.maxListenersTotal})`,
    );
  }
  if (disk > caps.maxDiskMb) {
    throw new CommercialError(403, `teto do revendedor excedido: disco (${disk}/${caps.maxDiskMb} MB)`);
  }
}

/* ---------------- subscrições e faturas ---------------- */

export class BillingService {
  private readonly nowFn: () => Date;
  private readonly dns: DnsResolver;
  private readonly mailer: Mailer | null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: CommercialDeps) {
    this.nowFn = deps.now ?? (() => new Date());
    this.dns = deps.dns ?? systemDnsResolver;
    this.mailer = deps.mailer !== undefined ? deps.mailer : createSmtpMailer(deps.config);
  }

  now(): Date {
    return this.nowFn();
  }

  private get store(): Store {
    return this.deps.store;
  }
  private get config(): Config {
    return this.deps.config;
  }

  /** Cria subscrição (trial se o plano tiver; senão fatura imediata). */
  async subscribe(input: {
    user: UserRecord;
    plan: Plan;
    seller: UserRecord | null;
    cycle: BillingCycle;
  }): Promise<{ subscription: Subscription; invoice: Invoice | null }> {
    const now = this.now();
    const existing = await this.store.findSubscriptionByUser(input.user.id);
    if (existing && existing.status !== 'cancelled') {
      await this.store.updateSubscription(existing.id, { status: 'cancelled' });
    }
    const trial = input.plan.trialDays > 0;
    const periodEnd = trial ? addDays(now, input.plan.trialDays) : addCycle(now, input.cycle);
    const subscription = await this.store.createSubscription({
      userId: input.user.id,
      planId: input.plan.id,
      sellerId: input.seller?.id ?? null,
      status: trial ? 'trial' : 'active',
      billingCycle: input.cycle,
      currentPeriodStart: now.toISOString(),
      currentPeriodEnd: periodEnd.toISOString(),
      trialEndsAt: trial ? periodEnd.toISOString() : null,
      graceEndsAt: null,
      cancelAtPeriodEnd: false,
      suspendedAt: null,
    });
    await applyPlanToUser(this.store, input.user, input.plan);
    let invoice: Invoice | null = null;
    if (!trial) {
      invoice = await this.issueInvoice(subscription, input.plan, now, periodEnd, now);
      if (invoice.amountCents === 0) {
        invoice = await this.markInvoicePaid(invoice, now);
      }
    }
    return { subscription, invoice };
  }

  /** Emite fatura de um período (idempotente por subscrição+início). */
  async issueInvoice(
    subscription: Subscription,
    plan: Plan,
    periodStart: Date,
    periodEnd: Date,
    dueAt: Date,
  ): Promise<Invoice> {
    const existing = (await this.store.listInvoices()).find(
      (i) =>
        i.subscriptionId === subscription.id &&
        i.periodStart === periodStart.toISOString() &&
        i.status !== 'void',
    );
    if (existing) return existing;
    const invoice = await this.store.createInvoice({
      userId: subscription.userId,
      subscriptionId: subscription.id,
      planId: plan.id,
      sellerId: subscription.sellerId,
      amountCents: planPriceCents(plan, subscription.billingCycle),
      currency: 'EUR',
      status: 'pending',
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      dueAt: dueAt.toISOString(),
      paidAt: null,
    });
    await this.notifyInvoice(invoice, plan).catch(() => undefined);
    return invoice;
  }

  private async markInvoicePaid(invoice: Invoice, when: Date): Promise<Invoice> {
    return (
      (await this.store.updateInvoice(invoice.id, {
        status: 'paid',
        paidAt: when.toISOString(),
      })) ?? invoice
    );
  }

  /**
   * Regista um pagamento (manual ou webhook). Pagamentos parciais somam;
   * ao completar, a fatura fica paga, a subscrição ativa e as rádios
   * suspensas do cliente voltam a tocar.
   */
  async payInvoice(input: {
    invoice: Invoice;
    amountCents: number;
    method: PaymentMethod;
    reference: string | null;
    recordedBy: string | null;
  }): Promise<{ invoice: Invoice; subscription: Subscription | null }> {
    if (!Number.isInteger(input.amountCents) || input.amountCents < 0) {
      throw new CommercialError(400, 'montante inválido (cêntimos inteiros)');
    }
    if (input.invoice.status === 'void') throw new CommercialError(409, 'fatura anulada');
    if (input.invoice.status === 'paid') throw new CommercialError(409, 'fatura já paga');
    const now = this.now();
    await this.store.createPayment({
      invoiceId: input.invoice.id,
      amountCents: input.amountCents,
      method: input.method,
      reference: input.reference,
      recordedBy: input.recordedBy,
    });
    const paidTotal = (await this.store.listPayments())
      .filter((p) => p.invoiceId === input.invoice.id)
      .reduce((sum, p) => sum + p.amountCents, 0);
    if (paidTotal < input.invoice.amountCents) {
      return { invoice: input.invoice, subscription: await this.store.findSubscriptionById(input.invoice.subscriptionId) };
    }
    const invoice = await this.markInvoicePaid(input.invoice, now);
    const subscription = await this.store.findSubscriptionById(invoice.subscriptionId);
    if (!subscription || subscription.status === 'cancelled') return { invoice, subscription };
    // Período já passado (pagou tarde/suspenso): novo período a partir de hoje.
    const invoiceEnd = new Date(invoice.periodEnd);
    const periodStart = invoiceEnd > now ? new Date(invoice.periodStart) : now;
    const periodEnd = invoiceEnd > now ? invoiceEnd : addCycle(now, subscription.billingCycle);
    const updated = await this.store.updateSubscription(subscription.id, {
      status: 'active',
      currentPeriodStart: periodStart.toISOString(),
      currentPeriodEnd: periodEnd.toISOString(),
      graceEndsAt: null,
      suspendedAt: null,
      trialEndsAt: null,
    });
    await this.setClientRadiosStatus(subscription.userId, 'active');
    return { invoice, subscription: updated };
  }

  async cancelSubscription(
    subscription: Subscription,
    atPeriodEnd: boolean,
  ): Promise<Subscription> {
    if (atPeriodEnd && (subscription.status === 'active' || subscription.status === 'trial')) {
      return (
        (await this.store.updateSubscription(subscription.id, { cancelAtPeriodEnd: true })) ??
        subscription
      );
    }
    const updated = await this.store.updateSubscription(subscription.id, {
      status: 'cancelled',
      cancelAtPeriodEnd: false,
    });
    await this.setClientRadiosStatus(subscription.userId, 'suspended');
    return updated ?? subscription;
  }

  /** Suspende/reativa as rádios do cliente sem apagar dados. */
  async setClientRadiosStatus(userId: string, status: 'active' | 'suspended'): Promise<Radio[]> {
    const radios = await this.store.listRadios(userId);
    const changed: Radio[] = [];
    for (const radio of radios) {
      if (radio.status === status) continue;
      const updated = await this.store.updateRadio(radio.id, { status });
      if (updated) {
        changed.push(updated);
        await this.deps.hooks?.onRadioStatusChanged?.(updated);
      }
    }
    return changed;
  }

  /**
   * Ciclo de faturação (timer ou chamada manual/testes com relógio fake):
   * trial expira → fatura + graça; período acaba → atraso; graça acaba →
   * suspensão (rádios param); renovações geram fatura com antecedência;
   * faturas vencidas passam a overdue. Devolve o que mudou.
   */
  async tick(): Promise<{ invoiced: number; pastDue: number; suspended: number; cancelled: number }> {
    const now = this.now();
    const graceDays = this.config.commercial.graceDays;
    const leadMs = this.config.commercial.invoiceLeadDays * DAY_MS;
    let invoiced = 0;
    let pastDue = 0;
    let suspended = 0;
    let cancelled = 0;

    for (const invoice of await this.store.listInvoices()) {
      if (invoice.status === 'pending' && new Date(invoice.dueAt) < now) {
        await this.store.updateInvoice(invoice.id, { status: 'overdue' });
      }
    }

    for (const sub of await this.store.listSubscriptions()) {
      if (sub.status === 'cancelled' || sub.status === 'suspended') continue;
      const plan = await this.store.findPlanById(sub.planId);
      if (!plan) continue;
      const periodEnd = new Date(sub.currentPeriodEnd);

      if (sub.status === 'trial' && periodEnd <= now) {
        if (sub.cancelAtPeriodEnd) {
          await this.cancelSubscription(sub, false);
          cancelled += 1;
          continue;
        }
        const invoice = await this.issueInvoice(sub, plan, periodEnd, addCycle(periodEnd, sub.billingCycle), periodEnd);
        invoiced += 1;
        if (invoice.amountCents === 0) {
          await this.payInvoice({ invoice, amountCents: 0, method: 'manual', reference: 'plano gratuito', recordedBy: null });
        } else {
          await this.store.updateSubscription(sub.id, {
            status: 'past_due',
            graceEndsAt: addDays(periodEnd, graceDays).toISOString(),
          });
          pastDue += 1;
        }
        continue;
      }

      if (sub.status === 'active') {
        // Fatura da renovação com antecedência.
        if (!sub.cancelAtPeriodEnd && periodEnd.getTime() - leadMs <= now.getTime()) {
          const before = (await this.store.listInvoices()).length;
          const invoice = await this.issueInvoice(
            sub, plan, periodEnd, addCycle(periodEnd, sub.billingCycle), periodEnd,
          );
          if ((await this.store.listInvoices()).length > before) invoiced += 1;
          if (invoice.amountCents === 0 && invoice.status !== 'paid') {
            await this.payInvoice({ invoice, amountCents: 0, method: 'manual', reference: 'plano gratuito', recordedBy: null });
            continue;
          }
        }
        if (periodEnd <= now) {
          if (sub.cancelAtPeriodEnd) {
            await this.cancelSubscription(sub, false);
            cancelled += 1;
            continue;
          }
          const unpaid = (await this.store.listInvoices()).some(
            (i) => i.subscriptionId === sub.id && (i.status === 'pending' || i.status === 'overdue'),
          );
          if (unpaid) {
            await this.store.updateSubscription(sub.id, {
              status: 'past_due',
              graceEndsAt: addDays(periodEnd, graceDays).toISOString(),
            });
            pastDue += 1;
          }
        }
        continue;
      }

      if (sub.status === 'past_due') {
        const graceEnds = sub.graceEndsAt ? new Date(sub.graceEndsAt) : periodEnd;
        if (graceEnds <= now) {
          await this.store.updateSubscription(sub.id, {
            status: 'suspended',
            suspendedAt: now.toISOString(),
          });
          await this.setClientRadiosStatus(sub.userId, 'suspended');
          await this.store.addSystemEvent({
            kind: 'billing.suspended',
            level: 'warn',
            radioId: null,
            message: `Subscrição ${sub.id} suspensa por falta de pagamento`,
          }).catch(() => undefined);
          suspended += 1;
        }
      }
    }
    return { invoiced, pastDue, suspended, cancelled };
  }

  start(): void {
    const minutes = this.config.commercial.billingTickMinutes;
    if (minutes <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch((err) => console.error('[faturação] ciclo falhou:', err));
    }, minutes * 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /* ---------- lembretes e email (opcional) ---------- */

  remindersFor(subscription: Subscription | null, invoices: Invoice[]): BillingReminder[] {
    const now = this.now();
    const reminders: BillingReminder[] = [];
    if (!subscription) return reminders;
    if (subscription.status === 'suspended') {
      reminders.push({
        kind: 'suspended',
        message: 'A subscrição está suspensa por falta de pagamento — as rádios estão paradas.',
        invoiceId: null,
        dueAt: null,
      });
    } else if (subscription.status === 'past_due') {
      reminders.push({
        kind: 'past_due',
        message: `Pagamento em atraso. Período de graça até ${subscription.graceEndsAt ?? '—'}.`,
        invoiceId: null,
        dueAt: subscription.graceEndsAt,
      });
    } else if (subscription.status === 'trial' && subscription.trialEndsAt) {
      const days = Math.ceil((Date.parse(subscription.trialEndsAt) - now.getTime()) / DAY_MS);
      if (days <= 3) {
        reminders.push({
          kind: 'trial_ending',
          message: `O período experimental termina em ${Math.max(0, days)} dia(s).`,
          invoiceId: null,
          dueAt: subscription.trialEndsAt,
        });
      }
    }
    for (const invoice of invoices) {
      if (invoice.status === 'overdue') {
        reminders.push({
          kind: 'invoice_overdue',
          message: `Fatura n.º ${invoice.number} vencida (${formatEur(invoice.amountCents)}).`,
          invoiceId: invoice.id,
          dueAt: invoice.dueAt,
        });
      } else if (
        invoice.status === 'pending' &&
        Date.parse(invoice.dueAt) - now.getTime() <= this.config.commercial.invoiceLeadDays * DAY_MS
      ) {
        reminders.push({
          kind: 'invoice_due',
          message: `Fatura n.º ${invoice.number} vence em breve (${formatEur(invoice.amountCents)}).`,
          invoiceId: invoice.id,
          dueAt: invoice.dueAt,
        });
      }
    }
    return reminders;
  }

  /** Email de fatura nova; sem SMTP configurado, não faz nada (nunca falha). */
  private async notifyInvoice(invoice: Invoice, plan: Plan): Promise<void> {
    if (!this.mailer) return;
    const user = await this.store.findUserById(invoice.userId);
    if (!user) return;
    await this.mailer.send(
      user.email,
      `Fatura n.º ${invoice.number} — ${plan.name}`,
      `Olá ${user.name},\n\nFoi emitida a fatura n.º ${invoice.number} do plano ${plan.name}: ` +
        `${formatEur(invoice.amountCents)}, vencimento a ${invoice.dueAt.slice(0, 10)}.\n` +
        'Podes ver e pagar no painel, em Plano e faturas.\n',
    );
  }

  /** Vista comercial completa de um cliente. */
  async overview(user: UserRecord): Promise<BillingOverview> {
    const subscription = await this.store.findSubscriptionByUser(user.id);
    const plan = subscription
      ? await this.store.findPlanById(subscription.planId)
      : user.planId
        ? await this.store.findPlanById(user.planId)
        : null;
    const invoices = (await this.store.listInvoices()).filter((i) => i.userId === user.id);
    const invoiceIds = new Set(invoices.map((i) => i.id));
    const payments = (await this.store.listPayments()).filter((p) => invoiceIds.has(p.invoiceId));
    const radios = await this.store.listRadios(user.id);
    let diskUsedBytes = 0;
    for (const radio of radios) diskUsedBytes += await this.store.diskUsageBytes(radio.id);
    return {
      plan,
      subscription,
      limits: await effectiveLimits(this.store, user),
      quotaOverride: user.quotaOverride,
      usage: {
        radios: radios.length,
        diskUsedMb: Math.round(diskUsedBytes / (1024 * 1024)),
        listeners: radios.reduce((sum, r) => sum + r.listeners, 0),
      },
      invoices: invoices.sort((a, b) => b.number - a.number),
      payments,
      reminders: this.remindersFor(subscription, invoices),
    };
  }

  /* ---------- domínios próprios ---------- */

  async verifyDomain(domain: RadioDomain): Promise<RadioDomain> {
    let records: string[][] = [];
    try {
      records = await this.dns.resolveTxt(`_servidor-radio.${domain.domain}`);
    } catch {
      records = [];
    }
    const flat = records.map((parts) => parts.join('')).map((v) => v.trim());
    const ok = flat.some(
      (v) => v === domain.verificationToken || v === `servidor-radio=${domain.verificationToken}`,
    );
    if (!ok) {
      throw new CommercialError(
        400,
        `registo TXT _servidor-radio.${domain.domain} ainda não contém o token (propagação DNS pode demorar)`,
      );
    }
    return (
      (await this.store.updateDomain(domain.id, {
        status: 'verified',
        verifiedAt: this.now().toISOString(),
      })) ?? domain
    );
  }
}

export function formatEur(cents: number): string {
  return `${(cents / 100).toFixed(2).replace('.', ',')} €`;
}

export const newDomainToken = () => `sr-verify-${randomBytes(16).toString('hex')}`;

const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
export const isValidDomain = (domain: string) => DOMAIN_RE.test(domain.toLowerCase());

/* ---------------- grelha de programas ---------------- */

const timeToMinutes = (time: string) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

/** Intervalo semanal [início, fim) em minutos; fim<=início atravessa a meia-noite. */
function programmeInterval(p: Pick<Programme, 'dayOfWeek' | 'startTime' | 'endTime'>): [number, number] {
  const start = p.dayOfWeek * 1440 + timeToMinutes(p.startTime);
  let end = p.dayOfWeek * 1440 + timeToMinutes(p.endTime);
  if (end <= start) end += 1440;
  return [start, end];
}

/** Conflito de horários na mesma rádio (inclui atravessar a meia-noite/semana). */
export function programmeConflicts(
  candidate: Pick<Programme, 'dayOfWeek' | 'startTime' | 'endTime'>,
  existing: Programme[],
  excludeId?: string,
): Programme | null {
  const [start, end] = programmeInterval(candidate);
  for (const other of existing) {
    if (excludeId && other.id === excludeId) continue;
    const [oStart, oEnd] = programmeInterval(other);
    for (const shift of [-10080, 0, 10080]) {
      if (start < oEnd + shift && oStart + shift < end) return other;
    }
  }
  return null;
}

/** Dia/hora locais da rádio num instante (fuso da rádio). */
export function localDayMinutes(timezone: string, instant: Date): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const days: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    day: days[get('weekday')] ?? 0,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** Programa no ar e o seguinte, no fuso da rádio. */
export function programmeNowNext(
  programmes: Programme[],
  timezone: string,
  instant: Date,
): { now: Programme | null; next: Programme | null } {
  const { day, minutes } = localDayMinutes(timezone, instant);
  const weekMinute = day * 1440 + minutes;
  let now: Programme | null = null;
  let next: Programme | null = null;
  let nextIn = Infinity;
  for (const programme of programmes) {
    const [start, end] = programmeInterval(programme);
    for (const shift of [-10080, 0, 10080]) {
      const s = start + shift;
      const e = end + shift;
      if (weekMinute >= s && weekMinute < e) now = programme;
      const until = s - weekMinute;
      if (until > 0 && until < nextIn) {
        nextIn = until;
        next = programme;
      }
    }
  }
  return { now, next };
}

/* ---------------- mensagens privadas ---------------- */

/**
 * Envia uma PM. Só utilizadores registados, na mesma rádio; convidados
 * não iniciam nem recebem. Bloqueios (nos dois sentidos), ban/mute do
 * chat, anti-spam e filtro de palavras aplicam-se como no chat público.
 */
export async function sendPrivateMessage(
  store: Store,
  radio: Radio,
  from: ChatIdentity,
  toUser: UserRecord,
  rawBody: string,
): Promise<PrivateMessage> {
  if (!from.userId) {
    throw new CommercialError(401, 'entra na tua conta para enviar mensagens privadas');
  }
  if (from.userId === toUser.id) throw new CommercialError(400, 'não podes enviar PM a ti próprio');
  const body = rawBody.trim().slice(0, 1000);
  if (!body) throw new CommercialError(400, 'mensagem vazia');
  const [myBlocks, theirBlocks] = await Promise.all([
    store.listPmBlocks(radio.id, from.userId),
    store.listPmBlocks(radio.id, toUser.id),
  ]);
  if (theirBlocks.some((b) => b.blockedUserId === from.userId)) {
    throw new CommercialError(403, 'este utilizador bloqueou as tuas mensagens');
  }
  if (myBlocks.some((b) => b.blockedUserId === toUser.id)) {
    throw new CommercialError(403, 'bloqueaste este utilizador — desbloqueia para lhe escrever');
  }
  const staff = from.role === 'admin' || from.role === 'dono' || from.role === 'moderador';
  if (!staff) {
    const ban = await store.findActiveSanction(radio.id, 'ban', from.userId, from.ip);
    if (ban) throw new CommercialError(403, 'estás banido deste chat');
    const mute = await store.findActiveSanction(radio.id, 'mute', from.userId, from.ip);
    if (mute) throw new CommercialError(403, 'estás silenciado neste chat');
    const spam = antiSpamError(body, radio, from.role);
    if (spam) throw new CommercialError(400, spam);
  }
  return store.createPrivateMessage({
    radioId: radio.id,
    fromUserId: from.userId,
    fromName: from.name,
    toUserId: toUser.id,
    toName: toUser.name,
    body: applyWordFilter(body, radio.settings.chatWordFilter),
    readAt: null,
    reportedAt: null,
    reportedBy: null,
  });
}

export async function pmUnreadCount(store: Store, radioId: string, userId: string): Promise<number> {
  return (await store.listPrivateMessages(radioId)).filter(
    (m) => m.toUserId === userId && !m.readAt,
  ).length;
}

/* ---------------- webhooks de gateway (prontos a ligar) ---------------- */

/**
 * Verifica a assinatura de um webhook. Sem segredo configurado o webhook
 * está DESATIVADO (devolve 'disabled'); com segredo, assinatura inválida
 * é rejeitada. Stripe: header `stripe-signature: t=…,v1=…` sobre
 * `${t}.${rawBody}`. MB WAY/Ifthenpay: header `x-mbway-signature` com
 * HMAC-SHA256 hex do corpo (a confirmar com o contrato do gateway).
 */
export function verifyWebhookSignature(
  gateway: 'stripe' | 'mbway',
  secret: string,
  rawBody: string,
  signatureHeader: string | undefined,
): 'disabled' | 'invalid' | 'ok' {
  if (!secret) return 'disabled';
  if (!signatureHeader) return 'invalid';
  let expected: string;
  let given: string;
  if (gateway === 'stripe') {
    const parts = Object.fromEntries(
      signatureHeader.split(',').map((kv) => kv.split('=', 2) as [string, string]),
    );
    if (!parts.t || !parts.v1) return 'invalid';
    expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
    given = parts.v1;
  } else {
    expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    given = signatureHeader.trim();
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b) ? 'ok' : 'invalid';
}

/** Extrai fatura/montante de um payload de webhook (formatos documentados). */
export function parseWebhookPayment(
  gateway: 'stripe' | 'mbway',
  payload: unknown,
): { invoiceId: string; amountCents: number; reference: string | null } | null {
  const body = (payload ?? {}) as Record<string, unknown>;
  if (gateway === 'stripe') {
    const data = (body.data as Record<string, unknown> | undefined)?.object as
      | Record<string, unknown>
      | undefined;
    const metadata = (data?.metadata ?? {}) as Record<string, unknown>;
    const invoiceId = metadata.invoiceId ?? metadata.invoice_id;
    const amount = data?.amount_total ?? data?.amount_received ?? data?.amount;
    if (typeof invoiceId !== 'string' || typeof amount !== 'number') return null;
    return {
      invoiceId,
      amountCents: Math.round(amount),
      reference: typeof data?.id === 'string' ? data.id : null,
    };
  }
  const invoiceId = body.invoiceId ?? body.invoice_id ?? body.orderId;
  const amount = body.amountCents ?? body.amount_cents;
  if (typeof invoiceId !== 'string' || typeof amount !== 'number') return null;
  return {
    invoiceId,
    amountCents: Math.round(amount),
    reference: typeof body.reference === 'string' ? body.reference : null,
  };
}
