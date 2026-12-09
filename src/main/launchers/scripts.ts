import type { InstallKind } from '../../shared/api'
import { MIN_NODE_MAJOR, majorOf } from '../../shared/devtool'
import { type CommandLauncherConfig, DEVTOOL_PACKAGE, type DevtoolLauncherConfig, type LauncherConfig, NODE_RELEASE, launcherArguments, nodeChoice, portArguments } from './config'

/** Variable holding the script a launcher's login shell runs, so that no shell has to quote it. */
export const LAUNCH_VARIABLE = 'DEVTOOL_DESKTOP_LAUNCH'

/** Variable telling the launch script where to record its process group. */
export const PID_FILE_VARIABLE = 'DEVTOOL_DESKTOP_PID_FILE'

/** Variable giving the launch script the data folder of the application, resolved before the login shell starts. */
export const DATA_VARIABLE = 'DEVTOOL_DESKTOP_DATA'

/** Command given to a login shell: the same in every shell, it runs the launch script with `/bin/sh`. */
export const LOGIN_SHELL_COMMAND = `exec /bin/sh -c "$${LAUNCH_VARIABLE}"`

/**
 * Prints a mark of when a process started, empty when unknown: the start time in clock ticks on Linux, the
 * start date given by `ps` elsewhere. Two processes with the same pid have different marks.
 */
const MARKER_FUNCTION = `marker() {
  if [ -r "/proc/$1/stat" ]; then
    s=$(cat "/proc/$1/stat" 2>/dev/null) || return 0
    s=\${s##*")" }
    set -- $s
    printf '%s\\n' "\${20}"
  else
    set -- $(LC_ALL=C TZ=UTC ps -o lstart= -p "$1" 2>/dev/null)
    printf '%s\\n' "$*"
  fi
}`

/** Prints the process group of a process, empty when unknown. */
const GROUP_OF_FUNCTION = `group_of() {
  if [ -r "/proc/$1/stat" ]; then
    s=$(cat "/proc/$1/stat" 2>/dev/null) || return 0
    s=\${s##*")" }
    set -- $s
    printf '%s\\n' "$3"
  else
    set -- $(ps -o pgid= -p "$1" 2>/dev/null)
    printf '%s\\n' "$1"
  fi
}`

/**
 * Tells whether the process group of a pid file runs and is the one the file recorded: a group whose leader
 * started at another time is another group that reused the number. Groups 0 and 1, which stand for the caller's group
 * and for every process, and numbers longer than a pid, are never valid. Sets g (group) and t (start, epoch seconds).
 */
const GROUP_ALIVE_FUNCTION = `group_alive() {
  g= t= m=
  [ -f "$1" ] || return 1
  { IFS= read -r g; IFS= read -r t; IFS= read -r m; } <"$1" 2>/dev/null
  case $g in ''|*[!0-9]*|0*|1|????????*) return 1 ;; esac
  kill -0 -"$g" 2>/dev/null || return 1
  [ -n "$m" ] || return 0
  c=$(marker "$g")
  [ -z "$c" ] || [ "$c" = "$m" ]
}`

/**
 * Sets `u` to the login shell of the user, replaced by `/bin/sh` when it may not run a command as a login shell the
 * POSIX way, such as csh or nushell.
 */
const LOGIN_SHELL_LINES = [
  'u=${SHELL:-}',
  '[ -x "$u" ] || u=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7)',
  '[ -x "$u" ] || u=/bin/sh',
  'case ${u##*/} in sh|bash|zsh|dash|ksh|mksh|ash|fish) ;; *) u=/bin/sh ;; esac'
].join('\n')

/**
 * Quotes a text for a POSIX shell, whatever it holds.
 * @param value The text.
 * @returns The text between single quotes, each single quote written `'\''`.
 */
