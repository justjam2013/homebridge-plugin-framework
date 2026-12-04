import { createAccessory, type AccessoryContext, type AccessoryLifecycle } from './config.generated.js';
import type { SwitchHandlers, SwitchService } from 'homebridge-plugin-framework';
// @ts-expect-error The former generic plugin definition is gone.
import type { PluginDefinition } from 'homebridge-plugin-framework';
// @ts-expect-error The platform implementation is internal.
import { Platform } from 'homebridge-plugin-framework';

class MySwitch implements AccessoryLifecycle, SwitchService {
  public setup(context: AccessoryContext): void {
    const id: string = context.config.id;
    // @ts-expect-error Context carries only config.
    context.api;
    // @ts-expect-error Schema-specific fields require narrowing.
    const channel: number = context.config.channel;
    // @ts-expect-error The config has no implementation selector.
    context.config.type;
  }

  public readonly switch: SwitchHandlers = {
    getOn: async () => false,
    setOn: async (_value: boolean) => {},
  };
}

const registration = { implementation: MySwitch };
const initializer = createAccessory({ ...registration, services: [{ switch: [] }] });
// @ts-expect-error The generated module supplies its own location.
createAccessory({ moduleLocation: __filename, implementation: MySwitch, services: [{ switch: [] }] });
// @ts-expect-error The declaration is required.
createAccessory(registration);
// @ts-expect-error At least one service is required.
createAccessory({ ...registration, services: [] });
// @ts-expect-error Lightbulb is outside the service catalog.
createAccessory({ ...registration, services: [{ lightbulb: [] }] });
// @ts-expect-error Unknown services cannot be added to a declaration.
createAccessory({ ...registration, services: [{ switch: [], lightbulb: [] }] });
// @ts-expect-error No optional characteristics are supported.
createAccessory({ ...registration, services: [{ switch: ['name'] }] });
// @ts-expect-error Repeated Switch declarations require numbered handlers.
createAccessory({ ...registration, services: [{ switch: [] }, { switch: [] }] });
// @ts-expect-error Consumers cannot supply a config type.
createAccessory<{ enabled: boolean }>({ ...registration, services: [{ switch: [] }] });
// @ts-expect-error Consumers cannot supply an alternative platform factory.
createAccessory({ ...registration, services: [{ switch: [] }], createPlatform: () => ({}) });
// @ts-expect-error The initializer does not expose the Homebridge API.
initializer.api;

class NeedsArgument extends MySwitch {
  constructor(_required: string) { super(); }
}
// @ts-expect-error The framework constructs the implementation without arguments.
createAccessory({ implementation: NeedsArgument, services: [{ switch: [] }] });

class NarrowContext extends MySwitch {
  public override setup(_context: AccessoryContext & { config: { channel: number } }): void {}
}
// @ts-expect-error Setup cannot assume fields absent from the schema.
createAccessory({ implementation: NarrowContext, services: [{ switch: [] }] });

class LifecycleOnly { public setup(): void {} }
// @ts-expect-error The service declaration requires a Switch handler object.
createAccessory({ implementation: LifecycleOnly, services: [{ switch: [] }] });
class MissingHandler extends LifecycleOnly {
  public readonly switch = { getOn: async () => false };
}
// @ts-expect-error The Switch handler object requires setOn.
createAccessory({ implementation: MissingHandler, services: [{ switch: [] }] });
class WrongGet extends LifecycleOnly {
  public readonly switch = { getOn: async () => 'off', setOn: async (_value: boolean) => {} };
}
// @ts-expect-error getOn must resolve to a boolean.
createAccessory({ implementation: WrongGet, services: [{ switch: [] }] });
class NarrowSet extends LifecycleOnly {
  public readonly switch = { getOn: async () => false, setOn: async (_value: true) => {} };
}
// @ts-expect-error setOn must accept both boolean values.
createAccessory({ implementation: NarrowSet, services: [{ switch: [] }] });

