# Changelog

## 0.10.0

- `list` has a new look: a part for each profile and project, a color for each kind of destination, and columns for the
  alias, when an entry was turned on and when it ends. The line number is gone from the table; `--json` still has it.
- `--for 2h` and `--until 2027-01-15` turn an entry off by itself, with `add`, `set` and `enable`. This sets a timer in the
  system's scheduler, which runs a small script that only administrators can change. It goes away with the last end time.
- `hostedit` on its own in a terminal opens a live view: arrow keys to move, typing to filter, Space to turn entries on
  or off, and Enter to save after a look at the change. In scripts it still prints the help.
- hostedit now notes in an entry's comment when it was turned on, such as `# (since 2026-12-25 10:30Z)`.
- With `--json`, `list` has `startedAt` and `expiresAt`. The new exit code 5 means the change was made, but the timer
  couldn't be set.
- Many hostedit commands running at the same moment no longer make one give up with "the file changed" (exit code 4).

The programs that run without Node.js are attached too. **They're still a preview and aren't signed**, so Windows and
macOS may warn about them or block them. On Linux they need `libatomic`: `sudo apt install libatomic1` on Ubuntu or Debian.

## 0.9.0

- Project files: commit a `.hostedit` file with the hosts entries a project needs, and everyone else runs `hostedit apply`.
  It shows the change and asks first. `hostedit unapply` takes the entries out again.
- `hostedit export <profile>` makes that file from a profile you have.
- `hostedit apply --check` changes nothing and exits 1 if the entries aren't up to date, for setup scripts.
- A project file is never trusted: names your computer relies on are refused, addresses on the internet are pointed out and
  need a typed yes, and what gets written is exactly what you agreed to.
- `list` shows which project an entry is from, and `doctor` says when a missing name is in the project's file.

The programs that run without Node.js are attached too. **They're still a preview and aren't signed**, so Windows and
macOS may warn about them or block them. On Linux they need `libatomic`: `sudo apt install libatomic1` on Ubuntu or Debian.

## 0.8.0

- Errors are laid out in layers: what went wrong, the change you asked for, and the command to run instead.
  For example, `hostedit enable api.test` without the rights for it now shows `hostedit enable api.test -e`, ready to paste.
- The suggested command is your own with the fix in it: a mistyped command, option, profile, host or alias, options that
  were missing, or arguments in the wrong order. Your other options stay.
- An unfinished command, such as `hostedit enable`, shows how it's written and examples with your own entries.
- At a terminal, a change that needs administrator rights asks "Run it with administrator rights now? [Y/n]", so Enter is
  enough. Scripts are never asked, and `HOSTEDIT_ELEVATE=0` turns the question off.
- With `--json`, errors have the commands in `suggestions`.
- The README shows how to make Tab open a menu of choices in PowerShell.

The programs that run without Node.js are attached too. **They're still a preview and aren't signed**, so Windows and
macOS may warn about them or block them. On Linux they need `libatomic`: `sudo apt install libatomic1` on Ubuntu or Debian.

## 0.7.0

- `hed` and `hst` are shorter names for `hostedit`, which keeps working. Both downloads have them, and Tab completion covers them.
- To complete the short names too, set completion up again in fish, as its file moved to `~/.config/fish/conf.d`.
  Delete the old `~/.config/fish/completions/hostedit.fish`. Other shells need only a new terminal.

The programs that run without Node.js are attached too. **They're still a preview and aren't signed**, so Windows and
macOS may warn about them or block them. On Linux they need `libatomic`: `sudo apt install libatomic1` on Ubuntu or Debian.

## 0.6.0

- Aliases: `hostedit alias api.example.test api` gives an entry a short name of its own, and `add` takes `--alias`.
- `remove`, `disable`, `enable`, `set`, `note`, `doctor` and `profile move` take a host, an alias or a whole note.
  Notes can repeat. If several entries have the note you give, hostedit lists them and changes nothing.
- `list` shows aliases, Tab completes them, and `check` finds repeated ones.
- An existing comment that starts with a word like `@john` now counts as an alias, and a new note can't start that way.
- An older hostedit shows an alias as part of the note, and loses it if you change the note there.

The programs that run without Node.js are attached too. **They're still a preview and aren't signed**, so Windows and
macOS may warn about them or block them. On Linux they need `libatomic`: `sudo apt install libatomic1` on Ubuntu or Debian.

## 0.5.0

- Profiles: keep sets of entries, such as local and staging, and switch between them with `hostedit use <profile>`.
  The README shows how. They're stored in the hosts file itself, so backups and `restore` cover them.
- `hostedit profile list`, `show`, `move` and `delete`, and `--profile` on `add`, `set`, `remove`, `disable`, `enable` and `note`.
- `list` shows each entry's profile, `check` finds damaged ones, and `doctor` says when an entry's profile is off.

The programs that run without Node.js are attached too. **They're still a preview and aren't signed**, so Windows and
macOS may warn about them or block them. On Linux they need `libatomic`: `sudo apt install libatomic1` on Ubuntu or Debian.

## 0.4.0

- `hostedit note <host> <text>` puts a note on an entry you already have, also a disabled one. `--clear` takes it off.
- `add` no longer ignores the note when the entry is already there, and `--note` works as well as `-c`.
- `hostedit doctor <host>` finds out why a name doesn't go where you expect. It changes nothing.
- `--json` works for changes, `path` and errors too. The format is described in `docs/json.md`.
- A mistyped command or option gets a suggestion, such as: Did you mean "add"?
- `hostedit completion <shell>` sets up Tab completion for bash, zsh, fish and PowerShell.

The programs that run without Node.js are attached too. **They're still a preview and aren't signed**, so Windows and
macOS may warn about them or block them. On Linux they need `libatomic`: `sudo apt install libatomic1` on Ubuntu or Debian.

## 0.3.0-preview.1

A preview of hostedit as a single program that doesn't need Node.js. It works the same as 0.2.1.

- Pick the file for your system: `windows`, `macos` or `linux`, then `arm64` for ARM and Apple silicon, or `x64` for the rest.
- Unpack it and run `hostedit` in a terminal. It has no window, so double-clicking it does nothing useful.
- **These programs aren't signed yet.** Windows and macOS may warn about them or block them, and the Windows
  administrator prompt will say the publisher is unknown. Check your download against `SHA256SUMS`.
- The Linux programs are tested on Ubuntu. Alpine isn't supported.
- On Linux, if it says `libatomic.so.1` is missing, install that library first. On Ubuntu or Debian: `sudo apt install libatomic1`.
- If you already have Node.js, the npm version is much smaller. The README's install command still gets the latest full release.

## 0.2.1

- `hostedit list` no longer crashes when a very large hosts file is piped to another program.
- Showing a change is quick on very large files, such as restoring one block list over another.
- Added the MIT license.
- The install command now gets the latest release, not the newest code on `main`.

## 0.2.0

- `list` and `backups` draw a table in a terminal.
- `list` shows each entry's status and where it points, and can be filtered by text.
- Installs with one npm command.

## 0.1.0

- First version: `list`, `add`, `set`, `remove`, `disable`, `enable`, `check`, `backups`, `restore` and `path`,
  with a preview, a backup and an undo for every change.
