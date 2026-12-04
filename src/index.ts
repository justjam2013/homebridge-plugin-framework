export { createSchemaPlugin } from './framework/create-plugin.js';
export type { AccessoryOptions } from './framework/create-plugin.js';
export type { AccessoryContext, AccessoryLifecycle } from './framework/accessory.js';
export type { SwitchHandlers, SwitchService } from './framework/switch.js';
export { characteristicCatalog, characteristicHandlerSuffix, parseServices, planServiceTopology, serviceCatalog } from './framework/services.js';
export type {
  CheckServices, DeclaredHandlers, Fanv2Handlers, Fanv2Optional, Fanv2Service,
  HeaterCoolerHandlers, HeaterCoolerOptional, HeaterCoolerService, HeaterCoolerSubtype,
  Services, SlatHandlers, SlatOptional, SlatService,
} from './framework/services.js';
export { createServiceHandlers } from './framework/service-handlers.js';
export type { DeclaredServiceUpdates } from './framework/service-handlers.js';
export { deviceIdentityProperties } from './framework/package-schema.js';
