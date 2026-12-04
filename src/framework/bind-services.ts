import { isDeepStrictEqual } from 'node:util';
import type { API, Logging, PlatformAccessory } from 'homebridge' with { "resolution-mode": "import" };
import { isObject } from './package-schema.js';
import { serviceCatalog } from './services.js';
import type { CharacteristicKey, HeaterCoolerSubtype, ServiceKey } from './services.js';

type ServiceDeclaration = {
  readonly key: ServiceKey;
  readonly characteristics: readonly CharacteristicKey[];
  readonly targetModes?: readonly number[];
};

export function parseServices(raw: unknown): ServiceDeclaration[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Expected at least one service declaration');
  }
  const seen = new Set<ServiceKey>();
  return Array.from(raw, (declaration: unknown, index): ServiceDeclaration => {
    const keys = isObject(declaration) ? Object.keys(declaration) : [];
    if (keys.length !== 1 || !Object.hasOwn(serviceCatalog, keys[0]) || !isObject(declaration)) {
      throw new Error('Expected exactly one supported service per declaration');
    }
    const key = keys[0] as ServiceKey;
    const spec = serviceCatalog[key];
    const primary = seen.values().next().value;
    if (seen.has(key) || (primary !== undefined && !(serviceCatalog[primary].companions as readonly ServiceKey[]).includes(key))) {
      throw new Error(`Invalid companion service ${key} at position ${index + 1}`);
    }
    seen.add(key);
    let optional = declaration[key];
    let subtype;
    if (key === 'heaterCooler') {
      const { subtypes } = serviceCatalog.heaterCooler;
      const keys = isObject(optional) ? Reflect.ownKeys(optional) : [];
      const name = keys[0];
      if (keys.length !== 1 || typeof name !== 'string' || !Object.hasOwn(subtypes, name) || !isObject(optional)) {
        throw new Error('Expected exactly one supported HeaterCooler subtype');
      }
      subtype = subtypes[name as HeaterCoolerSubtype];
      optional = optional[name];
    }
    const allowed: readonly CharacteristicKey[] = spec.optional;
    if (!Array.isArray(optional) || new Set(optional).size !== optional.length
      || Array.from(optional).some(value => !allowed.includes(value))) {
      throw new Error(`Invalid optional characteristics for ${key}`);
    }
    const characteristics = [...spec.required, ...subtype?.thresholds ?? [], ...optional as CharacteristicKey[]];
    return { key, characteristics, targetModes: subtype?.targetModes };
  });
}

type HAP = API['hap'];
type HAPService = PlatformAccessory['services'][number];
type HAPCharacteristic = HAPService['characteristics'][number];

function serviceType(hap: HAP, key: ServiceKey) {
  return hap.Service[serviceCatalog[key].hapService];
}

export function prepareServices(hap: HAP, accessory: PlatformAccessory, declarations: readonly ServiceDeclaration[], id: string) {
  return declarations.map(declaration => {
    const Type = serviceType(hap, declaration.key);
    const existing = accessory.services.filter(service => service.UUID === Type.UUID);
    if (existing.length > 1) {
      throw new Error(`Multiple cached ${Type.name} services for accessory ${JSON.stringify(id)}`);
    }
    return { declaration, Type, existing: existing[0] as HAPService | undefined };
  });
}

function handlerName(key: CharacteristicKey): Capitalize<CharacteristicKey> {
  return (key[0].toUpperCase() + key.slice(1)) as Capitalize<CharacteristicKey>;
}

function accepts(characteristic: HAPCharacteristic, value: unknown): value is boolean | number {
  const { format, validValues, minValue, maxValue, minStep } = characteristic.props;
  if (format === 'bool') {
    return typeof value === 'boolean';
  }
  if (typeof value !== 'number' || !Number.isFinite(value)
    || (validValues !== undefined && !validValues.includes(value))
    || (minValue !== undefined && value < minValue) || (maxValue !== undefined && value > maxValue)) {
    return false;
  }
  const steps = minStep === undefined ? 0 : (value - (minValue ?? 0)) / minStep;
  return Math.abs(steps - Math.round(steps)) < 1e-8;
}

function normalizeTargetCache(characteristic: HAPCharacteristic, modes: readonly number[]): boolean {
  if (characteristic.value === null || (typeof characteristic.value === 'number' && modes.includes(characteristic.value))) {
    return false;
  }
  // Repair only the local HAP value before setProps can validate the old mode.
  // Direct assignment avoids change events and leaves device state to the GET handler.
  characteristic.value = modes[0];
  return true;
}

