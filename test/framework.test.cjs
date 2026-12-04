const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { createSchemaPlugin, createServiceHandlers } = require('homebridge-plugin-framework');
const generator = require.resolve('../dist/framework/generate-config.js');

function consumerFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'homebridge-consumer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    name: 'homebridge-example',
  }));
  mkdirSync(join(directory, 'node_modules'));
  symlinkSync(join(__dirname, '..'), join(directory, 'node_modules', 'homebridge-plugin-framework'), 'dir');
  copyFileSync(join(__dirname, 'fixtures/config.schema.json'), join(directory, 'config.schema.json'));
  const moduleLocation = join(directory, 'dist', 'nested', 'index.js');
  mkdirSync(join(directory, 'dist', 'nested'), { recursive: true });
  writeFileSync(moduleLocation, '');
  return { directory, moduleLocation };
}

function exampleInitializer(t) {
  const { directory } = consumerFixture(t);
  const example = join(__dirname, 'fixtures', 'example');
  for (const file of ['index.ts', 'config.schema.json', 'package.json']) {
    copyFileSync(join(example, file), join(directory, file));
  }
  copyFileSync(join(__dirname, '../type-tests/config.generated.ts'), join(directory, 'config.generated.ts'));
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), '--strict', '--skipLibCheck',
    '--module', 'Node16', '--typeRoots', join(__dirname, '../node_modules/@types'), 'index.ts',
  ], { cwd: directory, stdio: 'inherit' });
  return require(join(directory, 'index.js'));
}

async function loadHomebridgeAPI() {
  const { dirname } = require('node:path');
  const { HomebridgeAPI } = await import(pathToFileURL(join(dirname(require.resolve('homebridge')), 'api.js')).href);
  return HomebridgeAPI;
}

const { loadPackageSchema, schemaFingerprint } = require('../dist/framework/package-schema.js');
const { compileConfigValidator, validateConfigCopy } = require('../dist/framework/validate-config.js');

// These runtime tests isolate validation/reconciliation from generation.
class DefaultSwitch {
  setup() {}
  switch = { getOn: async () => false, setOn: async () => {} };
}

function createPlugin(options) {
  options = { implementation: DefaultSwitch, services: [{ switch: [] }], ...options };
  return createSchemaPlugin(options.moduleLocation, schemaFingerprint(loadPackageSchema(options.moduleLocation).schema), options);
}

test('registers the consumer platform and accepts Homebridge lifecycle calls', async (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { createSchemaPlugin: createEsmPlugin } = await import('homebridge-plugin-framework');
  const api = new EventEmitter();
  let Platform;
  api.registerPlatform = (plugin, alias, constructor) => {
    assert.equal(plugin, 'homebridge-example');
    assert.equal(alias, 'Example');
    Platform = constructor;
  };

  createEsmPlugin(pathToFileURL(moduleLocation).href, schemaFingerprint(loadPackageSchema(moduleLocation).schema), { implementation: DefaultSwitch, services: [{ switch: [] }] })(api);
  const log = { error: message => assert.fail(message) };
  const first = new Platform(log, { platform: 'Example', token: 'first-token' }, api);
  first.configureAccessory({ UUID: 'first' });
  api.emit('didFinishLaunching');
  api.emit('shutdown');
  assert.deepEqual(api.eventNames(), []);
  assert.deepEqual(Object.keys(first), []);
});

for (const [packageType, extension, runtimeExtension] of [
  ['commonjs', 'ts', 'js'], ['module', 'ts', 'js'], ['commonjs', 'mts', 'mjs'], ['module', 'cts', 'cjs'],
]) {
  test(`generated .${extension} wrapper resolves its package and schema in a ${packageType} package`, async t => {
    const { directory } = consumerFixture(t);
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'homebridge-example', type: packageType }));
    const source = join(directory, 'src', 'nested');
    mkdirSync(source, { recursive: true });
    const entry = join(source, 'index.' + extension);
    const generated = join(source, 'config.generated.' + extension);
    const esm = runtimeExtension === 'mjs' || (runtimeExtension === 'js' && packageType === 'module');
    writeFileSync(entry, `
      import { createAccessory } from './config.generated.${runtimeExtension}';
      class Switch {
        setup() {}
        switch = { getOn: async () => false, setOn: async (_value: boolean) => {} };
      }
      ${esm ? 'export default' : 'export ='} createAccessory({ implementation: Switch, services: [{ switch: [] }] });
    `);
    execFileSync(process.execPath, [generator, entry, generated]);
    const output = join(directory, 'dist', 'generated');
    execFileSync(process.execPath, [
      require.resolve('typescript/bin/tsc'), '--strict', '--skipLibCheck', '--module', 'Node16',
      '--typeRoots', join(__dirname, '../node_modules/@types'), '--outDir', output, entry,
    ], { cwd: directory, stdio: 'inherit' });
    const { default: register } = await import(pathToFileURL(join(output, 'index.' + runtimeExtension)).href);
    const calls = [];
    register({ registerPlatform: (...args) => calls.push(args.slice(0, 2)) });
    assert.deepEqual(calls, [['homebridge-example', 'Example']]);
  });
}

test('loads package metadata and applies defaults to independent copies', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { metadata, schema } = loadPackageSchema(moduleLocation);
  assert.deepEqual(metadata, {
    pluginName: 'homebridge-example',
    platformName: 'Example',
  });
  const validate = compileConfigValidator(schema);
  const raw = {
    name: 'Kitchen',
    platform: 'homebridge-example.Example',
    _bridge: { username: 'AA:BB:CC:DD:EE:FF' },
    enabled: false,
    token: 'configured',
    devices: [{ id: 'first' }],
  };
  const first = validateConfigCopy(raw, validate);
  const second = validateConfigCopy(raw, validate);
  assert.deepEqual(first, {
    ...raw,
    devices: [{ id: 'first', active: true }],
    settings: { interval: 5, label: 'device' },
  });
  assert.equal(raw.settings, undefined);
  assert.deepEqual(raw.devices, [{ id: 'first' }]);
  assert.notStrictEqual(first.settings, second.settings);
  assert.notStrictEqual(first._bridge, raw._bridge);
});

test('normalizes nullable without relaxing enum, const or string constraints', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { schema } = loadPackageSchema(moduleLocation);
  assert.deepEqual(schema.properties.note, { type: ['string', 'null'], minLength: 2 });
  assert.deepEqual(schema.properties.mode.enum, ['auto', 'manual']);
  assert.equal(schema.properties.constant.const, 'fixed');
  const validate = compileConfigValidator(schema);
  const raw = { platform: 'Example', token: 'configured' };
  assert.ok(validateConfigCopy({ ...raw, note: null, clearable: null, mode: 'auto', constant: 'fixed' }, validate));
  for (const invalid of [{ note: 'x' }, { note: 2 }, { mode: null }, { constant: null }, { constant: 'other' }]) {
    assert.equal(validateConfigCopy({ ...raw, ...invalid }, validate), undefined);
  }
});

test('applies defaults in local references and allOf without creating optional objects', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const validate = compileConfigValidator(loadPackageSchema(moduleLocation).schema);
  const raw = { platform: 'Example', token: 'configured', refSettings: {}, combined: { count: 3 } };
  const result = validateConfigCopy(raw, validate);
  assert.deepEqual(result.refSettings, { count: 2, text: 'ready' });
  assert.deepEqual(result.combined, { count: 3, text: 'ready', enabled: true, unit: 'items' });
  assert.deepEqual(raw.refSettings, {});
  assert.deepEqual(raw.combined, { count: 3 });
  const absent = validateConfigCopy({ platform: 'Example', token: 'configured' }, validate);
  assert.equal(absent.refSettings, undefined);
  assert.equal(absent.combined, undefined);
});

