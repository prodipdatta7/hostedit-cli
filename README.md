# hostedit

Edit this computer's hosts file from the command line, with a preview, a backup and an undo.
Works on Windows, macOS and Linux. It has no runtime dependencies.

## Install

You need Node.js 22.13 or newer. This installs the latest release, and the same command updates it later:

```
npm install -g https://github.com/prodipdatta7/hostedit-cli/releases/latest/download/hostedit.tgz
hostedit --version
```

Don't have Node.js? Programs that run without it are in preview on the
[releases page](https://github.com/prodipdatta7/hostedit-cli/releases). They aren't signed yet, so your system may warn about them.

To remove it: `npm uninstall -g hostedit`. Your hosts file and its backups stay as they are.

## Try it safely first

`-n` shows a change without making it, and `-f` works on any other file:

```
hostedit list
hostedit add 127.0.0.1 api.test -n
```

## Use

```
hostedit add 127.0.0.1 api.test web.test -c "shop project"
hostedit set 10.0.0.5 api.test        # point it somewhere else
hostedit disable api.test             # comment it out
hostedit enable api.test              # and bring it back
hostedit remove api.test web.test
hostedit list                         # a table of every entry
hostedit list shop                    # only those with a matching name, address, status or note
hostedit list --active --json         # without disabled ones, for scripts
hostedit check                        # broken, repeated or clashing lines
hostedit backups
hostedit restore                      # undo the last change; again to redo it
hostedit restore 3                    # number 3 in the backups list
```

In a terminal, `list` draws a table:

```
┌────────────┬─────────────────┬───────────┬───────────────┬──────────────┬──────┐
│ Status     │ Host            │ Address   │ Points to     │ Note         │ Line │
├────────────┼─────────────────┼───────────┼───────────────┼──────────────┼──────┤
│ ● active   │ api.test        │ 127.0.0.1 │ this computer │ shop project │ 24   │
│ ▲ problem  │ api.test        │ 127.0.0.2 │ this computer │              │ 25   │
│ ○ disabled │ db.staging.test │ 10.0.0.5  │ local network │              │ 26   │
└────────────┴─────────────────┴───────────┴───────────────┴──────────────┴──────┘
2 active  •  1 disabled  •  last backup 5 minutes ago
▲ line 25: api.test points to 127.0.0.2, but line 24 says 127.0.0.1
```

It fits itself to the window, and prints plain lines when piped to another program. `NO_COLOR=1` turns colors off.

`add` never moves a name that already points elsewhere. `set` does.
`hostedit --help` lists every option and exit code.

## Administrator rights

Reading needs none. Changing the real file does, so either use a terminal opened as administrator or add `-e`:

```
hostedit add 127.0.0.1 api.test -e
```

On Windows this opens the administrator prompt (look for a flashing shield in the taskbar if you don't see it).
On macOS and Linux it uses `sudo`. The change is shown before you're asked, and the elevated run stops
if the file is no longer the one you were shown. Set `HOSTEDIT_ELEVATE=1` to make `-e` the default.

## How it protects the file

- Lines you didn't ask to change keep their exact bytes: comments, spacing, line endings, byte-order mark.
- Each change is all or nothing. If one name of several is refused, none is written.
- A backup is saved next to the hosts file first, as `hosts.hostedit-<UTC time>.bak`.
  The newest 20 are kept, plus the very first one.
- The result is read back after writing. If it's wrong, the original content is put back.
- `localhost` and the computer's own name need `--force`.
- Only one hostedit writes at a time, and it won't overwrite a change another program just made.
- A UTF-16 file is refused.

## Good to know

- Windows loads a saved hosts file into its DNS cache by itself. If a name still looks old,
  run `ipconfig /flushdns` and restart the browser, which keeps a cache of its own.
- Hosts files match exact names. There are no wildcards and no ports.
- Commented examples in the Windows file, like `rhino.acme.com`, count as disabled entries.
- Microsoft Defender can flag a changed hosts file as `HostsFileHijack`. Microsoft documents this as a
  possible false alarm: https://support.microsoft.com/help/2764944/
- WSL rebuilds its own `/etc/hosts` unless `generateHosts=false` is set in `/etc/wsl.conf`.
- If the hosts file was deleted, copy a backup back by hand; hostedit only edits a file that exists.

## Work on it

Needs Node.js 22.18 or newer, which runs the TypeScript directly.

```
npm install
npm test             # uses throwaway files, never the real hosts file
npm run typecheck
npm run build        # updates dist, which is committed; CI checks that it matches
npm link             # puts your copy on the PATH
npm run build:standalone   # one program in build/ that needs no Node; building it takes Node 25.5 or newer
```

| File | What it holds |
| --- | --- |
| `src/document.ts` | Parsing and every edit, as pure functions |
| `src/store.ts` | Read, lock, back up, write, verify |
| `src/platform.ts` | Where the file is, and administrator rights |
| `src/validate.ts` | Names, addresses, comments |
| `src/table.ts` | The table |
| `src/cli.ts` | Commands and output |
| `scripts/standalone.mjs` | Builds and packs the standalone program |
| `scripts/ci-real-hosts.mjs` | A test on the real hosts file, for throwaway CI machines only |
