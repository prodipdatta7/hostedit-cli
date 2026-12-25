export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  permission: 3,
  changed: 4,
  /** The change was made, but nothing will turn it off when its time is up. */
  timer: 5,
}         ;

/** A command that may be what the person wants: another one, or theirs with something added or one word replaced. */













/** An error whose message is meant for the person at the terminal. */
export class CliError extends Error {
           code        ;
           help      ;
  constructor(message        , code         = EXIT.failed, help       = {}) {
    super(message);
    this.code = code;
    this.help = help;
  }
}

export class PermissionError extends CliError {
  constructor(message        , help       = {}) {
    super(message, EXIT.permission, help);
  }
}

/** Options that only hostedit itself uses, when it runs again with administrator rights. */
export const INTERNAL                    = ["expect", "result", "now"];

/** The file on disk is no longer the one the change was planned against. */
export class ChangedError extends CliError {
  constructor(path        ) {
    super(`${path} was changed by something else, so nothing was written. Run the command again.`, EXIT.changed);
  }
}
