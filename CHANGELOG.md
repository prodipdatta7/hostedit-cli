# Changelog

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
