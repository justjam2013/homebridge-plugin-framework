import { isObject } from './package-schema.js';

// HAP Specification R2, §§8.13, 8.18 and 8.34.
const heating = 'heatingThresholdTemperature';
const cooling = 'coolingThresholdTemperature';

function heaterCoolerSubtype<
  const Modes extends readonly [0 | 1 | 2, ...(0 | 1 | 2)[]],
  const Thresholds extends readonly (typeof heating | typeof cooling)[],
>(targetModes: Modes, thresholds: Thresholds) {
  return Object.freeze({ targetModes: Object.freeze(targetModes), thresholds: Object.freeze(thresholds) });
}

function catalogEntry<
  const Required extends readonly CharacteristicKey[],
  const Optional extends readonly CharacteristicKey[],
  const Companions extends readonly string[],
  const Name extends string | null,
  const HapService extends string,
>(hapService: HapService, required: Required, optional: Optional, companions: Companions, name: Name) {
  return Object.freeze({
    hapService,
    required: Object.freeze(required),
    optional: Object.freeze(optional),
    companions: Object.freeze(companions),
    managedName: name,
  });
}

type CharacteristicValues = {
  on: boolean;
  active: 0 | 1;
  currentHeaterCoolerState: 0 | 1 | 2 | 3;
  targetHeaterCoolerState: HeaterCoolerSubtypes[HeaterCoolerSubtype]['targetModes'][number];
  currentTemperature: number;
  coolingThresholdTemperature: number;
  heatingThresholdTemperature: number;
  lockPhysicalControls: 0 | 1;
  rotationSpeed: number;
  swingMode: 0 | 1;
  temperatureDisplayUnits: 0 | 1;
  currentFanState: 0 | 1 | 2;
  targetFanState: 0 | 1;
  rotationDirection: 0 | 1;
  currentSlatState: 0 | 1 | 2;
  slatType: 0 | 1;
  currentTiltAngle: number;
  targetTiltAngle: number;
};

export type CharacteristicKey = keyof CharacteristicValues;

export const characteristicCatalog = Object.freeze({
  on: Object.freeze({ writable: true, defaultValue: false }),
  active: Object.freeze({ writable: true, defaultValue: 0 }),
  currentHeaterCoolerState: Object.freeze({ writable: false, defaultValue: 0 }),
  targetHeaterCoolerState: Object.freeze({ writable: true, defaultValue: 0 }),
  currentTemperature: Object.freeze({ writable: false, defaultValue: 0 }),
  coolingThresholdTemperature: Object.freeze({ writable: true, defaultValue: 10 }),
  heatingThresholdTemperature: Object.freeze({ writable: true, defaultValue: 0 }),
  lockPhysicalControls: Object.freeze({ writable: true, defaultValue: 0 }),
  rotationSpeed: Object.freeze({ writable: true, defaultValue: 0 }),
  swingMode: Object.freeze({ writable: true, defaultValue: 0 }),
  temperatureDisplayUnits: Object.freeze({ writable: true, defaultValue: 0 }),
  currentFanState: Object.freeze({ writable: false, defaultValue: 0 }),
  targetFanState: Object.freeze({ writable: true, defaultValue: 0 }),
  rotationDirection: Object.freeze({ writable: true, defaultValue: 0 }),
  currentSlatState: Object.freeze({ writable: false, defaultValue: 0 }),
  slatType: Object.freeze({ writable: false, defaultValue: 0 }),
  currentTiltAngle: Object.freeze({ writable: false, defaultValue: -90 }),
  targetTiltAngle: Object.freeze({ writable: true, defaultValue: -90 }),
} satisfies { [Key in CharacteristicKey]: { readonly writable: boolean; readonly defaultValue: CharacteristicValues[Key] } });

type ReadOnlyCharacteristic = {
  [Key in CharacteristicKey]: typeof characteristicCatalog[Key]['writable'] extends false ? Key : never;
}[CharacteristicKey];

export const serviceCatalog = Object.freeze({
  switch: catalogEntry('Switch', ['on'], [], [], null),
  heaterCooler: Object.freeze({
    ...catalogEntry('HeaterCooler',
      ['active', 'currentHeaterCoolerState', 'targetHeaterCoolerState', 'currentTemperature'],
      ['lockPhysicalControls', 'rotationSpeed', 'swingMode', 'temperatureDisplayUnits'],
      ['fanv2', 'slat'], 'Name'),
    subtypes: Object.freeze({
      heat: heaterCoolerSubtype([1], [heating]),
      cool: heaterCoolerSubtype([2], [cooling]),
      heatCool: heaterCoolerSubtype([1, 2], [heating, cooling]),
      auto: heaterCoolerSubtype([0, 1, 2], [heating, cooling]),
    }),
  }),
  fanv2: catalogEntry('Fanv2', ['active'],
    ['currentFanState', 'targetFanState', 'lockPhysicalControls', 'rotationDirection', 'rotationSpeed', 'swingMode'],
    [], 'Name'),
  slat: catalogEntry('Slats', ['currentSlatState', 'slatType'],
    ['swingMode', 'currentTiltAngle', 'targetTiltAngle'], [], 'Name'),
});

