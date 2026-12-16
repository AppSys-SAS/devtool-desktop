# Changelog

## [0.5.0](https://github.com/AppSys-SAS/devtool-desktop/compare/v0.4.0...v0.5.0) (2026-12-16)


### Bug Fixes

* keep the page shown when a tab reloads, with a reload button ([#11](https://github.com/AppSys-SAS/devtool-desktop/issues/11)) ([3e5ffae](https://github.com/AppSys-SAS/devtool-desktop/commit/3e5ffaea5bd6d7bfdfd4c211ac2e85cc2f9b298d))


### Miscellaneous Chores

* release 0.5.0 ([355b2ab](https://github.com/AppSys-SAS/devtool-desktop/commit/355b2abcfa55102214f7b9605ff4fa2b31a5485b))

## [0.4.0](https://github.com/AppSys-SAS/devtool-desktop/compare/v0.3.0...v0.4.0) (2026-12-09)


### Features

* show a found update in the tab strip, and check for updates on demand ([cfa8ebb](https://github.com/AppSys-SAS/devtool-desktop/commit/cfa8ebbef3f6632e5f906538989610695586c4da))
* start a devtool from the window, its version and Node.js installed by the application ([281fc04](https://github.com/AppSys-SAS/devtool-desktop/commit/281fc04a9491e074dc4c69343b9104cfe51e6a03))


### Bug Fixes

* bound Node.js downloads, keep the launcher environment for the devtool server, and resolve the data folder once ([7c237de](https://github.com/AppSys-SAS/devtool-desktop/commit/7c237de921bf941ef5cb17be32284ded1edabfc1))
* download Node.js only with a tool that bounds the whole transfer ([3bc944c](https://github.com/AppSys-SAS/devtool-desktop/commit/3bc944cbbd77a2cca3aa01593d1658acf037bdfe))
* give each download of Node.js a total deadline of ten minutes ([1258e1e](https://github.com/AppSys-SAS/devtool-desktop/commit/1258e1ec63e4005a546fe55d4561614b6553e55f))
* go back to the public address of a devtool once it answers again, instead of keeping its warning until a reload ([#9](https://github.com/AppSys-SAS/devtool-desktop/issues/9)) ([a590170](https://github.com/AppSys-SAS/devtool-desktop/commit/a5901704e96847572eecbfbf0879ffa10c4048b2))
* keep a wget download in the process group of the launcher, so that Stop ends it ([bf922c9](https://github.com/AppSys-SAS/devtool-desktop/commit/bf922c95fe0442499b4ca80f685b2858aaee253f))
* tell a manual check that did not run or whose download failed as failed, and ask for an install once per version ready ([6291672](https://github.com/AppSys-SAS/devtool-desktop/commit/6291672872b1fabf241deb13932b3ae795e593cd))
* tell which folder to delete when an installed version of the devtool lost its program ([5dade9d](https://github.com/AppSys-SAS/devtool-desktop/commit/5dade9d4c1301dcf45c2987c36d8622ef368ed05))


### Miscellaneous Chores

* release 0.4.0 ([83e0450](https://github.com/AppSys-SAS/devtool-desktop/commit/83e0450f7f9de89cd8b7d3affee813f9ee9bec46))

## [0.3.0](https://github.com/AppSys-SAS/devtool-desktop/compare/v0.2.0...v0.3.0) (2026-12-05)


### Features

* go back and forward in the page of a tab, and scroll the tabs that do not fit ([2082693](https://github.com/AppSys-SAS/devtool-desktop/commit/20826939f28c637a297270dd8f73b5bf6145368a))
* show the actions devtools wait for on their tab, the application badge and the tray ([93ec2df](https://github.com/AppSys-SAS/devtool-desktop/commit/93ec2dfdf318c81bd5980a65f7f42115bc9c7347))
* sign macOS releases with one certificate, so that installed applications update themselves ([667ab4a](https://github.com/AppSys-SAS/devtool-desktop/commit/667ab4ae6156b7451532e3d96632d887d384746a))


### Bug Fixes

* ask for the attention of the person at most once in 30 seconds ([b664b6e](https://github.com/AppSys-SAS/devtool-desktop/commit/b664b6e558578575f57beef7ebd79e331efa0cb6))
* build the tray menu again for a new number only where menu items show badges ([6e4318b](https://github.com/AppSys-SAS/devtool-desktop/commit/6e4318bcd8f541f7f929ba40424be11e6e9760a9))
* check the application of each macOS package on its own before the release ([4bc3601](https://github.com/AppSys-SAS/devtool-desktop/commit/4bc3601a080256c79e7034549c8ba97fc125c360))
* load the tray icons once per taskbar appearance ([15de0dc](https://github.com/AppSys-SAS/devtool-desktop/commit/15de0dc192e37fbcbc93f9d8cf7505142e8abf0f))
* publish macOS releases only when the zip, the dmg and the application are signed with the release certificate ([a8317b6](https://github.com/AppSys-SAS/devtool-desktop/commit/a8317b6a3eefdb3c3d32cc1d97de669517459c70))
* put the application badge back to the total at each discovery round ([780f8f0](https://github.com/AppSys-SAS/devtool-desktop/commit/780f8f00126163c97de4ca5367fe7d33fd90a541))
* send no badge from embedded frames, build the tray menu again only for what it shows, and count the badge from the views ([8211f35](https://github.com/AppSys-SAS/devtool-desktop/commit/8211f35473b853b6fa3aabf413b302d8117474dc))
* start the history over once the page loads, keep the selected tab in view on resize, and wait for fake devtools to exit ([6e6b4fb](https://github.com/AppSys-SAS/devtool-desktop/commit/6e6b4fbcfaf90b7de1574a6e69607f77b777621b))
* tell the window of history changes of the page shown without reconciling every tab ([54de7b8](https://github.com/AppSys-SAS/devtool-desktop/commit/54de7b84dca2317fd95c51d6d660d488bcf2cc01))
* tell the window of history changes only when back or forward changes ([c98971a](https://github.com/AppSys-SAS/devtool-desktop/commit/c98971a98f41b177710a41509e2b6c4315739dce))
* update the waiting actions without reconciling the tabs, and set the application badge again when it differs ([05da717](https://github.com/AppSys-SAS/devtool-desktop/commit/05da71775848b36d999553a8ebf3e365ed5c0994))


### Miscellaneous Chores

* release 0.3.0 ([9b1965e](https://github.com/AppSys-SAS/devtool-desktop/commit/9b1965e2fa191261a828c6f95fbc0da3e9a209f0))

## [0.2.0](https://github.com/AppSys-SAS/devtool-desktop/compare/v0.1.0...v0.2.0) (2026-12-04)


### Features

* keep running in the background when the window is closed ([5b38776](https://github.com/AppSys-SAS/devtool-desktop/commit/5b38776f107e30d09cf330a564e6f38cfbe480a8))
* open an address of a devtool only once it answers its identity ([51cffd9](https://github.com/AppSys-SAS/devtool-desktop/commit/51cffd9147c92882571bfd5a0ff7bff50ef17431))
* open links of other applications once the person agrees ([40752de](https://github.com/AppSys-SAS/devtool-desktop/commit/40752deae4a0ad8343825e9b540dc6a76168084a))
* show running devtools as tabs and start them from launchers ([9527f6d](https://github.com/AppSys-SAS/devtool-desktop/commit/9527f6d7a2849e4e4e06efc20a8d662d8dd63f88))
* tint the tab strip with the theme of the selected devtool ([34357ac](https://github.com/AppSys-SAS/devtool-desktop/commit/34357acb21fe234f207716924995e697edd2c393))
* update the application from its GitHub releases ([c7c79e4](https://github.com/AppSys-SAS/devtool-desktop/commit/c7c79e4cf1cc6dffb76d684eedf1677d08106bc4))


### Bug Fixes

* start launched commands in the environment of a terminal ([6ba633a](https://github.com/AppSys-SAS/devtool-desktop/commit/6ba633aec8d5e2c56c90decd90e61b87786295d5))
* upload update metadata after its packages, and describe failed installs and releases as they happen ([5ed83c2](https://github.com/AppSys-SAS/devtool-desktop/commit/5ed83c2e3cf13f368d0023bcdf02d00c526595fa))


### Miscellaneous Chores

* release 0.2.0 ([2d86b5b](https://github.com/AppSys-SAS/devtool-desktop/commit/2d86b5bae256e7fdbcfc95a2f6eb2cc475fd290e))
