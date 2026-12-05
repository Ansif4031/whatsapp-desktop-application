const {
  app,
  BrowserWindow,
  Menu,
  WebContentsView,
  ipcMain,
  nativeTheme,
  screen,
  session,
  shell,
} = require('electron');
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

// Keep audio and background notifications active when the window is minimized or occluded.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const WHATSAPP_URL = 'https://web.whatsapp.com';
const SESSION_PARTITION = 'persist:whatsapp';
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const MIN_WIDTH = 800;
const MIN_HEIGHT = 600;
const TOOLBAR_HEIGHT = 36;
const WINDOW_STATE_FILE = 'window-state.json';

// Ensure only a single instance of the application can run at a time.
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let mainWindow = null;
let whatsappView = null;
let isHtmlFullscreen = false;
let isFlushingBeforeQuit = false;
let lastAttemptedUrl = WHATSAPP_URL;

/**
 * Resolve the platform-appropriate icon path from /assets.
 */
function getAppIconPath() {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const iconPath = path.join(__dirname, 'assets', iconFile);
  if (fs.existsSync(iconPath)) {
    return iconPath;
  }
  return path.join(__dirname, 'assets', 'icon.png');
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), WINDOW_STATE_FILE);
}

/**
 * Load saved window bounds and maximized state from userData JSON file,
 * validating that the saved position is visible on at least one active display.
 */
function loadWindowState() {
  const fallback = {
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    isMaximized: false,
  };

  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf8');
    const parsed = JSON.parse(raw);

    const width = Math.max(MIN_WIDTH, Number(parsed.width) || DEFAULT_WIDTH);
    const height = Math.max(MIN_HEIGHT, Number(parsed.height) || DEFAULT_HEIGHT);
    const isMaximized = Boolean(parsed.isMaximized);

    const hasPosition =
      typeof parsed.x === 'number' &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === 'number' &&
      Number.isFinite(parsed.y);

    if (!hasPosition) {
      return { width, height, isMaximized };
    }

    // Verify the saved window rectangle intersects at least one connected display.
    const displays = screen.getAllDisplays();
    const isVisibleOnScreen = displays.some((display) => {
      const area = display.workArea;
      return (
        parsed.x + width > area.x + 50 &&
        parsed.x < area.x + area.width - 50 &&
        parsed.y + height > area.y + 50 &&
        parsed.y < area.y + area.height - 50
      );
    });

    if (isVisibleOnScreen) {
      return { x: parsed.x, y: parsed.y, width, height, isMaximized };
    }
    return { width, height, isMaximized };
  } catch {
    return fallback;
  }
}

/**
 * Persist current window bounds and maximized state to userData.
 */
function saveWindowState(win, cachedNormalBounds) {
  if (!win || win.isDestroyed()) return;
  try {
    const isMaximized = win.isMaximized();
    const bounds =
      isMaximized || win.isFullScreen()
        ? cachedNormalBounds
        : win.getBounds();

    const state = {
      x: bounds.x,
      y: bounds.y,
      width: Math.max(MIN_WIDTH, bounds.width),
      height: Math.max(MIN_HEIGHT, bounds.height),
      isMaximized,
    };

    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getWindowStatePath(), JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save window state:', err);
  }
}

/**
 * Check if a hostname matches or is a subdomain of an allowed domain.
 */
function matchesDomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/**
 * Determine whether a URL should stay inside the WhatsApp app window.
 */
function isInternalAppUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol === 'file:') {
      const targetPath = path.resolve(fileURLToPath(parsed));
      return (
        targetPath === path.resolve(path.join(__dirname, 'offline.html')) ||
        targetPath === path.resolve(path.join(__dirname, 'toolbar.html'))
      );
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return matchesDomain(host, 'web.whatsapp.com');
  } catch {
    return false;
  }
}

/**
 * Open external http(s) URLs in the user's default browser.
 */
function openInExternalBrowser(urlString) {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      shell.openExternal(urlString);
    }
  } catch {
    // Ignore invalid URLs
  }
}

/**
 * Position the WhatsApp WebContentsView below the top navigation bar,
 * or full-bleed when the window or media enters fullscreen.
 */
function layoutViews() {
  if (!mainWindow || mainWindow.isDestroyed() || !whatsappView) return;
  const { width, height } = mainWindow.getContentBounds();
  const isFullscreen = mainWindow.isFullScreen() || isHtmlFullscreen;

  if (isFullscreen) {
    whatsappView.setBounds({ x: 0, y: 0, width, height });
  } else {
    whatsappView.setBounds({
      x: 0,
      y: TOOLBAR_HEIGHT,
      width,
      height: Math.max(0, height - TOOLBAR_HEIGHT),
    });
  }
}

/**
 * Push current back/forward availability to the top toolbar UI.
 */
function syncNavState() {
  if (!mainWindow || mainWindow.isDestroyed() || !whatsappView) return;
  const wc = whatsappView.webContents;
  if (wc.isDestroyed()) return;
  mainWindow.webContents.send('nav-state', {
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
  });
}

/**
 * Register keyboard shortcuts on a WebContents instance, routing navigation
 * and zoom actions to targetWebContents (the WhatsApp view).
 */