test('protects platform and _bridge through root composition and local references', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const path = join(directory, 'config.schema.json');
  function useSchema(schema) {
    writeFileSync(path, JSON.stringify({ pluginType: 'platform', pluginAlias: 'Example', schema: { type: 'object', ...schema } }));
  }

  for (const field of ['platform', '_bridge']) {
    const properties = { [field]: { type: 'number' } };
    for (const schema of [
      { properties },
      { allOf: [{ properties }] },
      { if: { properties } },
      { allOf: [{ $ref: '#/$defs/Override' }], $defs: { Override: { properties } } },
      { patternProperties: { [`^${field}$`]: {} } },
    ]) {
      useSchema(schema);
      assert.throws(() => createPlugin({ moduleLocation }), new RegExp(`reserved Homebridge field "${field}"`));
    }
  }

  useSchema({ properties: { name: { default: 'Kitchen', minLength: 2 } } });
  const validate = compileConfigValidator(loadPackageSchema(moduleLocation).schema);
  assert.deepEqual(validateConfigCopy({ platform: 'Example', _bridge: {} }, validate),
    { platform: 'Example', _bridge: {}, name: 'Kitchen' });
  assert.equal(validateConfigCopy({ platform: 1 }, validate), undefined);
  assert.equal(validateConfigCopy({ platform: 'Example', _bridge: 'bridge' }, validate), undefined);
  assert.equal(validateConfigCopy({ platform: 'Example', name: 'x' }, validate), undefined);
  useSchema({ allOf: [{ properties: { name: { type: 'string', nullable: true } } }] });
  assert.throws(() => createPlugin({ moduleLocation }), /Homebridge field "name" must use type "string"/);
});

test('logs validation errors without changing input and accepts later valid instances', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const api = new EventEmitter();
  let Platform;
  api.registerPlatform = (_plugin, _alias, constructor) => { Platform = constructor; };
  createPlugin({ moduleLocation })(api);

  const errors = [];
  const log = { error: message => errors.push(message) };
  const raw = {
    platform: 'Example',
    enabled: 'true',
    unexpected: 'preserve me',
    settings: { interval: null },
    devices: [{ id: 'duplicate' }, { id: 'duplicate' }],
  };
  const invalid = new Platform(log, raw, api);
  invalid.configureAccessory({});
  api.emit('didFinishLaunching');
  api.emit('shutdown');
  assert.deepEqual(api.eventNames(), []);
  assert.match(errors.join('\n'), /\[Example\].*required.*"token"/);
  assert.match(errors.join('\n'), /additional properties.*"unexpected"/);
  assert.match(errors.join('\n'), /\/enabled: must be boolean/);
  assert.match(errors.join('\n'), /\/settings\/interval: must be integer/);
  assert.match(errors.join('\n'), /\/devices:.*uniqueItemProperties/);
  assert.equal(raw.unexpected, 'preserve me');
  assert.equal(raw.settings.label, undefined);
  assert.equal(raw.enabled, 'true');

  const errorCount = errors.length;
  const nextApi = new EventEmitter();
  nextApi.registerPlatform = api.registerPlatform;
  createPlugin({ moduleLocation })(nextApi);
  new Platform(log, { platform: 'Example', token: 'configured' }, api);
  assert.equal(errors.length, errorCount);
});

test('resolves deterministically and reports a missing schema at the nearest package boundary', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const definition = { moduleLocation: pathToFileURL(moduleLocation) };
  assert.equal(typeof createPlugin(definition), 'function');
  assert.throws(() => createPlugin({ ...definition, moduleLocation: 'dist/index.js' }), /absolute module filename/);

  mkdirSync(join(directory, 'dist'), { recursive: true });
  writeFileSync(join(directory, 'dist', 'package.json'), '{"name":"nested","version":"1.0.0"}');
  assert.throws(() => createPlugin(definition), error => {
    assert.ok(error.message.includes(join(directory, 'dist', 'config.schema.json')));
    return true;
  });
});

test('generates Config with the required fields and materialized defaults', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const root = join(__dirname, '..');
  const output = join(directory, 'config.generated.ts');
  execFileSync(process.execPath, [
    generator, moduleLocation, output,
  ], { cwd: root });

  const check = join(directory, 'check.ts');
  writeFileSync(check, `
    import type { Config } from './config.generated.js';
    // @ts-expect-error Referenced helper declarations are private to the generated module.
    import type { Referenced } from './config.generated.js';
    const validated: Config = {
      platform: 'Example', token: 'secret', enabled: true,
      settings: { interval: 5, label: 'device' }, devices: [{ id: 'a', active: true }],
      accessories: [{ id: 'serial', name: 'Lamp', channel: 2, enabled: true }],
    };
    const { platform, token, enabled: defaulted, ...withoutRequiredFields } = validated;
    // @ts-expect-error Homebridge supplies the required platform field.
    const missingPlatform: Config = { ...withoutRequiredFields, token, enabled: defaulted };
    // @ts-expect-error Legacy property-level required is reflected in Config.
    const missingToken: Config = { ...withoutRequiredFields, platform, enabled: defaulted };
    // @ts-expect-error The default makes enabled required in Config.
    const missingDefault: Config = { ...withoutRequiredFields, platform, token };
    const nullable: Config = { ...validated, note: null, clearable: null };
    // @ts-expect-error Nullable does not widen enum.
    const invalidEnum: Config = { ...validated, mode: null };
    // @ts-expect-error Nullable does not widen const.
    const invalidConst: Config = { ...validated, constant: null };
    // @ts-expect-error A default inside a reference is materialized.
    const missingRefDefault: Config = { ...validated, refSettings: { count: 2 } };
    // @ts-expect-error A default from allOf is materialized.
    const missingAllOfDefault: Config = { ...validated, combined: { count: 2, text: 'ready', unit: 'items' } };
    const combined: Config = { ...validated, combined: { count: 2, text: 'ready', enabled: true, unit: 'items' } };
    if (combined.combined) {
      const count: number = combined.combined.count;
      const enabled: boolean = combined.combined.enabled;
      const unit: string = combined.combined.unit;
    }
    // @ts-expect-error The framework requires a string ID.
    const wrongId: Config = { ...validated, accessories: [{ id: 1, name: 'Lamp', channel: 2, enabled: true }] };
    // @ts-expect-error The framework requires a name.
    const missingName: Config = { ...validated, accessories: [{ id: 'serial', channel: 2, enabled: true }] };
    // @ts-expect-error The framework no longer defines an implementation selector.
    const legacyType: Config = { ...validated, accessories: [{ id: 'serial', name: 'Lamp', type: 'mySwitch', channel: 2, enabled: true }] };
    // @ts-expect-error The developer's channel is required.
    const missingChannel: Config = { ...validated, accessories: [{ id: 'serial', name: 'Lamp', enabled: true }] };
    // @ts-expect-error The developer's enabled default is materialized.
    const missingAccessoryDefault: Config = { ...validated, accessories: [{ id: 'serial', name: 'Lamp', channel: 2 }] };
    if (validated.accessories) {
      const id: string = validated.accessories[0].id;
      const name: string = validated.accessories[0].name;
      const channel: number = validated.accessories[0].channel;
    }
    const enabled: boolean = validated.enabled;
    const interval: number = validated.settings.interval;
    if (validated.devices) {
      const active: boolean = validated.devices[0].active;
    }
    // @ts-expect-error An optional array is still optional after validation.
    validated.devices[0];
  `);
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--module', 'Node16', '--typeRoots', join(__dirname, '../node_modules/@types'), check,
  ], { cwd: directory, stdio: 'inherit' });
});