import type { Fanv2Handlers, HeaterCoolerHandlers, HeaterCoolerService, SlatHandlers } from 'homebridge-plugin-framework';

class FanAndSlat extends LifecycleOnly {
  public readonly fanv2: Fanv2Handlers<'currentFanState' | 'rotationDirection'> = {
    getActive: async () => 1,
    setActive: async (_value) => {},
    getCurrentFanState: async () => 2,
    getRotationDirection: async () => 0,
    setRotationDirection: async (_value) => {},
  };

  public readonly slat: SlatHandlers<'targetTiltAngle'> = {
    getCurrentSlatState: async () => 0,
    getSlatType: async () => 1,
    getTargetTiltAngle: async () => 45,
    setTargetTiltAngle: async (_value) => {},
  };
}

class Heater extends FanAndSlat implements HeaterCoolerService<'heat'> {
  public readonly heaterCooler: HeaterCoolerService<'heat'>['heaterCooler'] = {
    getActive: async () => 1,
    setActive: async (_value) => {},
    getCurrentHeaterCoolerState: async () => 2,
    getTargetHeaterCoolerState: async () => 1,
    setTargetHeaterCoolerState: async (_value) => {},
    getCurrentTemperature: async () => 21,
    getHeatingThresholdTemperature: async () => 20,
    setHeatingThresholdTemperature: async (_value) => {},
  };
}

createAccessory({ implementation: FanAndSlat, services: [{ fanv2: [] }] });
createAccessory({ implementation: FanAndSlat, services: [{ slat: ['targetTiltAngle'] }] });
createAccessory({
  implementation: Heater,
  services: [{ heaterCooler: { heat: [] } }, { slat: [] }, { fanv2: ['currentFanState'] }],
});
createAccessory({
  implementation: Heater,
  services: [{ heaterCooler: { heat: [] } }, { fanv2: [] }, { slat: [] }],
});

// @ts-expect-error HeaterCooler requires a subtype.
createAccessory({ implementation: Heater, services: [{ heaterCooler: {} }] });
// @ts-expect-error Unknown subtype.
createAccessory({ implementation: Heater, services: [{ heaterCooler: { warm: [] } }] });
// @ts-expect-error Multiple subtypes are invalid.
createAccessory({ implementation: Heater, services: [{ heaterCooler: { heat: [], cool: [] } }] });
// @ts-expect-error Thresholds are supplied by the subtype.
createAccessory({ implementation: Heater, services: [{ heaterCooler: { heat: ['heatingThresholdTemperature'] } }] });
// @ts-expect-error Selected optional characteristics need handlers.
createAccessory({ implementation: Heater, services: [{ heaterCooler: { heat: ['rotationSpeed'] } }] });
// @ts-expect-error Fanv2 rotation speed was selected and its handlers are missing.
createAccessory({ implementation: FanAndSlat, services: [{ fanv2: ['rotationSpeed'] }] });
// @ts-expect-error Current temperature belongs to another service.
createAccessory({ implementation: FanAndSlat, services: [{ fanv2: ['currentTemperature'] }] });
createAccessory({ implementation: FanAndSlat, services: [{ slat: [] }, { fanv2: [] }] });
// @ts-expect-error Name is managed by the framework.
createAccessory({ implementation: FanAndSlat, services: [{ slat: ['name'] }] });
// @ts-expect-error Legacy Fan is unavailable.
createAccessory({ implementation: FanAndSlat, services: [{ fan: [] }] });
// @ts-expect-error A heating-only device accepts only Heat.
new Heater().heaterCooler.setTargetHeaterCoolerState(0);
// @ts-expect-error Current fan state is read-only.
new FanAndSlat().fanv2.setCurrentFanState(1);
// @ts-expect-error Slat type is read-only.
new FanAndSlat().slat.setSlatType(0);
// @ts-expect-error Unselected optional characteristics are absent from the contract.
new FanAndSlat().slat.getSwingMode();

