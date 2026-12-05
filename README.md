# WhatsApp Desktop

A lightweight standalone desktop wrapper for WhatsApp Web built with Node.js and Electron. It loads `https://web.whatsapp.com` directly in an isolated application window.

## Features

- **Native app window**: 1280x800 default size (800x600 minimum), hidden menu bar, compact top Back/Forward navigation bar (auto-hidden in fullscreen), custom WhatsApp icon, and persistent window bounds/maximized state stored in Electron `userData`.
- **Persistent login & settings**: Uses the `persist:whatsapp` session partition with automatic cookie store flushing (`cookies.flushStore()`) on changes and exit so your WhatsApp Web session stays linked across restarts.
- **App password lock**: Prompts you to set a password upon logging in, requires that password (or logging out) on every subsequent launch while logged in, and skips the password prompt when on the QR login screen.
- **Navigation & popup control**: Keeps `web.whatsapp.com` inside the app, opens external links in your default browser, and blocks unwanted popups.
- **Keyboard shortcuts**:
  - `F11`: Toggle fullscreen
  - `Alt+Left` / `Alt+Right`: Back / Forward
  - `Ctrl+R`: Reload (`Ctrl+Shift+R` for hard reload)
  - `Ctrl+Q` / `Alt+F4`: Quit
  - `Ctrl++` / `Ctrl+-` / `Ctrl+0`: Zoom in / out / reset
- **Extra behavior**: Single-instance lock, offline fallback page with a **Retry** button, and continued background activity when minimized.

## Prerequisites

- [Node.js](https://nodejs.org/) (v18 or newer) and `npm`

## Install

```bash
npm install
```

## Run

```bash
npm start
```

## Build Installer / Package

Build for the current OS:

```bash
npm run build
```

Target a specific platform:

```bash
npm run build:linux   # Generates .AppImage and .deb in dist/
npm run build:win     # Generates Windows .exe (NSIS installer) in dist/
```

Built packages are output to the `dist/` directory.
