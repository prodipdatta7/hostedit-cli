# Using hostedit from scripts

Add `--json` to any command that reads or changes the hosts file. The result goes to standard output as JSON.
Fields may be added later, so ignore ones you don't know. None is renamed or removed before a new major version.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done, or nothing needed doing |
| 1 | It failed, or `check` or `doctor` found a problem |
| 2 | The command was typed wrong |
| 3 | No permission |
| 4 | Another program changed the file meanwhile |

## Changes: `add`, `set`, `remove`, `disable`, `enable`, `note`, `alias`, `use`, `profile move`, `profile delete`, `restore`

```json
{
  "ok": true,
  "changed": true,
  "dryRun": false,
  "path": "/etc/hosts",
  "restored": null,
  "backup": "hosts.hostedit-20261223T120914699Z.bak",
  "diff": [{ "sign": "+", "line": 12, "text": "127.0.0.1 api.test" }],
  "note": null
}
```

- `changed`: whether the file was written. It's `false` for a dry run, and when the file was already that way.
- `diff`: every line removed (`-`) or added (`+`). `line` counts in the old file for `-` and in the new one for `+`.
  It's `null` when `restore` replaces a file too damaged to compare.
- `backup`: the backup made before the change, or `null` if nothing was written.
- `restored`: the backup that `restore` put back, and `null` for the other commands.
- `note`: something worth knowing, such as the entry's profile being off, or `null`. It's for people, so don't match on it.

With `--elevate`, macOS and Linux may ask for a password in the terminal.

## Errors

```json
{ "ok": false, "code": 1, "message": "api.tset isn't in the hosts file.", "suggestions": ["hostedit disable api.test --json"] }
```

`code` is the exit code. `suggestions` has commands that may be what was meant, and is often empty. Don't run them without
asking a person: they're guesses. The message is for people and may be reworded, so don't match on it. It also goes to standard error.

## `list`, `check`, `backups` and `profile list`

These print a plain list, `[]` when there's nothing.

- `list`: `line`, `status` (`active`, `disabled` or `problem`), `ip`, `hosts`, `pointsTo`,
  `comment` (the note, without the alias), `alias` and `profile`, which are `null` for an entry without one
- `profile show <name>`: the same as `list`, for one profile
- `profile list`: `name`, `status` (`on` or `off`), `entries` (how many)
- `check`: `line`, `message`
- `backups`, newest first: `name`, `path`, `when`

## `doctor`

```json
{
  "ok": true,
  "host": "api.test",
  "healthy": false,
  "checks": [
    {
      "name": "entry",
      "status": "problem",
      "message": "api.test is in the hosts file, but disabled (line 4).",
      "next": "Turn it on: hostedit enable api.test"
    }
  ]
}
```

- `healthy`: whether no check found a problem.
- `name`: `entry`, `clash`, `resolves`, `proxy`, `wsl` or `browser`. One can appear more than once, or not at all.
- `status`: `ok`, `problem`, `note`, or `unknown` when it couldn't be checked.

## `path`

```json
{ "ok": true, "path": "/etc/hosts" }
```