type Catalog = typeof serviceCatalog;
export type ServiceKey = keyof Catalog;
export type ServiceOptional<K extends ServiceKey> = Catalog[K]['optional'][number];

type HeaterCoolerSubtypes = Catalog['heaterCooler']['subtypes'];
export type HeaterCoolerSubtype = keyof HeaterCoolerSubtypes;

type Handlers<Keys extends CharacteristicKey, Target = CharacteristicValues['targetHeaterCoolerState']> = {
  readonly [Key in Keys as `get${Capitalize<Key>}`]: () => Promise<
    Key extends 'targetHeaterCoolerState' ? Target : CharacteristicValues[Key]>;
} & {
  readonly [Key in Exclude<Keys, ReadOnlyCharacteristic> as `set${Capitalize<Key>}`]:
    (value: Key extends 'targetHeaterCoolerState' ? Target : CharacteristicValues[Key]) => Promise<void>;
};

type ServiceHandlers<K extends ServiceKey, Optional extends ServiceOptional<K>> =
  Handlers<Catalog[K]['required'][number] | Optional>;

export type HeaterCoolerOptional = ServiceOptional<'heaterCooler'>;
export type Fanv2Optional = ServiceOptional<'fanv2'>;
export type SlatOptional = ServiceOptional<'slat'>;
export type HeaterCoolerHandlers<Subtype extends HeaterCoolerSubtype, Optional extends HeaterCoolerOptional = never> =
  Handlers<Catalog['heaterCooler']['required'][number] | HeaterCoolerSubtypes[Subtype]['thresholds'][number] | Optional,
    HeaterCoolerSubtypes[Subtype]['targetModes'][number]>;
export type Fanv2Handlers<Optional extends Fanv2Optional = never> = ServiceHandlers<'fanv2', Optional>;
export type SlatHandlers<Optional extends SlatOptional = never> = ServiceHandlers<'slat', Optional>;

export type HeaterCoolerService<Subtype extends HeaterCoolerSubtype, Optional extends HeaterCoolerOptional = never> =
  { readonly heaterCooler: HeaterCoolerHandlers<Subtype, Optional> };
export type Fanv2Service<Optional extends Fanv2Optional = never> = { readonly fanv2: Fanv2Handlers<Optional> };
export type SlatService<Optional extends SlatOptional = never> = { readonly slat: SlatHandlers<Optional> };

type HeaterCoolerSelection = {
  [Subtype in HeaterCoolerSubtype]: { readonly [Key in Subtype]: readonly HeaterCoolerOptional[] }
    & { readonly [Key in Exclude<HeaterCoolerSubtype, Subtype>]?: never };
}[HeaterCoolerSubtype];

type Declaration<K extends ServiceKey> = {
  readonly [Key in K]: Key extends 'heaterCooler' ? HeaterCoolerSelection : readonly ServiceOptional<Key>[];
} & { readonly [Key in Exclude<ServiceKey, K>]?: never };

type ServiceEntry = { [K in ServiceKey]: Declaration<K> }[ServiceKey];

export type Services = readonly [ServiceEntry, ...ServiceEntry[]];

type HeaterCoolerContract<Selection> = Selection extends HeaterCoolerSelection ? {
  [Subtype in HeaterCoolerSubtype]: Selection extends { readonly [Key in Subtype]: readonly HeaterCoolerOptional[] }
    ? HeaterCoolerHandlers<Subtype, Selection[Subtype][number]> : never;
}[HeaterCoolerSubtype] : never;

type DeclaredServiceHandlers<K extends ServiceKey, Selection> = K extends 'heaterCooler'
  ? HeaterCoolerContract<Selection>
  : Selection extends readonly ServiceOptional<K>[] ? ServiceHandlers<K, Selection[number]> : never;

type EntryKey<Entry> = {
  [K in ServiceKey]: Entry extends { readonly [Key in K]: unknown } ? K : never;
}[ServiceKey];

type AppendOccurrence<Seen, K extends ServiceKey> =
  [...(K extends keyof Seen ? Seen[K] extends unknown[] ? Seen[K] : [] : []), unknown];

type InstanceKey<K extends ServiceKey, Ordinal extends number = 0> =
  Ordinal extends 0 ? K : `${K}${Ordinal}`;

type InstanceHandlers<
  Remaining extends readonly unknown[],
  Seen = {},
