/**
 * 把 tools/cover.html 渲染成 PNG（宣传用封面图）。
 *
 * 用法：
 *   electron tools/render-cover.js --w=2400 --h=1350 --out=docs/cover/afdian-cover.png
 *   electron tools/render-cover.js --w=2160 --h=2160 --out=docs/cover/xianyu-cover.png
 *
 * 直接给 2 倍尺寸（2400 宽 / 2160 方），CSS 里全是 vh 单位，布局比例不变，
 * 相当于 Retina 2x 输出，平台压缩后依然清晰。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

function arg(name, fallback) {
  const hit = process.argv.slice(2).find((s) => s.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const W = parseInt(arg('w', '2400'), 10);
const H = parseInt(arg('h', '1350'), 10);
const OUT = path.resolve(__dirname, '..', arg('out', 'docs/cover/cover.png'));
const PAGE = path.join(__dirname, 'cover.html');

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: W,
    height: H,
    show: false,
    frame: false,
    resizable: false,
    backgroundColor: '#0d0f14',
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
    },
  });
  win.setContentSize(W, H);

  await win.loadFile(PAGE);

  // 等图片和字体都就位，否则截出来是空白占位
  try {
    await win.webContents.executeJavaScript(`new Promise((res) => {
      const img = document.getElementById('shot');
      const go = () => document.fonts.ready.then(() => setTimeout(res, 150));
      if (img && !img.complete) { img.onload = go; img.onerror = go; } else { go(); }
    })`, true);
  } catch (e) {
    console.log('[warn] 等待资源时出错：' + e.message);
  }

  await new Promise((r) => setTimeout(r, 400));

  const img = await win.webContents.capturePage();
  const size = img.getSize();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, img.toPNG());
  console.log('saved ' + OUT + '  ' + size.width + 'x' + size.height);

  app.quit();
}).catch((e) => {
  console.error('失败：' + e.message);
  app.exit(1);
});