test('binds generated Switch contracts to runtime config and rejects stale schemas', async (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const root = join(__dirname, '..');
  const schemaPath = join(directory, 'config.schema.json');
  const document = require(schemaPath);
  const item = document.schema.properties.accessories.items;
  item.required.push('settings');
  item.properties.settings = {
    properties: { host: { type: 'string', default: 'local.example' } },
  };
  item.properties.optionalSettings = {
    type: 'object', nullable: true, properties: { host: { type: 'string' } },
  };
  writeFileSync(schemaPath, JSON.stringify(document));
  execFileSync(process.execPath, [
    generator, moduleLocation,
    join(directory, 'config.generated.ts'),
  ], { cwd: root });

  const consumer = join(directory, 'consumer.ts');
  writeFileSync(consumer, `
    import { createAccessory, type AccessoryContext, type AccessoryLifecycle } from './config.generated.js';
    import type { SwitchHandlers } from 'homebridge-plugin-framework';

    export const calls: string[] = [];

    class LanSwitch implements AccessoryLifecycle {
      public async setup({ config }: AccessoryContext): Promise<void> {
        calls.push(config.id + ':' + config.settings.host.toUpperCase() + ':' + config.channel.toFixed()
          + ':' + (config.optionalSettings === null));
      }
      public readonly switch: SwitchHandlers = {
        getOn: async () => false,
        setOn: async (_value: boolean) => {},
      };
    }

    export const register = () =>
      createAccessory({ implementation: LanSwitch, services: [{ switch: [] }] });
  `);
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), '--strict', '--skipLibCheck', '--module', 'Node16', '--typeRoots', join(__dirname, '../node_modules/@types'), consumer,
  ], { cwd: directory, stdio: 'inherit' });
  const { register, calls } = require(join(directory, 'consumer.js'));
  const HomebridgeAPI = await loadHomebridgeAPI();
  const errors = [];
  const log = { error: message => errors.push(message) };
  const registered = [];

  async function launch(accessories) {
    const api = new HomebridgeAPI();
    api.on('registerPlatformAccessories', entries => registered.push(...entries));
    api.on('registerPlatform', (_alias, Platform) => {
      new Platform(log, { platform: 'Example', token: 'configured', accessories });
    });
    register()(api);
    api.signalFinished();
    await new Promise(setImmediate);
  }

  const first = { id: 'a', name: 'First', channel: 2, settings: {} };
  const second = { id: 'b', name: 'Backup', channel: 3, settings: {}, optionalSettings: null };
  for (const invalid of [{ ...first, settings: 123 }, { ...first, channel: undefined }]) {
    await launch([invalid]);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(registered, []);
  assert.match(errors.join('\n'), /settings: must be object/);
  assert.match(errors.join('\n'), /required.*"channel"/);

  await launch([first, second]);
  assert.deepEqual(calls, ['a:LOCAL.EXAMPLE:2:false', 'b:LOCAL.EXAMPLE:3:true']);
  assert.deepEqual(registered.map(accessory => accessory.displayName), ['First', 'Backup']);
  assert.deepEqual(first.settings, {});

  item.properties.settings.properties.host.default = 'changed.example';
  writeFileSync(schemaPath, JSON.stringify(document));
  assert.throws(() => register(), /Regenerate config.generated.ts/);

  for (const incompatible of ['string', ['object', 'integer']]) {
    item.properties.settings.type = incompatible;
    writeFileSync(schemaPath, JSON.stringify(document));
    assert.throws(() => loadPackageSchema(moduleLocation), /"properties" must use an object type/);
  }
});

test('generation reports defaults whose guarantees depend on a branch or evaluation order', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const defaultBranch = { properties: { value: { type: 'number', default: 1 } } };
  const cases = [
    [{ if: { required: ['other'] }, then: defaultBranch }, /conditional or competing default/],
    [{ allOf: [defaultBranch, { required: ['value'] }] }, /required in a separate subschema/],
    [{ allOf: [defaultBranch, defaultBranch] }, /conditional or competing default/],
    [{ properties: { tuple: {
      type: 'array', items: [{ type: 'number', default: 1 }], minItems: 1, additionalItems: false,
    } } }, /tuple item defaults/],
  ];
  for (const [schema, expected] of cases) {
    writeFileSync(join(directory, 'config.schema.json'), JSON.stringify({
      pluginType: 'platform', pluginAlias: 'Example', schema: { type: 'object', ...schema },
    }));
    assert.throws(() => execFileSync(process.execPath, [
      generator, moduleLocation, join(directory, 'generated.ts'),
    ], { cwd: join(__dirname, '..'), encoding: 'utf8', stdio: 'pipe' }),
    error => {
      assert.match(error.stderr, expected);
      return true;
    });
  }
});

test('the framework entry point exposes the initializer factory and immutable catalog', () => {
  const { characteristicCatalog, characteristicHandlerSuffix, parseServices, serviceCatalog } = require('homebridge-plugin-framework');
  assert.deepEqual(Object.keys(require('homebridge-plugin-framework')).sort(), [
    'characteristicCatalog', 'characteristicHandlerSuffix', 'createSchemaPlugin', 'createServiceHandlers',
    'deviceIdentityProperties', 'parseServices', 'planServiceTopology', 'serviceCatalog',
  ]);
  assert.ok(Object.isFrozen(characteristicCatalog));
  assert.ok(Object.isFrozen(characteristicCatalog.on));
  assert.equal(characteristicHandlerSuffix('rotationSpeed'), 'RotationSpeed');
  assert.deepEqual(parseServices([{ heaterCooler: { cool: ['swingMode'] } }])[0], {
    key: 'heaterCooler',
    instanceKey: 'heaterCooler',
    hapSubtype: undefined,
    characteristics: ['active', 'currentHeaterCoolerState', 'targetHeaterCoolerState', 'currentTemperature',
      'coolingThresholdTemperature', 'swingMode'],
    optional: ['swingMode'],
    subtype: 'cool',
    targetModes: [2],
    subtypeDefaults: { targetHeaterCoolerState: 2 },
  });
  assert.ok(Object.isFrozen(serviceCatalog.heaterCooler.optional));
  assert.deepEqual(serviceCatalog.heaterCooler.companions, ['fanv2', 'slat']);
});

test('characteristic catalog defaults and writability match Homebridge HAP', async () => {
  const { characteristicCatalog, characteristicHandlerSuffix } = require('homebridge-plugin-framework');
  const HomebridgeAPI = await loadHomebridgeAPI();
  const { Characteristic, Perms } = new HomebridgeAPI().hap;
  for (const [key, { defaultValue, writable }] of Object.entries(characteristicCatalog)) {
    const Type = Characteristic[characteristicHandlerSuffix(key)];
    const characteristic = new Type();
    assert.equal(characteristic.props.perms.includes(Perms.PAIRED_WRITE), writable, key);
    assert.equal(characteristic.getDefaultValue(), defaultValue, key);
  }
});

test('rejects unsupported service declarations passed by JavaScript callers', (t) => {
  const { moduleLocation } = consumerFixture(t);
  for (const services of [[], [{ lightbulb: [] }], [{ switch: [], lightbulb: [] }],
    [{ switch: ['name'] }],
    [{ heaterCooler: ['rotationSpeed'] }], [{ heaterCooler: {} }],
    [{ heaterCooler: { warm: [] } }], [{ heaterCooler: { heat: [], cool: [] } }],
    [{ heaterCooler: { heat: [], cool: undefined } }], [{ heaterCooler: { heat: ['heatingThresholdTemperature'] } }],
    [{ heaterCooler: { cool: ['rotationSpeed', 'rotationSpeed'] } }], [{ heaterCooler: { auto: ['currentTemperature'] } }], [{ slat: ['swingMode', 'swingMode'] }],
    [{ fan: [] }]]) {
    assert.throws(() => createPlugin({ moduleLocation, services }), /service declaration|supported service|optional characteristics|supported HeaterCooler subtype/);
  }
});

test('validates standard accessory fields with developer extras and reserves identity declarations', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const validate = compileConfigValidator(loadPackageSchema(moduleLocation).schema);
  const base = { platform: 'Example', token: 'configured' };
  const first = { id: '__proto__', name: 'Kitchen', channel: 1 };
  const second = { id: ' __proto__ ', name: 'Kitchen', channel: 2 };
  assert.deepEqual(validateConfigCopy({ ...base, accessories: [first, second] }, validate).accessories,
    [{ ...first, enabled: true }, { ...second, enabled: true }]);
  assert.equal(first.enabled, undefined);
  for (const accessories of [
    null, {},
    [{ ...first, id: undefined }], [{ ...first, id: '' }], [{ ...first, id: 7 }],
    [{ ...first, name: undefined }], [{ ...first, name: '  ' }], [{ ...first, name: 7 }],
    [{ ...first, channel: '1' }], [{ ...first, extra: 'unexpected' }],
    [first, { ...first, name: 'Different' }],
  ]) {
    assert.equal(validateConfigCopy({ ...base, accessories }, validate), undefined);
  }

  for (const spec of [
    { properties: { accessories: { default: [] } } },
    { properties: { accessories: { items: { properties: { id: { default: 'assigned' } } } } } },
    { properties: { accessories: { items: { required: ['name'] } } } },
    { properties: { accessories: { items: { properties: { name: { const: 'Kitchen' } } } } } },
    { allOf: [{ properties: { accessories: { type: 'null' } } }] },
    { patternProperties: { '^accessories$': { type: 'null' } } },
  ]) {
    writeFileSync(join(directory, 'config.schema.json'), JSON.stringify({
      pluginAlias: 'Example', pluginType: 'platform', schema: { type: 'object', ...spec },
    }));
    assert.throws(() => createPlugin({ moduleLocation }), /framework owns|reserved.*field/i);
  }
});