export function shellQuote (value: string): string {
  return `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

/**
 * Writes a folder for a POSIX shell, `~` standing for the home folder.
 * @param folder The folder.
 * @returns The quoted folder, `~` and `~/` replaced by `"$HOME"`.
 */
export function folderExpression (folder: string): string {
  if (folder === '~') {
    return '"$HOME"'
  }
  if (folder.startsWith('~/')) {
    return `"$HOME"/${shellQuote(folder.slice(2))}`
  }
  return shellQuote(folder)
}

/**
 * Writes the line setting the state folder of the application in a script.
 * @param stateFolder The folder, null to resolve it in the shell from `XDG_STATE_HOME` like the application does.
 * @returns The lines setting `d`.
 */
function stateFolderLines (stateFolder: string | null): string {
  if (stateFolder !== null) {
    return `d=${shellQuote(stateFolder)}`
  }
  return [
    's=${XDG_STATE_HOME:-}',
    'case $s in /*) ;; *) s=$HOME/.local/state ;; esac',
    'd=$s/appsys/devtool-desktop'
  ].join('\n')
}

/** Folders of the versions the application installs, in its data folder. */
const INSTALL_FOLDERS: Record<InstallKind, string> = { devtool: 'devtools', node: 'node' }

/** Variable of a script holding the folder of the versions of each kind. */
const INSTALL_VARIABLES: Record<InstallKind, string> = { devtool: 'i', node: 'j' }

/**
 * Writes the lines setting the data folder of the application in a script.
 * @param dataFolder The folder, null to resolve it in the shell from `XDG_DATA_HOME` like the application does.
 * @returns The lines setting `a`.
 */
function dataFolderLines (dataFolder: string | null): string {
  if (dataFolder !== null) {
    return `a=${shellQuote(dataFolder)}`
  }
  return ['x=${XDG_DATA_HOME:-}', 'case $x in /*) ;; *) x=$HOME/.local/share ;; esac', 'a=$x/appsys/devtool-desktop'].join('\n')
}

/**
 * Writes the lines setting the folders of the versions the application installs in a script.
 * @param dataFolder The data folder of the application, null to resolve it in the shell from `XDG_DATA_HOME` like the
 * application does.
 * @returns The lines setting `i`, the folder of the versions of the devtool, and `j`, that of the releases of Node.js.
 */
function installFoldersLines (dataFolder: string | null): string {
  return [dataFolderLines(dataFolder), `i=$a/${INSTALL_FOLDERS.devtool}`, `j=$a/${INSTALL_FOLDERS.node}`].join('\n')
}

/**
 * Writes the script starting a launcher in the process group it leads: unless the group recorded in the file named by
 * `PID_FILE_VARIABLE` still runs, it records its own group there, then becomes the login shell given as first
 * argument, which runs the script held by `LAUNCH_VARIABLE`. The group is recorded before the login profile runs, so
 * that a profile that never ends can still be stopped.
 * @returns The POSIX shell script.
 */
export function sessionScript (): string {
  return [
    `f=$${PID_FILE_VARIABLE}`,
    `unset ${PID_FILE_VARIABLE}`,
    '[ -n "$f" ] || exit 1',
    MARKER_FUNCTION,
    GROUP_OF_FUNCTION,
    GROUP_ALIVE_FUNCTION,
    'if group_alive "$f"; then echo "Already running, process group $g." >&2; exit 0; fi',
    'g=$(group_of $$)',
    '[ -n "$g" ] || g=$$',
    '(umask 077 && printf \'%s\\n%s\\n%s\\n\' "$g" "$(date +%s)" "$(marker "$g")" >"$f.tmp") && mv -f "$f.tmp" "$f" || exit 1',
    `exec "$1" -l -c ${shellQuote(LOGIN_SHELL_COMMAND)}`
  ].join('\n')
}

/** Age, in minutes, after which a folder left by an interrupted install or removal is deleted. */
const LEFTOVER_MINUTES = 1440

/** Address of the releases of Node.js. */
const NODE_DIST_URL = 'https://nodejs.org/dist'

/** Message telling which Node.js the devtool needs. */
const NODE_NEEDED = `Node.js ${MIN_NODE_MAJOR} or later is needed to run the devtool`

/** Deletes, in the folder given, what interrupted installs and removals left more than a day ago. */
const SWEEP_FUNCTION = `sweep() {
  find "$1" -maxdepth 1 \\( -name '.*.install.*' -o -name '.*.remove.*' \\) -mmin +${LEFTOVER_MINUTES} -exec rm -rf {} + 2>/dev/null
}`

/**
 * Downloads an address to a file with curl, else wget under timeout, a transfer that stalls for a minute or lasts more
 * than ten minutes failing; without either, the download fails. GNU timeout runs wget in the process group of the
 * launcher only with `--foreground`, which busybox timeout, already running it there, does not know.
 */
const FETCH_FUNCTION = `fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 2 --connect-timeout 30 --speed-limit 1024 --speed-time 60 --max-time 600 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1 && timeout --foreground 1 true >/dev/null 2>&1; then timeout --foreground 600 wget -q -T 60 -t 2 -O "$2" "$1"
  elif command -v wget >/dev/null 2>&1 && timeout 1 true >/dev/null 2>&1; then timeout 600 wget -q -T 60 -t 2 -O "$2" "$1"
  else echo "curl, or wget with timeout, is needed to download Node.js." >&2; return 1; fi
}`

/**
 * Installs the release `$r` of Node.js in `$j/$r` from nodejs.org: the archive of this system is checked against the
 * checksums of the release, unpacked in a folder of its own, then renamed, so that an interrupted or failed install never
 * leaves the release installed.
 */
const INSTALL_NODE_FUNCTION = `install_node() {
  case $(uname -s) in Darwin) o=darwin ;; Linux) o=linux ;; *) echo "Node.js cannot be installed on $(uname -s): choose another Node.js in the settings." >&2; return 1 ;; esac
  case $(uname -m) in x86_64|amd64) c=x64 ;; arm64|aarch64) c=arm64 ;; *) echo "Node.js cannot be installed on $(uname -m): choose another Node.js in the settings." >&2; return 1 ;; esac
  if [ "$o" = linux ] && ls /lib/ld-musl-* >/dev/null 2>&1; then echo "nodejs.org has no Node.js for this musl system: choose another Node.js in the settings." >&2; return 1; fi
  f=node-$r-$o-$c
  (umask 077 && mkdir -p "$j") || return 1
  sweep "$j"
  t=$(mktemp -d "$j/.$r.install.XXXXXX") || return 1
  trap 'rm -rf "$t"; exit 130' INT TERM HUP
  echo "Installing Node.js $r in $j/$r"
  if fetch "${NODE_DIST_URL}/$r/SHASUMS256.txt" "$t/sums" && fetch "${NODE_DIST_URL}/$r/$f.tar.gz" "$t/$f.tar.gz"; then
    s=$(awk -v f="$f.tar.gz" '$2 == f { print $1 }' "$t/sums")
    h=$({ sha256sum "$t/$f.tar.gz" 2>/dev/null || shasum -a 256 "$t/$f.tar.gz"; } | cut -d ' ' -f 1)
    if [ -z "$s" ] || [ "$s" != "$h" ]; then echo "The download of Node.js $r does not match its checksum." >&2
    elif tar -xzf "$t/$f.tar.gz" -C "$t" && [ -x "$t/$f/bin/node" ]; then "$t/$f/bin/node" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$t/$f" "$j/$r" 2>/dev/null
    fi
  fi
  rm -rf "$t"
  trap - INT TERM HUP
  [ -x "$j/$r/bin/node" ]
}`

/**
 * Writes the lines choosing the node program of a devtool launcher, setting `nb`: the one of the login shell, a node
 * program given by its path, or the newest installed release of a line of Node.js managed by the application, the
 * release given being installed first unless it is.
 * @param launcher The launcher.
 * @param nodeRelease The newest release of its line of Node.js managed by the application, null when unknown.
 * @returns The lines.
 */
function nodeProgramLines (launcher: DevtoolLauncherConfig, nodeRelease: string | null): string[] {
  const choice = nodeChoice(launcher.node)
  if (choice.kind === 'login') {
    return [
      'nb=$(command -v node 2>/dev/null) || nb=',
      `case $nb in /*) ;; *) echo ${shellQuote(`${NODE_NEEDED}, and node was not found by your login shell: choose a Node.js in the settings.`)} >&2; exit 1 ;; esac`
    ]
  }
  if (choice.kind === 'path') {
    return [
      `nb=${folderExpression(choice.path)}`,
      '[ -f "$nb" ] && [ -x "$nb" ] || { echo "The node program $nb cannot be run: choose another Node.js in the settings." >&2; exit 1; }'
    ]
  }
  return [
    FETCH_FUNCTION,
    INSTALL_NODE_FUNCTION,
    `m=${choice.major}`,
    `r=${shellQuote(nodeRelease !== null && NODE_RELEASE.test(nodeRelease) && majorOf(nodeRelease) === choice.major ? nodeRelease : '')}`,
    'if [ -n "$r" ] && [ ! -x "$j/$r/bin/node" ]; then install_node || echo "Node.js $r could not be installed." >&2; fi',
    'nb= bm=-1 bp=-1',
    'for d in "$j"/v"$m".*; do',
    '  [ -x "$d/bin/node" ] || continue',
    '  s=${d##*/}',
    '  s=${s#v"$m".}',
    '  mi=${s%%.*}',
    '  pa=${s#*.}',
    '  case $mi.$pa in *[!0-9.]*|.*|*.) continue ;; esac',
    '  if [ "$mi" -gt "$bm" ] || { [ "$mi" -eq "$bm" ] && [ "$pa" -gt "$bp" ]; }; then nb=$d/bin/node bm=$mi bp=$pa; fi',
    'done',
    '[ -n "$nb" ] || { echo "Node.js $m is not installed and could not be: check the connection to nodejs.org, then start again." >&2; exit 1; }'
  ]
}

