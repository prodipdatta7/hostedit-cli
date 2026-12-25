/**
 * The system timer that turns off entries whose time is up.
 *
 * It runs with administrator rights and without anyone watching, so:
 *  - it runs one small script and the system's own tools, never hostedit or
 *    Node.js, which may sit in a folder that any program of the user can change;
 *  - the script is in a folder that only administrators can change, and that is
 *    checked before the timer is set;
 *  - nothing from the command line or the hosts file is put into the script;
 *  - all the script can do is comment out lines that carry an end time.
 *
 * It's only there while an entry has an end time. The script takes the timer
 * and itself away once there is none left.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { dirname, join, win32 } from "node:path";
import { timesOf,          } from "./document.js";
import { CliError, EXIT } from "./errors.js";
import { systemRoot, TIMER_FAILED } from "./platform.js";

const NAME = "hostedit-expire";
const LABEL = "io.github.hostedit.expire";
/** Task Scheduler takes 48 triggers at most. Later ones are set when an earlier one is gone, or found by the daily run. */
const MOST_TRIGGERS = 40;

/** The end times of the entries in use, soonest first. */
export function deadlines(doc     )         {
  const times = new Set(doc.lines.flatMap((l) => (l.kind === "entry" ? (timesOf(l).until?.getTime() ?? []) : [])));
  return [...times].sort((a, b) => a - b).map((t) => new Date(t));
}

const DIGIT = "[0-9]";
const TIME = `${DIGIT.repeat(4)}-${DIGIT.repeat(2)}-${DIGIT.repeat(2)} ${DIGIT.repeat(2)}:${DIGIT.repeat(2)}Z`;

/** Shared by Linux and macOS. `folder` and `remove` are fixed texts from this file. */
const shellScript = (folder        , remove        )         => `#!/bin/sh
# Turns off the entries in the hosts file whose time is up, by commenting them out.
# hostedit put this here for "--for" and "--until". It goes away with the last end time.
PATH=/usr/bin:/bin:/usr/sbin:/sbin
LC_ALL=C
export PATH LC_ALL
umask 022
hosts=/etc/hosts
folder='${folder}'

main() {
  # The same lock that hostedit takes. One left by a program that is gone is cleared.
  lock="$hosts.hostedit.lock"
  tries=0
  until (set -C; echo $$ > "$lock") 2>/dev/null; do
    owner=$(cat "$lock" 2>/dev/null)
    case $owner in
      '' | *[!0-9]*) ;;
      *) kill -0 "$owner" 2>/dev/null || rm -f "$lock" ;;
    esac
    tries=$((tries + 1))
    [ "$tries" -le 60 ] || exit 1
    sleep 1
  done
  trap 'rm -f "$lock"' EXIT

  backup="$hosts.hostedit-$(date -u +%Y%m%dT%H%M%S)000Z.bak"
  while [ -e "$backup" ]; do
    sleep 1
    backup="$hosts.hostedit-$(date -u +%Y%m%dT%H%M%S)000Z.bak"
  done
  cat "$hosts" > "$backup" || exit 1
  end=0
  [ -n "$(tail -c 1 "$backup")" ] || end=1

  awk -v now="$(date -u '+%Y-%m-%d %H:%MZ')" -v end="$end" '
    BEGIN {
      time = "${TIME}"
      ends = "^[ \\t]*[^# \\t][^#]*#[ \\t]*(@[A-Za-z0-9][A-Za-z0-9_-]*[ \\t]+)?[(](since " time ", )?until " time "[)]"
    }
    {
      line = $0
      if (match(line, ends) && substr(line, RLENGTH + 1, 1) ~ /^[ \\t\\r]?$/) {
        if (substr(line, RLENGTH - 17, 17) <= now) line = "# " line
        else pending = 1
      }
      printf "%s%s", (NR > 1 ? "\\n" : ""), line
    }
    END {
      if (NR > 0 && end) printf "\\n"
      exit pending ? 0 : 3
    }
  ' "$backup" > "$folder/next"
  pending=$?
  if [ "$pending" -ne 0 ] && [ "$pending" -ne 3 ]; then
    rm -f "$backup"
    exit 1
  fi

  if cmp -s "$folder/next" "$hosts"; then
    rm -f "$backup"
  else
    # In place, as hostedit does, to keep the permissions and links of the file.
    cat "$folder/next" > "$hosts"
    if ! cmp -s "$folder/next" "$hosts"; then
      cat "$backup" > "$hosts"
      exit 1
    fi
  fi
  rm -f "$folder/next"
  [ "$pending" -eq 0 ] && exit 0

${remove}
}

main
exit
`;

const LINUX = { folder: "/var/lib/hostedit", units: "/etc/systemd/system" };
const MAC = { folder: "/Library/Application Support/hostedit", plist: `/Library/LaunchDaemons/${LABEL}.plist` };