test('validates single-device defaults and normalizes into the existing accessory lifecycle', async (t) => {
  const { deviceIdentityProperties } = require('homebridge-plugin-framework');
  const { configuredAccessories } = require('../dist/framework/reconcile-accessories.js');
  const { directory, moduleLocation } = consumerFixture(t);
  const document = {
    pluginAlias: 'Example',
    pluginType: 'platform',
    deviceConfiguration: 'single',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        device: {
          type: 'object',
          properties: { ...deviceIdentityProperties, channel: { type: 'integer', minimum: 1, default: 3 } },
          required: ['id', 'name'],
        },
      },
    },
  };
  const schemaPath = join(directory, 'config.schema.json');
  writeFileSync(schemaPath, JSON.stringify(document));
  const { schema, singleDevice } = loadPackageSchema(moduleLocation);
  assert.equal(singleDevice, true);
  const validate = compileConfigValidator(schema);
  const base = { platform: 'Example' };
  const device = { id: 'stable-id', name: 'Kitchen' };
  assert.deepEqual(configuredAccessories(validateConfigCopy({ ...base, device }, validate), singleDevice),
    [{ ...device, channel: 3 }]);
  for (const config of [
    base, { ...base, device: [device] }, { ...base, device, accessories: [] },
    { ...base, device: { ...device, name: ' ' } }, { ...base, device: { ...device, channel: 0 } },
  ]) {
    assert.equal(validateConfigCopy(config, validate), undefined);
  }
  document.schema.properties.device.properties.id = { type: 'string', default: 'invented' };
  writeFileSync(schemaPath, JSON.stringify(document));
  assert.throws(() => loadPackageSchema(moduleLocation), /reserved accessory field "id"/);
});

test('reconciles serialized Homebridge accessories only with valid config and established ownership', async (t) => {
  const HomebridgeAPI = await loadHomebridgeAPI();
  const initializer = exampleInitializer(t);
  const errors = [];
  const log = { error: message => errors.push(message) };
  const base = { platform: 'Example', name: 'First platform name' };
  const keep = { id: 'serial-1', name: 'First name' };
  const remove = { id: 'serial-2', name: 'Obsolete' };
  const add = { id: 'serial-3', name: 'New' };

  function prepare(config, cached = [], secondConfig) {
    const api = new HomebridgeAPI();
    const calls = { registered: [], updated: [], removed: [] };
    let Platform;
    api.on('registerPlatform', (_alias, constructor) => { Platform = constructor; });
    api.on('registerPlatformAccessories', entries => calls.registered.push(...entries));
    api.on('updatePlatformAccessories', entries => calls.updated.push(...entries));
    api.on('unregisterPlatformAccessories', entries => calls.removed.push(...entries));
    initializer(api);
    const platform = new Platform(log, config);
    cached.forEach(entry => platform.configureAccessory(entry));
    if (secondConfig) {
      const second = new Platform(log, secondConfig);
      cached.forEach(entry => second.configureAccessory(entry));
    }
    return { api, calls, launch: async () => { api.signalFinished(); await new Promise(setImmediate); } };
  }

  const first = prepare({ ...base, accessories: [keep, remove] });
  assert.deepEqual(first.calls.registered, []);
  await first.launch();
  await first.launch();
  const [original, obsolete] = first.calls.registered;
  assert.equal(first.calls.registered.length, 2);
  const { platformAccessory: Accessory, hap } = first.api;
  const getOn = accessory => accessory.getService(hap.Service.Switch).getCharacteristic(hap.Characteristic.On);
  assert.equal(await getOn(original).handleGetRequest(), false);
  await getOn(original).handleSetRequest(true);
  assert.equal(await getOn(original).handleGetRequest(), true);
  assert.equal(await getOn(obsolete).handleGetRequest(), false);
  const restore = accessory => Accessory.deserialize(JSON.parse(JSON.stringify(Accessory.serialize(accessory))));
  const restored = restore(original);
  const old = restore(obsolete);
  const restoredSwitch = restored.getService(hap.Service.Switch);
  assert.equal(original.getService(hap.Service.Switch).isPrimaryService, true);
  assert.deepEqual(original.getService(hap.Service.Switch).characteristics.map(({ UUID }) => UUID),
    [hap.Characteristic.On.UUID]);
  // Simulate a Switch serialized by the old framework with no primary flag.
  restoredSwitch.setPrimaryService(false);
  restoredSwitch.addCharacteristic(hap.Characteristic.Name).updateValue('Legacy optional name');
  const sameName = prepare({ ...base, accessories: [keep] }, [restored]);
  await sameName.launch();
  assert.deepEqual(sameName.calls.updated, [restored]);
  assert.equal(restored.getService(hap.Service.Switch), restoredSwitch);
  assert.equal(restoredSwitch.isPrimaryService, true);
  assert.deepEqual(restoredSwitch.characteristics.map(({ UUID }) => UUID), [hap.Characteristic.On.UUID]);
  const stable = prepare({ ...base, accessories: [keep] }, [restore(restored)]);
  await stable.launch();
  assert.deepEqual(stable.calls.updated, []);
  const foreign = new Accessory('Foreign', hap.uuid.generate('foreign'));
  foreign.context = { ...original.context };
  const renamed = { ...keep, name: 'Renamed' };
  const nextConfig = { ...base, name: 'Renamed platform', accessories: [renamed, add] };
  const restart = prepare(nextConfig, [restored, old, foreign]);
  await restart.launch();
  assert.deepEqual(restart.calls.removed, [old]);
  assert.deepEqual(restart.calls.updated, [restored]);
  assert.equal(restart.calls.registered.length, 1);
  assert.equal(restart.calls.registered[0].displayName, add.name);
  assert.equal(restored.UUID, original.UUID);
  assert.equal(restored.services.filter(service => service.UUID === hap.Service.Switch.UUID).length, 1);
  await getOn(restored).handleSetRequest(true);
  assert.equal(await getOn(restored).handleGetRequest(), true);
  assert.match(errors.join('\n'), /^$/);
  assert.equal(restored.displayName, renamed.name);
  assert.equal(restored._associatedHAPAccessory.displayName, renamed.name);
  assert.equal(restored.getService(hap.Service.AccessoryInformation).getCharacteristic(hap.Characteristic.Name).value, renamed.name);

  const independent = prepare(nextConfig);
  await independent.launch();
  assert.equal(independent.calls.registered[0].UUID, original.UUID);
  assert.notEqual(independent.calls.registered[0], restored);

  const noChanges = { registered: [], updated: [], removed: [] };
  for (const invalid of [
    { ...base, accessories: [keep, renamed] },
    { ...base, accessories: [{ name: 'No ID' }] },
    { ...base, name: 9, accessories: [] },
    { ...base, accessories: [{ ...keep, type: 'mySwitch' }] },
    base,
  ]) {
    const unsafe = prepare(invalid, [restored, old]);
    await unsafe.launch();
    assert.deepEqual(unsafe.calls, noChanges);
    assert.equal(restored.displayName, renamed.name);
  }
  const duplicated = prepare(nextConfig, [restored, old], { ...base, accessories: [] });
  await duplicated.launch();
  assert.deepEqual(duplicated.calls, noChanges);
  assert.match(errors.join('\n'), /uniqueItemProperties/);
  assert.match(errors.join('\n'), /additional properties.*"type"/);
  assert.match(errors.join('\n'), /Multiple platform instances/);

  const collision = new Accessory('Foreign with conflicting UUID', restored.UUID);
  const blocked = prepare(nextConfig, [collision, old]);
  await blocked.launch();
  assert.deepEqual(blocked.calls, noChanges);
  assert.match(errors.join('\n'), /Conflicting accessory UUID/);

  const legacy = new Accessory('Legacy', original.UUID);
  legacy.context = { ...original.context };
  const upgrade = prepare({ ...base, accessories: [keep] }, [legacy]);
  await upgrade.launch();
  assert.deepEqual(upgrade.calls.updated, [legacy]);
  assert.equal(await getOn(legacy).handleGetRequest(), false);

  const duplicate = restore(original);
  duplicate.addService(hap.Service.Switch, 'Duplicate', 'duplicate');
  const ambiguous = prepare({ ...base, accessories: [keep] }, [duplicate, old]);
  await ambiguous.launch();
  assert.deepEqual(ambiguous.calls, noChanges);
  assert.match(errors.join('\n'), /Multiple cached Switch services/);

  const empty = prepare({ ...base, accessories: [] }, [restored, old, foreign]);
  await empty.launch();
  assert.deepEqual(empty.calls.removed, [restored, old]);
});

