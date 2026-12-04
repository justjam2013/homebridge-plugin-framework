# homebridge-plugin-framework

A TypeScript library for Homebridge 2.x dynamic platform plugins. Define the platform configuration in the plugin's `config.schema.json` and implement the Switch behavior in the plugin's entry point.

Run the installed generator from your plugin directory before compiling TypeScript:

```sh
homebridge-generate-config src/index.ts src/config.generated.ts
```

In an npm script, the command is available from the installed dependency. The first argument identifies the consumer module and its nearest package boundary. The second is the generated TypeScript file.

```ts
import { createAccessory } from './config.generated.js';
import type { AccessoryContext, AccessoryLifecycle } from './config.generated.js';
import type { SwitchHandlers, SwitchService } from 'homebridge-plugin-framework';

class MySwitch implements AccessoryLifecycle, SwitchService {
  #on = false;

  public setup(_context: AccessoryContext): void {}

  public readonly switch: SwitchHandlers = {
    getOn: async (): Promise<boolean> => this.#on,
    setOn: async (value: boolean): Promise<void> => {
      this.#on = value;
    },
  };
}

export = createAccessory({ implementation: MySwitch, services: [{ switch: [] }] });
```

The generated module exports the schema-bound `createAccessory`, `Config`, `AccessoryConfig`, `AccessoryContext`, and `AccessoryLifecycle`. The generated module supplies its own file location when resolving the plugin package and schema. It uses the nearest package type for `.ts` output, with `.cts` and `.mts` selecting CommonJS and ESM explicitly. Use one no-argument implementation class per plugin. The framework constructs a separate instance for each configured device and awaits its `setup({ config })` once before binding characteristic handlers. The setup context contains the validated device configuration with schema defaults applied.

A standalone Switch is primary. Declare it with `[{ switch: [] }]`. The framework binds the required `On` characteristic automatically. The empty array selects zero optional characteristics.

## Migrating configuration

Delete the old implementation selector `type` from each entry under `accessories`. The default closed device schema rejects this old field, and invalid configuration skips reconciliation. Schemas that explicitly allow extra properties may still accept it as ordinary data. Keep device IDs, package name, and platform alias the same to retain HomeKit accessory identities. The framework reuses the existing cached Switch service and designates it primary.

```json
{
  "platform": "ExampleSwitch",
  "accessories": [
    { "id": "lamp-01", "name": "Desk lamp" },
    { "id": "fan-01", "name": "Desk fan" }
  ]
}
```

Regenerate `config.generated.ts` and rebuild after updating the framework or changing the schema. The runtime checks the generated schema fingerprint before registering the plugin.

## Local Creator integration

With the framework and Creator checked out as sibling directories, run these commands from the framework checkout:

```sh
npm ci
mkdir -p ../homebridge-plugin-creator/vendor
npm pack --pack-destination ../homebridge-plugin-creator/vendor
cd ../homebridge-plugin-creator
npm ci
npm test
```

Creator's manifest and lockfile reference the tarball under its own `vendor/` directory. The tarball is generated locally and the lockfile pins its integrity. After changing the framework package contents, repack and run `npm install ./vendor/homebridge-plugin-framework-0.1.0.tgz` in Creator to update its lockfile. Until the framework is distributed, Creator builds need this tarball and installing a packed Creator plugin elsewhere also requires providing the framework tarball.

From the Creator checkout, run the live integration smoke with exact Homebridge versions:

```sh
npm run test:integration -- 2.0.0 2.5.1
```

The smoke independently installs, builds and packs generated projects using
the local framework tarball. It covers all four HeaterCooler subtypes, Fanv2 and
Slat on the final supplied Homebridge version. For each supplied version, it
runs Switch and a HeaterCooler + Fanv2 + Slat composite in temporary loopback
Homebridge instances. It checks Switch GET/SET and cached IDs across a restart,
and checks the composite's primary service, links, exact characteristic sets,
initial values, and writes to every writable characteristic. Each write also
checks that the other services and the second accessory retain their values.

## HeaterCooler, Fanv2 and Slat services

Use the same generated `createAccessory` and one implementation class. Each service
has a handler object named for its declaration key. For example, a heater
with a linked fan and slat can declare:

```ts
export = createAccessory({
  implementation: MyHeater,
  services: [
    { heaterCooler: { heat: [] } },
    { fanv2: ['rotationSpeed'] },
    { slat: [] },
  ],
});
```

`MyHeater` can implement `AccessoryLifecycle`,
`HeaterCoolerService<'heat'>` and
`Fanv2Service<'rotationSpeed'>`. The corresponding handler object types are
`HeaterCoolerHandlers`, `Fanv2Handlers` and `SlatHandlers`. Pass a union of
optional keys to describe multiple options. Fanv2 and Slat default to an empty
optional selection in their handler and service types.

The framework exports the immutable `serviceCatalog` with required and optional
characteristic keys, supported companions, framework-managed names and the
HeaterCooler subtype contracts. It uses the installed HAP-NodeJS characteristic
definitions for permissions and numeric limits. Each functional characteristic
has an async `get<Characteristic>` handler. Writable characteristics also have an
async `set<Characteristic>` handler. The framework supplies Name from the
configured device name for the three new services. Switch retains its
On-only behavior.