export function planBindings(hap: HAP, services: ReturnType<typeof prepareServices>, implementation: object, name: string) {
  return services.map(({ declaration, Type, existing }) => {
    const standard = new Type(name);
    const handlers: unknown = Reflect.get(implementation, declaration.key);
    if (!isObject(handlers)) {
      throw new Error(`Missing ${declaration.key} handler object`);
    }
    const bindings = declaration.characteristics.map(key => {
      const suffix = handlerName(key);
      const characteristic = standard.getCharacteristic(hap.Characteristic[suffix]);
      if (key === 'targetHeaterCoolerState' && declaration.targetModes !== undefined) {
        const values = [...declaration.targetModes];
        normalizeTargetCache(characteristic, values);
        characteristic.setProps({ validValues: values });
      }
      const get: unknown = handlers[`get${suffix}`];
      const writes = characteristic.props.perms.includes(hap.Perms.PAIRED_WRITE);
      const set: unknown = writes ? handlers[`set${suffix}`] : undefined;
      if (typeof get !== 'function' || (writes && typeof set !== 'function')) {
        throw new Error(`Missing handler for ${declaration.key}.${key}`);
      }
      return { characteristic, targetModes: key === 'targetHeaterCoolerState' ? declaration.targetModes : undefined, get: get.bind(handlers), set: typeof set === 'function' ? set.bind(handlers) : undefined };
    });
    return { standard, existing, bindings, key: declaration.key };
  });
}

export function bindServices(
  hap: HAP,
  log: Logging,
  accessory: PlatformAccessory,
  plan: ReturnType<typeof planBindings>,
  platform: string,
  id: string,
  name: string,
): boolean {
  let changed = false;
  const bound = plan.map(({ standard, existing, bindings, key }, index) => {
    const service = existing ?? accessory.addService(standard);
    const primary = index === 0;
    if (existing === undefined || service.isPrimaryService !== primary) {
      service.setPrimaryService(primary);
      changed = true;
    }
    const managedName = serviceCatalog[key].managedName;
    const allowed = new Set(bindings.map(({ characteristic }) => characteristic.UUID));
    if (managedName !== null) {
      const Name = hap.Characteristic[managedName];
      changed = !service.testCharacteristic(Name) || changed;
      const label = service.getCharacteristic(Name);
      allowed.add(label.UUID);
      label.removeOnGet().removeOnSet();
      if (label.value !== name) {
        label.updateValue(name);
        changed = true;
      }
    }
    for (const characteristic of service.characteristics.filter(item => !allowed.has(item.UUID))) {
      service.removeCharacteristic(characteristic);
      changed = true;
    }

    const reportFailure = (operation: 'GET' | 'SET', error: unknown): never => {
      log.error(`[${platform}] ${standard.constructor.name} ${operation} failed for ${JSON.stringify(id)}: ${error instanceof Error ? error.message : String(error)}`);
      throw new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    };
    for (const { characteristic, targetModes, get, set } of bindings) {
      let current = service.characteristics.find(item => item.UUID === characteristic.UUID);
      if (current === undefined) {
        current = service.addCharacteristic(characteristic);
        changed = true;
      } else {
        if (targetModes !== undefined && normalizeTargetCache(current, targetModes)) {
          changed = true;
        }
        if (!isDeepStrictEqual(current.props, characteristic.props)) {
          current.setProps(characteristic.props);
          changed = true;
        }
      }
      current.onGet(async (): Promise<boolean | number> => {
        try {
          const value: unknown = await get();
          if (!accepts(characteristic, value)) {
            throw new Error(`Invalid value returned for ${characteristic.displayName}`);
          }
          return value;
        } catch (error: unknown) {
          return reportFailure('GET', error);
        }
      });
      current.removeOnSet();
      if (set !== undefined) {
        current.onSet(async (value): Promise<void> => {
          try {
            if (!accepts(characteristic, value)) {
              throw new Error(`Invalid value written to ${characteristic.displayName}`);
            }
            await set(value);
          } catch (error: unknown) {
            reportFailure('SET', error);
          }
        });
      }
    }
    return service;
  });

  const [primary, ...companions] = bound;
  const declared = new Set(bound);
  // Clean up catalog services left by an earlier declaration on this owned accessory.
  const knownUUIDs = new Set((Object.keys(serviceCatalog) as ServiceKey[]).map(key => serviceType(hap, key).UUID));
  for (const service of [...accessory.services]) {
    if (knownUUIDs.has(service.UUID) && !declared.has(service)) {
      for (const other of accessory.services) {
        if (other.linkedServices.includes(service)) {
          other.removeLinkedService(service);
        }
      }
      accessory.removeService(service);
      changed = true;
    }
  }
  for (const companion of companions) {
    if (!primary.linkedServices.includes(companion)) {
      primary.addLinkedService(companion);
      changed = true;
    }
  }
  return changed;
}
