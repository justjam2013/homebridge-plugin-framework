# homebridge-plugin-framework

A TypeScript library for Homebridge 2.x dynamic platform plugins. Define the platform configuration in the plugin's `config.schema.json` and implement the Switch behavior in the plugin's entry point.

Run the installed generator from your plugin directory before compiling TypeScript:

```sh
homebridge-generate-config src/index.ts src/config.generated.ts
```

In an npm script, the command is available from the installed dependency. The first argument identifies the consumer module and its nearest package boundary. The second is the generated TypeScript file.

```ts
import { createPlugin, type Switch, type SwitchContext } from './config.generated.js';

class MySwitch implements Switch {
  public readonly type = 'switch';
  #on = false;

  public setup(_context: SwitchContext): void {}

  public async getOn(): Promise<boolean> {
    return this.#on;
  }

  public async setOn(value: boolean): Promise<void> {
    this.#on = value;
  }
}

export = createPlugin({ moduleLocation: __filename, accessories: { mySwitch: MySwitch } });
```

The generated module exports the schema-bound `createPlugin`, `Config`, `AccessoryConfig`, `Switch`, and `SwitchContext`. The framework package root exports the runtime factory `createSchemaPlugin` and the generic types `Switch` and `SwitchContext` used by that generated module.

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
