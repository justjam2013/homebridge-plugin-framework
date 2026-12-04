import { characteristicCatalog, characteristicHandlerSuffix, parseServices } from './services.js';
import type { CharacteristicKey, CheckServices, DeclaredHandlers, ServiceDeclaration, Services } from './services.js';

type UpdateMethods<Handlers> = {
  readonly [Key in keyof Handlers as Key extends `get${infer Suffix}` ? `update${Suffix}` : never]:
    Handlers[Key] extends () => Promise<infer Value> ? (value: Value) => void : never;
};

export type DeclaredServiceUpdates<Selection extends Services> = {
  readonly [Key in keyof DeclaredHandlers<Selection>]:
    DeclaredHandlers<Selection>[Key] & UpdateMethods<DeclaredHandlers<Selection>[Key]>;
};

type Publisher = (value: boolean | number) => void;
export type UpdateBinding = {
  readonly declaration: ServiceDeclaration;
  readonly publishers: Map<CharacteristicKey, Publisher>;
  claimed: boolean;
};

const updateBindings = new WeakMap<object, UpdateBinding>();

export function createServiceHandlers<
  const Selection extends Services,
  Key extends keyof DeclaredHandlers<NoInfer<Selection>>,
>(
  services: Selection & CheckServices<NoInfer<Selection>>,
  key: Key,
  handlers: DeclaredHandlers<NoInfer<Selection>>[NoInfer<Key>],
): DeclaredServiceUpdates<Selection>[Key] {
  const declaration: ServiceDeclaration | undefined = parseServices(services).find(entry => entry.instanceKey === key);
  if (declaration === undefined) {
    throw new Error(`Undeclared service ${String(key)}`);
  }

  const service: Record<string, unknown> = {};
  const publishers = new Map<CharacteristicKey, Publisher>();
  for (const characteristic of declaration.characteristics) {
    const suffix = characteristicHandlerSuffix(characteristic);
    const get = `get${suffix}`;
    const set = `set${suffix}`;
    service[get] = Reflect.get(handlers as object, get);
    if (characteristicCatalog[characteristic].writable) {
      service[set] = Reflect.get(handlers as object, set);
    }
    service[`update${suffix}`] = (value: boolean | number): void => {
      publishers.get(characteristic)?.(value);
    };
  }

  updateBindings.set(service, { declaration, publishers, claimed: false });
  return Object.freeze(service) as DeclaredServiceUpdates<Selection>[Key];
}

export function planServiceUpdates(
  handlers: object, declaration: ServiceDeclaration, claimed: Set<UpdateBinding>,
): Map<CharacteristicKey, Publisher> | undefined {
  const binding: UpdateBinding | undefined = updateBindings.get(handlers);
  if (binding === undefined) {
    return undefined;
  }
  const selected: ServiceDeclaration = binding.declaration;
  if (selected.instanceKey !== declaration.instanceKey || selected.subtype !== declaration.subtype
    || selected.optional.length !== declaration.optional.length
    || selected.optional.some(key => !declaration.optional.includes(key))) {
    throw new Error(`Factory selection does not match declared service ${declaration.instanceKey}`);
  }
  if (binding.claimed) {
    throw new Error(`Factory handlers for ${declaration.instanceKey} must be created per accessory instance`);
  }
  binding.claimed = true;
  claimed.add(binding);
  return binding.publishers;
}
