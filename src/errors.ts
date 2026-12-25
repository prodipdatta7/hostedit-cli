export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  permission: 3,
  changed: 4,
  /** The change was made, but nothing will turn it off when its time is up. */
  timer: 5,
} as const;

/** A command that may be what the person wants: another one, or theirs with something added or one word replaced. */
export type Try = { run?: readonly string[]; with?: readonly string[]; swap?: readonly [from: string, to: string] };

export type Help = {
  tries?: readonly Try[];
  /** A word that wasn't found, which may be a typo. */
  missing?: string;
  /** Set when something was left out of the command. */
  incomplete?: boolean;
  /** The lines of a change that couldn't be made. */
  change?: readonly string[];
  tip?: string;
};

/** An error whose message is meant for the person at the terminal. */
export class CliError extends Error {
  readonly code: number;
  readonly help: Help;
  constructor(message: string, code: number = EXIT.failed, help: Help = {}) {
    super(message);
    this.code = code;
    this.help = help;
  }
}

export class PermissionError extends CliError {
  constructor(message: string, help: Help = {}) {
    super(message, EXIT.permission, help);
  }
}

/** Options that only hostedit itself uses, when it runs again with administrator rights. */
export const INTERNAL: readonly string[] = ["expect", "result", "now"];

/** The file on disk is no longer the one the change was planned against. */
export class ChangedError extends CliError {
  constructor(path: string) {
    super(`${path} was changed by something else, so nothing was written. Run the command again.`, EXIT.changed);
  }
}
