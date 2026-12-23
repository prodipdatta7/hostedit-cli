export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  permission: 3,
  changed: 4,
} as const;

/** An error whose message is meant for the person at the terminal. */
export class CliError extends Error {
  readonly code: number;
  constructor(message: string, code: number = EXIT.failed) {
    super(message);
    this.code = code;
  }
}

export class PermissionError extends CliError {
  constructor(message: string) {
    super(message, EXIT.permission);
  }
}

/** The file on disk is no longer the one the change was planned against. */
export class ChangedError extends CliError {
  constructor(path: string) {
    super(`${path} was changed by something else, so nothing was written. Run the command again.`, EXIT.changed);
  }
}