function attachKeyboardShortcuts(sourceWebContents, win, targetWebContents) {
  sourceWebContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    const cmdOrCtrl = process.platform === 'darwin' ? input.meta || input.control : input.control;
    const keyLower = input.key.toLowerCase();

    // F11: Toggle fullscreen
    if (input.key === 'F11' && !input.control && !input.alt && !input.meta) {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
      return;
    }

    // Alt+Left / Alt+Right: Back / Forward
    if (input.alt && !input.control && !input.meta && !input.shift) {
      if (input.key === 'ArrowLeft') {
        event.preventDefault();
        if (targetWebContents.navigationHistory.canGoBack()) {
          targetWebContents.navigationHistory.goBack();
        }
        return;
      }
      if (input.key === 'ArrowRight') {
        event.preventDefault();
        if (targetWebContents.navigationHistory.canGoForward()) {
          targetWebContents.navigationHistory.goForward();
        }
        return;
      }
    }

    // Ctrl+R: Reload
    if (cmdOrCtrl && !input.alt && keyLower === 'r') {
      event.preventDefault();
      if (input.shift) {
        targetWebContents.reloadIgnoringCache();
      } else {
        targetWebContents.reload();
      }
      return;
    }

    // Ctrl+Q or Alt+F4: Quit application
    if ((cmdOrCtrl && !input.alt && keyLower === 'q') || (input.alt && input.key === 'F4')) {
      event.preventDefault();
      app.quit();
      return;
    }

    // Ctrl+Plus / Ctrl+Minus / Ctrl+0: Zoom in / out / reset
    if (cmdOrCtrl && !input.alt) {
      if (input.key === '+' || input.key === '=' || input.code === 'NumpadAdd') {
        event.preventDefault();
        targetWebContents.setZoomLevel(Math.min(targetWebContents.getZoomLevel() + 0.5, 5));
        return;
      }
      if (input.key === '-' || input.key === '_' || input.code === 'NumpadSubtract') {
        event.preventDefault();
        targetWebContents.setZoomLevel(Math.max(targetWebContents.getZoomLevel() - 0.5, -5));
        return;
      }
      if (input.key === '0' || input.code === 'Numpad0') {
        event.preventDefault();
        targetWebContents.setZoomLevel(0);
      }
    }
  });
}

/**
 * Configure navigation rules and popup handling for a WebContents instance.
 */
function attachNavigationGuards(wc) {
  const handleNavigation = (details, legacyUrl) => {
    const url = (details && details.url) || legacyUrl;
    const isMainFrame = details && typeof details.isMainFrame === 'boolean' ? details.isMainFrame : true;
    if (!isMainFrame) return;

    if (!isInternalAppUrl(url)) {
      details.preventDefault();
      openInExternalBrowser(url);
    }
  };

  wc.on('will-navigate', handleNavigation);
  wc.on('will-redirect', handleNavigation);

  wc.setWindowOpenHandler(({ url }) => {
    // Open external links in the user's default browser.
    if (!isInternalAppUrl(url)) {
      openInExternalBrowser(url);
    }

    // Block new popup windows.
    return { action: 'deny' };
  });
}

function showOfflinePage(wc) {
  if (!wc || wc.isDestroyed()) return;
  const offlinePath = path.join(__dirname, 'offline.html');
  wc.loadFile(offlinePath).catch((err) => {
    console.error('Failed to load offline page:', err);
  });
}

/**
 * Build a standard Chrome User-Agent without app-name or Electron tokens so
 * WhatsApp Web loads normally instead of showing an unsupported-browser page.
 */
function getCleanChromeUserAgent() {
  return app.userAgentFallback
    .replace(/\s+\S+\/\S+(?=\s+Chrome\/)/, '')
    .replace(/\s+Electron\/\S+/, '');
}

/**
 * Ensure persistent session cookies are flushed to disk regularly and on exit
 * so login state stays stored reliably across restarts.
 */
function setupSessionPersistence() {
  const waSession = session.fromPartition(SESSION_PARTITION);
  waSession.setUserAgent(app.userAgentFallback);
  let flushTimer = null;

  waSession.cookies.on('changed', () => {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      waSession.cookies.flushStore().catch(() => {});
    }, 1000);
  });

  app.on('before-quit', (event) => {
    clearTimeout(flushTimer);
    if (isFlushingBeforeQuit) return;
    event.preventDefault();
    isFlushingBeforeQuit = true;
    waSession.cookies
      .flushStore()
      .catch(() => {})
      .finally(() => {
        app.quit();
      });
  });
}

