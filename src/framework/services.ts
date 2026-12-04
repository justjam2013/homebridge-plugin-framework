// HAP Specification R2, §§8.13, 8.18 and 8.34.
const heating = 'heatingThresholdTemperature';
const cooling = 'coolingThresholdTemperature';

function heaterCoolerSubtype<
  const Modes extends readonly (0 | 1 | 2)[],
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

type ReadOnlyCharacteristic = 'currentHeaterCoolerState' | 'currentTemperature' | 'currentFanState'
  | 'currentSlatState' | 'slatType' | 'currentTiltAngle';

export type CharacteristicKey = keyof CharacteristicValues;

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

type CompanionDeclarations<K extends ServiceKey> =
  [K] extends [never] ? readonly [] : readonly [] | {
    [Key in K]: readonly [Declaration<Key>, ...CompanionDeclarations<Exclude<K, Key>>];
  }[K];

export type Services = {
  [K in ServiceKey]: readonly [Declaration<K>, ...CompanionDeclarations<Catalog[K]['companions'][number]>];
}[ServiceKey];

type HeaterCoolerContract<Selection> = Selection extends HeaterCoolerSelection ? {
  [Subtype in HeaterCoolerSubtype]: Selection extends { readonly [Key in Subtype]: readonly HeaterCoolerOptional[] }
    ? HeaterCoolerHandlers<Subtype, Selection[Subtype][number]> : never;
}[HeaterCoolerSubtype] : never;

type DeclaredServiceHandlers<K extends ServiceKey, Selection> = K extends 'heaterCooler'
  ? HeaterCoolerContract<Selection>
  : Selection extends readonly ServiceOptional<K>[] ? ServiceHandlers<K, Selection[number]> : never;

type SelectedEntry<S extends Services, K extends ServiceKey> =
  Extract<S[number], { readonly [Key in K]: unknown }>;

export type DeclaredHandlers<S extends Services> = {
  readonly [K in ServiceKey as SelectedEntry<S, K> extends never ? never : K]:
    DeclaredServiceHandlers<K, SelectedEntry<S, K>[K]>;
};

type UnknownKeys<Entry> = Entry extends unknown ? Exclude<keyof Entry, ServiceKey> : never;
type UnknownSubtypes<Entry> = Entry extends { readonly heaterCooler: infer Selection }
  ? Exclude<keyof Selection, HeaterCoolerSubtype> : never;

export type CheckServices<S extends Services> =
  [UnknownKeys<S[number]> | UnknownSubtypes<S[number]>] extends [never] ? unknown : never;