test('awaits setup with the validated config and aborts reconciliation on implementation failures', async (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { promise, resolve } = Promise.withResolvers();
  const configs = [];
  class WorkingSwitch {
    setup(context) {
      assert.deepEqual(Object.keys(context), ['config']);
      configs.push(context.config);
      return promise;
    }
    switch = {
      getOn: async () => { throw new Error('read failed'); },
      setOn: async () => { throw new Error('write failed'); },
    };
  }
  class FailedSwitch extends WorkingSwitch {
    async setup({ config }) {
      if (config.id === 'bad') throw new Error('setup rejected');
    }
  }
  class ThrowsDuringSetup extends WorkingSwitch {
    setup({ config }) {
      if (config.id === 'bad') throw new Error('setup threw');
    }
  }
  class ThrowsDuringConstruction extends WorkingSwitch {
    constructor() { throw new Error('constructor threw'); }
  }

  const HomebridgeAPI = await loadHomebridgeAPI();
  function start(implementation, accessories, cached = []) {
    const api = new HomebridgeAPI();
    let Platform;
    const changes = [];
    const errors = [];
    api.on('registerPlatform', (_alias, constructor) => { Platform = constructor; });
    for (const event of ['registerPlatformAccessories', 'updatePlatformAccessories', 'unregisterPlatformAccessories']) {
      api.on(event, entries => changes.push(...entries));
    }
    createPlugin({ moduleLocation, implementation })(api);
    const platform = new Platform({ error: message => errors.push(message) }, {
      platform: 'Example', token: 'configured', accessories,
    });
    cached.forEach(accessory => platform.configureAccessory(accessory));
    api.signalFinished();
    return { api, changes, errors };
  }

  const config = { id: 'working', name: 'Working', channel: 1 };
  const running = start(WorkingSwitch, [config]);
  assert.deepEqual(configs, [{ ...config, enabled: true }]);
  assert.equal(Object.hasOwn(config, 'enabled'), false);
  assert.deepEqual(running.changes, []);
  running.api.signalFinished();
  resolve();
  await new Promise(setImmediate);
  assert.equal(configs.length, 1);
  assert.equal(running.changes.length, 1);
  const [original] = running.changes;
  const { Service, Characteristic } = running.api.hap;
  const on = original.getService(Service.Switch).getCharacteristic(Characteristic.On);
  await assert.rejects(on.handleGetRequest());
  await assert.rejects(on.handleSetRequest(true));
  assert.match(running.errors.join('\n'), /GET failed.*read failed/);
  assert.match(running.errors.join('\n'), /SET failed.*write failed/);

  for (const [implementation, failure] of [
    [FailedSwitch, /setup rejected/],
    [ThrowsDuringSetup, /setup threw/],
    [ThrowsDuringConstruction, /constructor threw/],
  ]) {
    const Accessory = running.api.platformAccessory;
    const restored = Accessory.deserialize(JSON.parse(JSON.stringify(Accessory.serialize(original))));
    const failed = start(implementation, [
      { ...config, name: 'Renamed' },
      { ...config, id: 'bad' },
    ], [restored]);
    await new Promise(setImmediate);
    assert.deepEqual(failed.changes, []);
    assert.equal(restored.displayName, config.name);
    const restoredOn = restored.getService(Service.Switch).getCharacteristic(Characteristic.On);
    assert.equal(restoredOn.getHandler, undefined);
    assert.equal(restoredOn.setHandler, undefined);
    assert.match(failed.errors.join('\n'), failure);
  }
});

test('stops setup and leaves cached accessories untouched after shutdown', async (t) => {
  const { moduleLocation } = consumerFixture(t);
  const HomebridgeAPI = await loadHomebridgeAPI();
  const { promise, resolve } = Promise.withResolvers();
  const setups = [];
  let pending;
  class PendingSwitch {
    switch = createServiceHandlers([{ switch: [] }], 'switch', {
      getOn: async () => false,
      setOn: async () => assert.fail('SET was called'),
    });
    setup({ config }) {
      setups.push(config.id);
      pending = this.switch;
      pending.updateOn(true);
      return promise;
    }
  }

  const api = new HomebridgeAPI();
  const first = { id: 'first', name: 'Renamed', channel: 1 };
  const second = { ...first, id: 'second' };
  const marker = 'homebridge-plugin-creator:accessory:v1';
  const uuid = api.hap.uuid.generate(JSON.stringify([marker, 'homebridge-example', 'Example', first.id]));
  const cached = new api.platformAccessory('Original', uuid);
  cached.context[marker] = first.id;
  const service = cached.addService(api.hap.Service.Switch, 'Original');
  api.on('registerPlatform', (_alias, Platform) => {
    const platform = new Platform({ error: assert.fail }, {
      platform: 'Example', token: 'configured', accessories: [first, second],
    });
    platform.configureAccessory(cached);
  });
  for (const event of ['registerPlatformAccessories', 'updatePlatformAccessories', 'unregisterPlatformAccessories']) {
    api.on(event, () => assert.fail(event));
  }

  createPlugin({ moduleLocation, implementation: PendingSwitch })(api);
  api.signalFinished();
  assert.deepEqual(setups, ['first']);
  api.signalShutdown();
  pending.updateOn(true);
  resolve();
  await new Promise(setImmediate);
  assert.deepEqual(setups, ['first']);
  assert.equal(cached.displayName, 'Original');
  pending.updateOn(true);
  const on = service.getCharacteristic(api.hap.Characteristic.On);
  assert.equal(on.getHandler, undefined);
  assert.equal(on.value, false);
  api.signalFinished();
  await new Promise(setImmediate);
  assert.deepEqual(setups, ['first']);
});

test('reports failed cache apply operation and IDs after earlier changes', async (t) => {
  const HomebridgeAPI = await loadHomebridgeAPI();
  const api = new HomebridgeAPI();
  const errors = [];
  const calls = [];
  const marker = 'homebridge-plugin-creator:accessory:v1';
  const { name } = require('./fixtures/example/package.json');
  const { pluginAlias } = require('./fixtures/example/config.schema.json');
  const obsolete = new api.platformAccessory('Obsolete', api.hap.uuid.generate(
    JSON.stringify([marker, name, pluginAlias, 'obsolete']),
  ));
  obsolete.context[marker] = 'obsolete';
  api.on('registerPlatform', (_alias, Platform) => {
    const platform = new Platform({ error: message => errors.push(message) }, {
      platform: pluginAlias,
      accessories: [
        { id: 'new-1', name: 'New One' },
        { id: 'new-2', name: 'New Two' },
      ],
    });
    platform.configureAccessory(obsolete);
  });
  api.on('unregisterPlatformAccessories', entries => {
    assert.deepEqual(entries, [obsolete]);
    calls.push('removed');
  });
  api.on('registerPlatformAccessories', () => {
    calls.push('registration attempted');
    throw new Error('injected registration failure');
  });
  exampleInitializer(t)(api);
  api.signalFinished();
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['removed', 'registration attempted']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Register new accessories failed.*"new-1", "new-2".*injected registration failure/);
});

