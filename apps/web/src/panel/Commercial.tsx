import { useCallback, useEffect, useState } from 'react';
import type {
  BillingOverview,
  Invoice,
  Plan,
  ResellerUsage,
  Subscription,
  User,
} from '@servidor-radio/shared';
import { api } from '../api';

export const eur = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('pt-PT') : '—');

const SUB_STATUS: Record<Subscription['status'], string> = {
  trial: '🟡 experimental',
  active: '🟢 ativa',
  past_due: '🟠 em atraso (graça)',
  suspended: '🔴 suspensa',
  cancelled: '⚪ cancelada',
};
const INVOICE_STATUS: Record<Invoice['status'], string> = {
  pending: '⏳ pendente',
  paid: '✅ paga',
  overdue: '🔴 vencida',
  void: '⚪ anulada',
};

/**
 * Comercial (Fase 6): plano e faturas do cliente; para admin/revendedor,
 * planos, subscrições, registo de pagamentos manuais, revendedores e
 * clientes. Pagamento por gateway (Stripe/MB WAY) liga-se depois — ver
 * README; até lá, o pagamento é registado manualmente aqui.
 */
export default function Commercial({ user }: { user: User }) {
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [clients, setClients] = useState<User[]>([]);
  const [usage, setUsage] = useState<ResellerUsage | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [planForm, setPlanForm] = useState({
    name: '', priceMonthly: '9.99', priceYearly: '99.90', trialDays: 14,
    maxRadios: 1, maxListeners: 200, maxBitrate: 128, maxDiskMb: 5120, maxDjs: 5,
    chat: true, requests: true, customDomain: false,
  });
  const [subscribeForm, setSubscribeForm] = useState({ userId: '', planId: '', cycle: 'monthly' });
  const [accountForm, setAccountForm] = useState({ email: '', name: '', password: '' });

  const isSeller = user.role === 'admin' || user.role === 'revendedor';

  const load = useCallback(async () => {
    try {
      const [ov, pl, inv, subs] = await Promise.all([
        api.billingMe(), api.plans(), api.invoices(), api.subscriptions(),
      ]);
      setOverview(ov.overview);
      setPlans(pl.plans);
      setInvoices(inv.invoices);
      setSubscriptions(subs.subscriptions);
      if (user.role === 'revendedor') {
        const res = await api.resellerClients();
        setClients(res.clients);
        setUsage(res.usage);
      }
      if (user.role === 'admin') {
        const res = await api.adminUsers();
        setUsers(res.users);
        setClients(res.users.filter((u) => u.role === 'cliente'));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar o comercial');
    }
  }, [user.role]);

  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setError('');
    try {
      await fn();
      setNotice(ok);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro');
    }
  };

  const cents = (value: string) => Math.round(Number(value.replace(',', '.')) * 100);

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <section className="panel-card">
        <h2>💳 O meu plano</h2>
        {overview?.reminders.map((reminder, i) => (
          <p key={i} className="notice">⚠️ {reminder.message}</p>
        ))}
        {overview?.plan ? (
          <p>
            <strong>{overview.plan.name}</strong> — {eur(overview.plan.priceMonthlyCents)}/mês ·{' '}
            {overview.subscription && SUB_STATUS[overview.subscription.status]}
            {overview.subscription && (
              <> · período até {date(overview.subscription.currentPeriodEnd)}</>
            )}
            {overview.quotaOverride && <> · <em>override manual do administrador ativo</em></>}
          </p>
        ) : (
          <p className="muted">Sem plano ativo. Escolhe um plano abaixo para subscrever.</p>
        )}
        {overview && (
          <p className="muted">
            Uso: {overview.usage.radios}/{overview.limits.maxRadios} rádios ·{' '}
            {overview.usage.diskUsedMb} MB de disco · até{' '}
            {overview.limits.maxListenersPerRadio} ouvintes/rádio ·{' '}
            {overview.limits.maxBitrateKbps} kbps · {overview.limits.maxDjs} locutores/rádio
            {overview.limits.customDomain ? ' · domínio próprio incluído' : ''}
          </p>
        )}
        <div className="form-grid">
          <label>
            Plano
            <select
              value={subscribeForm.planId}
              onChange={(e) => setSubscribeForm({ ...subscribeForm, planId: e.target.value })}
            >
              <option value="">Escolher…</option>
              {plans.filter((p) => p.active).map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name} — {eur(plan.priceMonthlyCents)}/mês
                  {plan.trialDays > 0 ? ` (${plan.trialDays} dias grátis)` : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            Ciclo
            <select
              value={subscribeForm.cycle}
              onChange={(e) => setSubscribeForm({ ...subscribeForm, cycle: e.target.value })}
            >
              <option value="monthly">Mensal</option>
              <option value="yearly">Anual</option>
            </select>
          </label>
          {isSeller && (
            <label>
              Cliente
              <select
                value={subscribeForm.userId}
                onChange={(e) => setSubscribeForm({ ...subscribeForm, userId: e.target.value })}
              >
                <option value="">Eu próprio</option>
                {clients.map((client) => (
                  <option key={client.id} value={client.id}>{client.name} ({client.email})</option>
                ))}
              </select>
            </label>
          )}
          <button
            className="primary"
            disabled={!subscribeForm.planId}
            onClick={() =>
              void act(
                () =>
                  api.subscribe({
                    planId: subscribeForm.planId,
                    billingCycle: subscribeForm.cycle,
                    ...(subscribeForm.userId ? { userId: subscribeForm.userId } : {}),
                  }),
                'Subscrição criada.',
              )
            }
          >
            Subscrever
          </button>
          {overview?.subscription && overview.subscription.status !== 'cancelled' && (
            <button
              className="ghost"
              onClick={() =>
                void act(
                  () => api.cancelSubscription(overview.subscription!.id, true),
                  'Cancelamento agendado para o fim do período.',
                )
              }
            >
              Cancelar no fim do período
            </button>
          )}
        </div>
      </section>

      <section className="panel-card">
        <h2>🧾 Faturas {isSeller ? '(as minhas e as que vendi)' : ''}</h2>
        {invoices.length === 0 ? (
          <p className="muted">Sem faturas.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr><th>N.º</th><th>Valor</th><th>Estado</th><th>Vencimento</th><th>Período</th><th /></tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => (
                <tr key={invoice.id}>
                  <td>{invoice.number}</td>
                  <td>{eur(invoice.amountCents)}</td>
                  <td>{INVOICE_STATUS[invoice.status]}</td>
                  <td>{date(invoice.dueAt)}</td>
                  <td>{date(invoice.periodStart)} → {date(invoice.periodEnd)}</td>
                  <td className="row-actions">
                    {isSeller && (invoice.status === 'pending' || invoice.status === 'overdue') && (
                      <>
                        <button onClick={() => void act(() => api.payInvoice(invoice.id, { method: 'manual' }), 'Pagamento registado.')}>
                          Registar pagamento
                        </button>
                        <button className="ghost" onClick={() => void act(() => api.voidInvoice(invoice.id), 'Fatura anulada.')}>
                          Anular
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted small">
          Pagamentos por Stripe/MB WAY ainda não estão ligados (sem chaves do gateway):
          o pagamento é registado manualmente pelo administrador/revendedor.
        </p>
      </section>

      {isSeller && (
        <section className="panel-card">
          <h2>📦 Planos</h2>
          <ul className="request-list">
            {plans.map((plan) => (
              <li key={plan.id}>
                <span className="request-main">
                  <strong>{plan.name}</strong> — {eur(plan.priceMonthlyCents)}/mês ·{' '}
                  {eur(plan.priceYearlyCents)}/ano
                  {plan.trialDays > 0 ? ` · ${plan.trialDays}d trial` : ''} ·{' '}
                  {plan.limits.maxRadios} rádio(s), {plan.limits.maxListenersPerRadio} ouvintes,{' '}
                  {plan.limits.maxBitrateKbps} kbps, {plan.limits.maxDiskMb} MB
                  {plan.ownerId ? ' · plano de revendedor' : ' · plataforma'}
                  {!plan.active ? ' · inativo' : ''}
                </span>
                {(user.role === 'admin' || plan.ownerId === user.id) && (
                  <span className="row-actions">
                    <button
                      className="ghost"
                      onClick={() =>
                        void act(() => api.updatePlan(plan.id, { active: !plan.active }), 'Plano atualizado.')
                      }
                    >
                      {plan.active ? 'Desativar' : 'Ativar'}
                    </button>
                    <button className="ghost" onClick={() => void act(() => api.deletePlan(plan.id), 'Plano apagado/desativado.')}>
                      Apagar
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <h3>Novo plano {user.role === 'revendedor' ? '(dentro do teu teto)' : ''}</h3>
          <div className="form-grid">
            <label>Nome<input value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} /></label>
            <label>€/mês<input value={planForm.priceMonthly} onChange={(e) => setPlanForm({ ...planForm, priceMonthly: e.target.value })} /></label>
            <label>€/ano<input value={planForm.priceYearly} onChange={(e) => setPlanForm({ ...planForm, priceYearly: e.target.value })} /></label>
            <label>Dias trial<input type="number" value={planForm.trialDays} onChange={(e) => setPlanForm({ ...planForm, trialDays: Number(e.target.value) })} /></label>
            <label>Rádios<input type="number" value={planForm.maxRadios} onChange={(e) => setPlanForm({ ...planForm, maxRadios: Number(e.target.value) })} /></label>
            <label>Ouvintes/rádio<input type="number" value={planForm.maxListeners} onChange={(e) => setPlanForm({ ...planForm, maxListeners: Number(e.target.value) })} /></label>
            <label>Bitrate kbps<input type="number" value={planForm.maxBitrate} onChange={(e) => setPlanForm({ ...planForm, maxBitrate: Number(e.target.value) })} /></label>
            <label>Disco MB<input type="number" value={planForm.maxDiskMb} onChange={(e) => setPlanForm({ ...planForm, maxDiskMb: Number(e.target.value) })} /></label>
            <label>Locutores<input type="number" value={planForm.maxDjs} onChange={(e) => setPlanForm({ ...planForm, maxDjs: Number(e.target.value) })} /></label>
            <label className="check"><input type="checkbox" checked={planForm.chat} onChange={(e) => setPlanForm({ ...planForm, chat: e.target.checked })} /> Chat</label>
            <label className="check"><input type="checkbox" checked={planForm.requests} onChange={(e) => setPlanForm({ ...planForm, requests: e.target.checked })} /> Pedidos</label>
            <label className="check"><input type="checkbox" checked={planForm.customDomain} onChange={(e) => setPlanForm({ ...planForm, customDomain: e.target.checked })} /> Domínio próprio</label>
            <button
              className="primary"
              disabled={!planForm.name}
              onClick={() =>
                void act(
                  () =>
                    api.createPlan({
                      name: planForm.name,
                      priceMonthlyCents: cents(planForm.priceMonthly),
                      priceYearlyCents: cents(planForm.priceYearly),
                      trialDays: planForm.trialDays,
                      limits: {
                        maxRadios: planForm.maxRadios,
                        maxListenersPerRadio: planForm.maxListeners,
                        maxBitrateKbps: planForm.maxBitrate,
                        maxDiskMb: planForm.maxDiskMb,
                        maxDjs: planForm.maxDjs,
                        chatEnabled: planForm.chat,
                        requestsEnabled: planForm.requests,
                        customDomain: planForm.customDomain,
                      },
                    }),
                  'Plano criado.',
                )
              }
            >
              Criar plano
            </button>
          </div>
          <h3>Subscrições</h3>
          {subscriptions.length === 0 ? (
            <p className="muted">Sem subscrições.</p>
          ) : (
            <ul className="request-list">
              {subscriptions.map((sub) => (
                <li key={sub.id}>
                  <span className="request-main">
                    {plans.find((p) => p.id === sub.planId)?.name ?? sub.planId} ·{' '}
                    {SUB_STATUS[sub.status]} · até {date(sub.currentPeriodEnd)}
                    {sub.cancelAtPeriodEnd ? ' · cancela no fim do período' : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {user.role === 'revendedor' && (
        <section className="panel-card">
          <h2>🤝 Os meus clientes</h2>
          {usage && (
            <p className="muted">
              Teto: {usage.clients}/{usage.maxClients} clientes · {usage.radiosSold}/
              {usage.maxRadios} rádios vendidas · {usage.listenersSold}/{usage.maxListenersTotal}{' '}
              ouvintes · {usage.diskSoldMb}/{usage.maxDiskMb} MB
            </p>
          )}
          <ul className="request-list">
            {clients.map((client) => (
              <li key={client.id}><span className="request-main">{client.name} ({client.email})</span></li>
            ))}
          </ul>
          <div className="form-grid">
            <label>Nome<input value={accountForm.name} onChange={(e) => setAccountForm({ ...accountForm, name: e.target.value })} /></label>
            <label>Email<input value={accountForm.email} onChange={(e) => setAccountForm({ ...accountForm, email: e.target.value })} /></label>
            <label>Palavra-passe<input type="password" value={accountForm.password} onChange={(e) => setAccountForm({ ...accountForm, password: e.target.value })} /></label>
            <button
              className="primary"
              onClick={() => void act(() => api.createClient(accountForm), 'Cliente criado.')}
            >
              Criar cliente
            </button>
          </div>
        </section>
      )}

      {user.role === 'admin' && (
        <section className="panel-card">
          <h2>👥 Utilizadores e revendedores</h2>
          <table className="data-table">
            <thead><tr><th>Nome</th><th>Email</th><th>Papel</th><th>Override quotas</th><th /></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>{u.email}</td>
                  <td>{u.role}{u.resellerId ? ' (de revendedor)' : ''}</td>
                  <td>{u.quotaOverride ? 'ativo' : '—'}</td>
                  <td className="row-actions">
                    <button
                      className="ghost"
                      onClick={() =>
                        void act(
                          () => api.updateAdminUser(u.id, { quotaOverride: !u.quotaOverride }),
                          'Override atualizado.',
                        )
                      }
                    >
                      {u.quotaOverride ? 'Remover override' : 'Ativar override'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>Novo revendedor</h3>
          <div className="form-grid">
            <label>Nome<input value={accountForm.name} onChange={(e) => setAccountForm({ ...accountForm, name: e.target.value })} /></label>
            <label>Email<input value={accountForm.email} onChange={(e) => setAccountForm({ ...accountForm, email: e.target.value })} /></label>
            <label>Palavra-passe<input type="password" value={accountForm.password} onChange={(e) => setAccountForm({ ...accountForm, password: e.target.value })} /></label>
            <button
              className="primary"
              onClick={() =>
                void act(
                  () =>
                    api.createReseller({
                      ...accountForm,
                      limits: { maxClients: 10, maxRadios: 20, maxListenersTotal: 2000, maxDiskMb: 20480 },
                    }),
                  'Revendedor criado (teto inicial: 10 clientes, 20 rádios).',
                )
              }
            >
              Criar revendedor
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
