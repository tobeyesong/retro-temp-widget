// VITAL TEMPS — Electron main process
// Frameless always-on-top desktop widget window.

const { app, BrowserWindow, Menu } = require('electron');

// Single instance: if a second copy is launched, focus the existing window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let win = null;

  function createWindow() {
    win = new BrowserWindow({
      width: 520,
      height: 420,
      minWidth: 360,
      minHeight: 300,
      frame: false,
      resizable: true,
      alwaysOnTop: true,
      backgroundColor: '#0a0e0a',
      title: 'VITAL TEMPS',
      webPreferences: {
        // Static local files only — keep the sandbox tight.
        nodeIntegration: false,
        contextIsolation: true
      }
    });

    win.setMenuBarVisibility(false);
    win.loadFile('index.html');

    // Right-click anywhere → context menu with Close.
    win.webContents.on('context-menu', () => {
      Menu.buildFromTemplate([
        { label: 'Close', click: () => win.close() }
      ]).popup({ window: win });
    });

    // Esc closes the window.
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        win.close();
      }
    });

    win.on('closed', () => { win = null; });
  }

  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    // CmdOrCtrl+Q quits the app even though the window is frameless/menu-less.
    const menu = Menu.buildFromTemplate([
      {
        label: 'App',
        submenu: [
          { role: 'quit', accelerator: 'CmdOrCtrl+Q' }
        ]
      }
    ]);
    Menu.setApplicationMenu(menu);

    createWindow();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