const serviceCases = {
  heaterCooler: {
    hapName: 'HeaterCooler',
    required: ['Active', 'CurrentHeaterCoolerState', 'TargetHeaterCoolerState', 'CurrentTemperature'],
    optional: ['LockPhysicalControls', 'RotationSpeed', 'SwingMode', 'TemperatureDisplayUnits'],
    minimum: [],
  },
  fanv2: {
    hapName: 'Fanv2',
    required: ['Active'],
    optional: ['CurrentFanState', 'TargetFanState', 'LockPhysicalControls', 'RotationDirection', 'RotationSpeed', 'SwingMode'],
    minimum: [],
  },
  slat: {
    hapName: 'Slats',
    required: ['CurrentSlatState', 'SlatType'],
    optional: ['SwingMode', 'CurrentTiltAngle', 'TargetTiltAngle'],
    minimum: [],
  },
};

const readOnly = new Set([
  'CurrentHeaterCoolerState', 'CurrentTemperature', 'CurrentFanState', 'CurrentSlatState', 'SlatType', 'CurrentTiltAngle',
]);
const samples = {
  Active: 1, CurrentHeaterCoolerState: 2, TargetHeaterCoolerState: 1, CurrentTemperature: 21.1,
  LockPhysicalControls: 1, RotationSpeed: 50, SwingMode: 1, CoolingThresholdTemperature: 26,
  HeatingThresholdTemperature: 20, TemperatureDisplayUnits: 1, CurrentFanState: 2, TargetFanState: 1,
  RotationDirection: 1, CurrentSlatState: 2, SlatType: 1, CurrentTiltAngle: -45, TargetTiltAngle: 45,
};

function serviceHandlers(names, values = samples) {
  const handlers = {};
  const state = { ...values };
  for (const name of names) {
    handlers['get' + name] = async () => state[name];
    if (!readOnly.has(name)) {
      handlers['set' + name] = async value => { state[name] = value; };
    }
  }
  return handlers;
}

function declaration(key, names) {
  const optional = names.map(name => name[0].toLowerCase() + name.slice(1));
  return key === 'heaterCooler' ? { heaterCooler: { auto: optional } } : { [key]: optional };
}

async function launchServices(t, services, implementation, cached, accessories = [
  { id: 'one', name: 'Device One', channel: 1 },
]) {
  const { moduleLocation } = consumerFixture(t);
  const HomebridgeAPI = await loadHomebridgeAPI();
  const api = new HomebridgeAPI();
  const registered = [];
  const updated = [];
  const errors = [];
  let Platform;
  api.on('registerPlatform', (_alias, constructor) => { Platform = constructor; });
  api.on('registerPlatformAccessories', entries => registered.push(...entries));
  api.on('updatePlatformAccessories', entries => updated.push(...entries));
  createPlugin({ moduleLocation, services, implementation })(api);
  const platform = new Platform({ error: message => errors.push(message) }, {
    platform: 'Example', token: 'token', accessories,
  });
  if (cached) platform.configureAccessory(cached);
  api.signalFinished();
  await new Promise(setImmediate);
  return { api, registered, updated, errors };
}

for (const [key, { hapName, required, optional, minimum }] of Object.entries(serviceCases)) {
  test(`binds ${key} with its complete HAP contract and selected options only`, async t => {
    let cached;
    for (const selected of [optional, minimum]) {
      const thresholds = key === 'heaterCooler' ? ['HeatingThresholdTemperature', 'CoolingThresholdTemperature'] : [];
      const names = [...required, ...thresholds, ...selected];
      let setups = 0;
      class Device {
        [key] = serviceHandlers([...required, ...thresholds, ...optional]);
        setup({ config }) {
          assert.equal(config.id, 'one');
          assert.ok(Object.isFrozen(config));
          assert.equal(config.enabled, true);
          setups++;
        }
      }
      const { api, registered, updated, errors } = await launchServices(t, [declaration(key, selected)], Device, cached);
      assert.deepEqual(errors, []);
      assert.equal(setups, 1);
      const { Service, Characteristic } = api.hap;
      const previous = cached?.getService(Service[hapName]);
      const accessory = cached ?? registered[0];
      assert.deepEqual(registered, cached ? [] : [accessory]);
      assert.deepEqual(updated, cached ? [accessory] : []);
      const service = accessory.getService(Service[hapName]);
      if (cached) assert.equal(service, previous);
      assert.equal(service.isPrimaryService, true);
      assert.equal(accessory.getService(Service.Fan), undefined);
      assert.equal(await service.getCharacteristic(Characteristic.Name).handleGetRequest(), 'Device One');
      assert.deepEqual(new Set(service.characteristics.map(item => item.UUID)),
        new Set(['Name', ...names].map(name => Characteristic[name].UUID)));
      for (const name of names) {
        const characteristic = service.getCharacteristic(Characteristic[name]);
        const hapDefinition = new Characteristic[name]();
        assert.deepEqual(characteristic.props, hapDefinition.props, name);
        assert.deepEqual(new Set(characteristic.props.perms),
          new Set(name === 'SlatType' ? ['pr'] : readOnly.has(name) ? ['pr', 'ev'] : ['pr', 'ev', 'pw']), name);
        const actual = await characteristic.handleGetRequest();
        assert.ok(Math.abs(actual - samples[name]) < 1e-8, name);
        if (!readOnly.has(name)) {
          const next = characteristic.props.validValues?.find(value => value !== samples[name])
            ?? characteristic.props.minValue;
          if (next !== samples[name] && characteristic.props.validValues?.length !== 1) {
            await characteristic.handleSetRequest(next);
            assert.equal(await characteristic.handleGetRequest(), next, name);
          }
        }
      }
      const Accessory = api.platformAccessory;
      cached = Accessory.deserialize(JSON.parse(JSON.stringify(Accessory.serialize(accessory))));
    }
  });
}

const subtypeCases = [
  ['heat', [1], ['HeatingThresholdTemperature']],
  ['cool', [2], ['CoolingThresholdTemperature']],
  ['heatCool', [1, 2], ['HeatingThresholdTemperature', 'CoolingThresholdTemperature']],
  ['auto', [0, 1, 2], ['HeatingThresholdTemperature', 'CoolingThresholdTemperature']],
];

for (const [subtype, validValues, thresholds] of subtypeCases) {
  test(`HeaterCooler ${subtype} exposes only its target modes, thresholds and selected options`, async t => {
    const required = serviceCases.heaterCooler.required;
    const getValues = { ...samples, TargetHeaterCoolerState: validValues[0] };
    class Device {
      heaterCooler = serviceHandlers([...required, ...serviceCases.heaterCooler.optional,
        'HeatingThresholdTemperature', 'CoolingThresholdTemperature'], getValues);
      setup() {}
    }
    const { api, registered, errors } = await launchServices(t, [{ heaterCooler: { [subtype]: ['swingMode'] } }], Device);
    assert.deepEqual(errors, []);
    const { Characteristic, Service, HAPStatus } = api.hap;
    const service = registered[0].getService(Service.HeaterCooler);
    const target = service.getCharacteristic(Characteristic.TargetHeaterCoolerState);
    assert.deepEqual(target.props.validValues, validValues);
    assert.ok(validValues.includes(target.value));
    assert.deepEqual(new Set(service.characteristics.map(item => item.UUID)),
      new Set(['Name', ...required, ...thresholds, 'SwingMode'].map(name => Characteristic[name].UUID)));
    for (const mode of validValues) {
      await target.handleSetRequest(mode);
      assert.equal(await target.handleGetRequest(), mode);
    }
    for (const mode of [0, 1, 2].filter(value => !validValues.includes(value))) {
      await assert.rejects(target.handleSetRequest(mode, {}), status => status === HAPStatus.INVALID_VALUE_IN_REQUEST);
    }
  });
}