/**
 * Writes the lines of a command launcher: they go to its folder, set its environment and run its command, through
 * `fnm exec` when the folder pins a Node version and fnm is installed.
 * @param launcher The launcher.
 * @param exports The lines exporting its environment.
 * @returns The lines.
 */
function commandLines (launcher: CommandLauncherConfig, exports: string[]): string[] {
  const args = launcherArguments(launcher).map(shellQuote).join(' ')
  return [
    `cd -- ${folderExpression(launcher.folder)} || exit 1`,
    'set --',
    'if [ -f .node-version ]; then set -- "$PWD/.node-version"; elif [ -f .nvmrc ]; then set -- "$PWD/.nvmrc"; fi',
    ...exports,
    `if [ "$#" -gt 0 ] && command -v fnm >/dev/null 2>&1; then exec fnm exec --using="$1" -- ${args}; fi`,
    `exec ${args}`
  ]
}

/**
 * Writes the lines of a devtool launcher: they choose its node program and check that it runs the devtool, install its
 * version with the npm of that Node.js unless installed, then run the devtool server on its configuration folder with
 * that node program and its environment, which nothing before the server sees. The data folder comes from
 * `DATA_VARIABLE`, resolved before the login shell like the scripts listing and removing versions do. An install goes to
 * a folder of its own, renamed to the folder of the version once complete, so that an interrupted or failed install
 * never leaves the version installed; of two installs of a version at once, the first renamed is kept.
 * @param launcher The launcher.
 * @param nodeRelease The newest release of its line of Node.js managed by the application, null when unknown.
 * @returns The lines.
 */
