import { isDeepStrictEqual } from 'node:util';
import type { API, Logging, PlatformAccessory } from 'homebridge' with { "resolution-mode": "import" };
import { isObject } from './package-schema.js';
import { characteristicHandlerSuffix, serviceCatalog } from './services.js';
import type { parseServices, ServiceKey } from './services.js';

import { planServiceUpdates } from './service-handlers.js';
import type { UpdateBinding } from './service-handlers.js';

type HAP = API['hap'];
type HAPService = PlatformAccessory['services'][number];
type HAPCharacteristic = HAPService['characteristics'][number];

function serviceType(hap: HAP, key: ServiceKey) {
  return hap.Service[serviceCatalog[key].hapService];
}

export function prepareServices(hap: HAP, accessory: PlatformAccessory, declarations: ReturnType<typeof parseServices>, id: string) {
  return declarations.map(declaration => {
    const Type = serviceType(hap, declaration.key);
    const existing = accessory.services.filter(service => service.UUID === Type.UUID);
    const matching = declaration.hapSubtype === undefined
      ? existing : existing.filter(service => service.subtype === declaration.hapSubtype);
    if (matching.length > 1) {
      throw new Error(`Multiple cached ${Type.name} services for accessory ${JSON.stringify(id)}`);
    }
    return { declaration, Type, existing: matching[0] as HAPService | undefined };
  });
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

export function planBindings(hap: HAP, services: ReturnType<typeof prepareServices>, implementation: object, name: string, claimed: Set<UpdateBinding>) {
  return services.map(({ declaration, Type, existing }) => {
    const standard = new Type(name, declaration.hapSubtype);
    const handlers: unknown = Reflect.get(implementation, declaration.instanceKey);
    if (!isObject(handlers)) {
      throw new Error(`Missing ${declaration.instanceKey} handler object`);
    }
    const publishers = planServiceUpdates(handlers, declaration, claimed);
    const bindings = declaration.characteristics.map(key => {
      const suffix = characteristicHandlerSuffix(key);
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
        throw new Error(`Missing handler for ${declaration.instanceKey}.${key}`);
      }
      return { key, characteristic, targetModes: key === 'targetHeaterCoolerState' ? declaration.targetModes : undefined, get: get.bind(handlers), set: typeof set === 'function' ? set.bind(handlers) : undefined };
    });
    return { standard, existing, bindings, publishers, key: declaration.key };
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
  signal: AbortSignal,
  connect: (() => void)[],
): boolean {
  const parents = new Map<ServiceKey, number>();
  for (const [index, { key }] of plan.entries()) {
    for (const companion of serviceCatalog[key].companions) {
      if (!parents.has(companion)) {
        parents.set(companion, index);
      }
    }
  }
  const primaryIndex = plan.findIndex(({ key }) => !parents.has(key));

  let changed = false;
  const bound = plan.map(({ standard, existing, bindings, publishers, key }, index) => {
    const service = existing ?? accessory.addService(standard);
    const primary = index === primaryIndex;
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
    for (const { key: characteristicKey, characteristic, targetModes, get, set } of bindings) {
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
      if (publishers !== undefined) {
        const target: HAPCharacteristic = current;
        connect.push((): void => {
          publishers.set(characteristicKey, (value): void => {
            if (signal.aborted) {
              return;
            }
            if (!accepts(target, value)) {
              throw new RangeError(`Invalid update value for ${target.displayName}`);
            }
            target.updateValue(value);
          });
        });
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
  for (const [index, companion] of bound.entries()) {
    const parentIndex = parents.get(plan[index].key);
    const parent = parentIndex === undefined ? undefined : bound[parentIndex];
    for (const service of bound) {
      if (service !== parent && service.linkedServices.includes(companion)) {
        service.removeLinkedService(companion);
        changed = true;
      }
    }
    if (parent && !parent.linkedServices.includes(companion)) {
      parent.addLinkedService(companion);
      changed = true;
    }
  }
  return changed;
}