test('narrows a restored HeaterCooler target without warnings or device writes', async t => {
  const required = serviceCases.heaterCooler.required;
  class Original {
    heaterCooler = serviceHandlers([...required, 'HeatingThresholdTemperature', 'CoolingThresholdTemperature'],
      { ...samples, TargetHeaterCoolerState: 0 });
    setup() {}
  }
  const initial = await launchServices(t, [{ heaterCooler: { auto: [] } }], Original);
  assert.deepEqual(initial.errors, []);
  const { Characteristic, Service } = initial.api.hap;
  const Accessory = initial.api.platformAccessory;
  const [original] = initial.registered;
  const readTarget = accessory => accessory.getService(Service.HeaterCooler)
    .getCharacteristic(Characteristic.TargetHeaterCoolerState);
  assert.equal(await readTarget(original).handleGetRequest(), 0);
  const cached = Accessory.deserialize(JSON.parse(JSON.stringify(Accessory.serialize(original))));
  const service = cached.getService(Service.HeaterCooler);
  const target = readTarget(cached);
  const warnings = [];
  const changes = [];
  target.on('characteristic-warning', (...args) => warnings.push(args));
  target.on('change', change => changes.push(change));
  let writes = 0;
  class Manual {
    setup() {}
    heaterCooler = {
      ...serviceHandlers([...required, 'HeatingThresholdTemperature', 'CoolingThresholdTemperature']),
      getTargetHeaterCoolerState: async () => 2,
      setTargetHeaterCoolerState: async () => { writes++; },
    };
  }
  const narrowed = await launchServices(t, [{ heaterCooler: { heatCool: [] } }], Manual, cached);
  assert.deepEqual(narrowed.errors, []);
  assert.deepEqual(narrowed.registered, []);
  assert.deepEqual(narrowed.updated, [cached]);
  assert.equal(cached.UUID, original.UUID);
  assert.equal(cached.getService(Service.HeaterCooler), service);
  assert.equal(readTarget(cached), target);
  assert.deepEqual(target.props.validValues, [1, 2]);
  assert.equal(target.value, 1);
  assert.deepEqual(warnings, []);
  assert.deepEqual(changes, []);
  assert.equal(writes, 0);
  assert.equal(await target.handleGetRequest(), 2);
  assert.equal(writes, 0);
});

