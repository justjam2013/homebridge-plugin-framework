import type { API, Logging, PlatformAccessory } from 'homebridge' with { "resolution-mode": "import" };
import { isObject } from './package-schema.js';
import type { PluginMetadata } from './package-schema.js';
import type { AccessoryConfig, AccessoryLifecycle } from './accessory.js';
import { bindServices, planBindings, prepareServices } from './bind-services.js';
import type { UpdateBinding } from './service-handlers.js';
import type { parseServices } from './services.js';

function isAccessoryConfig(value: unknown): value is AccessoryConfig {
  return isObject(value) && typeof value.id === 'string' && value.id.length > 0
    && typeof value.name === 'string' && value.name.trim().length > 0;
}

export function configuredAccessories(config: unknown, singleDevice: boolean): AccessoryConfig[] | undefined {
  if (!isObject(config)) {
    return undefined;
  }
  if (singleDevice) {
    return isAccessoryConfig(config.device) ? [config.device] : undefined;
  }
  if (!Array.isArray(config.accessories)) {
    return undefined;
  }
  const accessories: unknown[] = config.accessories;
  return accessories.every(isAccessoryConfig) ? accessories : undefined;
}

const ownershipKey: string = 'homebridge-plugin-creator:accessory:v1';

export async function reconcileAccessories(
  api: API,
  log: Logging,
  metadata: PluginMetadata,
  configured: readonly AccessoryConfig[],
  cached: readonly PlatformAccessory[],
  Implementation: new () => AccessoryLifecycle<AccessoryConfig>,
  declarations: ReturnType<typeof parseServices>,
  signal: AbortSignal,
): Promise<void> {
  const { pluginName, platformName }: PluginMetadata = metadata;
  // Homebridge routes by package and alias. Each bridge process has its own cache.
  const uuidFor = (id: string): string =>
    api.hap.uuid.generate(JSON.stringify([ownershipKey, pluginName, platformName, id]));

  const owned: Map<string, { accessory: PlatformAccessory; id: string }> = new Map();
  const occupied: Set<string> = new Set();
  for (const accessory of cached) {
    if (occupied.has(accessory.UUID)) {
      log.error(`[${platformName}] Duplicate cached accessory UUID. Skipping accessory reconciliation.`);
      return;
    }
    occupied.add(accessory.UUID);
    const context: unknown = accessory.context;
    const id: unknown = isObject(context) && Object.hasOwn(context, ownershipKey) ? context[ownershipKey] : undefined;
    if (typeof id === 'string' && id.length > 0 && accessory.UUID === uuidFor(id)) {
      owned.set(accessory.UUID, { accessory, id });
    }
  }

  const desired: Map<string, AccessoryConfig> = new Map();
  for (const config of configured) {
    const uuid: string = uuidFor(config.id);
    if (desired.has(uuid) || (occupied.has(uuid) && !owned.has(uuid))) {
      log.error(`[${platformName}] Conflicting accessory UUID ${uuid}. Skipping accessory reconciliation.`);
      return;
    }
    desired.set(uuid, config);
  }

  const { Service, Characteristic }: API['hap'] = api.hap;
  const prepared = [...desired].map(([uuid, config]) => {
    const restored: PlatformAccessory | undefined = owned.get(uuid)?.accessory;
    const accessory: PlatformAccessory = restored ?? new api.platformAccessory(config.name, uuid);
    return { accessory, config, restored, services: prepareServices(api.hap, accessory, declarations, config.id) };
  });

  // Finish setup for every instance before changing services or cached accessories.
  const claimed = new Set<UpdateBinding>();
  const ready: ((typeof prepared)[number] & { plan: ReturnType<typeof planBindings> })[] = [];
  for (const entry of prepared) {
    if (signal.aborted) {
      return;
    }
    const { config } = entry;
    try {
      const instance = new Implementation();
      if (signal.aborted) {
        return;
      }
      await instance.setup({ config: Object.freeze(config) });
      if (signal.aborted) {
        return;
      }
      ready.push({ ...entry, plan: planBindings(api.hap, entry.services, instance, config.name, claimed) });
    } catch (error: unknown) {
      if (signal.aborted) {
        return;
      }
      throw new Error(`Setup failed for accessory ${JSON.stringify(config.id)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  type CacheEntry = { accessory: PlatformAccessory; id: string };
  const created: CacheEntry[] = [];
  const updated: CacheEntry[] = [];

  function apply(operation: string, entries: readonly CacheEntry[], action: (accessories: PlatformAccessory[]) => void): void {
    if (entries.length === 0 || signal.aborted) {
      return;
    }
    try {
      action(entries.map(entry => entry.accessory));
    } catch (error: unknown) {
      const ids = entries.map(entry => JSON.stringify(entry.id)).join(', ');
      throw new Error(`${operation} failed for accessory IDs [${ids}]: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  const connect: (() => void)[] = [];
  for (const { accessory, config, restored, plan } of ready) {
    const entry = { accessory, id: config.id };
    apply('Bind services', [entry], () => {
      const changed = bindServices(api.hap, log, accessory, plan, platformName, config.id, config.name, signal, connect);
      if (restored === undefined) {
        accessory.context[ownershipKey] = config.id;
        created.push(entry);
        return;
      }
      const info = accessory.getService(Service.AccessoryInformation);
      const renamed: boolean = accessory.displayName !== config.name
        || info?.getCharacteristic(Characteristic.Name).value !== config.name;
      accessory.updateDisplayName(config.name);
      if (renamed) {
        info?.updateCharacteristic(Characteristic.Name, config.name);
      }
      if (renamed || changed) {
        updated.push(entry);
      }
    });
  }

  apply('Update cached accessories', updated, entries => api.updatePlatformAccessories(entries));
  const obsolete: CacheEntry[] = [...owned.values()].filter(entry => !desired.has(entry.accessory.UUID));
  apply('Unregister cached accessories', obsolete, entries => api.unregisterPlatformAccessories(pluginName, platformName, entries));
  // Free bridge capacity for replacements before registering them.
  apply('Register new accessories', created, entries => api.registerPlatformAccessories(pluginName, platformName, entries));

  // Publish only after all registrations succeed. Setup updates are deliberately dropped.
  if (!signal.aborted && connect.length > 0) {
    for (const activate of connect) {
      activate();
    }
    signal.addEventListener('abort', (): void => {
      for (const binding of claimed) {
        binding.publishers.clear();
      }
    }, { once: true });
  }
}
