# hostedit

Edit this computer's hosts file from the command line, with a preview, a backup and an undo.
Works on Windows, macOS and Linux. It has no runtime dependencies.

**Too long to type?** `hed` and `hst` are the same command: `hed list` does what `hostedit list` does.

## Install

**With Node.js** 22.13 or newer. This installs the latest release, and the same command updates it later:

```
npm install -g https://github.com/prodipdatta7/hostedit-cli/releases/latest/download/hostedit.tgz
hostedit --version
```

**Without Node.js**, as a single program. This is a preview and isn't signed yet, so your system may warn about it.
On an ARM computer or a Mac with Apple silicon, write `arm64` instead of `x64`.

Windows, in PowerShell:

```
curl.exe -L -o hostedit.zip https://github.com/prodipdatta7/hostedit-cli/releases/latest/download/hostedit-windows-x64.zip
Expand-Archive hostedit.zip hostedit
cd hostedit
.\hostedit.exe --version
```

macOS or Linux (for Linux, write `linux` instead of `macos`):

```
curl -L https://github.com/prodipdatta7/hostedit-cli/releases/latest/download/hostedit-macos-x64.tar.gz | tar -xz
./hostedit --version
```

Then type `.\hostedit.exe` or `./hostedit` wherever this page says `hostedit`. `.\hed` or `./hed` works too.

## First try

### 1. Practise on a file that isn't the real one

Make a practice file. In PowerShell:

```
Set-Content practice "127.0.0.1 localhost"
```

On macOS or Linux:

```
echo "127.0.0.1 localhost" > practice
```

Now change it, look at it, and undo it. `-f practice` keeps every command away from the real file:

```
hostedit add 127.0.0.1 shop.test -c "my first entry" -f practice
hostedit list -f practice
hostedit disable shop.test -f practice
hostedit list -f practice
hostedit restore -f practice
hostedit list -f practice
hostedit backups -f practice
```

You should see `shop.test` on, then off, then on again after `restore`.

### 2. Try the real hosts file

Look first. These two change nothing, because `-n` only shows what would happen:

```
hostedit list
hostedit add 127.0.0.1 hostedit-try.test -n
```

Then do it for real. `-e` asks for administrator rights:

```
hostedit add 127.0.0.1 hostedit-try.test -e
ping hostedit-try.test
```

`ping` should show `127.0.0.1`, which means your computer uses the new entry. Press Ctrl+C if it keeps going.
Now take the entry out again:

```
hostedit remove hostedit-try.test -e
```

### 3. Clean up

Delete `practice` and the `practice.hostedit-...bak` files next to it. To remove hostedit itself, run
`npm uninstall -g hostedit`, or delete the program if you downloaded it. Your hosts file stays as it is, and so do
its backups, the `hosts.hostedit-...bak` files in the folder that `hostedit path` shows.

### If something goes wrong

- **"EEXIST: file already exists"** when installing with npm: another npm package already has a command called `hed`
  or `hst`, and npm changed nothing. Uninstall that package, or use the program that needs no Node.js.
- **"running scripts is disabled on this system"** in PowerShell: type `hostedit.cmd` instead of `hostedit`, or `hed.cmd` instead of `hed`.
- **"libatomic.so.1: cannot open shared object file"** on Linux: the program needs one small system library.
  On Ubuntu or Debian, run `sudo apt install libatomic1`.
