export interface AccessoryConfig {
  readonly id: string;
  readonly name: string;
}

export interface AccessoryContext<Config extends AccessoryConfig> {
  readonly config: Readonly<Config>;
}

export interface AccessoryLifecycle<Config extends AccessoryConfig> {
  readonly setup: (context: AccessoryContext<Config>) => void | Promise<void>;
}
