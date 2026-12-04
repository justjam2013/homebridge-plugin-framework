import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PluginInitializer } from 'homebridge' with { "resolution-mode": "import" };
import type { ErrorObject, ValidateFunction } from 'ajv';
import { loadPackageSchema, schemaFingerprint } from './package-schema.js';
import { configuredAccessories, reconcileAccessories } from './reconcile-accessories.js';
import type { AccessoryConfig, AccessoryLifecycle } from './accessory.js';
import { parseServices } from './services.js';
import type { CheckServices, DeclaredHandlers, Services } from './services.js';
import { compileConfigValidator, validateConfigCopy } from './validate-config.js';

export type AccessoryOptions<
  Config extends AccessoryConfig,
  Selection extends Services = readonly [{ readonly switch: readonly [] }],
> = {
  readonly services: Selection & CheckServices<NoInfer<Selection>>;
  readonly implementation: new () => AccessoryLifecycle<Config> & DeclaredHandlers<NoInfer<Selection>>;
};

// The generated wrapper binds the concrete config type and fingerprint.
// The runtime validates the config before invoking the erased constructor.
export function createSchemaPlugin<const Selection extends Services>(
  moduleLocation: string | URL,
  fingerprint: string,
  options: AccessoryOptions<never, Selection>,
): PluginInitializer {
  const { implementation } = options;
  const services = parseServices(options.services);
  const { metadata, schema, singleDevice }: ReturnType<typeof loadPackageSchema> = loadPackageSchema(moduleLocation);
  if (schemaFingerprint(schema) !== fingerprint) {
    throw new Error(`[${metadata.platformName}] Configuration schema changed. Regenerate config.generated.ts and rebuild the plugin.`);
  }
  const validate: ValidateFunction<unknown> = compileConfigValidator(schema);

  return (api: API): void => {
    let instances: number = 0;

    class Platform implements DynamicPlatformPlugin {
      #cached: PlatformAccessory[] | undefined;

      constructor(log: Logging, rawConfig: unknown) {
        instances += 1;
        if (instances > 1) {
          log.error(`[${metadata.platformName}] Multiple platform instances on one bridge. Skipping accessory reconciliation.`);
        }
        let config: unknown;
        try {
          config = validateConfigCopy(rawConfig, validate);
        } catch (error: unknown) {
          log.error(`[${metadata.platformName}] Failed to validate configuration: ${error instanceof Error ? error.message : String(error)}`);
          return;
        }
        if (config === undefined) {
          const errors: ErrorObject<string, Record<string, unknown>>[] = validate.errors ?? [];
          for (const error of errors) {
            const path: string = error.instancePath || '/';
            const property: unknown = error.keyword === 'required' ? error.params.missingProperty
              : error.keyword === 'additionalProperties' ? error.params.additionalProperty : undefined;
            const detail: string = typeof property === 'string' ? ` (${JSON.stringify(property)})` : '';
            log.error(`[${metadata.platformName}] Invalid configuration at ${path}: ${error.message}${detail}`);
          }
          return;
        }
        const accessories: ReturnType<typeof configuredAccessories> = configuredAccessories(config, singleDevice);
        if (accessories === undefined || instances > 1) {
          return;
        }
        this.#cached = [];
        const lifetime = new AbortController();
        api.on('shutdown', (): void => {
          lifetime.abort();
          this.#cached = undefined;
        });
        api.on('didFinishLaunching', async (): Promise<void> => {
          const cached = this.#cached;
          if (cached === undefined) {
            return;
          }
          this.#cached = undefined;
          try {
            if (instances === 1) {
              // The matching schema has validated the device config.
              const validatedImplementation = implementation as unknown as new () => AccessoryLifecycle<AccessoryConfig>;
              await reconcileAccessories(api, log, metadata, accessories, cached, validatedImplementation, services, lifetime.signal);
            }
          } catch (error: unknown) {
            log.error(`[${metadata.platformName}] Accessory reconciliation failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        });
      }

      public configureAccessory(accessory: PlatformAccessory): void {
        this.#cached?.push(accessory);
      }
    }

    api.registerPlatform(metadata.pluginName, metadata.platformName, Platform);
  };
}