function devtoolLines (launcher: DevtoolLauncherConfig, nodeRelease: string | null): string[] {
  const args = portArguments(launcher.ports).map(shellQuote).join(' ')
  const environment = Object.entries(launcher.env).map(([key, value]) => shellQuote(`${key}=${value}`)).join(' ')
  return [
    'cd -- "$HOME" || exit 1',
    `a=$${DATA_VARIABLE}`,
    `unset ${DATA_VARIABLE}`,
    '[ -n "$a" ] || exit 1',
    `i=$a/${INSTALL_FOLDERS.devtool}`,
    `j=$a/${INSTALL_FOLDERS.node}`,
    `v=${shellQuote(launcher.version)}`,
    'b=$i/$v/node_modules/.bin/devtool',
    SWEEP_FUNCTION,
    ...nodeProgramLines(launcher, nodeRelease),
    'PATH=${nb%/*}:$PATH',
    'export PATH',
    'n=$("$nb" --version 2>/dev/null) || n=',
    'n=${n#v}',
    'n=${n%%.*}',
    `case $n in ''|*[!0-9]*) echo "${NODE_NEEDED}, and $nb --version gave no version." >&2; exit 1 ;; esac`,
    `[ "$n" -ge ${MIN_NODE_MAJOR} ] || { echo "${NODE_NEEDED}, and $nb is Node.js $("$nb" --version): choose another Node.js in the settings." >&2; exit 1; }`,
    'if [ ! -x "$b" ] && [ -e "$i/$v" ] && [ ! -x "$b" ]; then echo "The devtool $v in $i/$v is not a working install: delete that folder, then start again." >&2; exit 1; fi',
    'if [ ! -x "$b" ]; then',
    '  command -v npm >/dev/null 2>&1 || { echo "npm is needed to install the devtool, and it was found neither next to $nb nor by your login shell." >&2; exit 1; }',
    '  (umask 077 && mkdir -p "$i") || exit 1',
    '  sweep "$i"',
    '  t=$(mktemp -d "$i/.$v.install.XXXXXX") || exit 1',
    '  trap \'rm -rf "$t"; exit 130\' INT TERM HUP',
    '  mkdir "$t/bin" && ln -s "$nb" "$t/bin/node" || { rm -rf "$t"; exit 1; }',
    `  echo "Installing ${DEVTOOL_PACKAGE}@$v in $i/$v"`,
    `  if ! PATH="$t/bin:$PATH" npm install --prefix "$t/p" --no-audit --no-fund --no-update-notifier "${DEVTOOL_PACKAGE}@$v" || [ ! -x "$t/p/node_modules/.bin/devtool" ]; then`,
    '    rm -rf "$t"',
    '    echo "The install of the devtool $v failed: see the output of npm above." >&2',
    '    exit 1',
    '  fi',
    '  "$nb" -e \'require("node:fs").renameSync(process.argv[1], process.argv[2])\' "$t/p" "$i/$v" 2>/dev/null',
    '  rm -rf "$t"',
    '  trap - INT TERM HUP',
    '  [ -x "$b" ] || { echo "The devtool $v could not be installed in $i/$v." >&2; exit 1; }',
    'fi',
    `exec ${environment ? `env ${environment} ` : ''}"$nb" "$b" --config-folder ${folderExpression(launcher.configFolder)} server${args ? ` ${args}` : ''}`
  ]
}