function createMainWindow() {
  const savedState = loadWindowState();
  let normalBounds = {
    x: savedState.x,
    y: savedState.y,
    width: savedState.width,
    height: savedState.height,
  };

  mainWindow = new BrowserWindow({
    x: savedState.x,
    y: savedState.y,
    width: savedState.width,
    height: savedState.height,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'WhatsApp',
    icon: getAppIconPath(),
    autoHideMenuBar: true,
    darkTheme: true,
    backgroundColor: '#000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Hide and remove the default Electron menu bar.
  Menu.setApplicationMenu(null);
  mainWindow.removeMenu();
  mainWindow.setMenuBarVisibility(false);

  // Create the main WhatsApp view below the top Back/Forward toolbar.
  whatsappView = new WebContentsView({
    webPreferences: {
      partition: SESSION_PARTITION,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  whatsappView.setBackgroundColor('#000000');
  mainWindow.contentView.addChildView(whatsappView);

  if (savedState.isMaximized) {
    mainWindow.maximize();
  }

  layoutViews();

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      layoutViews();
      mainWindow.show();
    }
  });

  // Track normal bounds and debounce persistence on resize/move.
  let saveTimer = null;
  const scheduleSave = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isMaximized() && !mainWindow.isFullScreen()) {
      normalBounds = mainWindow.getBounds();
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveWindowState(mainWindow, normalBounds);
    }, 300);
  };

  mainWindow.on('resize', () => {
    layoutViews();
    scheduleSave();
  });
  mainWindow.on('move', scheduleSave);
  mainWindow.on('maximize', () => {
    layoutViews();
    saveWindowState(mainWindow, normalBounds);
  });
  mainWindow.on('unmaximize', () => {
    normalBounds = mainWindow.getBounds();
    layoutViews();
    saveWindowState(mainWindow, normalBounds);
  });
  mainWindow.on('show', layoutViews);
  mainWindow.on('enter-full-screen', layoutViews);
  mainWindow.on('leave-full-screen', layoutViews);
  mainWindow.on('close', () => {
    clearTimeout(saveTimer);
    saveWindowState(mainWindow, normalBounds);
  });
  mainWindow.on('closed', () => {
    whatsappView = null;
    mainWindow = null;
  });

  const waWebContents = whatsappView.webContents;
  waWebContents.setUserAgent(app.userAgentFallback);

  // Allow HTML5 fullscreen elements to cover the whole window cleanly.
  waWebContents.on('enter-html-full-screen', () => {
    isHtmlFullscreen = true;
    layoutViews();
  });
  waWebContents.on('leave-html-full-screen', () => {
    isHtmlFullscreen = false;
    layoutViews();
  });

  waWebContents.on('page-title-updated', (_event, title) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(title || 'WhatsApp');
    }
  });

  waWebContents.on('did-navigate', syncNavState);
  waWebContents.on('did-navigate-in-page', syncNavState);
  waWebContents.on('did-finish-load', syncNavState);

  attachKeyboardShortcuts(mainWindow.webContents, mainWindow, waWebContents);
  attachKeyboardShortcuts(waWebContents, mainWindow, waWebContents);
  attachNavigationGuards(waWebContents);

  // Track last requested main-frame URL and show offline fallback on network failure.
  waWebContents.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && isInternalAppUrl(url) && !url.startsWith('file://')) {
      lastAttemptedUrl = url;
    }
  });

  waWebContents.on(
    'did-fail-load',
    (_event, errorCode, _errorDescription, validatedURL, isMainFrame) => {
      // Ignore ERR_ABORTED (-3) caused by redirects or manual navigation cancellation.
      if (!isMainFrame || errorCode === -3) return;
      if (validatedURL && validatedURL.startsWith('file://')) return;
      if (validatedURL && isInternalAppUrl(validatedURL)) {
        lastAttemptedUrl = validatedURL;
      }
      showOfflinePage(waWebContents);
    }
  );

  mainWindow.loadFile(path.join(__dirname, 'toolbar.html'));
  waWebContents.loadURL(WHATSAPP_URL, { userAgent: app.userAgentFallback });
}

function isLocalFileSender(event) {
  const senderUrl = event.senderFrame ? event.senderFrame.url : '';
  return senderUrl.startsWith('file://');
}

// Toolbar Back / Forward actions
ipcMain.on('nav-back', (event) => {
  if (!isLocalFileSender(event) || !whatsappView) return;
  const wc = whatsappView.webContents;
  if (!wc.isDestroyed() && wc.navigationHistory.canGoBack()) {
    wc.navigationHistory.goBack();
  }
});

ipcMain.on('nav-forward', (event) => {
  if (!isLocalFileSender(event) || !whatsappView) return;
  const wc = whatsappView.webContents;
  if (!wc.isDestroyed() && wc.navigationHistory.canGoForward()) {
    wc.navigationHistory.goForward();
  }
});

ipcMain.on('request-nav-state', (event) => {
  if (!isLocalFileSender(event)) return;
  syncNavState();
});

// Handle "Retry" action from the local offline.html page.
ipcMain.on('retry-connection', (event) => {
  if (!isLocalFileSender(event) || !whatsappView) return;
  const wc = whatsappView.webContents;
  if (wc.isDestroyed()) return;
  const targetUrl = isInternalAppUrl(lastAttemptedUrl) ? lastAttemptedUrl : WHATSAPP_URL;
  wc.loadURL(targetUrl, { userAgent: app.userAgentFallback });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
    mainWindow.focus();
  }
});

if (gotTheLock) {
  app.whenReady().then(() => {
    app.userAgentFallback = getCleanChromeUserAgent();
    nativeTheme.themeSource = 'dark';
    setupSessionPersistence();
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
