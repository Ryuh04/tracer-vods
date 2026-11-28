// Tracer VODs desktop app: runs the local server inside the app and shows
// the site in its own window, so videos play in the app's built-in player.
import { app, BrowserWindow, shell, nativeTheme, webFrameMain, dialog } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// Runs inside each YouTube embed. The embed API has no "start in quality X"
// option, so wait for the player to list its qualities, then lock it to the
// best one (the list is ordered highest first). Stops after ~30 s, so a
// quality picked by hand in the player's menu afterwards is left alone.
const MAX_QUALITY_SCRIPT = `(() => {
  let tries = 0;
  const timer = setInterval(() => {
    const p = document.getElementById('movie_player');
    const best = p?.getAvailableQualityLevels?.().find((q) => q !== 'auto');
    if (best) {
      if (p.getPlaybackQuality() === best) return clearInterval(timer);
      p.setPlaybackQualityRange?.(best, best);
    }
    if (++tries > 60) clearInterval(timer);
  }, 500);
})();`;

// One window only: launching again focuses the open one.
if (!app.requestSingleInstanceLock()) app.quit();

let win;
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(async () => {
  // A fixed local port keeps the page's saved settings (stored per address,
  // e.g. the player size) between launches; any free port if it's taken.
  // The cache and tag edits live in the user's app-data folder.
  // pickFolder/reveal let the page use Windows' folder picker and Explorer for linked video folders.
  const options = {
    dataDir: app.getPath('userData'),
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(win, { title: 'Choose a folder with videos', properties: ['openDirectory'] });
      return r.canceled ? null : r.filePaths[0];
    },
    reveal: (file) => shell.showItemInFolder(file),
  };
  const { url } = await startServer({ ...options, port: 51837 }).catch(() => startServer({ ...options, port: 0 }));

  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 420,
    minHeight: 500,
    title: 'Tracer VODs',
    icon: path.join(here, 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#12111a' : '#f4f1ea',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());

  // "Open on YouTube" and other outside links go to the normal web browser.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (!target.startsWith(url)) {
      e.preventDefault();
      shell.openExternal(target);
    }
  });

  // Every time a YouTube player loads (new video or map jump), go to max quality.
  win.webContents.on('did-frame-finish-load', (_e, isMainFrame, processId, routingId) => {
    if (isMainFrame) return;
    const frame = webFrameMain.fromId(processId, routingId);
    if (frame && /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\//.test(frame.url)) {
      frame.executeJavaScript(MAX_QUALITY_SCRIPT).catch(() => {});
    }
  });

  win.loadURL(url);
});

app.on('window-all-closed', () => app.quit());