/**
 * Writes the script a launcher's login shell runs: the lines of its command, or of the devtool it runs.
 * @param launcher The launcher.
 * @param nodeRelease For a devtool launcher on a line of Node.js managed by the application, its newest release, null
 * when unknown.
 * @returns The POSIX shell script.
 */
export function launchScript (launcher: LauncherConfig, nodeRelease: string | null = null): string {
  return [
    `unset ${LAUNCH_VARIABLE}`,
    'unset CDPATH',
    ...launcher.type === 'command'
      ? [`unset ${DATA_VARIABLE}`, ...commandLines(launcher, Object.entries(launcher.env).map(([key, value]) => `export ${key}=${shellQuote(value)}`))]
      : devtoolLines(launcher, nodeRelease)
  ].join('\n')
}

/**
 * Writes the script listing the versions of a kind the application installed, one folder name a line.
 * @param dataFolder The data folder of the application, null to resolve it in the shell.
 * @param kind The kind of versions.
 * @returns The POSIX shell script.
 */
export function installsScript (dataFolder: string | null, kind: InstallKind): string {
  const folder = INSTALL_VARIABLES[kind]
  return [
    installFoldersLines(dataFolder),
    `[ -d "$${folder}" ] || exit 0`,
    `for f in "$${folder}"/*; do [ -d "$f" ] && printf '%s\\n' "\${f##*/}"; done`,
    'exit 0'
  ].join('\n')
}