| Service key | Required | Selectable |
| --- | --- | --- |
| `heaterCooler` | Active, CurrentHeaterCoolerState, TargetHeaterCoolerState, CurrentTemperature | LockPhysicalControls, RotationSpeed, SwingMode and TemperatureDisplayUnits |
| `fanv2` | Active | CurrentFanState, TargetFanState, LockPhysicalControls, RotationDirection, RotationSpeed, SwingMode |
| `slat` | CurrentSlatState, SlatType | SwingMode, CurrentTiltAngle, TargetTiltAngle |

Choose one HeaterCooler subtype. The subtype supplies the threshold handlers and
the allowed values for the target state.

| Subtype | Target values | Required threshold handlers |
| --- | --- | --- |
| `heat` | Heat (1) | HeatingThresholdTemperature |
| `cool` | Cool (2) | CoolingThresholdTemperature |
| `heatCool` | Heat (1), Cool (2) | HeatingThresholdTemperature and CoolingThresholdTemperature |
| `auto` | Auto (0), Heat (1), Cool (2) | HeatingThresholdTemperature and CoolingThresholdTemperature |

Temperatures are always Celsius, including when TemperatureDisplayUnits is set
to Fahrenheit. When a restored target value is outside the new subtype, the
framework silently seeds the local HAP value with the first allowed mode. The
next GET reads the implementation's current target state.

Declare any supported service in any order. The catalog defines directional
companion links. Each declared companion links to its first eligible parent
in declaration order, even when the companion precedes the parent. For example,
the first declared HeaterCooler links to every declared Fanv2 and Slat.
The first declared service without a parent is primary. A Switch remains
independent and is primary when it precedes the HeaterCooler.

Repeat a service by including its declaration again. One occurrence keeps its
base key. Multiple occurrences use the base key followed by a 1-based ordinal
for that service type, independent of interleaving. For example:

```ts
const services = [
  { heaterCooler: { heat: [] } },
  { fanv2: ['rotationSpeed'] },
  { switch: [] },
  { slat: [] },
  { switch: [] },
  { fanv2: ['currentFanState'] },
] as const;
```

This requires handler fields named `heaterCooler`, `fanv21`, `switch1`, `slat`,
`switch2` and `fanv22`. Pass the same keys to `createServiceHandlers`. Each
instance has the GET, SET and update methods for its own selection. A repeated
instance uses its numbered key as its HAP service subtype. Keep the declaration
stable across restarts to preserve identity. Edits to order or count can change
which instance a key identifies.

Use HeaterCooler RotationSpeed for an integrated fan whose speed is controlled
through the HeaterCooler service. The declaration cannot determine whether
a separate Fanv2 controls the same physical fan.

Service definitions and relationship rules are based on sections 2.3.2, 8.13,
8.18, 8.34 and the characteristic tables in
[Apple's HAP Accessory Interface Specification, release R2](https://forum.iobroker.net/assets/uploads/files/1634848447889-apple-spezifikation-homekit.pdf).

### Generating service scaffolds

Creator's internal `createPlugin` accepts the same ordered `services` tuple as
`createAccessory`. Omitting it generates a Switch. The development CLI takes
the declaration as JSON in `--services`. Creator validates it with the
framework's `parseServices` before reserving the output directory.

The generated implementation uses `DeclaredHandlers<typeof services>` to bind
each handler object to the declaration, including the HeaterCooler subtype's
target-state type. The framework catalog defines characteristic values,
writability, default values, and subtype constraints. The runtime uses installed
HAP definitions to validate values.

Generated read-only getters return HAP defaults. Writable characteristics use
temporary state grouped by service within each accessory instance. Replace
that state with device reads and writes. The generated `setup` is empty and
receives the schema-bound `AccessoryContext`.

### Publishing device updates

Create each handler object as an instance field. Pass the same `services` declaration
that you pass to `createAccessory`. The factory adds a typed `updateXyz(value)`
method for each selected characteristic, including read-only characteristics.

```typescript
import { createServiceHandlers } from 'homebridge-plugin-framework';

const services = [{ switch: [] }] as const;

class MySwitch {
  private on: boolean = false;

  public readonly switch = createServiceHandlers(services, 'switch', {
    getOn: async (): Promise<boolean> => this.on,
    setOn: async (value: boolean): Promise<void> => { this.on = value; },
  });

  public setup(): void {}

  public onDeviceChanged(value: boolean): void {
    this.on = value;
    this.switch.updateOn(value);
  }
}
```

For example, HeaterCooler supplies `this.heaterCooler.updateCurrentTemperature(value)`.
Slat supplies `this.slat.updateCurrentTiltAngle(value)` when `currentTiltAngle`
is selected. Each method publishes to its own HomeKit characteristic without
calling SET or changing what the developer's GET handler returns. An active
update with a value outside the characteristic's constraints throws `RangeError`.

Updates take effect once accessory reconciliation succeeds. Calls during
construction, setup, failed reconciliation, or after shutdown are ignored
without buffering. Keep the latest device value available to GET so HomeKit
can read it on demand. Existing GET/SET-only handler objects remain supported.
