import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  PlanLimits,
  PrivateMessage,
  Radio,
  RadioStats,
} from '@servidor-radio/shared';
import { hashPassword, passwordPolicyError } from './auth.js';
import {
  BillingService,
  CommercialError,
  assertResellerCapacity,
  canSeeUser,
  canSellPlan,
  effectiveLimits,
  isValidDomain,
  newDomainToken,
  parseWebhookPayment,
  pmUnreadCount,
  programmeConflicts,
  programmeNowNext,
  resellerUsage,
  sendPrivateMessage,
  verifyWebhookSignature,
  visibleUsers,
} from './commercial.js';
import { resolveChatIdentity } from './community.js';
import type { Config } from './config.js';
import { publicUser, type Store, type UserRecord } from './store.js';

/**
 * Rotas comerciais (Fase 6): planos, subscrições/faturas, revendedores,
 * domínios próprios, grelha de programas, PMs e webhooks de gateway.
 * Isolamento: admin vê tudo; revendedor só os seus clientes; cliente só
 * a si próprio — verificado em cada rota via canSeeUser/seller.
 */

export interface CommercialRoutesCtx {
  config: Config;
  store: Store;
  billing: BillingService;
  requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  currentUser: (req: FastifyRequest) => Promise<UserRecord | null>;
  fail: (reply: FastifyReply, status: number, error: string) => FastifyReply;
  /** Dono/admin pode gerir a rádio (biblioteca, grelha, domínios). */
  canManageRadio: (user: UserRecord, radio: Radio) => boolean;
  syncStream: (radio: Radio) => Promise<void>;
  loadStats: (radios: Radio[], period: unknown) => Promise<RadioStats>;
  nowPlayingFor: (radio: Radio) => unknown;
  /** Entrega uma PM em tempo real ao destinatário (se estiver ligado). */
  deliverPm: (radio: Radio, message: PrivateMessage) => Promise<void>;
  clientIp: (req: FastifyRequest) => string;
}

const limitsSchema = z.object({
  maxRadios: z.number().int().min(0).max(1000),
  maxListenersPerRadio: z.number().int().min(1).max(100000),
  maxBitrateKbps: z.number().int().min(32).max(320),
  maxDiskMb: z.number().int().min(0).max(1024000),
  maxDjs: z.number().int().min(0).max(1000),
  requestsEnabled: z.boolean(),
  chatEnabled: z.boolean(),
  customDomain: z.boolean(),
});

const planSchema = z.object({
  name: z.string().min(2).max(80),
  description: z.string().max(300).default(''),
  priceMonthlyCents: z.number().int().min(0).max(100000000),
  priceYearlyCents: z.number().int().min(0).max(100000000),
  trialDays: z.number().int().min(0).max(365).default(0),
  limits: limitsSchema,
  active: z.boolean().default(true),
});

const resellerLimitsSchema = z.object({
  maxClients: z.number().int().min(0).max(100000),
  maxRadios: z.number().int().min(0).max(100000),
  maxListenersTotal: z.number().int().min(0).max(10000000),
  maxDiskMb: z.number().int().min(0).max(100000000),
});

const accountSchema = z.object({
  email: z.string().email().max(254),
  name: z.string().min(2).max(80),
  password: z.string().min(8).max(200),
});

const programmeSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  title: z.string().min(1).max(120),
  djId: z.string().uuid().nullable().default(null),
  playlistId: z.string().uuid().nullable().default(null),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#1db954'),
});