export const linuxScript = shellScript(
  LINUX.folder,
  `  # No end time is left, so the timer isn't needed.
  systemctl disable --now ${NAME}.timer
  rm -f ${LINUX.units}/${NAME}.timer ${LINUX.units}/${NAME}.service
  systemctl daemon-reload
  rm -rf ${LINUX.folder}`,
);

export const macScript = shellScript(
  MAC.folder,
  `  # No end time is left, so the timer isn't needed. The last command also ends this script.
  rm -f ${MAC.plist}
  rm -rf '${MAC.folder}'
  launchctl bootout system/${LABEL}`,
);

const LINUX_SERVICE = `[Unit]
Description=Turn off hosts entries whose time is up (hostedit)

[Service]
Type=oneshot
ExecStart=/bin/sh ${LINUX.folder}/expire.sh
PrivateNetwork=yes
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
`;

const utc = (d      )         => d.toISOString().slice(0, 19);

export const linuxTimer = (times                 )         => `[Unit]
Description=Turn off hosts entries whose time is up (hostedit)

[Timer]
${times.map((t) => `OnCalendar=${utc(t).replace("T", " ")} UTC`).join("\n")}
OnCalendar=daily
AccuracySec=1s
Persistent=true

[Install]
WantedBy=timers.target
`;

/** launchd only knows local times without a year, so there's an hourly run as well. */
export const macPlist = (times                 )         => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${MAC.folder}/expire.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>3600</integer>
  <key>StartCalendarInterval</key><array>
${times.map((t) => `    <dict><key>Month</key><integer>${t.getMonth() + 1}</integer><key>Day</key><integer>${t.getDate()}</integer><key>Hour</key><integer>${t.getHours()}</integer><key>Minute</key><integer>${t.getMinutes()}</integer></dict>`).join("\n")}
  </array>
