import { DEFAULT_RADIO_SETTINGS } from '@servidor-radio/shared';
import { hashPassword } from './auth.js';
import type { Config } from './config.js';
import type { Store } from './store.js';

/** Cria o administrador (e uma rádio de demonstração) se ainda não existirem. */
export async function seed(config: Config, store: Store): Promise<void> {
  let admin = await store.findUserByEmail(config.adminEmail);
  if (!admin) {
    admin = await store.createUser({
      email: config.adminEmail.toLowerCase(),
      name: 'Administrador',
      passwordHash: hashPassword(config.adminPassword),
      role: 'admin',
      maxRadios: 100,
      maxListenersPerRadio: 100000,
      maxBitrateKbps: 320,
      maxDiskMb: 1024000,
    });
    console.log(`[seed] administrador criado: ${config.adminEmail}`);
  }
  // Planos iniciais (editáveis no painel): trial gratuito, Base e Pro.
  if ((await store.listPlans()).length === 0) {
    const base = {
      ownerId: null,
      description: '',
      active: true,
    };
    await store.createPlan({
      ...base,
      name: 'Experimental',
      description: '14 dias grátis para experimentar.',
      priceMonthlyCents: 0,
      priceYearlyCents: 0,
      trialDays: 14,
      limits: {
        maxRadios: 1, maxListenersPerRadio: 50, maxBitrateKbps: 96, maxDiskMb: 512,
        maxDjs: 2, requestsEnabled: true, chatEnabled: true, customDomain: false,
      },
    });
    await store.createPlan({
      ...base,
      name: 'Base',
      priceMonthlyCents: 999,
      priceYearlyCents: 9990,
      trialDays: 14,
      limits: {
        maxRadios: 1, maxListenersPerRadio: 200, maxBitrateKbps: 128, maxDiskMb: 5120,
        maxDjs: 5, requestsEnabled: true, chatEnabled: true, customDomain: false,
      },
    });
    await store.createPlan({
      ...base,
      name: 'Pro',
      priceMonthlyCents: 2499,
      priceYearlyCents: 24990,
      trialDays: 14,
      limits: {
        maxRadios: 5, maxListenersPerRadio: 1000, maxBitrateKbps: 320, maxDiskMb: 51200,
        maxDjs: 25, requestsEnabled: true, chatEnabled: true, customDomain: true,
      },
    });
    console.log('[seed] planos iniciais criados: Experimental, Base, Pro');
  }
  if (config.seedDemo && !(await store.findRadioBySlug('radio-demo'))) {
    await store.createRadio({
      ownerId: admin.id,
      slug: 'radio-demo',
      name: 'Rádio Demo',
      description: 'A rádio de demonstração do Servidor_Radio.',
      logoUrl: null,
      accentColor: '#1db954',
      status: 'active',
      maxListeners: 100,
      bitrateKbps: 128,
      diskQuotaMb: 1024,
      mount: '/radio-demo',
      timezone: 'Europe/Lisbon',
      allowDjOutsideSchedule: false,
      harborPort: null,
      streamEnabled: true,
      isLive: false,
      liveDjName: null,
      currentTitle: 'Bem-vindo ao Servidor_Radio',
      currentArtist: 'AutoDJ',
      currentCoverUrl: null,
      listeners: 0,
      settings: { ...DEFAULT_RADIO_SETTINGS },
    });
    console.log('[seed] rádio de demonstração criada: /radio/radio-demo');
  }
}
