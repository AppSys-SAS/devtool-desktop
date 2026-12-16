<div align="center">

<a href="https://github.com/AppSys-SAS/devtool-desktop/releases/latest"><img src="build/icon.svg" alt="Devtool Desktop" width="112"></a>

# Devtool Desktop

**Every running devtool of your machine, in one window.**

One tab per [AppSys Devtool](https://github.com/AppSys-SAS/devtool), and launchers that start and stop them,
on macOS, Windows (with WSL) and Linux.

[![CI](https://img.shields.io/github/actions/workflow/status/AppSys-SAS/devtool-desktop/ci.yml?branch=main&label=CI&logo=githubactions&logoColor=white)](https://github.com/AppSys-SAS/devtool-desktop/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/AppSys-SAS/devtool-desktop?color=6f3aff&logo=github)](https://github.com/AppSys-SAS/devtool-desktop/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/AppSys-SAS/devtool-desktop/total?color=6f3aff)](https://github.com/AppSys-SAS/devtool-desktop/releases)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-20085e)](#install)
[![Electron](https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-fe5196?logo=conventionalcommits&logoColor=white)](https://www.conventionalcommits.org/)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-f66766)](LICENSE)

[Download](https://github.com/AppSys-SAS/devtool-desktop/releases/latest) ·
[AppSys Devtool](https://github.com/AppSys-SAS/devtool) ·
[Devtool documentation](https://appsys-sas.github.io/devtool/)

</div>

---

## Table of contents

- [Features](#features)
- [Install](#install)
- [Updates](#updates)
- [How devtools are found](#how-devtools-are-found)
- [Waiting actions](#waiting-actions)
- [Closing and quitting](#closing-and-quitting)
- [Launchers](#launchers)
- [Windows and WSL](#windows-and-wsl)
- [Security](#security)
- [Development](#development)
- [Built with](#built-with)
- [License](#license)
- [Trademark](#trademark)

## Features

- **One tab per devtool** - Each devtool you run (`pnpm dev`, `devtool server`...) shows up as a tab in the title
  bar, with its icon, its name and a status dot. Switching tabs keeps every page alive: terminals keep their state.
- **Restarts do not lose the tab** - A tab is a devtool's name and port, not its process: when the devtool restarts,
  the same tab reloads.
- **Launchers** - Declare how to start your devtools once; start, restart, stop them and follow their logs from the
  window. They keep running when you quit the application.
- **A devtool without a project** - The + of the tab strip starts a version of the devtool you pick on a configuration
  folder: the application installs that version, and Node.js too when you let it.
- **Windows and WSL** - On Windows, devtools running inside your WSL distributions show up too, and launchers can run
  inside a distribution.
- **Stays in the background** - Closing the window hides it: the application keeps running with its pages alive, from
  an icon in the macOS menu bar or the notification area of Windows and Linux.
- **Waiting actions** - What a devtool waits for you to answer (agent requests, secrets to type) shows on its tab, on
  the application badge and on the icon of the menu bar or the notification area.
- **Updates itself** - New versions are downloaded from the releases of this repository and installed on a restart, a
  button of the tab strip showing when one is found.

## Install

Download the package of your system from the [latest release](https://github.com/AppSys-SAS/devtool-desktop/releases/latest):

| System | Package |
|---|---|
| macOS (Apple silicon or Intel) | `devtool-desktop-<version>-mac-arm64.dmg` or `-mac-x64.dmg` |
| Windows | `devtool-desktop-<version>-win-x64.exe` (installer) |
| Linux | `devtool-desktop-<version>-linux-x86_64.AppImage`, `-linux-amd64.deb`, and their arm64 variants |

The packages are not signed with a developer certificate yet:

- macOS: the application is signed with a certificate of the project that macOS does not know, not with an Apple
  developer certificate. After moving it to `Applications`, open it once, then allow it in
  System Settings > Privacy & Security > Open Anyway, or run
  `xattr -dr com.apple.quarantine "/Applications/Devtool Desktop.app"` before opening it.
- Windows: SmartScreen asks for a confirmation on the first launch (More info > Run anyway).
- Linux: make the AppImage executable (`chmod +x`), or install the `.deb` with `sudo apt install ./<file>.deb`. On
  Ubuntu 24.04 and later, AppArmor restricts the sandbox an AppImage relies on: prefer the `.deb` there.

## Updates

The application looks for a new version in the [releases](https://github.com/AppSys-SAS/devtool-desktop/releases)
of this repository when it starts, then every 6 hours, and downloads it in the background. The menu of its icon, under
the version line, tells where the update stands: Downloading `<version>`..., then Restart to Update (`<version>`),
which installs the new version and starts the application again. A downloaded version not installed that way is
installed when the application quits. A failed check or download shows nothing and is tried again 6 hours later. An
install that fails before the application quits, such as a refused administrator password for a `.deb`, is offered as
Download `<version>`, which opens the latest release in your browser, and is tried again when the application quits. A
version that is still not installed is found again at the next start.

While a new version is found, a download button at the right end of the tab strip tells the same: grey while it
downloads, green once it can be installed with a restart or downloaded from the latest release, which a click does.
Check for Updates... in the application menu (the Help menu on Windows and Linux) and in the menu of the icon looks
for a new version at once and tells what it found.

- Windows: the installer of the new version runs, then the application starts again.
- Linux: the AppImage is replaced by the new one; a `.deb` is installed with `dpkg`, which asks for your administrator
  password.
- macOS: macOS installs an update only when it is signed with the same certificate as the installed application, which
  every release after 0.2.0 is. A version signed with another certificate is downloaded, refused by macOS, and offered
  as Download `<version>`, which opens the latest release in your browser. An application signed ad hoc, as 0.2.0 and
  earlier or one packaged on your own machine, cannot be updated: it reads its own signature, downloads nothing, and
  offers Download `<version>` as soon as a version is found, to install it as the first time.

Launchers keep running across an update, as when quitting.

## How devtools are found

A running devtool lists itself in `$XDG_STATE_HOME/appsys/devtool/instances` (`~/.local/state/appsys/devtool/instances`
by default), one `<pid>.json` file per process. Devtool Desktop:

1. watches that folder, and reads it again every 5 seconds;
2. skips the files whose process no longer runs;
3. asks `http://127.0.0.1:<serverPort>/devtool.json` who answers there, and shows the devtool only when the answer
   names the same process, started at the same time (1.5 seconds at most); any other answer, an error or another
   format counts as not running;
4. removes a tab after two failed checks in a row (about 5 to 10 seconds), so that a devtool restarting does not
   make its tab flicker. A tab whose launcher is running or restarting it stays.

The tab opens the interface address the server answers, not the one of the file, and follows it when it changes:
`uiUrl`, the public address of the devtool's host (such as `https://devtool.example.dev`) when it has one, else its
address on this machine. When the page cannot load it (the name does not resolve, its certificate is not trusted,
the load balancer is stopped), the tab opens `localUrl`, the address on this machine, and shows a warning sign whose
tooltip tells why. The tab then checks the public address again by itself, about 5 seconds later, then twice as long
after each check that fails, up to half an hour, and again from 5 seconds after the computer wakes up, and opens it
again once it answers; Reload tries it at once. When neither loads, the tab tells why instead of the page,
and opens it again after 5 seconds, then waits twice as long after each failure, up to a minute. When the address
redirects to another site, the tab says so instead of opening that site in your browser.

A devtool can stay out of the window with `exposeToDesktop: false` in its configuration (it then lists no file and
answers no identity):

```yaml
adt:
  exposeToDesktop: false
```

Tabs keep the order in which their devtools were first seen. That order, the last selected tab and the window size
are kept in `<state folder>/window.json`. When the tabs do not fit, the strip scrolls sideways, with the trackpad or the
mouse wheel, and keeps the selected tab in view.

The reload button at the left of the tab strip opens the page of the selected devtool again, as do View > Reload Tab,
Cmd+R on macOS and F5 elsewhere. The page stays where it was: a reload, a new attempt after a failure, the return to the
public address and a restart of the devtool all open the page last shown, not the home of the devtool. The arrows next
to it go back and forward in the page of the devtool shown, as do View > Back and Forward, Cmd+[ and Cmd+] on macOS,
and the back and forward buttons of the mouse on Windows and Linux. The history covers the current load of the page:
opening it again, after a restart of the devtool or a Reload, starts a new one.

While a devtool's page is shown, the tab strip takes the theme color the page declares (`<meta name="theme-color">`,
the color of the devtool's sidebar), with black or white text, whichever contrasts more, and follows it when the
palette or the mode of the devtool changes; on Windows and Linux the window buttons take it too. The settings, the logs,
the page of a devtool that is not loaded, and a devtool that declares no theme color keep the colors of the
application.

Right-click a tab for its actions: Reload, Open in Browser, Copy URL, Stop, and for a devtool started by a launcher,
Restart and Logs. Stop goes through the launcher when a launcher started the devtool, else sends SIGINT to the
devtool's process once its server confirms it is still that process.

## Waiting actions

When a devtool waits for you (agent requests, secrets to type), its tab shows the number, the application badge
shows the total, and the tray icon a red dot; the tray menu lists the tabs.

## Closing and quitting

Closing the window (its close button, Cmd+W on macOS, Alt+F4 on Windows and Linux) hides it, leaving full screen first
on macOS: the application keeps running and the devtool pages stay loaded, terminals keeping their state. Its icon in
the macOS menu bar, or in the notification area on Windows and Linux, has a menu with the version of the application,
where an update stands, the tabs, Open and Quit; on Windows a click on the icon opens the window too, and on macOS a
click on the dock icon, or Open in the dock menu while the window is hidden. Launching the application again opens the
window of the one running, which is the way back on a Linux desktop that shows no notification area icons (GNOME
without an AppIndicator extension).

Quit (from the menu of that icon, Cmd+Q on macOS, or when the session ends) closes the window and ends the application,
the window size being kept. Launchers keep running.

## Launchers

Launchers live in `~/.config/appsys/devtool-desktop/config.yml` (`$XDG_CONFIG_HOME/appsys/devtool-desktop/config.yml`
when `XDG_CONFIG_HOME` is an absolute path). Edit them from the settings (the gear at the right of the tab strip), which
keeps the comments of the file, or in any editor: the application reads the file again within 5 seconds.

```yaml
launchers:
  adt:
    name: AppSys Devtool        # optional label
    folder: ~/projects/devtool
    command: [pnpm, dev]
  acme:
    folder: ~/projects/acme
    command: [yarn, devtool, server]
    ports: {server: 6740, loadBalancer: 8443, dns: 5300}
    env: {FOO: bar}
    wsl: Ubuntu                 # Windows only: run inside this distribution
  devtool:
    type: devtool               # a version of the devtool installed by the application
    version: 1.3.1
    configFolder: ~/.config/appsys/devtool
    node: 24                    # optional: Node.js installed by the application, or the path of a node program
```

| Key | Required | Meaning |
|---|---|---|
| `type` | no | `command`, the default, or `devtool`. |
| `name` | no | Label shown instead of the key. |
| `folder` | command | Folder the command runs in. `~` is your home folder. |
| `command` | command | The program, then its arguments, as a list. Each item is passed as is, without any shell interpretation. |
| `version` | devtool | The version of `@appsys-sas/devtool` to run, such as `1.3.1`. |
| `configFolder` | devtool | The configuration folder of the devtool, absolute or starting with `~`, passed as `--config-folder`. |
| `node` | no | Devtool only: a major version of Node.js, 24 or later, that the application installs; or the path of a node program; left out, the `node` of your login shell. |
| `ports` | no | `server`, `loadBalancer`, `dns`: appended to the command as `--server-port`, `--load-balancer-port`, `--dns-port`. Left out, the devtool uses those of its configuration, else 6730, 6731 and 53. |
| `env` | no | Variables set for the command; for a devtool launcher, set for the devtool server only, not for the installs before it. |
| `wsl` | no | Windows only: the WSL distribution that runs the command. |

The key of a launcher (`adt`, `acme`) names its files: letters, digits, `-` and `_`, two keys never differing only by
case. A file with mistakes never stops the application: the settings list each problem with its key, and the
launchers without problem keep working. Saving from the settings writes only what the form shows: any other key of a
launcher is removed, and a running launcher cannot be removed or renamed before it is stopped. A launcher key holding
something the form cannot show (a command that is not a list, a list inside a list...) blocks the save until it is
fixed in the file, and so does a file that is not UTF-8. The values you did not change are kept as written, numbers
such as `007` or `0x1F` and keys such as `123` included, with their comments, aliases, line breaks (LF or CRLF) and
byte order mark. The layout is rewritten the way the YAML library writes it: two-space indentation, `[...]` and
`{...}` lists without spaces inside the brackets, a comment that follows a key moved to the next line, escapes and
folded texts written out, and some blank lines removed.

### What starting a launcher does

On macOS and Linux, the command runs through your login shell (`$SHELL -l`, else the shell of your account, else
`/bin/sh`). sh, bash, zsh, dash, ksh, mksh, ash and fish are used as they are; any other shell, such as csh, tcsh or
nushell, is replaced by `/bin/sh`, as it may not run a command as a login shell the same way. It reads your login profile
(`.zprofile`, `.bash_profile`, `.profile`), not the files of interactive shells (`.zshrc`, `.bashrc`): tools set up
only there, such as some `fnm` or `nvm` setups, must also be on the `PATH` of the login profile. The command goes to
the folder, sets `env`, and runs through `fnm exec --using=<file>` when the folder has a `.node-version` or `.nvmrc`
and `fnm` is installed. It starts from the environment of a terminal: when the application runs from an AppImage, the
variables of the AppImage and the folders of the image it adds to `PATH`, `LD_LIBRARY_PATH`, `XDG_DATA_DIRS` and
`GSETTINGS_SCHEMA_DIR` are left out, so that your tools load the libraries of your system.

The command runs in its own session and process group, its input closed, its output written to
`<state folder>/<key>.log` (emptied at each start, never rotated, readable by you only). Before the login shell starts,
the launcher records its group in `<state folder>/<key>.pid`, with when its leader started, so that a login profile
that never ends can still be stopped: a group whose leader started at another time
is another group that reused the number, and is never signalled, nor are groups 0 and 1. The state folder is
`$XDG_STATE_HOME/appsys/devtool-desktop` (`~/.local/state/appsys/devtool-desktop` by default).

Stop sends SIGINT to the whole group, like Ctrl+C in a terminal, checks every half second, and sends SIGKILL after
10 seconds if the recorded group still runs. Logs show the last 200 lines of the log, then follow it, starting over
when the launcher starts again. A command that exits by itself is reported on the launcher. A running launcher that
the file no longer holds, holds with another `wsl`, or holds under a key differing only by case, stays listed with the
definition it runs with until it is stopped; it can be stopped, not restarted.

A tab belongs to a launcher when the devtool's process is in the launcher's process group, on the same machine; its
menu then shows Restart and Logs, and its Stop stops the launcher. A devtool that leaves the group it was started in
(a server that relaunches itself detached, for instance) is not attached to its launcher: its Stop sends SIGINT to
the devtool's process, and the launcher is stopped from the settings.

### Devtool launchers

A devtool launcher runs `devtool --config-folder <configFolder> server` from a version of `@appsys-sas/devtool` that
the application installs, with no project nor command of yours. The + at the right of the tabs opens its form: pick a
version (the menu lists those published on npm, newest first, and those already installed when npm cannot be reached),
a configuration folder and a Node.js, then Save and start saves the launcher with the others and shows its logs.

Its Node.js is one of:

- a line of Node.js installed by the application, such as Node.js 24: at each start, the newest release of that line
  is downloaded from nodejs.org unless installed, checked against the checksums of the release; without network, the
  newest installed release of the line runs;
- a node program found on the machine (Homebrew, `/usr/local`, fnm, nvm, Volta, asdf, mise), or any path you write
  in the file;
- the `node` of your login shell.

The devtool needs Node.js 24 or later: the launcher says so in its log otherwise. A version of the devtool is installed
once, with the npm of that Node.js, on its first start. Versions are installed in
`$XDG_DATA_HOME/appsys/devtool-desktop` (`~/.local/share/appsys/devtool-desktop` by default, inside the distribution
for a launcher with `wsl`), each in a folder of its own: an install that fails or is stopped leaves nothing behind,
and two launchers installing the same version at once keep one install. The settings list the installed versions with
the launchers that use them; those no launcher uses, and no running process, can be removed there.

## Windows and WSL

On Windows, devtools run inside WSL. Devtool Desktop lists the running distributions with `wsl.exe -l --running -q`
every 5 seconds and reads the instances folder of each running one; it never starts a stopped distribution to look for
devtools, and reads the state of launchers only right after checking that their distribution runs. Reading a running
distribution every 5 seconds may keep WSL from shutting it down when idle, as long as the application runs. Names of
distributions are compared without case, like `wsl.exe` does. A devtool of a distribution is reached at `127.0.0.1:<port>` from Windows, which works with both the NAT and
the mirrored networking modes of WSL 2 (`localhostForwarding` must stay enabled in NAT mode, its default). A public
address (`adt.host`) opens only when its name resolves, on Windows, to the machine where WSL serves the load balancer,
and its certificate is trusted by Windows; otherwise the tab opens the devtool's address on this machine.

A launcher with `wsl: <distribution>` runs its command inside that distribution, through your login shell there. WSL
shuts a distribution down when its last `wsl.exe` ends, killing what runs inside: the `wsl.exe` of a launcher therefore
stays alive as long as its command, hidden. Starting a launcher starts its distribution when needed. Its log and pid
files are in the state folder of the distribution (`~/.local/state/appsys/devtool-desktop` inside WSL).

## Security

- Every page runs sandboxed, with context isolation and without Node.js. The devtool pages have no preload at all;
  the window's own interface has a preload exposing a narrow API.
- A link or a navigation of a devtool page to another origin than the devtool's (those of its public address and of
  its address on this machine) opens in your browser for http, https and mailto. A link of another application, such
  as `vscode://` or `jetbrains://`, from the page, one of its frames or a popup, opens once you agree, as a browser
  asks: the question names the devtool, tells a link of an embedded site apart, and shows the whole link, a link
  longer than 2000 characters being dropped. After Cancel, the same devtool asks nothing for a minute. For a link the
  devtool page opens itself, "Always open" remembers its scheme for that devtool only, in `allowedLinks` of
  `window.json` in the state folder; remove it there, the application closed, to be asked again. Links of embedded
  sites and popups are never remembered.
  Links to files, drive letters, scripts, the browser itself and handlers known to run code or open remote documents
  (`file:`, `javascript:`, `data:`, `ms-msdt:`, `search-ms:`, `ms-word:` and the other Office schemes, `shell:`...)
  are always refused. A window a devtool opens empty
  and sends somewhere later, as for a sign-in, opens in your browser as well; such a window stays hidden, navigates
  nowhere itself and closes after a minute, one at a time. A page hands at most 5 links to the system in 10 seconds. Frames inside a devtool page may show other sites, as the
  integrations of a devtool do.
- Devtool pages (the origins of the public address, the address on this machine and the server of each running
  devtool) get notifications and the clipboard, and only them; every other permission is refused, and nothing is
  granted to other sites, including frames embedded in a devtool.

## Development

Requirements: Node.js (see `.node-version`) and pnpm (`corepack enable`).

```sh
pnpm install
pnpm dev          # the application, reloading on changes
pnpm typecheck
pnpm lint
pnpm test         # unit tests
pnpm test:e2e     # end-to-end tests of the built application, with fake devtools
pnpm screenshots  # screenshots of every screen, in test-results/screenshots
pnpm package      # packages for the current system, in dist
```

`E2E_EXECUTABLE=<path of the packaged executable> pnpm exec playwright test` runs the end-to-end tests against a
package.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), from which release-please writes the
changelog and picks the next version. A release is started by hand: running the Release Please workflow opens the
release pull request, of the version given or of the one release-please picks, and merging it creates the release and
builds the packages of every system, attached to it once built.

## Built with

Devtool Desktop stands on the shoulders of these open-source projects. Thanks to their authors and contributors.

| Area | Projects |
|---|---|
| Application | [Electron](https://www.electronjs.org), [electron-vite](https://electron-vite.org), [electron-builder](https://www.electron.build), [electron-updater](https://www.electron.build/auto-update) |
| Interface | [Vue](https://vuejs.org), [Vite](https://vite.dev), [Tailwind CSS](https://tailwindcss.com), [Lucide](https://lucide.dev), [xterm.js](https://xtermjs.org), [Inter](https://rsms.me/inter) (packaged by [Fontsource](https://fontsource.org)) |
| Configuration | [YAML](https://eemeli.org/yaml) |
| Tests | [Vitest](https://vitest.dev), [Playwright](https://playwright.dev) |

## License

Copyright 2026 AppSys SAS. Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE).

## Trademark

AppSys is a registered trademark of AppSys SAS. The license covers the code, not the AppSys name or
logos: a fork may describe itself as based on Devtool Desktop, but not use the name or logos for its
own product or suggest an endorsement by AppSys.

<div align="center">
<br>
<a href="https://appsys.digital"><img src="https://raw.githubusercontent.com/AppSys-SAS/devtool/main/docs/public/brand/appsys.svg" alt="AppSys" height="28"></a>
<br>
<sub>Made by <a href="https://appsys.digital">AppSys</a>: app development, infrastructure and European hosting.</sub>
</div>