export function registerCommercialRoutes(app: FastifyInstance, ctx: CommercialRoutesCtx): void {
  const { store, billing, fail } = ctx;
  const auth = { preHandler: ctx.requireAuth };

  const actor = async (req: FastifyRequest, reply: FastifyReply) => {
    const user = await ctx.currentUser(req);
    if (!user) {
      fail(reply, 401, 'não autenticado');
      return null;
    }
    return user;
  };

  const handle = async (reply: FastifyReply, fn: () => Promise<unknown>) => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof CommercialError) return fail(reply, err.status, err.message);
      throw err;
    }
  };

  const manageRadio = async (req: FastifyRequest, reply: FastifyReply) => {
    const user = await actor(req, reply);
    if (!user) return null;
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!radio) {
      fail(reply, 404, 'rádio não encontrada');
      return null;
    }
    if (!ctx.canManageRadio(user, radio)) {
      fail(reply, 403, 'sem permissão');
      return null;
    }
    return { user, radio };
  };

  /* ---------------- planos ---------------- */

  app.get('/plans', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    const plans = await store.listPlans();
    const visible =
      user.role === 'admin'
        ? plans
        : plans.filter(
            (p) => p.ownerId === null || p.ownerId === user.id || p.ownerId === user.resellerId,
          );
    return { plans: visible };
  });

  app.post('/plans', auth, async (req, reply) =>
    handle(reply, async () => {
      const user = await actor(req, reply);
      if (!user) return reply;
      if (user.role !== 'admin' && user.role !== 'revendedor') {
        return fail(reply, 403, 'só admin ou revendedor pode criar planos');
      }
      const parsed = planSchema.safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
      if (user.role === 'revendedor') {
        // Plano próprio dentro do teto agregado do revendedor.
        await assertResellerCapacity(store, user, {
          ...parsed.data,
          id: 'novo',
          ownerId: user.id,
          createdAt: '',
          updatedAt: '',
        });
      }
      const plan = await store.createPlan({
        ...parsed.data,
        ownerId: user.role === 'admin' ? null : user.id,
      });
      return reply.code(201).send({ plan });
    }),
  );

  const ownPlan = async (req: FastifyRequest, reply: FastifyReply) => {
    const user = await actor(req, reply);
    if (!user) return null;
    const { id } = req.params as { id: string };
    const plan = await store.findPlanById(id);
    if (!plan) {
      fail(reply, 404, 'plano não encontrado');
      return null;
    }
    const owns = user.role === 'admin' || (user.role === 'revendedor' && plan.ownerId === user.id);
    if (!owns) {
      fail(reply, 403, 'sem permissão para este plano');
      return null;
    }
    return { user, plan };
  };

  app.patch('/plans/:id', auth, async (req, reply) =>
    handle(reply, async () => {
      const found = await ownPlan(req, reply);
      if (!found) return reply;
      const parsed = planSchema.partial().safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
      if (found.user.role === 'revendedor' && parsed.data.limits) {
        await assertResellerCapacity(store, found.user, { ...found.plan, limits: parsed.data.limits });
      }
      const plan = await store.updatePlan(found.plan.id, parsed.data);
      return { plan };
    }),
  );

  app.delete('/plans/:id', auth, async (req, reply) => {
    const found = await ownPlan(req, reply);
    if (!found) return reply;
    const inUse = (await store.listSubscriptions()).some(
      (s) => s.planId === found.plan.id && s.status !== 'cancelled',
    );
    if (inUse) {
      // Com subscrições ativas, desativa em vez de apagar (histórico intacto).
      const plan = await store.updatePlan(found.plan.id, { active: false });
      return { plan, deactivated: true };
    }
    await store.deletePlan(found.plan.id);
    return reply.code(204).send();
  });

  /* ---------------- utilizadores, revendedores, clientes ---------------- */

  app.get('/admin/users', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    if (user.role !== 'admin') return fail(reply, 403, 'só o administrador');
    return { users: (await store.listUsers()).map(publicUser) };
  });

  const createAccount = async (
    reply: FastifyReply,
    input: { email: string; name: string; password: string },
    extra: Partial<UserRecord>,
  ) => {
    const policyError = passwordPolicyError(input.password);
    if (policyError) return fail(reply, 400, policyError);
    if (await store.findUserByEmail(input.email)) return fail(reply, 409, 'email já registado');
    const created = await store.createUser({
      email: input.email.toLowerCase(),
      name: input.name,
      passwordHash: hashPassword(input.password),
      role: 'cliente',
      maxRadios: 1,
      maxListenersPerRadio: 100,
      maxBitrateKbps: 128,
      maxDiskMb: 1024,
      ...extra,
    });
    return reply.code(201).send({ user: publicUser(created) });
  };

  app.post('/admin/resellers', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    if (user.role !== 'admin') return fail(reply, 403, 'só o administrador cria revendedores');
    const parsed = accountSchema
      .extend({ limits: resellerLimitsSchema })
      .safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    return createAccount(reply, parsed.data, {
      role: 'revendedor',
      resellerLimits: parsed.data.limits,
    });
  });

  /** Admin: papel, revendedor associado, teto e override de quotas. */
  app.patch('/admin/users/:id', auth, async (req, reply) =>
    handle(reply, async () => {
      const user = await actor(req, reply);
      if (!user) return reply;
      if (user.role !== 'admin') return fail(reply, 403, 'só o administrador');
      const { id } = req.params as { id: string };
      const target = await store.findUserById(id);
      if (!target) return fail(reply, 404, 'utilizador não encontrado');
      const parsed = z
        .object({
          role: z.enum(['admin', 'revendedor', 'cliente', 'locutor', 'ouvinte']).optional(),
          resellerId: z.string().uuid().nullable().optional(),
          resellerLimits: resellerLimitsSchema.nullable().optional(),
          maxRadios: z.number().int().min(0).max(1000).optional(),
          maxListenersPerRadio: z.number().int().min(1).max(100000).optional(),
          maxBitrateKbps: z.number().int().min(32).max(320).optional(),
          maxDiskMb: z.number().int().min(0).max(1024000).optional(),
          quotaOverride: z.boolean().optional(),
        })
        .safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
      if (parsed.data.resellerId) {
        const reseller = await store.findUserById(parsed.data.resellerId);
        if (!reseller || reseller.role !== 'revendedor') {
          return fail(reply, 400, 'revendedor inválido');
        }
      }
      const patch: Partial<UserRecord> = { ...parsed.data };
      if (parsed.data.quotaOverride !== undefined) {
        patch.quotaOverrideBy = parsed.data.quotaOverride ? user.id : null;
        patch.quotaOverrideAt = parsed.data.quotaOverride ? billing.now().toISOString() : null;
        await store.addSystemEvent({
          kind: 'billing.quota_override',
          level: 'info',
          radioId: null,
          message: `Override de quotas ${parsed.data.quotaOverride ? 'ativado' : 'removido'} para ${target.email} por ${user.email}`,
        }).catch(() => undefined);
      }
      const updated = await store.updateUser(id, patch);
      return { user: updated ? publicUser(updated) : null };
    }),
  );

  app.get('/reseller/clients', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    if (user.role !== 'revendedor' && user.role !== 'admin') {
      return fail(reply, 403, 'só revendedores');
    }
    const clients = (await visibleUsers(store, user)).filter(
      (u) => user.role === 'admin' ? u.resellerId !== null : u.resellerId === user.id,
    );
    return { clients: clients.map(publicUser), usage: await resellerUsage(store, user) };
  });

  app.post('/reseller/clients', auth, async (req, reply) =>
    handle(reply, async () => {
      const user = await actor(req, reply);
      if (!user) return reply;
      if (user.role !== 'revendedor') return fail(reply, 403, 'só revendedores criam clientes');
      const parsed = accountSchema.safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
      const usage = await resellerUsage(store, user);
      if (usage.clients >= usage.maxClients) {
        return fail(reply, 403, `teto do revendedor excedido: clientes (${usage.clients}/${usage.maxClients})`);
      }
      return createAccount(reply, parsed.data, { role: 'cliente', resellerId: user.id });
    }),
  );

  app.get('/reseller/usage', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    if (user.role !== 'revendedor') return fail(reply, 403, 'só revendedores');
    return { usage: await resellerUsage(store, user) };
  });

  app.get('/reseller/stats', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    if (user.role !== 'revendedor') return fail(reply, 403, 'só revendedores');
    const clients = (await store.listUsers()).filter((u) => u.resellerId === user.id);
    const radios: Radio[] = [];
    for (const client of clients) radios.push(...(await store.listRadios(client.id)));
    return {
      stats: await ctx.loadStats(radios, (req.query as { period?: string }).period),
      clients: clients.length,
      radios: radios.length,
    };
  });

  /* ---------------- subscrições e faturas ---------------- */

  app.post('/subscriptions', auth, async (req, reply) =>
    handle(reply, async () => {
      const user = await actor(req, reply);
      if (!user) return reply;
      const parsed = z
        .object({
          userId: z.string().uuid().optional(),
          planId: z.string().uuid(),
          billingCycle: z.enum(['monthly', 'yearly']).default('monthly'),
        })
        .safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
      const plan = await store.findPlanById(parsed.data.planId);
      if (!plan || !plan.active) return fail(reply, 404, 'plano não encontrado ou inativo');
      const targetId = parsed.data.userId ?? user.id;
      const target = await store.findUserById(targetId);
      if (!target) return fail(reply, 404, 'cliente não encontrado');
      if (!canSeeUser(user, target)) return fail(reply, 403, 'sem permissão para este cliente');
      // Quem vende: admin, o revendedor do cliente, ou o próprio cliente
      // a subscrever um plano da plataforma/do seu revendedor.
      let seller: UserRecord | null = null;
      if (user.role === 'admin') seller = user;
      else if (user.role === 'revendedor') {
        if (target.resellerId !== user.id) return fail(reply, 403, 'cliente de outro revendedor');
        if (!canSellPlan(user, plan)) return fail(reply, 403, 'plano de outro revendedor');
        seller = user;
      } else {
        if (target.id !== user.id) return fail(reply, 403, 'só podes subscrever para ti');
        if (plan.ownerId !== null && plan.ownerId !== user.resellerId) {
          return fail(reply, 403, 'plano não disponível para a tua conta');
        }
        seller = user.resellerId ? await store.findUserById(user.resellerId) : null;
      }
      if (seller?.role === 'revendedor') {
        await assertResellerCapacity(store, seller, plan, target.id);
      }
      const result = await billing.subscribe({
        user: target,
        plan,
        seller,
        cycle: parsed.data.billingCycle,
      });
      return reply.code(201).send(result);
    }),
  );

  const visibleSubscriptions = async (user: UserRecord) => {
    const all = await store.listSubscriptions();
    if (user.role === 'admin') return all;
    if (user.role === 'revendedor') return all.filter((s) => s.sellerId === user.id);
    return all.filter((s) => s.userId === user.id);
  };

  app.get('/subscriptions', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    return { subscriptions: await visibleSubscriptions(user) };
  });

  app.post('/subscriptions/:id/cancel', auth, async (req, reply) =>
    handle(reply, async () => {
      const user = await actor(req, reply);
      if (!user) return reply;
      const { id } = req.params as { id: string };
      const subscription = await store.findSubscriptionById(id);
      if (!subscription) return fail(reply, 404, 'subscrição não encontrada');
      const target = await store.findUserById(subscription.userId);
      if (!target || !canSeeUser(user, target)) return fail(reply, 403, 'sem permissão');
      const parsed = z.object({ atPeriodEnd: z.boolean().default(true) }).safeParse(req.body ?? {});
      const updated = await billing.cancelSubscription(
        subscription,
        parsed.success ? parsed.data.atPeriodEnd : true,
      );
      return { subscription: updated };
    }),
  );

  const visibleInvoices = async (user: UserRecord) => {
    const all = await store.listInvoices();
    if (user.role === 'admin') return all;
    if (user.role === 'revendedor') return all.filter((i) => i.sellerId === user.id);
    return all.filter((i) => i.userId === user.id);
  };

  app.get('/invoices', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    const invoices = await visibleInvoices(user);
    const ids = new Set(invoices.map((i) => i.id));
    const payments = (await store.listPayments()).filter((p) => ids.has(p.invoiceId));
    return { invoices: invoices.sort((a, b) => b.number - a.number), payments };
  });

  /** Registo de pagamento manual: só admin ou o revendedor que vendeu. */
  app.post('/invoices/:id/pay', auth, async (req, reply) =>
    handle(reply, async () => {
      const user = await actor(req, reply);
      if (!user) return reply;
      const { id } = req.params as { id: string };
      const invoice = await store.findInvoiceById(id);
      if (!invoice) return fail(reply, 404, 'fatura não encontrada');
      const allowed =
        user.role === 'admin' || (user.role === 'revendedor' && invoice.sellerId === user.id);
      if (!allowed) return fail(reply, 403, 'só admin/revendedor regista pagamentos manuais');
      const parsed = z
        .object({
          amountCents: z.number().int().min(0).optional(),
          method: z.enum(['manual', 'transferencia', 'mbway', 'stripe', 'outro']).default('manual'),
          reference: z.string().max(200).nullable().default(null),
        })
        .safeParse(req.body ?? {});
      if (!parsed.success) return fail(reply, 400, 'dados inválidos');
      const alreadyPaid = (await store.listPayments())
        .filter((p) => p.invoiceId === invoice.id)
        .reduce((sum, p) => sum + p.amountCents, 0);
      const amount = parsed.data.amountCents ?? invoice.amountCents - alreadyPaid;
      const result = await billing.payInvoice({
        invoice,
        amountCents: amount,
        method: parsed.data.method,
        reference: parsed.data.reference,
        recordedBy: user.id,
      });
      return result;
    }),
  );

  app.post('/invoices/:id/void', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    const { id } = req.params as { id: string };
    const invoice = await store.findInvoiceById(id);
    if (!invoice) return fail(reply, 404, 'fatura não encontrada');
    const allowed =
      user.role === 'admin' || (user.role === 'revendedor' && invoice.sellerId === user.id);
    if (!allowed) return fail(reply, 403, 'sem permissão');
    if (invoice.status === 'paid') return fail(reply, 409, 'fatura paga não pode ser anulada');
    return { invoice: await store.updateInvoice(id, { status: 'void' }) };
  });

  app.get('/billing/me', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    return { overview: await billing.overview(user) };
  });

  app.get('/billing/users/:id', auth, async (req, reply) => {
    const user = await actor(req, reply);
    if (!user) return reply;
    const { id } = req.params as { id: string };
    const target = await store.findUserById(id);
    if (!target) return fail(reply, 404, 'utilizador não encontrado');
    if (!canSeeUser(user, target)) return fail(reply, 403, 'sem permissão');
    return { overview: await billing.overview(target), user: publicUser(target) };
  });

  /* ---------------- webhooks de gateway (corpo cru p/ assinatura) ---------------- */

  app.register(async (instance) => {
    instance.addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_req, body, done) => done(null, body),
    );
    for (const gateway of ['stripe', 'mbway'] as const) {
      instance.post(`/webhooks/${gateway}`, async (req, reply) => {
        const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
        const secret =
          gateway === 'stripe'
            ? ctx.config.commercial.stripeWebhookSecret
            : ctx.config.commercial.mbwayWebhookSecret;
        const header =
          gateway === 'stripe'
            ? (req.headers['stripe-signature'] as string | undefined)
            : (req.headers['x-mbway-signature'] as string | undefined);
        const verdict = verifyWebhookSignature(gateway, secret, rawBody, header);
        if (verdict === 'disabled') {
          return fail(reply, 503, `webhook ${gateway} desativado (sem segredo configurado)`);
        }
        if (verdict === 'invalid') return fail(reply, 401, 'assinatura inválida');
        let payload: unknown;
        try {
          payload = JSON.parse(rawBody);
        } catch {
          return fail(reply, 400, 'JSON inválido');
        }
        const payment = parseWebhookPayment(gateway, payload);
        if (!payment) return fail(reply, 400, 'payload sem invoiceId/montante reconhecível');
        const invoice = await store.findInvoiceById(payment.invoiceId);
        if (!invoice) return fail(reply, 404, 'fatura não encontrada');
        if (invoice.status === 'paid') return { ok: true, alreadyPaid: true };
        const result = await billing.payInvoice({
          invoice,
          amountCents: payment.amountCents,
          method: gateway,
          reference: payment.reference,
          recordedBy: null,
        });
        return { ok: true, invoice: result.invoice };
      });
    }
  });

  /* ---------------- domínios próprios ---------------- */

  app.get('/radios/:id/domains', auth, async (req, reply) => {
    const found = await manageRadio(req, reply);
    if (!found) return reply;
    return {
      domains: await store.listDomains(found.radio.id),
      instructions: {
        txtRecord: '_servidor-radio.<o-teu-domínio>',
        platformDomain: ctx.config.commercial.platformDomain,
      },
    };
  });

  app.post('/radios/:id/domains', auth, async (req, reply) =>
    handle(reply, async () => {
      const found = await manageRadio(req, reply);
      if (!found) return reply;
      const parsed = z.object({ domain: z.string().min(4).max(253) }).safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, 'domínio inválido');
      const domainName = parsed.data.domain.trim().toLowerCase().replace(/\.$/, '');
      if (!isValidDomain(domainName)) return fail(reply, 400, 'domínio inválido');
      const owner = await store.findUserById(found.radio.ownerId);
      const limits: PlanLimits = owner
        ? await effectiveLimits(store, owner)
        : { customDomain: false } as PlanLimits;
      if (!limits.customDomain) {
        return fail(reply, 403, 'o plano desta rádio não inclui domínio próprio');
      }
      if (await store.findDomainByName(domainName)) {
        return fail(reply, 409, 'domínio já registado noutra rádio');
      }
      const domain = await store.createDomain({
        radioId: found.radio.id,
        domain: domainName,
        verificationToken: newDomainToken(),
        status: 'pending',
        verifiedAt: null,
      });
      return reply.code(201).send({
        domain,
        instructions: `Cria um registo DNS TXT em _servidor-radio.${domainName} com o valor ${domain.verificationToken} e um registo A/CNAME de ${domainName} para ${ctx.config.commercial.platformDomain}. Depois clica em Verificar.`,
      });
    }),
  );

  app.post('/radios/:id/domains/:domainId/verify', auth, async (req, reply) =>
    handle(reply, async () => {
      const found = await manageRadio(req, reply);
      if (!found) return reply;
      const { domainId } = req.params as { domainId: string };
      const domain = await store.findDomainById(domainId);
      if (!domain || domain.radioId !== found.radio.id) {
        return fail(reply, 404, 'domínio não encontrado');
      }
      return { domain: await billing.verifyDomain(domain) };
    }),
  );

  app.delete('/radios/:id/domains/:domainId', auth, async (req, reply) => {
    const found = await manageRadio(req, reply);
    if (!found) return reply;
    const { domainId } = req.params as { domainId: string };
    const domain = await store.findDomainById(domainId);
    if (!domain || domain.radioId !== found.radio.id) {
      return fail(reply, 404, 'domínio não encontrado');
    }
    await store.deleteDomain(domainId);
    return reply.code(204).send();
  });

  /** Resolução por Host: domínio verificado → rádio (página e stream). */
  app.get('/public/host/now-playing', async (req, reply) => {
    const host = (req.headers.host ?? '').split(':')[0].toLowerCase();
    const domain = host ? await store.findDomainByName(host) : null;
    if (!domain || domain.status !== 'verified') {
      return fail(reply, 404, 'domínio não verificado ou desconhecido');
    }
    const radio = await store.findRadioById(domain.radioId);
    if (!radio || radio.status !== 'active') return fail(reply, 404, 'rádio não encontrada');
    const proto =
      ctx.config.security.trustProxy && req.headers['x-forwarded-proto']
        ? String(req.headers['x-forwarded-proto']).split(',')[0]
        : 'http';
    const nowPlaying = ctx.nowPlayingFor(radio) as { streamUrl: string };
    return {
      ...nowPlaying,
      streamUrl: `${proto}://${host}${radio.mount}`,
      domain: domain.domain,
      slug: radio.slug,
    };
  });

  /* ---------------- grelha de programas ---------------- */

  app.get('/radios/:id/programmes', auth, async (req, reply) => {
    const found = await manageRadio(req, reply);
    if (!found) return reply;
    const programmes = await store.listProgrammes(found.radio.id);
    return {
      programmes,
      ...programmeNowNext(programmes, found.radio.timezone, billing.now()),
    };
  });

  const validateProgrammeRefs = async (radio: Radio, data: z.infer<typeof programmeSchema>) => {
    if (data.playlistId) {
      const playlist = await store.findPlaylistById(data.playlistId);
      if (!playlist || playlist.radioId !== radio.id) return 'playlist não encontrada nesta rádio';
    }
    if (data.djId) {
      const dj = await store.findDjById(data.djId);
      if (!dj || dj.radioId !== radio.id) return 'locutor não encontrado nesta rádio';
    }
    return null;
  };

  app.post('/radios/:id/programmes', auth, async (req, reply) =>
    handle(reply, async () => {
      const found = await manageRadio(req, reply);
      if (!found) return reply;
      const parsed = programmeSchema.safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
      const refError = await validateProgrammeRefs(found.radio, parsed.data);
      if (refError) return fail(reply, 400, refError);
      const existing = await store.listProgrammes(found.radio.id);
      const conflict = programmeConflicts(parsed.data, existing);
      if (conflict) {
        return fail(reply, 409, `conflito com o programa "${conflict.title}" (${conflict.startTime}–${conflict.endTime})`);
      }
      const programme = await store.createProgramme({ radioId: found.radio.id, ...parsed.data });
      await ctx.syncStream(found.radio);
      return reply.code(201).send({ programme });
    }),
  );

  app.patch('/radios/:id/programmes/:programmeId', auth, async (req, reply) =>
    handle(reply, async () => {
      const found = await manageRadio(req, reply);
      if (!found) return reply;
      const { programmeId } = req.params as { programmeId: string };
      const current = await store.findProgrammeById(programmeId);
      if (!current || current.radioId !== found.radio.id) {
        return fail(reply, 404, 'programa não encontrado');
      }
      const parsed = programmeSchema.partial().safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
      const merged = { ...current, ...parsed.data };
      const refError = await validateProgrammeRefs(found.radio, merged);
      if (refError) return fail(reply, 400, refError);
      const existing = await store.listProgrammes(found.radio.id);
      const conflict = programmeConflicts(merged, existing, programmeId);
      if (conflict) return fail(reply, 409, `conflito com o programa "${conflict.title}"`);
      const programme = await store.updateProgramme(programmeId, parsed.data);
      await ctx.syncStream(found.radio);
      return { programme };
    }),
  );

  app.delete('/radios/:id/programmes/:programmeId', auth, async (req, reply) => {
    const found = await manageRadio(req, reply);
    if (!found) return reply;
    const { programmeId } = req.params as { programmeId: string };
    const current = await store.findProgrammeById(programmeId);
    if (!current || current.radioId !== found.radio.id) {
      return fail(reply, 404, 'programa não encontrado');
    }
    await store.deleteProgramme(programmeId);
    await ctx.syncStream(found.radio);
    return reply.code(204).send();
  });

  app.get('/public/radios/:slug/schedule', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const radio = await store.findRadioBySlug(slug);
    if (!radio || radio.status !== 'active') return fail(reply, 404, 'rádio não encontrada');
    const programmes = await store.listProgrammes(radio.id);
    const djs = await store.listDjs(radio.id);
    const djNames = new Map(djs.map((d) => [d.id, d.displayName]));
    return {
      timezone: radio.timezone,
      ...programmeNowNext(programmes, radio.timezone, billing.now()),
      programmes: programmes.map((p) => ({
        ...p,
        djName: p.djId ? (djNames.get(p.djId) ?? null) : null,
      })),
    };
  });

  /* ---------------- mensagens privadas ---------------- */

  const pmRadio = async (req: FastifyRequest, reply: FastifyReply) => {
    const user = await actor(req, reply);
    if (!user) return null;
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!radio || radio.status !== 'active') {
      fail(reply, 404, 'rádio não encontrada');
      return null;
    }
    return { user, radio };
  };

  app.get('/radios/:id/pm/conversations', auth, async (req, reply) => {
    const found = await pmRadio(req, reply);
    if (!found) return reply;
    const messages = await store.listPrivateMessages(found.radio.id);
    const byOther = new Map<string, { name: string; unread: number; last: PrivateMessage }>();
    for (const message of messages) {
      if (message.fromUserId !== found.user.id && message.toUserId !== found.user.id) continue;
      const otherId = message.fromUserId === found.user.id ? message.toUserId : message.fromUserId;
      const otherName = message.fromUserId === found.user.id ? message.toName : message.fromName;
      const entry = byOther.get(otherId) ?? { name: otherName, unread: 0, last: message };
      entry.last = message;
      if (message.toUserId === found.user.id && !message.readAt) entry.unread += 1;
      byOther.set(otherId, entry);
    }
    return {
      conversations: [...byOther.entries()].map(([userId, c]) => ({
        userId,
        name: c.name,
        unread: c.unread,
        lastMessage: c.last,
      })),
      unread: await pmUnreadCount(store, found.radio.id, found.user.id),
      blocks: await store.listPmBlocks(found.radio.id, found.user.id),
    };
  });

  app.get('/radios/:id/pm/unread', auth, async (req, reply) => {
    const found = await pmRadio(req, reply);
    if (!found) return reply;
    return { unread: await pmUnreadCount(store, found.radio.id, found.user.id) };
  });

  app.get('/radios/:id/pm/:userId', auth, async (req, reply) => {
    const found = await pmRadio(req, reply);
    if (!found) return reply;
    const { userId } = req.params as { userId: string };
    const other = await store.findUserById(userId);
    if (!other) return fail(reply, 404, 'utilizador não encontrado');
    const messages = (await store.listPrivateMessages(found.radio.id)).filter(
      (m) =>
        (m.fromUserId === found.user.id && m.toUserId === userId) ||
        (m.fromUserId === userId && m.toUserId === found.user.id),
    );
    // Abrir a conversa marca as recebidas como lidas.
    for (const message of messages) {
      if (message.toUserId === found.user.id && !message.readAt) {
        message.readAt = billing.now().toISOString();
        await store.updatePrivateMessage(message.id, { readAt: message.readAt });
      }
    }
    return { messages, other: { id: other.id, name: other.name } };
  });

  app.post('/radios/:id/pm/:userId', auth, async (req, reply) =>
    handle(reply, async () => {
      const found = await pmRadio(req, reply);
      if (!found) return reply;
      const { userId } = req.params as { userId: string };
      const other = await store.findUserById(userId);
      if (!other) return fail(reply, 404, 'utilizador não encontrado');
      const parsed = z.object({ body: z.string().min(1).max(1000) }).safeParse(req.body);
      if (!parsed.success) return fail(reply, 400, 'mensagem inválida');
      const identity = await resolveChatIdentity(
        store, found.radio, found.user, null, ctx.clientIp(req),
      );
      const message = await sendPrivateMessage(store, found.radio, identity, other, parsed.data.body);
      await ctx.deliverPm(found.radio, message);
      return reply.code(201).send({ message });
    }),
  );

  app.post('/radios/:id/pm/:userId/block', auth, async (req, reply) => {
    const found = await pmRadio(req, reply);
    if (!found) return reply;
    const { userId } = req.params as { userId: string };
    if (!(await store.findUserById(userId))) return fail(reply, 404, 'utilizador não encontrado');
    const block = await store.createPmBlock({
      radioId: found.radio.id,
      userId: found.user.id,
      blockedUserId: userId,
    });
    return reply.code(201).send({ block });
  });

  app.delete('/radios/:id/pm/:userId/block', auth, async (req, reply) => {
    const found = await pmRadio(req, reply);
    if (!found) return reply;
    const { userId } = req.params as { userId: string };
    await store.deletePmBlock(found.radio.id, found.user.id, userId);
    return reply.code(204).send();
  });

  /** Denunciar uma PM: só então a moderação pode ver essa conversa. */
  app.post('/radios/:id/pm/messages/:messageId/report', auth, async (req, reply) => {
    const found = await pmRadio(req, reply);
    if (!found) return reply;
    const { messageId } = req.params as { messageId: string };
    const message = await store.findPrivateMessageById(messageId);
    if (!message || message.radioId !== found.radio.id) {
      return fail(reply, 404, 'mensagem não encontrada');
    }
    if (message.fromUserId !== found.user.id && message.toUserId !== found.user.id) {
      return fail(reply, 403, 'só os participantes podem denunciar');
    }
    const updated = await store.updatePrivateMessage(messageId, {
      reportedAt: billing.now().toISOString(),
      reportedBy: found.user.id,
    });
    return { message: updated };
  });

  /**
   * Conversas denunciadas, para moderação (dono/admin/moderador).
   * Privacidade: sem denúncia, PMs não aparecem aqui nem em lado nenhum.
   */
  app.get('/radios/:id/pm/reports', auth, async (req, reply) => {
    const found = await pmRadio(req, reply);
    if (!found) return reply;
    const canModerate =
      ctx.canManageRadio(found.user, found.radio) ||
      (await store.isModerator(found.radio.id, found.user.id));
    if (!canModerate) return fail(reply, 403, 'só a moderação');
    const reported = (await store.listPrivateMessages(found.radio.id)).filter((m) => m.reportedAt);
    const pairs = new Set(reported.map((m) => [m.fromUserId, m.toUserId].sort().join(':')));
    const conversations = [...pairs].map((pair) => {
      const [a, b] = pair.split(':');
      return {
        participants: [a, b],
        messages: [] as PrivateMessage[],
      };
    });
    const all = await store.listPrivateMessages(found.radio.id);
    for (const conversation of conversations) {
      const [a, b] = conversation.participants;
      conversation.messages = all.filter(
        (m) =>
          (m.fromUserId === a && m.toUserId === b) || (m.fromUserId === b && m.toUserId === a),
      );
    }
    return { conversations };
  });
}
