import { type LauncherConfig, launcherArguments } from './config'

/** Variable holding the script a launcher's login shell runs, so that no shell has to quote it. */
export const LAUNCH_VARIABLE = 'DEVTOOL_DESKTOP_LAUNCH'

/** Variable telling the launch script where to record its process group. */
export const PID_FILE_VARIABLE = 'DEVTOOL_DESKTOP_PID_FILE'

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

/**
 * Writes the script a launcher's login shell runs: it goes to the folder, sets the environment and runs the command,
 * through `fnm exec` when the folder pins a Node version and fnm is installed.
 * @param launcher The launcher.
 * @returns The POSIX shell script.
 */
export function launchScript (launcher: LauncherConfig): string {
  const args = launcherArguments(launcher).map(shellQuote).join(' ')
  const lines = [
    `unset ${LAUNCH_VARIABLE}`,
    'unset CDPATH',
    `cd -- ${folderExpression(launcher.folder)} || exit 1`,
    'set --',
    'if [ -f .node-version ]; then set -- "$PWD/.node-version"; elif [ -f .nvmrc ]; then set -- "$PWD/.nvmrc"; fi'
  ]
  for (const [key, value] of Object.entries(launcher.env)) {
    lines.push(`export ${key}=${shellQuote(value)}`)
  }
  lines.push(
    `if [ "$#" -gt 0 ] && command -v fnm >/dev/null 2>&1; then exec fnm exec --using="$1" -- ${args}; fi`,
    `exec ${args}`
  )
  return lines.join('\n')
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
 * @returns The POSIX shell script.
 */
export function wslStartScript (launcher: LauncherConfig): string {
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
    `${LAUNCH_VARIABLE}=${shellQuote(launchScript(launcher))}`,
    `${PID_FILE_VARIABLE}=${pidFile}`,
    `export ${LAUNCH_VARIABLE} ${PID_FILE_VARIABLE}`,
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