const missingWrites = {
  ...new FanAndSlat().fanv2,
  getRotationSpeed: async () => 50,
};
class MissingFanWrite extends LifecycleOnly { public readonly fanv2 = missingWrites; }
// @ts-expect-error Selecting a writable characteristic requires its setter as well.
createAccessory({ implementation: MissingFanWrite, services: [{ fanv2: ['rotationSpeed'] }] });

const heat = new Heater().heaterCooler;
const cool: HeaterCoolerHandlers<'cool'> = {
  ...heat,
  getTargetHeaterCoolerState: async () => 2,
  setTargetHeaterCoolerState: async (_value) => {},
  getCoolingThresholdTemperature: async () => 26,
  setCoolingThresholdTemperature: async (_value) => {},
};
class Cooler extends LifecycleOnly { public readonly heaterCooler = cool; }
class HeatCool extends LifecycleOnly {
  public readonly heaterCooler: HeaterCoolerHandlers<'heatCool'> = {
    ...heat, ...cool,
    getTargetHeaterCoolerState: async () => 1,
    setTargetHeaterCoolerState: async (_value) => {},
  };
}
class Auto extends LifecycleOnly {
  public readonly heaterCooler: HeaterCoolerHandlers<'auto'> = {
    ...new HeatCool().heaterCooler,
    getTargetHeaterCoolerState: async () => 0,
    setTargetHeaterCoolerState: async (_value) => {},
  };
}
createAccessory({ implementation: Cooler, services: [{ heaterCooler: { cool: [] } }] });
createAccessory({ implementation: HeatCool, services: [{ heaterCooler: { heatCool: [] } }] });
createAccessory({ implementation: Auto, services: [{ heaterCooler: { auto: [] } }] });
cool.setTargetHeaterCoolerState(2);
// @ts-expect-error Cool only.
cool.setTargetHeaterCoolerState(1);
new HeatCool().heaterCooler.setTargetHeaterCoolerState(2);
// @ts-expect-error Manual heating and cooling does not support Auto.
new HeatCool().heaterCooler.setTargetHeaterCoolerState(0);
new Auto().heaterCooler.setTargetHeaterCoolerState(0);
new Auto().heaterCooler.setTargetHeaterCoolerState(1);
new Auto().heaterCooler.setTargetHeaterCoolerState(2);
// @ts-expect-error Auto can return Auto, which a manual heater/cooler cannot.
createAccessory({ implementation: Auto, services: [{ heaterCooler: { heatCool: [] } }] });

const { getHeatingThresholdTemperature, ...withoutHeatingGet } = heat;
const { setCoolingThresholdTemperature, ...withoutCoolingSet } = cool;
class MissingHeat extends LifecycleOnly { public readonly heaterCooler = withoutHeatingGet; }
class MissingCool extends LifecycleOnly { public readonly heaterCooler = withoutCoolingSet; }
const { getCoolingThresholdTemperature, ...withoutCoolingGet } = new HeatCool().heaterCooler;
const { setHeatingThresholdTemperature, ...withoutHeatingSet } = new Auto().heaterCooler;
class MissingHeatCool extends LifecycleOnly { public readonly heaterCooler = withoutCoolingGet; }
class MissingAuto extends LifecycleOnly { public readonly heaterCooler = withoutHeatingSet; }
// @ts-expect-error Heat needs the heating getter.
createAccessory({ implementation: MissingHeat, services: [{ heaterCooler: { heat: [] } }] });
// @ts-expect-error Cool needs the cooling setter.
createAccessory({ implementation: MissingCool, services: [{ heaterCooler: { cool: [] } }] });
// @ts-expect-error HeatCool needs the cooling getter.
createAccessory({ implementation: MissingHeatCool, services: [{ heaterCooler: { heatCool: [] } }] });
// @ts-expect-error Auto needs the heating setter.
createAccessory({ implementation: MissingAuto, services: [{ heaterCooler: { auto: [] } }] });