test('HeaterCooler advertises cooling only and rejects invalid device values', async t => {
  class Cooler {
    heaterCooler = serviceHandlers(
      [...serviceCases.heaterCooler.required, 'CoolingThresholdTemperature'],
      { ...samples, TargetHeaterCoolerState: 2, CurrentTemperature: Infinity },
    );
    setup() {}
  }
  const { api, registered, errors } = await launchServices(t, [
    { heaterCooler: { cool: [] } },
  ], Cooler);
  assert.deepEqual(errors, []);
  const { Characteristic, Service, HAPStatus } = api.hap;
  const service = registered[0].getService(Service.HeaterCooler);
  const target = service.getCharacteristic(Characteristic.TargetHeaterCoolerState);
  assert.deepEqual(target.props.validValues, [2]);
  assert.equal(await target.handleGetRequest(), 2);
  await assert.rejects(service.getCharacteristic(Characteristic.CurrentTemperature).handleGetRequest(),
    status => status === HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  assert.match(errors.join('\n'), /Invalid value returned for Current Temperature/);
});

test('links HeaterCooler directly to declared companions on the same accessory with one setup', async t => {
  let setups = 0;
  class Device {
    heaterCooler = serviceHandlers([...serviceCases.heaterCooler.required, 'HeatingThresholdTemperature']);
    fanv2 = serviceHandlers(serviceCases.fanv2.required);
    slat = serviceHandlers(serviceCases.slat.required);
    switch = serviceHandlers(['On'], { On: false });
    setup() { setups++; }
  }
  const { api, registered, errors } = await launchServices(t, [
    { fanv2: [] }, { heaterCooler: { heat: [] } }, { slat: [] }, { switch: [] },
  ], Device);
  assert.deepEqual(errors, []);
  assert.equal(setups, 1);
  const [accessory] = registered;
  const { HeaterCooler, Slats, Fanv2 } = api.hap.Service;
  const [heater, slat, fan] = [HeaterCooler, Slats, Fanv2].map(type => accessory.getService(type));
  const independent = accessory.getService(api.hap.Service.Switch);
  assert.deepEqual(accessory.services.slice(1), [fan, heater, slat, independent]);
  assert.deepEqual(independent.linkedServices, []);
  assert.deepEqual(fan.linkedServices, []);
  assert.deepEqual(heater.linkedServices, [fan, slat]);
  assert.deepEqual(accessory.services.filter(service => service.isPrimaryService), [heater]);
});

test('links companions to the first eligible parent and repairs stale cached links', async t => {
  const required = [...serviceCases.heaterCooler.required, 'HeatingThresholdTemperature'];
  const services = [{ fanv2: [] }, { heaterCooler: { heat: [] } }, { heaterCooler: { heat: [] } }];
  class Device {
    fanv2 = serviceHandlers(serviceCases.fanv2.required);
    heaterCooler1 = serviceHandlers(required);
    heaterCooler2 = serviceHandlers(required);
    setup() {}
  }
  const { registered, errors } = await launchServices(t, services, Device);
  assert.deepEqual(errors, []);
  const [accessory] = registered;
  const [, fan, first, second] = accessory.services;
  assert.deepEqual(accessory.services.filter(service => service.isPrimaryService), [first]);
  assert.deepEqual(first.linkedServices, [fan]);
  assert.deepEqual(second.linkedServices, []);

  first.removeLinkedService(fan);
  second.addLinkedService(fan);
  fan.setPrimaryService(true);
  const restart = await launchServices(t, services, Device, accessory);
  assert.deepEqual(restart.errors, []);
  assert.deepEqual(restart.registered, []);
  assert.deepEqual(restart.updated, [accessory]);
  assert.deepEqual(first.linkedServices, [fan]);
  assert.deepEqual(second.linkedServices, []);
  assert.deepEqual(accessory.services.filter(service => service.isPrimaryService), [first]);
  assert.deepEqual(accessory.services.slice(1), [fan, first, second]);
});

test('rejects missing selected handlers before changing the accessory cache', async t => {
  class Device {
    fanv2 = serviceHandlers(['Active']);
    setup() {}
  }
  const { registered, updated, errors } = await launchServices(t, [{ fanv2: ['rotationSpeed'] }], Device);
  assert.deepEqual(registered, []);
  assert.deepEqual(updated, []);
  assert.match(errors.join('\n'), /Missing handler for fanv2.rotationSpeed/);
});

test('publishes factory updates to the declared service and accessory without invoking SET', async t => {
  const services = [
    { heaterCooler: { heat: ['swingMode'] } }, { slat: ['swingMode', 'currentTiltAngle'] },
  ];
  const devices = [];
  let writes = 0;
  class Device {
    heaterCooler = createServiceHandlers(services, 'heaterCooler', {
      ...serviceHandlers([...serviceCases.heaterCooler.required, 'HeatingThresholdTemperature', 'SwingMode']),
      setSwingMode: async () => { writes++; },
      getRotationSpeed: async () => 99,
      updateRotationSpeed: () => assert.fail('Unselected publisher leaked'),
    });
    slat = createServiceHandlers(services, 'slat', {
      ...serviceHandlers([...serviceCases.slat.required, 'SwingMode', 'CurrentTiltAngle']),
      getCurrentTiltAngle: async () => -45,
    });
    setup() {
      devices.push(this);
      this.heaterCooler.updateCurrentTemperature(25);
      this.slat.updateCurrentTiltAngle(45);
    }
  }
  const { api, registered, errors } = await launchServices(t, services, Device, undefined, [
    { id: 'one', name: 'Device One', channel: 1 },
    { id: 'two', name: 'Device Two', channel: 2 },
  ]);
  assert.deepEqual(errors, []);
  assert.equal(registered.length, 2);
  const { Characteristic, Service } = api.hap;
  const [first, second] = devices;
  const [heater, peerHeater] = registered.map(accessory => accessory.getService(Service.HeaterCooler));
  const [slat, peerSlat] = registered.map(accessory => accessory.getService(Service.Slats));
  const temperature = heater.getCharacteristic(Characteristic.CurrentTemperature);
  const tilt = slat.getCharacteristic(Characteristic.CurrentTiltAngle);
  const swing = heater.getCharacteristic(Characteristic.SwingMode);
  const changes = [];
  temperature.on('change', event => changes.push(event.newValue));

  assert.notEqual(temperature.value, 25);
  assert.notEqual(tilt.value, 45);
  assert.equal(first.heaterCooler.updateRotationSpeed, undefined);
  assert.equal(first.heaterCooler.getRotationSpeed, undefined);
  assert.equal(first.heaterCooler.updateCoolingThresholdTemperature, undefined);
  assert.equal(first.heaterCooler.updateName, undefined);
  assert.equal(first.slat.setCurrentTiltAngle, undefined);

  const slatSwing = slat.getCharacteristic(Characteristic.SwingMode);
  const peerSwing = peerHeater.getCharacteristic(Characteristic.SwingMode);
  const peerTilt = peerSlat.getCharacteristic(Characteristic.CurrentTiltAngle);
  first.heaterCooler.updateCurrentTemperature(23);
  first.heaterCooler.updateSwingMode(1);
  first.slat.updateCurrentTiltAngle(-25);
  second.slat.updateCurrentTiltAngle(35);

  assert.deepEqual(changes, [23]);
  assert.equal(swing.value, 1);
  assert.equal(slatSwing.value, 0);
  assert.equal(peerSwing.value, 0);
  assert.equal(tilt.value, -25);
  assert.equal(peerTilt.value, 35);
  assert.equal(writes, 0);
  assert.throws(() => first.heaterCooler.updateTargetHeaterCoolerState(2), RangeError);
  assert.throws(() => first.heaterCooler.updateSwingMode(true), RangeError);
  assert.equal(await tilt.handleGetRequest(), -45); // GET still owns the device value.
  await swing.handleSetRequest(0);
  assert.equal(writes, 1);

  api.signalShutdown();
  first.heaterCooler.updateCurrentTemperature(24);
  second.slat.updateCurrentTiltAngle(40);
  assert.deepEqual(changes, [23]);
  assert.equal(peerTilt.value, 35);
});

test('rejects factory handlers with a different selection or shared across instances', async t => {
  const services = [{ switch: [] }];
  const shared = createServiceHandlers(services, 'switch', new DefaultSwitch().switch);
  class SharedSwitch {
    switch = shared;
    setup() {}
  }
  const sharedResult = await launchServices(t, services, SharedSwitch, undefined, [
    { id: 'one', name: 'Device One', channel: 1 },
    { id: 'two', name: 'Device Two', channel: 2 },
  ]);
  assert.equal(sharedResult.registered.length, 0);
  assert.match(sharedResult.errors[0], /must be created per accessory instance/);

  class WrongSelection {
    slat = createServiceHandlers([{ slat: ['currentTiltAngle'] }], 'slat',
      serviceHandlers([...serviceCases.slat.required, 'CurrentTiltAngle']));
    setup() {}
  }
  const mismatch = await launchServices(t, [{ slat: [] }], WrongSelection);
  assert.equal(mismatch.registered.length, 0);
  assert.match(mismatch.errors[0], /Factory selection does not match declared service slat/);
  assert.throws(() => createServiceHandlers(services, 'slat', {}), /Undeclared service slat/);
});


test('a retired Switch handler never publishes again or binds to another accessory', async t => {
  const services = [{ switch: [] }];
  let writes = 0;
  const handlers = createServiceHandlers(services, 'switch', {
    getOn: async () => false,
    setOn: async () => { writes++; },
  });
  class Switch {
    switch = handlers;
    setup() {}
  }
  const first = await launchServices(t, services, Switch);
  assert.deepEqual(first.errors, []);
  const { Service, Characteristic } = first.api.hap;
  const on = first.registered[0].getService(Service.Switch).getCharacteristic(Characteristic.On);
  handlers.updateOn(true);
  assert.equal(on.value, true);
  assert.equal(writes, 0);
  first.api.signalShutdown();

  const second = await launchServices(t, services, Switch);
  assert.equal(second.registered.length, 0);
  assert.match(second.errors[0], /must be created per accessory instance/);
  handlers.updateOn(false);
  assert.equal(on.value, true);
});

test('binds and restores interleaved repeated services by instance, with independent updates', async t => {
  const services = [
    { heaterCooler: { heat: [] } }, { switch: [] }, { fanv2: ['rotationSpeed'] },
    { slat: [] }, { switch: [] }, { fanv2: ['currentFanState'] },
  ];
  let device;
  let writes = 0;
  function makeSwitch() {
    let on = false;
    return { getOn: async () => on, setOn: async value => { writes++; on = value; } };
  }
  class Device {
    heaterCooler = serviceHandlers([...serviceCases.heaterCooler.required, 'HeatingThresholdTemperature']);
    slat = serviceHandlers(serviceCases.slat.required);
    switch1 = createServiceHandlers(services, 'switch1', makeSwitch());
    switch2 = createServiceHandlers(services, 'switch2', makeSwitch());
    fanv21 = createServiceHandlers(services, 'fanv21', serviceHandlers(['Active', 'RotationSpeed']));
    fanv22 = createServiceHandlers(services, 'fanv22', serviceHandlers(['Active', 'CurrentFanState']));
    setup() { device = this; }
  }

  const { api, registered, errors } = await launchServices(t, services, Device);
  assert.deepEqual(errors, []);
  const [accessory] = registered;
  const [heater, first, fan1, slat, second, fan2] = accessory.services.slice(1);
  assert.deepEqual(accessory.services.slice(1).map(service => service.subtype),
    [undefined, 'switch1', 'fanv21', undefined, 'switch2', 'fanv22']);
  assert.deepEqual(accessory.services.filter(service => service.isPrimaryService), [heater]);
  assert.deepEqual(heater.linkedServices, [fan1, slat, fan2]);
  const { Characteristic } = api.hap;
  assert.equal(fan1.testCharacteristic(Characteristic.CurrentFanState), false);
  assert.equal(fan2.testCharacteristic(Characteristic.RotationSpeed), false);
  const on1 = first.getCharacteristic(Characteristic.On);
  const on2 = second.getCharacteristic(Characteristic.On);
  device.switch2.updateOn(true);
  assert.equal(on1.value, false);
  assert.equal(on2.value, true);
  assert.equal(writes, 0);
  assert.equal(await on2.handleGetRequest(), false);
  await on1.handleSetRequest(true);
  assert.equal(await on1.handleGetRequest(), true);
  assert.equal(await on2.handleGetRequest(), false);
  assert.equal(writes, 1);
  device.fanv21.updateRotationSpeed(45);
  device.fanv22.updateCurrentFanState(2);
  assert.equal(fan1.getCharacteristic(Characteristic.RotationSpeed).value, 45);
  assert.equal(fan2.getCharacteristic(Characteristic.CurrentFanState).value, 2);

  const Type = api.platformAccessory;
  const restored = Type.deserialize(JSON.parse(JSON.stringify(Type.serialize(accessory))));
  assert.equal(restored.UUID, accessory.UUID);
  const cachedServices = [...restored.services];
  const restart = await launchServices(t, services, Device, restored);
  assert.deepEqual(restart.errors, []);
  assert.deepEqual(restart.registered, []);
  assert.deepEqual(restart.updated, []);
  restored.services.forEach((service, index) => assert.equal(service, cachedServices[index]));
  const restoredOn2 = restored.services[5].getCharacteristic(Characteristic.On);
  device.switch2.updateOn(true);
  assert.equal(restoredOn2.value, true);

  const switchFirst = [services[1], services[0], ...services.slice(2)];
  const reordered = await launchServices(t, switchFirst, Device);
  assert.deepEqual(reordered.errors, []);
  const [primary] = reordered.registered[0].services.filter(service => service.isPrimaryService);
  assert.equal(primary.subtype, 'switch1');
  assert.deepEqual(primary.linkedServices, []);
  const [, , reorderedHeater, reorderedFan1, reorderedSlat, , reorderedFan2] = reordered.registered[0].services;
  assert.deepEqual(reorderedHeater.linkedServices, [reorderedFan1, reorderedSlat, reorderedFan2]);

  class Swapped extends Device {
    switch1 = createServiceHandlers(services, 'switch2', makeSwitch());
  }
  const mismatched = await launchServices(t, services, Swapped);
  assert.deepEqual(mismatched.registered, []);
  assert.match(mismatched.errors.join('\n'), /Factory selection does not match declared service switch1/);
});