> = Remaining extends readonly [infer Entry, ...infer Rest]
  ? {
    readonly [K in EntryKey<Entry> as InstanceKey<K,
      K extends EntryKey<Rest[number]> | keyof Seen ? AppendOccurrence<Seen, K>['length'] & number : 0>]:
      DeclaredServiceHandlers<K, Entry[K & keyof Entry]>;
  } & InstanceHandlers<Rest, {
    [K in keyof Seen | EntryKey<Entry>]: K extends EntryKey<Entry> ? AppendOccurrence<Seen, K> : Seen[K & keyof Seen];
  }>
  : {};

export type DeclaredHandlers<S extends Services> = {
  [K in keyof InstanceHandlers<S>]: InstanceHandlers<S>[K];
};

type UnknownKeys<Entry> = Entry extends unknown ? Exclude<keyof Entry, ServiceKey> : never;
type UnknownSubtypes<Entry> = Entry extends { readonly heaterCooler: infer Selection }
  ? Exclude<keyof Selection, HeaterCoolerSubtype> : never;

export type CheckServices<S extends Services> =
  [UnknownKeys<S[number]> | UnknownSubtypes<S[number]>] extends [never] ? unknown : never;

export type ServiceDeclaration = {
  readonly key: ServiceKey;
  readonly instanceKey: InstanceKey<ServiceKey, number> | ServiceKey;
  readonly hapSubtype?: string;
  readonly characteristics: readonly CharacteristicKey[];
  readonly optional: readonly CharacteristicKey[];
  readonly subtype?: string;
  readonly targetModes?: readonly number[];
  readonly subtypeDefaults?: Readonly<Partial<CharacteristicValues>>;
};

export function parseServices(raw: unknown): ServiceDeclaration[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Expected at least one service declaration');
  }
  const counts = new Map<ServiceKey, number>();
  const parsed = Array.from(raw, (declaration: unknown) => {
    const keys = isObject(declaration) ? Reflect.ownKeys(declaration) : [];
    if (keys.length !== 1 || typeof keys[0] !== 'string' || !Object.hasOwn(serviceCatalog, keys[0]) || !isObject(declaration)) {
      throw new Error('Expected exactly one supported service per declaration');
    }
    const key = keys[0] as ServiceKey;
    const spec = serviceCatalog[key];
    counts.set(key, (counts.get(key) ?? 0) + 1);
    let optional = declaration[key];
    let subtype;
    let subtypeName: string | undefined;
    if ('subtypes' in spec) {
      const { subtypes } = spec;
      const keys = isObject(optional) ? Reflect.ownKeys(optional) : [];
      const name = keys[0];
      if (keys.length !== 1 || typeof name !== 'string' || !Object.hasOwn(subtypes, name) || !isObject(optional)) {
        throw new Error(`Expected exactly one supported ${spec.hapService} subtype`);
      }
      subtypeName = name;
      subtype = subtypes[name as keyof typeof subtypes];
      optional = optional[name];
    }
    const allowed: readonly CharacteristicKey[] = spec.optional;
    const selected: unknown[] = Array.isArray(optional) ? Array.from(optional) : [];
    if (!Array.isArray(optional) || new Set(selected).size !== selected.length
      || selected.some(value => !allowed.includes(value as CharacteristicKey))) {
      throw new Error(`Invalid optional characteristics for ${key}`);
    }
    const selectedOptional = selected as CharacteristicKey[];
    const characteristics = [...spec.required, ...(subtype?.thresholds ?? []), ...selectedOptional];
    return {
      key, characteristics, optional: selectedOptional, subtype: subtypeName, targetModes: subtype?.targetModes,
      subtypeDefaults: subtype && { targetHeaterCoolerState: subtype.targetModes[0] },
    };
  });
  const ordinals = new Map<ServiceKey, number>();
  return parsed.map(declaration => {
    const { key } = declaration;
    const repeated = (counts.get(key) ?? 0) > 1;
    const ordinal = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, ordinal);
    const hapSubtype = repeated ? `${key}${ordinal}` as const : undefined;
    return { ...declaration, instanceKey: hapSubtype ?? key, hapSubtype };
  });
}

export function planServiceTopology(services: readonly { readonly key: ServiceKey }[]): {
  readonly parents: ReadonlyMap<ServiceKey, number>;
  readonly primaryIndex: number;
} {
  const parents = new Map<ServiceKey, number>();
  for (const [index, { key }] of services.entries()) {
    for (const companion of serviceCatalog[key].companions) {
      if (!parents.has(companion)) {
        parents.set(companion, index);
      }
    }
  }
  return { parents, primaryIndex: services.findIndex(({ key }) => !parents.has(key)) };
}

export function characteristicHandlerSuffix(key: CharacteristicKey): Capitalize<CharacteristicKey> {
  return (key[0].toUpperCase() + key.slice(1)) as Capitalize<CharacteristicKey>;
}