import { createServiceHandlers } from 'homebridge-plugin-framework';

const selection = [{ heaterCooler: { heat: [] } }, { slat: ['currentTiltAngle'] }] as const;
const heaterUpdates = createServiceHandlers(selection, 'heaterCooler', heat);
heaterUpdates.updateCurrentTemperature(21);
heaterUpdates.updateTargetHeaterCoolerState(1);
heaterUpdates.updateHeatingThresholdTemperature(20);
// @ts-expect-error Heat-only target mode.
heaterUpdates.updateTargetHeaterCoolerState(2);
// @ts-expect-error Cooling is unavailable on the heat subtype.
heaterUpdates.updateCoolingThresholdTemperature(25);
// @ts-expect-error The optional characteristic was not selected.
heaterUpdates.updateRotationSpeed(50);
// @ts-expect-error Name is framework-managed.
heaterUpdates.updateName('heater');
// @ts-expect-error Current temperature is numeric.
heaterUpdates.updateCurrentTemperature('21');
// @ts-expect-error Getter-only characteristics still have no SET.
heaterUpdates.setCurrentTemperature(21);
// @ts-expect-error The service is not declared.
createServiceHandlers(selection, 'fanv2', new FanAndSlat().fanv2);
// @ts-expect-error Selecting current tilt angle requires its GET.
createServiceHandlers(selection, 'slat', new FanAndSlat().slat);
const slatUpdates = createServiceHandlers(selection, 'slat', {
  getCurrentSlatState: async (): Promise<0> => 0,
  getSlatType: async (): Promise<1> => 1,
  getCurrentTiltAngle: async (): Promise<number> => -45,
});
slatUpdates.updateCurrentTiltAngle(25);
// @ts-expect-error Unselected writable characteristic.
slatUpdates.updateTargetTiltAngle(25);
const switchUpdates = createServiceHandlers([{ switch: [] }], 'switch', new MySwitch().switch);
switchUpdates.updateOn(true);
// @ts-expect-error Switch updates accept booleans.
switchUpdates.updateOn(1);

const repeated = [
  { heaterCooler: { heat: [] } }, { switch: [] }, { fanv2: ['rotationSpeed'] },
  { switch: [] }, { fanv2: ['currentFanState'] }, { slat: [] },
] as const;

const fan1 = createServiceHandlers(repeated, 'fanv21', {
  getActive: async () => 0, setActive: async () => {},
  getRotationSpeed: async () => 25, setRotationSpeed: async () => {},
});
const fan2 = createServiceHandlers(repeated, 'fanv22', {
  getActive: async () => 0, setActive: async () => {}, getCurrentFanState: async () => 1,
});
fan1.updateRotationSpeed(30);
fan2.updateCurrentFanState(2);
// @ts-expect-error The first fan does not select currentFanState.
fan1.updateCurrentFanState(1);
// @ts-expect-error The second fan does not select rotationSpeed.
fan2.getRotationSpeed();
// @ts-expect-error The second fan selects a read-only characteristic.
fan2.setCurrentFanState(1);
// @ts-expect-error Numbered instances cannot be addressed by the base key.
createServiceHandlers(repeated, 'fanv2', fan1);
// @ts-expect-error An undeclared ordinal is rejected.
createServiceHandlers(repeated, 'switch3', new MySwitch().switch);
// @ts-expect-error Instance-specific required methods cannot be substituted.
createServiceHandlers(repeated, 'fanv22', fan1);
createServiceHandlers([{ heaterCooler: { heat: [] } }, { switch: [] }], 'switch', new MySwitch().switch);

const switchFirst = [{ switch: [] }, { heaterCooler: { heat: [] } }, { switch: [] }] as const;
createServiceHandlers(switchFirst, 'switch1', new MySwitch().switch);