</dict>
</plist>
`;

/** Plain ASCII, as Windows PowerShell reads a script without a byte-order mark in the system's own encoding. */
export const windowsScript = `# Turns off the entries in the hosts file whose time is up, by commenting them out.
# hostedit put this here for "--for" and "--until". It goes away with the last end time.
$ErrorActionPreference = 'Stop'
$folder = [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFiles'), 'hostedit-timer')
$base = [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters', 'DataBasePath', $null)
if (-not $base) { $base = [IO.Path]::Combine([Environment]::SystemDirectory, 'drivers\\etc') }
$hosts = [IO.Path]::Combine($base, 'hosts')

function Write-Hosts([byte[]] $bytes) {
  # In place, as hostedit does, to keep the permissions of the file.
  $file = [IO.File]::Open($hosts, 'Open', 'ReadWrite', 'Read')
  try { $file.Write($bytes, 0, $bytes.Length); $file.SetLength($bytes.Length); $file.Flush($true) } finally { $file.Dispose() }
}

# The same lock that hostedit takes. One left by a program that is gone is cleared.
$lock = "$hosts.hostedit.lock"
for ($tries = 0; ; $tries++) {
  try {
    $file = [IO.File]::Open($lock, 'CreateNew', 'Write', 'Read')
    $id = [Text.Encoding]::ASCII.GetBytes([string] $PID)
    $file.Write($id, 0, $id.Length)
    $file.Dispose()
    break
  } catch {
    if ($tries -ge 60) { exit 1 }
    try {
      $owner = 0
      if ([int]::TryParse([IO.File]::ReadAllText($lock), [ref] $owner)) {
        try { $null = [Diagnostics.Process]::GetProcessById($owner) } catch [ArgumentException] { [IO.File]::Delete($lock) }
      }
    } catch { }
    [Threading.Thread]::Sleep(1000)
  }
}

try {
  # One character for each byte, so that nothing else in the file changes.
  $latin1 = [Text.Encoding]::GetEncoding(28591)
  $before = [IO.File]::ReadAllBytes($hosts)
  $now = [DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm', [Globalization.CultureInfo]::InvariantCulture) + 'Z'
  $time = '${TIME}'
  $ends = '(?m)^[ \\t]*[^#\\s][^#\\r\\n]*#[ \\t]*(?:@[A-Za-z0-9][A-Za-z0-9_-]*[ \\t]+)?\\((?:since ' + $time + ', )?until (' + $time + ')\\)(?=[ \\t\\r\\n]|\\z)'
  $script:pending = $false
  $text = [regex]::Replace($latin1.GetString($before), $ends, [Text.RegularExpressions.MatchEvaluator] {
    param($found)
    if ([string]::CompareOrdinal($found.Groups[1].Value, $now) -le 0) { return '# ' + $found.Value }
    $script:pending = $true
    return $found.Value
  })
  $after = $latin1.GetBytes($text)

  if ($after.Length -ne $before.Length) {
    do {
      $backup = $hosts + '.hostedit-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfff', [Globalization.CultureInfo]::InvariantCulture) + 'Z.bak'
    } while ([IO.File]::Exists($backup))
    [IO.File]::WriteAllBytes($backup, $before)
    try {
      Write-Hosts $after
      if ($latin1.GetString([IO.File]::ReadAllBytes($hosts)) -cne $text) { throw 'the file read back differently' }
    } catch {
      Write-Hosts $before
      throw
    }
  }

  if (-not $script:pending) {
    # No end time is left, so the timer isn't needed.
    & ([IO.Path]::Combine([Environment]::SystemDirectory, 'schtasks.exe')) /Delete /TN ${NAME} /F | Out-Null
    [IO.Directory]::Delete($folder, $true)
  }
} finally {
  [IO.File]::Delete($lock)
}
`;

const PLACEHOLDER = "POWERSHELL";
export const windowsTask = (times                 , now      )         => `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Turns off hosts entries whose time is up (hostedit)</Description></RegistrationInfo>
  <Triggers>
${times.slice(0, MOST_TRIGGERS).map((t) => `    <TimeTrigger><StartBoundary>${utc(new Date(t.getTime() + 1000))}Z</StartBoundary></TimeTrigger>`).join("\n")}
    <BootTrigger />
    <CalendarTrigger><StartBoundary>${utc(now)}Z</StartBoundary><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>Queue</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT10M</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author"><Exec><Command>${PLACEHOLDER}</Command><Arguments>-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "FOLDER\\expire.ps1"</Arguments></Exec></Actions>
</Task>
`;

const base64 = (text        )         => Buffer.from(text, "utf8").toString("base64");

/**
 * Folders come from Windows itself and not from variables, which a user can change.
 * SIDs: S-1-5-18 is the system, S-1-5-32-544 administrators, S-1-5-32-545 users, and the long one is Windows' installer.
 * The script and the task come in as two lines of base64, as a command line is too short for them.
 */
export const WINDOWS_INSTALL = `$ErrorActionPreference = 'Stop'
$given = [Console]::In.ReadToEnd().Split([char] 10)
$system = [Environment]::SystemDirectory
$folder = [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFiles'), 'hostedit-timer')
$trusted = 'S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
$sid = [Security.Principal.SecurityIdentifier]
function Get-Sid($id) { $id.Translate($sid).Value }
# Write, append, delete, delete inside, change permissions and take ownership, and their general forms.
$change = 0x2 -bor 0x4 -bor 0x40 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x10000000 -bor 0x40000000
function Assert-Safe($path, $acl) {
  if ($trusted -notcontains $acl.GetOwner($sid).Value) { throw "$path belongs to someone who isn't an administrator" }
  foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
    if ($rule.AccessControlType -ne 'Allow' -or $rule.PropagationFlags -band 2) { continue }
    if ($trusted -notcontains $rule.IdentityReference.Value -and ([int] $rule.FileSystemRights -band $change)) { throw "$path can be changed by others than administrators" }
  }
}
try {
  $parent = [IO.DirectoryInfo] [IO.Path]::GetDirectoryName($folder)
  Assert-Safe $parent.FullName $parent.GetAccessControl()
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetSecurityDescriptorSddlForm('O:BAG:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)')
  $made = [IO.Directory]::CreateDirectory($folder)
  if ($made.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$folder is a link" }
  $made.SetAccessControl($acl)
  Assert-Safe $folder ([IO.DirectoryInfo] $folder).GetAccessControl()
  $script = [IO.Path]::Combine($folder, 'expire.ps1')
  $task = [IO.Path]::Combine($folder, 'task.xml')
  foreach ($old in $script, $task) { [IO.File]::Delete($old) }
  [IO.File]::WriteAllBytes($script, [Convert]::FromBase64String($given[0]))
  $xml = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($given[1]))
  $xml = $xml.Replace('${PLACEHOLDER}', [IO.Path]::Combine($system, 'WindowsPowerShell\\v1.0\\powershell.exe')).Replace('FOLDER', $folder)
  [IO.File]::WriteAllText($task, $xml, [Text.Encoding]::Unicode)
  foreach ($file in $script, $task) { Assert-Safe $file ([IO.FileInfo] $file).GetAccessControl() }
  $said = & ([IO.Path]::Combine($system, 'schtasks.exe')) /Create /TN ${NAME} /XML $task /F 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Task Scheduler refused it: $said" }
  if ($given[2] -eq 'now') { $null = & ([IO.Path]::Combine($system, 'schtasks.exe')) /Run /TN ${NAME} }
} catch {
  [Console]::Error.Write($_.Exception.Message)
  exit 1
}
`;

const WINDOWS_REMOVE = `$folder = [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFiles'), 'hostedit-timer')
if ([IO.Directory]::Exists($folder)) {
  $null = & ([IO.Path]::Combine([Environment]::SystemDirectory, 'schtasks.exe')) /Delete /TN ${NAME} /F 2>&1
  [IO.Directory]::Delete($folder, $true)
}
`;

function run(program        , args          , must = true)       {
  const r = spawnSync(program, args, { encoding: "utf8", windowsHide: true, env: { ...process.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } });
  if (must && (r.error || r.status !== 0)) throw new Error(r.error?.message ?? (r.stderr.trim() || `${program} failed`));
}
const powershell = (script        , input = "")       => {
  const program = win32.join(systemRoot(process.env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const r = spawnSync(program, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", windowsHide: true, input });
  if (r.error || r.status !== 0) throw new Error(r.error?.message ?? (r.stderr.trim() || "PowerShell failed"));
};

/** Refuses a place where anyone but root could swap the script, at any level above it. */
export function assertRootOnly(path        , stat                                                                             = fs.lstatSync)       {
  for (let at = path; ; at = dirname(at)) {
    const s = stat(at);
    if (s.isSymbolicLink()) throw new Error(`${at} is a link`);
    if (s.uid !== 0) throw new Error(`${at} doesn't belong to root`);
    if (s.mode & 0o022) throw new Error(`${at} can be changed by others than root`);
    if (at === dirname(at)) return;
  }
}

function write(path        , text        )       {
  fs.rmSync(path, { force: true });
  fs.writeFileSync(path, text, { flag: "wx", mode: 0o644 });
  assertRootOnly(path);
}
function folderFor(path        )       {
  assertRootOnly(dirname(path));
  fs.mkdirSync(path, { recursive: true, mode: 0o755 });
  assertRootOnly(path);
}

/** Why entries can't turn off by themselves here, or null when they can. */
export function unavailable(platform                  = process.platform)                {
  if (platform === "win32" || platform === "darwin") return null;
  return platform === "linux" && fs.existsSync("/run/systemd/system") ? null : "this system has no systemd";
}

/** Makes the timer fit these end times, or takes it away when there are none. Needs administrator rights. */
export function sync(times                 , now      , platform                  = process.platform)       {
  if (unavailable(platform) !== null) return;
  try {
    const overdue = times.some((t) => t <= now);
    if (platform === "win32") {
      return times.length > 0 ? powershell(WINDOWS_INSTALL, [base64(windowsScript), base64(windowsTask(times, now)), overdue ? "now" : ""].join("\n")) : powershell(WINDOWS_REMOVE);
    }
    if (platform === "darwin") {
      run("/bin/launchctl", ["bootout", `system/${LABEL}`], false);
      if (times.length === 0) {
        fs.rmSync(MAC.plist, { force: true });
        fs.rmSync(MAC.folder, { recursive: true, force: true });
        return;
      }
      folderFor(MAC.folder);
      write(join(MAC.folder, "expire.sh"), macScript);
      write(MAC.plist, macPlist(times));
      return run("/bin/launchctl", ["bootstrap", "system", MAC.plist]);
    }
    const units = [`${NAME}.timer`, `${NAME}.service`].map((n) => join(LINUX.units, n))                    ;
    if (times.length === 0) {
      if (!units.some((u) => fs.existsSync(u)) && !fs.existsSync(LINUX.folder)) return;
      run("systemctl", ["disable", "--now", `${NAME}.timer`], false);
      for (const u of units) fs.rmSync(u, { force: true });
      fs.rmSync(LINUX.folder, { recursive: true, force: true });
      return run("systemctl", ["daemon-reload"]);
    }
    folderFor(LINUX.folder);
    write(join(LINUX.folder, "expire.sh"), linuxScript);
    write(units[1], LINUX_SERVICE);
    write(units[0], linuxTimer(times));
    run("systemctl", ["daemon-reload"]);
    run("systemctl", ["enable", `${NAME}.timer`]);
    run("systemctl", ["restart", `${NAME}.timer`]);
    if (overdue) run("systemctl", ["start", "--no-block", `${NAME}.service`]);
  } catch (e) {
    throw new CliError(`${TIMER_FAILED}\n${(e         ).message}`, EXIT.timer);
  }
}

/** Whether this process may set the timer. */
export function hasRights(platform                  = process.platform)          {
  if (platform !== "win32") return process.getuid?.() === 0;
  // The high and system integrity levels.
  const r = spawnSync(win32.join(systemRoot(process.env), "System32", "whoami.exe"), ["/groups"], { encoding: "utf8", windowsHide: true });
  return /S-1-16-(12288|16384)\b/.test(r.stdout ?? "");
}
