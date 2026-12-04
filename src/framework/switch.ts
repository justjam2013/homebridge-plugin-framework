export interface SwitchHandlers {
  readonly getOn: () => Promise<boolean>;
  readonly setOn: (value: boolean) => Promise<void>;
}

export interface SwitchService {
  readonly switch: SwitchHandlers;
}