/**
 * Writes the script removing a version the application installed, unless a process runs it: the version is first
 * moved to a folder of its own, so that it is never seen half removed.
 * @param dataFolder The data folder of the application, null to resolve it in the shell.
 * @param kind The kind of the version.
 * @param version The version.
 * @returns The POSIX shell script, printing `removed`, `missing`, `in-use`, `unknown` when the processes could not be
 * listed, or `partly-removed` when the version is no longer installed but some of its files could not be deleted.
 */
export function removeInstallScript (dataFolder: string | null, kind: InstallKind, version: string): string {
  return [
    installFoldersLines(dataFolder),
    `k=$${INSTALL_VARIABLES[kind]}`,
    `v=${shellQuote(version)}`,
    '[ -e "$k/$v" ] || { echo missing; exit 0; }',
    'p=$(ps -A -ww -o args= 2>/dev/null) || { echo unknown; exit 0; }',
    'case $p in *"$k/$v/"*) echo in-use; exit 0 ;; esac',
    't=$(mktemp -d "$k/.$v.remove.XXXXXX") || exit 1',
    'mv -- "$k/$v" "$t/" || { rmdir "$t"; exit 1; }',
    'rm -rf "$t" || { echo partly-removed; exit 0; }',
    'echo removed'
  ].join('\n')
}

/** Places where Node.js installers and version managers put node programs, globs allowed. */
const NODE_PLACES = [
  '/opt/homebrew/bin/node',
  '/usr/local/bin/node',
  '/usr/bin/node',
  '/opt/homebrew/opt/node@*/bin/node',
  '"$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/node',
  '"${XDG_DATA_HOME:-$HOME/.local/share}/fnm/node-versions"/*/installation/bin/node',
  '"$HOME/.fnm/node-versions"/*/installation/bin/node',
  '"${NVM_DIR:-$HOME/.nvm}/versions/node"/*/bin/node',
  '"$HOME/.volta/tools/image/node"/*/bin/node',
  '"${ASDF_DATA_DIR:-$HOME/.asdf}/installs/nodejs"/*/bin/node',
  '"${XDG_DATA_HOME:-$HOME/.local/share}/mise/installs/node"/*/bin/node'
]

/**
 * Writes the script listing the node programs of a machine, one `<where>\t<path>\t<version>` line each: the one the
 * login shell finds, where `login`, then those found in the usual places of installers and version managers, where
 * `system`; the version is empty when the program gave none.
 * @returns The POSIX shell script.
 */
export function nodeProgramsScript (): string {
  return [
    LOGIN_SHELL_LINES,
    'l=$("$u" -l -c \'command -v node\' </dev/null 2>/dev/null | tail -n 1)',
    'case $l in /*) [ -x "$l" ] && printf \'login\\t%s\\t%s\\n\' "$l" "$("$l" --version 2>/dev/null)" ;; esac',
    `for n in ${NODE_PLACES.join(' ')}; do`,
    '  [ -f "$n" ] && [ -x "$n" ] || continue',
    '  printf \'system\\t%s\\t%s\\n\' "$n" "$("$n" --version 2>/dev/null)"',
    'done',
    'exit 0'
  ].join('\n')
}