- **A command didn't work**: the error shows one to run instead, with your own options in it, ready to paste.
- **A name doesn't go where you expect**: `hostedit doctor api.test` looks for the reason.
- **"isn't allowed to change"**: add `-e`, or open the terminal as administrator.
- **The real file looks wrong**: `hostedit restore -e` undoes the last change.
- **Anything else**: please [open an issue](https://github.com/prodipdatta7/hostedit-cli/issues) with the command and what it printed.

## Use

```
hostedit add 127.0.0.1 api.test web.test -c "shop project"
hostedit set 10.0.0.5 api.test        # point it somewhere else
hostedit disable api.test             # comment it out
hostedit enable api.test              # and bring it back
hostedit note api.test "shop project" # put a note on an entry you already have
hostedit note api.test --clear        # and take it off
hostedit alias api.test api           # give an entry a short name of its own
hostedit remove api.test web.test
hostedit list                         # a table of every entry
hostedit list shop                    # only those with a matching name, alias, address, status or note
hostedit list --active --json         # without disabled ones, for scripts
hostedit check                        # broken, repeated or clashing lines
hostedit doctor api.test              # why a name doesn't go where you expect
hostedit backups
hostedit restore                      # undo the last change; again to redo it
hostedit restore 3                    # number 3 in the backups list
```

In a terminal, `list` draws a table:

```
┌────────┬───────────┬───────┬───────────┬─────────────────┬──────────────┬────────────┬──────────────┐
│ Status │ Host      │ Alias │ Address   │ Points to       │ Started at   │ Expires on │ Note         │
├────────┴───────────┴───────┴───────────┴─────────────────┴──────────────┴────────────┴──────────────┤
│ Your entries  ● 2 of 3 on                                                                           │
├────────┬───────────┬───────┬───────────┬─────────────────┬──────────────┬────────────┬──────────────┤
│ ● on   │ api.test  │ api   │ 127.0.0.1 │ ⌂ this computer │ today 10:30  │ in 3 days  │ shop project │
│ ● on   │ db.test   │ –     │ 10.0.0.5  │ ↔ local network │ 20 Dec 16:00 │ –          │ –            │
│ ○ off  │ old.test  │ –     │ 10.0.0.7  │ ↔ local network │ –            │ –          │ –            │
├────────┴───────────┴───────┴───────────┴─────────────────┴──────────────┴────────────┴──────────────┤
│ Project blog  ● on                                                                                  │
├────────┬───────────┬───────┬───────────┬─────────────────┬──────────────┬────────────┬──────────────┤
│ ● on   │ blog.test │ –     │ 127.0.0.1 │ ⌂ this computer │ today 08:30  │ –          │ –            │
└────────┴───────────┴───────┴───────────┴─────────────────┴──────────────┴────────────┴──────────────┘
3 active  •  1 disabled  •  last backup 5 minutes ago
```

Your own entries come first, then each profile and project. The color of an address says where it leads.
In a narrow window some columns are left out, and a line below says which. Piped to another program,
it prints plain lines. `NO_COLOR=1` turns colors off.

"Started at" is when hostedit last turned the entry on or changed its address, so it's empty for entries made by hand.
hostedit keeps it in the entry's comment, such as `# (since 2026-12-25 10:30Z)`.

A note belongs to its line, so names that share a line share the note.
`add` never moves a name that already points elsewhere. `set` does.
`hostedit --help` lists every option and exit code.
For scripts, add `--json`: [docs/json.md](docs/json.md) describes what you get.

## Look through the entries and switch them

Type `hostedit` (or `hed`) on its own in a terminal:

| Key | What it does |
| --- | --- |
| ↑ ↓, Page Up, Page Down, Home, End | Move |
| Space | Turn the entry on or off |
| Letters and digits | Show only the entries that contain them; Backspace and Esc undo that |
| Enter | Save. It shows the change and asks first |
| Esc, Ctrl+C | Leave without saving |

## Turn an entry off by itself

```
hostedit add 127.0.0.1 api.test --for 2h            # or 30m, 7d, 2w
hostedit enable api.test --until 2027-01-15         # to the end of that day
hostedit enable api.test --until "2027-01-15 18:00"
hostedit enable api.test --until never              # keep it on after all
```

When the time is up, the entry is turned off, not deleted: `hostedit enable api.test` brings it back.
If the computer is off or asleep then, it happens soon after it's back on. Restart the browser if it still goes to the old place.

This needs administrator rights, because hostedit sets a timer in the system's own scheduler: Task Scheduler on Windows,
launchd on macOS and systemd on Linux. macOS may tell you that a background item was added.

- The timer runs a small script and never hostedit itself. The script is in a folder that only administrators can change:
  `C:\Program Files\hostedit-timer`, `/Library/Application Support/hostedit` or `/var/lib/hostedit`.
  If others could change it there, no timer is set and hostedit says so.
- All the script can do is turn off entries that have an end time. It makes a backup first.
- The timer and the script go away with the last end time. Without `--for` or `--until` they're never there.
- On Linux without systemd, and with `--file`, nothing turns the entry off. `list` and `check` say when its time is up.

## Use a short name or a note instead of the host

Wherever a command takes an entry you already have, you can give its host, its alias or its note:

```
hostedit alias shop.dev.example.test shop     # once
hostedit disable shop                         # by alias
hostedit set 10.0.0.5 shop
hostedit disable "shop project"               # by note, whole and in quotes
hostedit alias shop --clear                   # take the alias off
hostedit add 127.0.0.1 api.test --alias api   # or give one right away
```

- **An alias is unique.** hostedit refuses one that's taken, or that is a host in the file.
  The same host in two profiles can have two, such as `shop-local` and `shop-staging`.
- **A note can repeat.** If several entries have it, hostedit lists them and changes nothing.
- A host means that name alone. An alias or a note means everything on its line.
- If a word could be more than one of these, the host wins, then the alias.

The alias is kept at the start of the entry's comment, as in `127.0.0.1 api.test # @api shop project`.
Type it without the `@`, which has a meaning of its own in PowerShell.

## Switch between sets of entries

A profile is a named set of entries that you switch on and off together. The same name can be in several,
with a different address in each. Here `api.test` is on this computer in one and on a staging server in the other:

```
hostedit add 127.0.0.1 api.test --profile local
hostedit add 10.0.0.5 api.test --profile staging

hostedit use staging                  # staging on, every other profile off
hostedit use local                    # and back
hostedit use --none                   # all profiles off
```

A new profile is off until you `use` it. Entries that are in no profile are never switched.

```
hostedit profile list                 # which profiles there are, and which is on
hostedit profile show staging         # what's in one
hostedit profile move local web.test  # put an entry you already have into a profile
hostedit profile delete staging       # delete a profile and its entries
```

`set`, `remove`, `disable`, `enable`, `note` and `alias` find the entry by themselves. If a name is in more than one place,
they ask you to add `--profile <name>`, or `--profile none` for the entry that is in no profile.

In the hosts file, a profile is a block between two comments. You can edit it by hand, as long as both stay:

```
# hostedit:profile staging
10.0.0.5 api.test
# hostedit:end
```

## Share a project's entries

Commit the entries a project needs with the project, so nobody has to copy them from a wiki.
Make the file once, in the project's folder, from a profile you have:

```
hostedit export shop
```

This makes a file named `.hostedit`. It's an ordinary hosts file with a name at the top, so you can write it by hand too:

```
# hostedit:project shop
127.0.0.1 shop.test api.shop.test
127.0.0.1 admin.shop.test # @admin the back office
```

Everyone who clones the project then runs, in its folder or one inside it:

```
hostedit apply                        # shows the change, asks, and adds the entries
hostedit unapply                      # takes them out again
```

Run `apply` again when the file has changed: entries that are gone from it go from your hosts file too.
Several projects can be applied at once. If one needs a name you already send elsewhere, it's refused and nothing changes.

**A project file can come from anyone, so look at what `apply` shows you.** It never touches `localhost` or your computer's
own name, and it warns about addresses on the internet, since whoever runs those gets what you send to these names.
Nothing is applied by itself when you clone, install or open a folder.

In a setup script, use `hostedit apply --check` to stop with exit code 1 if the entries aren't up to date. For example, in `package.json`:

```json
"scripts": { "predev": "hostedit apply --check" }
```

`hostedit apply --yes` agrees without asking, so use it only for projects you trust. It still refuses addresses on the
internet unless you add `--allow-public`.

## Complete commands with Tab

Set it up once, then press Tab to complete commands, options and the names in your hosts file.
This needs `hostedit` on your PATH, which the npm install does for you.

| Shell | What to do |
| --- | --- |
| PowerShell | Run `notepad $PROFILE` and add `hostedit completion powershell \| Out-String \| Invoke-Expression` |
| bash | Add `eval "$(hostedit completion bash)"` to `~/.bashrc` |
| zsh | Add `eval "$(hostedit completion zsh)"` to `~/.zshrc`, after `compinit` |
| fish | Run `hostedit completion fish > ~/.config/fish/conf.d/hostedit.fish` |

Then open a new terminal.

In PowerShell, Tab goes through the choices one by one. To see them all in a menu, add this line to `$PROFILE` too.
It changes Tab for every command, not only this one:

```
Set-PSReadLineKeyHandler -Key Tab -Function MenuComplete
```

## Administrator rights

Reading needs none. Changing the real file does, so either use a terminal opened as administrator or add `-e`:

```
hostedit add 127.0.0.1 api.test -e
```

On Windows this opens the administrator prompt (look for a flashing shield in the taskbar if you don't see it).
On macOS and Linux it uses `sudo`. The change is shown before you're asked, and the elevated run stops
if the file is no longer the one you were shown. Set `HOSTEDIT_ELEVATE=1` to make `-e` the default.

Without `-e`, hostedit shows the change and asks whether to run it with administrator rights. Press Enter for yes.
Scripts are never asked, and neither are you with `HOSTEDIT_ELEVATE=0`.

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
| `src/entries.ts` | Finding an entry by alias or note, and editing it, as pure functions |
| `src/profiles.ts` | Profiles, as pure functions |
| `src/store.ts` | Read, lock, back up, write, verify |
| `src/platform.ts` | Where the file is, and administrator rights |
| `src/validate.ts` | Names, addresses, comments |
| `src/table.ts` | The table |
| `src/doctor.ts` | The checks behind `doctor` |
| `src/completion.ts` | Tab completion for each shell |
| `src/suggest.ts` | Guesses what a mistyped word was meant to be |
| `src/explain.ts` | Lays out errors, with a command to run instead |
| `src/cli.ts` | Commands and output |
| `scripts/standalone.mjs` | Builds and packs the standalone program |
| `scripts/ci-real-hosts.mjs` | A test on the real hosts file, for throwaway CI machines only |
