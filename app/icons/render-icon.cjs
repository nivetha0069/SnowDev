// Renders icons/icon.svg to icons/icon.png (512 px, transparent) with Electron's own Chromium.
//   npx electron icons/render-icon.cjs icons/icon.svg icons/icon.png
// icon.ico is made from the PNG (16 to 256 px), for example with Pillow:
//   python -c "from PIL import Image; Image.open('icons/icon.png').save('icons/icon.ico', sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])"
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const [svgPath, outPath] = process.argv.slice(-2);
setTimeout(() => { console.error('timed out'); app.exit(2); }, 30000);
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  console.log('ready');
  const win = new BrowserWindow({ show: false, width: 512, height: 512, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
  win.webContents.setFrameRate(10);
  let loaded = false, n = 0;
  win.webContents.on('paint', (_e, _dirty, image) => {
    if (!loaded || ++n < 3) return;
    fs.writeFileSync(outPath, image.toPNG());
    console.log('saved', image.getSize());
    app.exit(0);
  });
  const svg = fs.readFileSync(svgPath, 'utf8');
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`));
  console.log('loaded'); loaded = true; win.webContents.invalidate();
});