/**
 * Writes the script printing the clock of the host, `@now <epoch seconds>`, then the state of launchers, one line each:
 * `<slug> running <start> <group>`, `<slug> exited <start>` when a recorded group no longer runs, or `<slug> stopped`.
 * A stale pid file is left for the next start to replace: it is checked at each read.
 * @param slugs The launchers.
 * @param stateFolder The state folder, null to resolve it in the shell.
 * @returns The POSIX shell script.
 */
export function statusScript (slugs: readonly string[], stateFolder: string | null): string {
  return [
    stateFolderLines(stateFolder),
    MARKER_FUNCTION,
    GROUP_ALIVE_FUNCTION,
    'printf \'@now %s\\n\' "$(date +%s)"',
    `for n in ${slugs.map(shellQuote).join(' ')} ''; do`,
    '  [ -n "$n" ] || continue',
    '  f=$d/$n.pid',
    '  if group_alive "$f"; then printf \'%s running %s %s\\n\' "$n" "$t" "$g"',
    '  elif [ -f "$f" ]; then printf \'%s exited %s\\n\' "$n" "$t"',
    '  else printf \'%s stopped\\n\' "$n"; fi',
    'done'
  ].join('\n')
}

/**
 * Writes the script stopping a launcher: SIGINT to its process group, then SIGKILL once the grace period is over,
 * then removes its pid file. A group that is not the recorded one is never signalled, checked again before SIGKILL; a
 * group that outlives SIGKILL keeps its pid file.
 * @param slug The launcher.
 * @param stateFolder The state folder, null to resolve it in the shell.
 * @param graceMs Wait after SIGINT before SIGKILL.
 * @param pollMs Interval between checks of the group.
 * @returns The POSIX shell script, printing `stopped`, `killed`, `not-running` or `failed`.
 */
export function stopScript (slug: string, stateFolder: string | null, graceMs: number, pollMs: number): string {
  const file = `"$d"/${shellQuote(`${slug}.pid`)}`
  const attempts = Math.max(1, Math.ceil(graceMs / pollMs))
  const pause = (pollMs / 1000).toFixed(3)
  return [
    stateFolderLines(stateFolder),
    MARKER_FUNCTION,
    GROUP_ALIVE_FUNCTION,
    `if ! group_alive ${file}; then rm -f ${file}; echo not-running; exit 0; fi`,
    'kill -INT -"$g" 2>/dev/null',
    'i=0',
    `while [ "$i" -lt ${attempts} ] && kill -0 -"$g" 2>/dev/null; do sleep ${pause}; i=$((i + 1)); done`,
    'r=stopped',
    `if group_alive ${file}; then`,
    '  kill -KILL -"$g" 2>/dev/null',
    '  i=0',
    '  while [ "$i" -lt 30 ] && kill -0 -"$g" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done',
    `  if group_alive ${file}; then echo failed; exit 0; fi`,
    '  r=killed',
    'fi',
    `rm -f ${file}`,
    'echo "$r"'
  ].join('\n')
}

/**
 * Writes the script starting a launcher inside WSL: it truncates the log, then runs the session script with the user's
 * login shell in a new session, waited for so that the `wsl.exe` running the script lives as long as the devtool.
 * @param launcher The launcher.
 * @param nodeRelease For a devtool launcher on a line of Node.js managed by the application, its newest release, null
 * when unknown.
 * @returns The POSIX shell script.
 */
export function wslStartScript (launcher: LauncherConfig, nodeRelease: string | null = null): string {
  const pidFile = `"$d"/${shellQuote(`${launcher.slug}.pid`)}`
  const logFile = `"$d"/${shellQuote(`${launcher.slug}.log`)}`
  return [
    stateFolderLines(null),
    MARKER_FUNCTION,
    GROUP_ALIVE_FUNCTION,
    '(umask 077 && mkdir -p "$d") || exit 1',
    `if group_alive ${pidFile}; then exit 0; fi`,
    `(umask 077 && : >${logFile}) || exit 1`,
    LOGIN_SHELL_LINES,
    dataFolderLines(null),
    `${LAUNCH_VARIABLE}=${shellQuote(launchScript(launcher, nodeRelease))}`,
    `${PID_FILE_VARIABLE}=${pidFile}`,
    `${DATA_VARIABLE}=$a`,
    `export ${LAUNCH_VARIABLE} ${PID_FILE_VARIABLE} ${DATA_VARIABLE}`,
    'w=',
    'setsid -w true >/dev/null 2>&1 && w=-w',
    `exec setsid $w /bin/sh -c ${shellQuote(sessionScript())} sh "$u" </dev/null >>${logFile} 2>&1 3<&-`
  ].join('\n')
}

/**
 * Writes the script following the log of a launcher inside WSL: its last lines, then what is appended, until the
 * input of `wsl.exe`, on descriptor 3, ends.
 * @param slug The launcher.
 * @param lines Number of lines shown first.
 * @returns The POSIX shell script.
 */
export function wslLogsScript (slug: string, lines: number): string {
  return [
    stateFolderLines(null),
    `LC_ALL=C tail -n ${Math.floor(lines)} -F -- "$d"/${shellQuote(`${slug}.log`)} </dev/null &`,
    't=$!',
    'cat <&3 >/dev/null',
    'kill "$t" 2>/dev/null'
  ].join('\n')
}

/**
 * Writes the script printing the process group of processes, one `<pid> <group>` line each, the group empty when
 * unknown.
 * @param pids The processes.
 * @returns The POSIX shell script.
 */
export function groupsScript (pids: readonly number[]): string {
  return [GROUP_OF_FUNCTION, ...pids.map(pid => `printf '%s %s\\n' ${Math.floor(pid)} "$(group_of ${Math.floor(pid)})"`)].join('\n')
}

/**
 * Writes the script listing the devtools running inside WSL: for each instance file whose process runs, one line
 * holding its pid, its process group and the content of the file.
 * @returns The POSIX shell script.
 */
export function wslInstancesScript (): string {
  return [
    GROUP_OF_FUNCTION,
    's=${XDG_STATE_HOME:-}',
    'case $s in /*) ;; *) s=$HOME/.local/state ;; esac',
    'd=$s/appsys/devtool/instances',
    '[ -d "$d" ] || exit 0',
    'for f in "$d"/[0-9]*.json; do',
    '  [ -f "$f" ] || continue',
    '  p=${f##*/}',
    '  p=${p%.json}',
    '  case $p in *[!0-9]*) continue ;; esac',
    '  kill -0 "$p" 2>/dev/null || [ -d "/proc/$p" ] || continue',
    '  printf \'%s %s \' "$p" "$(group_of "$p")"',
    '  head -c 65536 "$f" | tr -d \'\\r\\n\'',
    '  echo',
    'done'
  ].join('\n')
}

/**
 * Writes the script sending SIGINT to a process inside WSL, succeeding as well when the process already ended.
 * @param pid The process.
 * @returns The POSIX shell script.
 */
export function signalScript (pid: number): string {
  const target = Math.floor(pid)
  return `kill -INT ${target} || [ ! -d /proc/${target} ]`
}

/**
 * Gives the arguments of `wsl.exe` running a script with `sh` in a distribution. The script travels in base64 so that
 * the Windows command line carries no quote nor backslash; it reads the input of `wsl.exe` on descriptor 3, its own
 * input being the script.
 * @param distro The distribution.
 * @param script The POSIX shell script.
 * @returns The arguments.
 */
export function wslShellArgs (distro: string, script: string): string[] {
  return ['-d', distro, '-e', 'sh', '-c', `exec 3<&0; echo ${Buffer.from(script, 'utf8').toString('base64')} | base64 -d | sh`]
}
