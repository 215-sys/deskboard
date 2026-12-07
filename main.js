'use strict';

const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, clipboard,
  screen, desktopCapturer, nativeImage, shell, dialog, nativeTheme,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const crypto = require('crypto');

// ---------------------------------------------------------------- 运行时开销
// 这个工具的数据量很小（几十个块 + 文本），把 V8 老生代堆限在务实上限，
// 避免长期挂在托盘后堆只涨不落；同时不预留过大的新生代。
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256 --max-semi-space-size=4');

// ---------------------------------------------------------------- 基础路径
const PACKED = app.isPackaged;
const BASE_DIR =
  process.env.PORTABLE_EXECUTABLE_DIR ||
  (PACKED ? path.dirname(process.execPath) : __dirname);
const DATA_DIR = path.join(BASE_DIR, 'data');
const IMG_DIR = path.join(DATA_DIR, 'images');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const ICON_DIR = path.join(DATA_DIR, 'icons');
const DB_FILE = path.join(DATA_DIR, 'board.json');

for (const d of [DATA_DIR, IMG_DIR, BACKUP_DIR, ICON_DIR]) {
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- 运行日志
// 打包版没有控制台，出问题时用户只能描述"它不见了"。留一份很小的滚动日志，
// 记启动、窗口矩形、停靠收放、渲染进程崩溃这些关键节点，排查时直接看文件。
const LOG_FILE = path.join(DATA_DIR, 'app.log');
function logLine(tag, msg) {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size > 256 * 1024) fs.truncateSync(LOG_FILE, 0); // 超过 256KB 清空，别让日志蛀内存
  } catch (e) { /* 文件还不存在 */ }
  try {
    const t = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const ts = `${p2(t.getHours())}:${p2(t.getMinutes())}:${p2(t.getSeconds())}.${String(t.getMilliseconds()).padStart(3, '0')}`;
    fs.appendFileSync(LOG_FILE, `${ts} [${tag}] ${msg}\n`);
  } catch (e) { /* ignore */ }
}

process.on('uncaughtException', (e) => logLine('crash', (e && e.stack) || String(e)));
process.on('unhandledRejection', (e) => logLine('reject', (e && e.stack) || String(e)));

// ---------------------------------------------------------------- 数据存储
const DEFAULT_STORE = {
  version: 1,
  settings: {
    shortcut: 'Ctrl+Alt+B',
    shotShortcut: 'Ctrl+Alt+S',
    clipboardWatch: true,
    clipboardMax: 30,
    hideOnBlur: false,
    autostart: false,
    theme: 'system',
    palette: 'mist',
    glass: false,
    glassAlpha: 0.72,
    bounds: null,
    boundsNormal: null, // 贴顶停靠前的普通位置，切回「常驻桌面」时复原
    gridGap: 14,
    alwaysOnTop: true,
    // 'normal' = 常驻桌面；'top' = 贴屏幕顶部、自动向上收起（老版 QQ 那种）
    dock: 'top',
    dockHintShown: false,
    pinIcon: 'pin',
    translateProvider: 'none',
    translateTo: 'zh',
    baiduAppId: '',
    baiduKey: '',
    llmBaseUrl: 'https://api.deepseek.com/v1',
    llmModel: 'deepseek-chat',
    llmKey: '',
    ocrLang: 'chi_sim+eng',
  },
  boards: [],
  activeBoardId: null,
  clipboard: [],
};

function uid(prefix) {
  return (prefix || 'b') + '_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

function loadStore() {
  let s = null;
  try {
    s = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    s = null;
  }
  if (!s || typeof s !== 'object') s = JSON.parse(JSON.stringify(DEFAULT_STORE));
  s.settings = Object.assign({}, DEFAULT_STORE.settings, s.settings || {});
  s.boards = Array.isArray(s.boards) && s.boards.length ? s.boards : [];
  s.clipboard = Array.isArray(s.clipboard) ? s.clipboard : [];
  if (!s.boards.length) {
    const id = uid('board');
    s.boards = [{ id, name: '默认白板', blocks: [], createdAt: Date.now() }];
    s.activeBoardId = id;
  }
  for (const b of s.boards) {
    if (!Array.isArray(b.blocks)) b.blocks = [];
    if (!b.name) b.name = '白板';
  }
  if (!s.boards.some((b) => b.id === s.activeBoardId)) s.activeBoardId = s.boards[0].id;
  return s;
}

let store = loadStore();
let firstRun = false;
try { firstRun = !fs.existsSync(DB_FILE); } catch (e) { firstRun = true; }
let saveTimer = null;

function saveStoreNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 1), 'utf8');
    fs.renameSync(tmp, DB_FILE);
    dailyBackup();
  } catch (e) {
    console.error('save failed', e);
  }
}

function saveStore() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveStoreNow, 260);
}

let lastBackupDay = '';
function dailyBackup() {
  const day = new Date().toISOString().slice(0, 10);
  if (day === lastBackupDay) return;
  lastBackupDay = day;
  try {
    const target = path.join(BACKUP_DIR, `board-${day}.json`);
    if (!fs.existsSync(target)) fs.copyFileSync(DB_FILE, target);
    const files = fs.readdirSync(BACKUP_DIR).filter((f) => /^board-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    while (files.length > 14) {
      const old = files.shift();
      try { fs.unlinkSync(path.join(BACKUP_DIR, old)); } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- 窗口
let win = null;
let tray = null;
let shotWin = null;
let shotRestoreWin = false;
let quitting = false;

function safeSend(chan, payload) {
  if (!win || win.isDestroyed()) return;
  if (payload !== undefined) {
    try {
      structuredClone(payload);
    } catch (e) {
      console.log('[bad-payload]', chan, e.message);
      return;
    }
  }
  try {
    win.webContents.send(chan, payload);
  } catch (e) {
    console.log('[send-fail]', chan, e.message);
  }
}

const ACCEL_FIX = (s) =>
  String(s || '')
    .replace(/ctrl/gi, 'Control')
    .replace(/cmd|command/gi, 'Command')
    .replace(/opt|option/gi, 'Alt')
    .replace(/\s+/g, '');

// 分数缩放（1.25 / 1.5）下，窗口坐标若落在半个设备像素上，系统每次都会"修正"1~2px，
// 保存再恢复就会让窗口一次比一次大。这里把位置与尺寸对齐到设备像素网格上。
let dpiGridCache = 0;
function dpiGrid() {
  // screen 模块要等 app ready 才能用，所以这里懒算
  if (dpiGridCache) return dpiGridCache;
  let sf = 1;
  try { sf = screen.getPrimaryDisplay().scaleFactor || 1; } catch (e) { sf = 1; }
  dpiGridCache = 8;
  for (const g of [1, 2, 4, 8]) if (Math.abs(sf * g - Math.round(sf * g)) < 1e-6) { dpiGridCache = g; break; }
  return dpiGridCache;
}

function snapBounds(b) {
  const grid = dpiGrid();
  const q = (v) => Math.round((Number(v) || 0) / grid) * grid;
  return { x: q(b.x), y: q(b.y), width: q(b.width), height: q(b.height) };
}

function initialBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  const w = Math.max(440, Math.min(760, Math.round(wa.width / 3)));
  const h = Math.max(480, Math.min(900, Math.round(wa.height * 0.66)));
  const b = store.settings.bounds;
  if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return b.x < a.x + a.width - 80 && b.x + 120 > a.x && b.y < a.y + a.height - 60 && b.y + 60 > a.y;
    });
    if (visible) return snapBounds({ x: b.x, y: b.y, width: Math.max(420, b.width || w), height: Math.max(360, b.height || h) });
  }
  return snapBounds({
    width: w,
    height: h,
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + Math.min(120, (wa.height - h) / 3)),
  });
}

// 窗口一律走「透明窗口 + CSS 自带圆角/描边」。
// 原因：frame:false 但 resizable:true 时，Windows 依然会画一圈约 7px 的窗口边框（浅灰 #f3f3f3）
// 和一层系统投影，用户看到的就是「白圈 + 四周黑白渐变」。thickFrame:false 关掉系统调整边框，
// 拖边缩放改由渲染层的把手 + setBounds 自己实现；transparent:true 让窗口不再画任何底色。

function createWindow() {
  const b = initialBounds();
  win = new BrowserWindow({
    ...b,
    show: false,
    frame: false,
    thickFrame: false,
    // 让 width/height 就是网页区域尺寸：分数缩放下也不会因为 1px 边框每次重启漂 1 像素
    useContentSize: true,
    resizable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: store.settings.alwaysOnTop !== false,
    hasShadow: false,
    transparent: true,
    roundedCorners: false,
    backgroundColor: '#00000000',
    title: 'DeskBoard',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      // 窗口收起时让 Chromium 正常降频，省电也省一点常驻内存
      backgroundThrottling: true,
    },
  });

  // 透明无边框窗口首次创建时系统会多塞约 2px，用 setBounds 校正一次，避免窗口越开越大
  try { win.setBounds(b); } catch (e) { /* ignore */ }
  win.setAlwaysOnTop(store.settings.alwaysOnTop !== false, 'floating');
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (e) { /* ignore */ }

  // 停靠模式：直接把窗口摆到屏幕顶部，后面交给 dockTick 管收放
  if (dockOn()) {
    // 第一次进入停靠（升级上来的老用户）先记下原来待的位置，切回常驻时好复原
    if (!store.settings.boundsNormal) {
      const d0 = dockDisplay();
      if (!d0 || b.y >= d0.workArea.y + 16) {
        store.settings.boundsNormal = snapBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
        saveStore();
      }
    }
    dockDispId = null;
    try {
      win.setBounds(snapBounds({ x: b.x, y: dockTopY(), width: b.width, height: b.height }));
    } catch (e) { /* ignore */ }
  }

  // 图片复制走 Web 剪贴板 API，这里放行"写剪贴板"权限（读权限不放）
  try {
    const ses = win.webContents.session;
    const allowWrite = (permission) => permission === 'clipboard-sanitized-write' || permission === 'clipboard-write';
    ses.setPermissionRequestHandler((wc, permission, callback) => {
      if (!PACKED) console.log('[perm-req]', permission);
      callback(allowWrite(permission));
    });
    ses.setPermissionCheckHandler((wc, permission) => {
      if (!PACKED) console.log('[perm-check]', permission);
      return allowWrite(permission);
    });
  } catch (e) { console.log('[perm] init failed', e.message); }

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.webContents.on('console-message', (e) => {
    if (e && e.message) console.log('[renderer]', String(e.message).slice(0, 300));
  });
  win.webContents.on('render-process-gone', (_e, d) => { console.log('[gone]', JSON.stringify(d)); logLine('gone', JSON.stringify(d)); });
  win.webContents.on('preload-error', (_e, p, err) => { console.log('[preload-error]', p, err && err.message); logLine('preload', String(err && err.message)); });
  win.webContents.on('did-fail-load', (_e, code, desc) => logLine('load-fail', code + ' ' + desc));

  // 仅开发期：--ui=list|clip|set|dark 直接打开对应界面，方便截图核对
  if (!PACKED) {
    const arg = process.argv.find((a) => a.indexOf('--ui=') === 0);
    const ui = arg ? arg.split('=')[1] : '';
    const map = {
      list: "document.querySelector('#viewSeg button[data-view=list]').click()",
      board: "document.querySelector('#viewSeg button[data-view=board]').click()",
      clip: "document.getElementById('btnClip').click()",
      set: "document.getElementById('btnSet').click()",
      dark: "document.querySelector('#themeSeg button[data-theme=dark]').click()",
      light: "document.querySelector('#themeSeg button[data-theme=light]').click()",
    };
    const jsArg = process.argv.find((a) => a.indexOf('--js=') === 0);
    if (jsArg) {
      const code = jsArg.slice(5);
      win.webContents.once('did-finish-load', () => {
        setTimeout(() => {
          if (win && !win.isDestroyed()) win.webContents.executeJavaScript(code).catch((err) => console.log('[js]', err.message));
        }, 900);
      });
    }
    if (map[ui]) {
      win.webContents.once('did-finish-load', () => {
        setTimeout(() => {
          if (win && !win.isDestroyed()) win.webContents.executeJavaScript(map[ui]).catch(() => {});
        }, 700);
      });
    }
  }

  win.on('move', persistBoundsThrottled);
  win.on('resize', () => { persistBoundsThrottled(); });

  // 窗口常驻桌面：不跟随失焦隐藏，只有点右上角「收起」或托盘菜单才收起。
  // 但 Windows 的「显示桌面」(Win+D / 任务栏最右角那条按钮) 不认 alwaysOnTop，
  // 它会绕过置顶状态把窗口最小化，小挂件于是"消失"。这里立刻把它拉回来。
  win.on('minimize', () => {
    if (!guardArmed()) return;
    // 等系统的收起动画走完再 restore，否则会和动画打架、窗口卡在半透明中间态
    setTimeout(() => guardWake('minimize-event'), 120);
  });

  // WM_SYSCOMMAND 能看出"是谁让它最小化的"（SC_MINIMIZE=0xf020），
  // 开发期打一行日志，方便确认到底是显示桌面还是别的东西在动它。
  try {
    win.hookWindowMessage(0x0112, (wParam) => {
      try {
        if (!wParam || !wParam.readUInt32LE) return;
        const cmd = wParam.readUInt32LE(0) & 0xffff;
        if (!PACKED && cmd === 0xf020) console.log('[wmsg] SC_MINIMIZE');
        if (cmd === 0xf020 && guardArmed()) setTimeout(() => guardWake('sc-minimize'), 120);
      } catch (e) { /* ignore */ }
    });
  } catch (e) { /* 非 Windows 或旧版本没有这个 API */ }

  win.on('close', (e) => {
    if (!quitting) { e.preventDefault(); hideWindow(); }
  });

  if (!PACKED) console.log('[win] resizable=' + win.isResizable() + ' bounds=' + JSON.stringify(win.getBounds()));
  logLine('win', 'bounds=' + JSON.stringify(win.getBounds()) + ' dock=' + store.settings.dock);
  return win;
}

let boundsTimer = null;

// 拖边缩放：渲染层的把手只负责报告鼠标位移，窗口尺寸在主进程算，
// 这样不受 CSS 变换 / 缩放比例影响（屏幕坐标本身就是 DIP）
let resizeState = null;
const MIN_W = 380;
const MIN_H = 300;

function persistBoundsThrottled() {
  if (boundsTimer) clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    const b = snapBounds(win.getBounds());
    // 顶部自动收起时，窗口的 y 会跑到屏幕外，只记"展开时"的坐标
    if (dockOn()) b.y = dockTopY();
    else store.settings.boundsNormal = b; // 顺手记住没贴顶时的位置
    store.settings.bounds = b;
    saveStore();
  }, 500);
}

// --------------------------------------------------- 顶部自动收起（老版 QQ 手感）
// 贴到屏幕顶部，鼠标离开一会儿就整体向上滑走，只留 PEEK 像素的残边；
// 鼠标扫到屏幕上边缘（落在窗口横向范围内）再滑下来。
// 不靠渲染层 transform：窗口是透明的，直接挪窗口的 y 最干净，
// 也不会让"看不见但还在"的那块区域吃掉桌面点击。
const DOCK_PEEK = 4;         // 收起后留在屏幕内的像素，既能发现又能点（取偶数，好对齐设备像素）
const DOCK_HIDE_DELAY = 520; // 鼠标离开后多久开始滑走
const DOCK_ANIM_MS = 190;    // 滑动时长
const DOCK_TICK_MS = 110;    // 光标轮询间隔

let dockTimer = null;
let dockAnim = null;
let dockShown = true;   // 当前是不是"滑下来"的状态
let dockBusy = false;   // 动画进行中，别叠加
let dockLeaveAt = 0;
let dockDispId = null;  // 钉在哪块屏上，是多屏时不跑偏的关键
let fakeCursor = null;  // 仅开发期：--docktest 用它模拟鼠标位置，正常运行时永远是 null
let dockContentBox = null; // 停靠期间固定的内容尺寸，防止每次滑动画一次窗口长大 2px

function dockOn() {
  return store.settings.dock === 'top';
}

function dockDisplay() {
  try {
    const all = screen.getAllDisplays();
    const hit = dockDispId != null ? all.find((d) => String(d.id) === String(dockDispId)) : null;
    if (hit) return hit;
    if (win && !win.isDestroyed()) {
      const b = win.getBounds();
      const d = screen.getDisplayNearestPoint({ x: b.x + Math.round(b.width / 2), y: b.y + Math.round(b.height / 2) });
      dockDispId = d.id;
      return d;
    }
  } catch (e) { /* ignore */ }
  try { return screen.getPrimaryDisplay(); } catch (e) { return null; }
}

function dockTopY() {
  const d = dockDisplay();
  return d ? Math.round(d.workArea.y) : 0;
}

function dockHiddenY(h) {
  return dockSnapY(dockTopY() - h + DOCK_PEEK);
}

// 1.5 倍这类分数缩放里，y 落在半个设备像素上会让系统一边挪一边"修正"，
// 表现出来就是滑一次窗口长一点。所有位移都先对齐到设备像素栅格。
function dockSnapY(y) {
  const g = dpiGrid();
  return Math.round(y / g) * g;
}

function dockSetY(y) {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const sy = dockSnapY(y);
  if (b.y === sy) return;
  // 坑：这个透明窗口每调一次 setBounds 就会自己长 2px（752→754→756…），
  // 而 getContentSize 会跟着涨。所以在停靠期间把内容尺寸拍一次快照（同样对齐栅格），
  // 之后只用这组数字，让每次请求的矩形完全一致，窗口就不会越滑越大。
  if (!dockContentBox) {
    const cs = win.getContentSize();
    dockContentBox = { w: Math.round(cs[0] / dpiGrid()) * dpiGrid(), h: Math.round(cs[1] / dpiGrid()) * dpiGrid() };
    logLine('dock', 'content=' + dockContentBox.w + 'x' + dockContentBox.h + ' outer=' + b.width + 'x' + b.height);
  }
  win.setBounds({ x: b.x, y: sy, width: dockContentBox.w, height: dockContentBox.h });
}

function dockAnimate(toY, done) {
  if (!win || win.isDestroyed()) return;
  if (dockAnim) { clearInterval(dockAnim); dockAnim = null; }
  const fromY = win.getBounds().y;
  const dy = toY - fromY;
  if (!dy) { dockBusy = false; if (done) done(); return; }
  dockBusy = true;
  const t0 = Date.now();
  dockAnim = setInterval(() => {
    if (!win || win.isDestroyed()) { clearInterval(dockAnim); dockAnim = null; dockBusy = false; return; }
    const p = Math.min(1, (Date.now() - t0) / DOCK_ANIM_MS);
    const e = 1 - Math.pow(1 - p, 3); // easeOutCubic：起手快、收尾稳
    dockSetY(Math.round(fromY + dy * e));
    if (p >= 1) {
      clearInterval(dockAnim);
      dockAnim = null;
      dockBusy = false;
      const fb = win.getBounds();
      logLine('dock', 'anim done y=' + fb.y + ' h=' + fb.height);
      if (done) done();
    }
  }, 16);
}

function dockSlideUp(force) {
  if (!dockOn() || !win || win.isDestroyed()) return;
  if (!force && (!dockShown || dockBusy)) return;
  if (resizeState) return; // 正在拖边缩放，先别动
  dockShown = false;
  dockLeaveAt = 0;
  const h = dockContentBox ? dockContentBox.h : win.getBounds().height;
  dockAnimate(dockHiddenY(h));
}

function dockSlideDown() {
  if (!dockOn() || !win || win.isDestroyed()) return;
  if (dockShown && !dockBusy) return;
  dockShown = true;
  dockLeaveAt = 0;
  dockAnimate(dockTopY());
}

function dockTick() {
  if (!dockOn() || !win || win.isDestroyed() || !win.isVisible() || dockBusy) return;
  let pt;
  try { pt = fakeCursor || screen.getCursorScreenPoint(); } catch (e) { return; }
  const b = win.getBounds();
  const topY = dockTopY();

  if (!dockShown) {
    // 收起状态：光标碰到屏幕上边缘、或碰到那条残边（横向要对得上）就滑下来
    const inX = pt.x >= b.x - 8 && pt.x <= b.x + b.width + 8;
    if (inX && pt.y <= topY + 2) dockSlideDown();
    return;
  }

  // 展开状态：用户可能把它拖离了顶部，重新吸回去
  if (Math.abs(b.y - topY) > 1) { dockSetY(topY); return; }

  const inWin = pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height;
  if (inWin) { dockLeaveAt = 0; return; }
  if (!dockLeaveAt) dockLeaveAt = Date.now() + DOCK_HIDE_DELAY;
  else if (Date.now() >= dockLeaveAt) dockSlideUp();
}

function armDock() {
  if (!dockTimer) dockTimer = setInterval(dockTick, DOCK_TICK_MS);
}

function disarmDock() {
  if (dockTimer) { clearInterval(dockTimer); dockTimer = null; }
  if (dockAnim) { clearInterval(dockAnim); dockAnim = null; }
  dockBusy = false;
  dockLeaveAt = 0;
  dockShown = true;
}

// 切换停靠方式：normal ⇄ top
function applyDockMode(next, preview) {
  const mode = next === 'top' ? 'top' : 'normal';
  store.settings.dock = mode;
  saveStore();
  if (!win || win.isDestroyed()) return mode;
  dockContentBox = null; // 尺寸快照作废，下次滑动重新拍

  if (mode === 'top') {
    // 记住"没贴顶时"待的位置，将来切回常驻桌面要能回到原处
    const cur = snapBounds(win.getBounds());
    const wa = dockDisplay() ? dockDisplay().workArea : { y: 0 };
    if (cur.y >= wa.y + 16) store.settings.boundsNormal = cur;
    saveStore();
    dockDispId = null;
    dockShown = true;
    dockSetY(dockTopY());
    armDock();
    // 刚切过来先亮个面，再按 QQ 的习惯自己收上去
    if (preview !== false) setTimeout(() => { if (dockOn() && !dockBusy) dockSlideUp(true); }, 1400);
  } else {
    disarmDock();
    const saved = store.settings.boundsNormal || store.settings.bounds;
    const d = dockDisplay();
    const wa = d ? d.workArea : { y: 0, height: 1080 };
    if (saved && typeof saved.y === 'number') {
      const y = Math.max(wa.y, Math.min(saved.y, wa.y + wa.height - 80));
      dockAnimate(y);
    }
  }
  notifySettings();
  return mode;
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  hibernating = false;
  armGuard();
  if (dockOn()) {
    // 停靠模式下呼出 = 贴回顶部并滑下来，不再回到上次的位置
    const cur = win.getBounds();
    if (!win.isVisible()) win.show();
    dockShown = true;
    dockLeaveAt = 0;
    armDock();
    dockSetY(dockTopY());
    if (cur.y !== dockTopY()) dockAnimate(dockTopY());
    win.focus();
    logLine('show', 'dock y=' + win.getBounds().y + ' visible=' + win.isVisible());
    // 第一次进停靠模式给一句提示，免得用户以为程序不见了
    if (!store.settings.dockHintShown) {
      store.settings.dockHintShown = true;
      saveStore();
      setTimeout(() => safeSend('ui:hint', '已贴到屏幕顶部：鼠标离开会自动收起，把鼠标扫到屏幕上边缘就能再滑下来'), 900);
    }
    safeSend('win:shown');
    return;
  }
  const b = initialBounds();
  const cur = win.getBounds();
  const onScreen = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return cur.x < a.x + a.width - 80 && cur.x + 120 > a.x && cur.y < a.y + a.height - 60 && cur.y + 60 > a.y;
  });
  if (!onScreen) win.setBounds(b);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  safeSend('win:shown');
}

function hideWindow() {
  if (!win || win.isDestroyed()) return;
  // 停靠模式下「收起」= 向上滑走，不真隐藏：鼠标扫到顶部还能滑回来
  if (dockOn()) { dockSlideUp(true); return; }
  hibernating = true; // 先关门再藏，守卫不会把它抢回来
  win.hide();
}

// ------------------------------------------------------- 常驻守卫 (显示桌面)
// 语义：「只有当用户点右上角松开时，窗口才允许消失」。
// 所以维护一个 hibernating 标记：凡是程序自己让位（收起 / 截图抓屏）都置 true，
// 守卫看到 true 就完全不插手；否则一旦发现被最小化或不见了，就立刻还原。
let hibernating = true; // 建窗时 show:false，先按"藏起来"算，等 showWindow 再放开
let guardTimer = null;
let guardLast = 0;

function guardArmed() {
  return !!win && !win.isDestroyed() && !hibernating && !quitting;
}

function guardWake(why) {
  if (!guardArmed()) return;
  const now = Date.now();
  if (now - guardLast < 300) return; // 事件和看门狗可能同时来，去重
  let acted = '';
  try {
    if (win.isMinimized()) { win.restore(); acted = 'restore'; }
    else if (!win.isVisible()) { win.showInactive(); acted = 'show'; }
  } catch (e) { return; }
  if (!acted) return;
  guardLast = now;
  // 还原后重新断言一次置顶层级，避免被别家置顶窗口压在下面
  try { win.setAlwaysOnTop(store.settings.alwaysOnTop !== false, 'floating'); } catch (e) { /* ignore */ }
  if (!PACKED) console.log('[guard]', why, '->', acted);
  safeSend('win:shown');
}

// 看门狗：只读两个廉价的原生状态位。200ms 一次，CPU 开销可以忽略，
// 但能兜住那些"不发 minimize 事件"的系统实现差异（虚拟桌面切换、Aero Peek 等）。
function armGuard() {
  if (guardTimer) return;
  guardTimer = setInterval(() => guardWake('watchdog'), 200);
}

// ---------------------------------------------------------------- 托盘
function trayImage() {
  const p = path.join(__dirname, 'assets', 'tray.png');
  const img = nativeImage.createFromPath(p);
  return img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 16, height: 16 });
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '打开白板', accelerator: 'Control+Alt+B', click: () => showWindow() },
    { label: '框选截图入板', click: () => startShot() },
    { type: 'separator' },
    { label: '开机自启', type: 'checkbox', checked: !!store.settings.autostart, click: (mi) => setAutostart(mi.checked) },
    { label: '监听剪贴板', type: 'checkbox', checked: !!store.settings.clipboardWatch, click: (mi) => { store.settings.clipboardWatch = mi.checked; saveStore(); notifySettings(); } },
    { type: 'separator' },
    { label: '打开数据目录', click: () => shell.openPath(DATA_DIR) },
    { label: '备份一份', click: () => backupNow() },
    { type: 'separator' },
    { label: '退出 DeskBoard', click: () => { quitting = true; app.quit(); } },
  ]);
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(buildTrayMenu());
  tray.setToolTip('DeskBoard · ' + (store.settings.shortcut || 'Ctrl+Alt+B') + ' 呼出');
}

function createTray() {
  tray = new Tray(trayImage());
  tray.on('click', () => showWindow());
  tray.on('double-click', () => showWindow());
  refreshTray();
}

// ---------------------------------------------------------------- 快捷键
function registerShortcuts() {
  globalShortcut.unregisterAll();
  const s = store.settings;
  let okMain = false;
  const candidates = [s.shortcut, 'Control+Alt+B'].filter(Boolean);
  for (const c of candidates) {
    try {
      if (globalShortcut.register(ACCEL_FIX(c), () => showWindow())) { okMain = true; break; }
    } catch (e) { /* next */ }
  }
  for (const c of [s.shotShortcut, 'Control+Alt+S'].filter(Boolean)) {
    try { if (globalShortcut.register(ACCEL_FIX(c), () => startShot())) break; } catch (e) { /* next */ }
  }
  return okMain;
}

// ---------------------------------------------------------------- 剪贴板
// 注意：部分 Electron 版本的 clipboard.readText() 返回 Promise，这里统一兼容同步/异步
let lastClipText = '';
let selfWriteText = null;
let clipTimer = null;
let clipBusy = false;

async function readClipText() {
  try {
    const r = clipboard.readText();
    if (typeof r === 'string') return r;
    if (r && typeof r.then === 'function') {
      const v = await r;
      return typeof v === 'string' ? v : String(v == null ? '' : v);
    }
    return String(r == null ? '' : r);
  } catch (e) {
    return '';
  }
}

function startClipWatch() {
  if (clipTimer) clearInterval(clipTimer);
  readClipText().then((t) => { lastClipText = t; }).catch(() => {});
  clipTimer = setInterval(() => {
    if (clipBusy || !store.settings.clipboardWatch) return;
    clipBusy = true;
    readClipText()
      .then((t) => {
        if (!t || t === lastClipText) return;
        lastClipText = t;
        if (selfWriteText !== null && t === selfWriteText) return;
        pushClip(t);
      })
      .catch(() => {})
      .finally(() => { clipBusy = false; });
  }, 700);
}

function pushClip(text) {
  if (typeof text !== 'string' || !text) return;
  const trimmed = text.length > 20000 ? text.slice(0, 20000) : text;
  const first = store.clipboard[0];
  if (first && first.text === trimmed) return;
  store.clipboard.unshift({ id: uid('clip'), text: trimmed, ts: Date.now() });
  const max = Math.max(5, store.settings.clipboardMax || 30);
  store.clipboard = store.clipboard.slice(0, max);
  saveStore();
  safeSend('clip:changed', store.clipboard);
}

function writeClip(text) {
  const t = String(text == null ? '' : text);
  try {
    const r = clipboard.writeText(t);
    if (r && typeof r.then === 'function') r.catch(() => {});
  } catch (e) { /* ignore */ }
  selfWriteText = t;
  lastClipText = t;
}

// 模拟 Ctrl+V 到前台窗口
const SEND_PASTE_PS = [
  "$sig='[DllImport(\"user32.dll\")] public static extern void keybd_event(byte b, byte s, uint f, System.IntPtr e);';",
  'Add-Type -MemberDefinition $sig -Name K -Namespace W;',
  '[W.K]::keybd_event(0x11,0,0,[IntPtr]::Zero);Start-Sleep -Milliseconds 30;',
  '[W.K]::keybd_event(0x56,0,0,[IntPtr]::Zero);Start-Sleep -Milliseconds 30;',
  '[W.K]::keybd_event(0x56,0,2,[IntPtr]::Zero);Start-Sleep -Milliseconds 20;',
  '[W.K]::keybd_event(0x11,0,2,[IntPtr]::Zero);',
].join('');

function sendPasteToFront() {
  try {
    spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', SEND_PASTE_PS], {
      windowsHide: true, detached: true, stdio: 'ignore',
    }).unref();
  } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- 开机自启
function startupShortcutPath() {
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'DeskBoard.lnk');
}

function setAutostart(on) {
  store.settings.autostart = !!on;
  saveStore();
  notifySettings();
  refreshTray();
  const lnk = startupShortcutPath();
  if (!on) { try { fs.unlinkSync(lnk); } catch (e) { /* ignore */ } return true; }
  if (!PACKED) return false;
  const target = process.execPath;
  const ps = [
    '$s=(New-Object -ComObject WScript.Shell).CreateShortcut(' + JSON.stringify(lnk) + ');',
    '$s.TargetPath=' + JSON.stringify(target) + ';',
    '$s.WorkingDirectory=' + JSON.stringify(path.dirname(target)) + ';',
    '$s.IconLocation=' + JSON.stringify(target + ',0') + ';',
    '$s.Save();',
  ].join('');
  try {
    spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true });
  } catch (e) { return false; }
  return true;
}

function notifySettings() {
  safeSend('settings:changed', store.settings);
}

// ---------------------------------------------------------------- 截图
async function startShot() {
  if (shotWin) return;
  let disp;
  try {
    const pt = screen.getCursorScreenPoint();
    disp = screen.getDisplayNearestPoint(pt);
  } catch (e) {
    disp = screen.getPrimaryDisplay();
  }
  const sf = disp.scaleFactor || 1;
  // 先把自己藏起来再抓屏，否则白板本身会被截进画面里
  if (win && win.isVisible()) { shotRestoreWin = true; hibernating = true; win.hide(); } else shotRestoreWin = false;
  if (shotRestoreWin) await new Promise((r) => setTimeout(r, 120));

  let dataUrl = '';
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(disp.size.width * sf), height: Math.round(disp.size.height * sf) },
    });
    const src =
      sources.find((s) => String(s.display_id) === String(disp.id)) ||
      sources[0];
    if (!src) throw new Error('no screen source');
    dataUrl = src.thumbnail.toDataURL();
  } catch (e) {
    if (shotRestoreWin) { shotRestoreWin = false; showWindow(); }
    dialog.showMessageBox({ message: '截图失败：' + e.message });
    return;
  }

  shotWin = new BrowserWindow({
    x: disp.bounds.x,
    y: disp.bounds.y,
    width: disp.bounds.width,
    height: disp.bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });
  shotWin.setAlwaysOnTop(true, 'screen-saver');
  shotWin.setIgnoreMouseEvents(false);
  shotWin.loadFile(path.join(__dirname, 'renderer', 'shot.html'));
  shotWin.webContents.once('did-finish-load', () => {
    if (!shotWin || shotWin.isDestroyed()) return;
    shotWin.focus();
    shotWin.webContents.send('shot:image', { dataUrl });
  });
  // 开发期：--shotdemo 模拟一次框选，用来核对操作条
  if (!PACKED && process.argv.includes('--shotdemo')) {
    setTimeout(() => {
      if (!shotWin || shotWin.isDestroyed()) return;
      shotWin.webContents.executeJavaScript(`
        (() => {
          const d = (t, x, y) => window.dispatchEvent(new PointerEvent(t, { clientX: x, clientY: y, button: 0, bubbles: true, pointerId: 1 }));
          d('pointerdown', 260, 250); d('pointermove', 620, 430); d('pointerup', 620, 430);
        })()
      `).catch((e) => console.log('[shotdemo]', e.message));
    }, 800);
  }

  shotWin.on('closed', () => { shotWin = null; });
}

function closeShot(restore) {
  const back = restore !== false && shotRestoreWin;
  shotRestoreWin = false;
  if (shotWin && !shotWin.isDestroyed()) { shotWin.close(); }
  shotWin = null;
  // 截图是从主窗口点进来的，取消后要把白板放回来，别让它"消失"
  if (back) showWindow();
}

function saveImageDataUrl(dataUrl, prefix) {
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.*)$/i.exec(dataUrl || '');
  if (!m) return null;
  let ext = m[1].toLowerCase();
  if (ext === 'jpeg') ext = 'jpg';
  const buf = Buffer.from(m[2], 'base64');
  const name = `${prefix || 'img'}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(IMG_DIR, name), buf);
  return name;
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.ico', '.avif']);

function importImageFile(srcPath) {
  try {
    const ext = path.extname(srcPath).toLowerCase();
    if (!IMAGE_EXT.has(ext)) return null;
    const stat = fs.statSync(srcPath);
    if (stat.size > 40 * 1024 * 1024) return null;
    const name = `img-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}${ext}`;
    fs.copyFileSync(srcPath, path.join(IMG_DIR, name));
    return name;
  } catch (e) {
    return null;
  }
}


// ---------------------------------------------------------------- 本地 OCR
// 原生模块一律从 asar.unpacked 取真实路径，worker 线程读不了 asar 内部
const APP_ROOT = __dirname;
const UNPACKED_ROOT = APP_ROOT.includes('app.asar')
  ? APP_ROOT.replace(/app\.asar(?=$|[\\/])/, 'app.asar.unpacked')
  : APP_ROOT;
const TESS_LANG_DIR = path.join(UNPACKED_ROOT, 'tessdata');
const TESS_CORE_DIR = path.join(UNPACKED_ROOT, 'node_modules', 'tesseract.js-core');
const TESS_WORKER = path.join(UNPACKED_ROOT, 'node_modules', 'tesseract.js', 'src', 'worker-script', 'node', 'index.js');

let ocrWorker = null;
let ocrChain = Promise.resolve();
const ocrLogs = [];

// OCR 引擎一旦加载就会常驻约 250MB（wasm 堆 + 30MB 语言包解压），实测不会自己缩回去。
// 所以空闲一段时间就主动 terminate，下次用到再重建（实测重建约 0.7s，用户无感）。
const OCR_IDLE_MS = 60000;
let ocrIdleTimer = null;

function releaseOcrWorker(reason) {
  if (ocrIdleTimer) { clearTimeout(ocrIdleTimer); ocrIdleTimer = null; }
  const w = ocrWorker;
  ocrWorker = null;
  ocrLogs.length = 0;
  if (!w) return;
  try { w.terminate(); } catch (e) { /* ignore */ }
  if (!PACKED) console.log('[ocr] worker released (' + reason + ')');
}

function touchOcrIdle() {
  if (ocrIdleTimer) clearTimeout(ocrIdleTimer);
  ocrIdleTimer = setTimeout(() => releaseOcrWorker('idle'), OCR_IDLE_MS);
  // 定时器不应该拖住进程退出
  if (ocrIdleTimer.unref) ocrIdleTimer.unref();
}

function ocrDebugWrite(text) {
  try {
    fs.writeFileSync(path.join(DATA_DIR, 'ocr-debug.txt'), String(text), 'utf8');
  } catch (e) { /* ignore */ }
}

function ocrErrText(e) {
  const m = String((e && e.message) || e || '');
  return m.length > 200 ? m.slice(0, 200) : m;
}

async function getOcrWorker() {
  if (ocrWorker) { touchOcrIdle(); return ocrWorker; }
  if (!fs.existsSync(TESS_LANG_DIR)) {
    throw new Error('找不到 OCR 语言包：' + TESS_LANG_DIR);
  }
  const tesseract = require('tesseract.js');
  const lang = (store.settings.ocrLang || 'chi_sim+eng').split('+').filter(Boolean);
  const opts = {
    langPath: TESS_LANG_DIR,
    gzip: true,
    cacheMethod: 'none',
    logger: (m) => {
      if (ocrLogs.length < 40) ocrLogs.push(m.status + (m.progress != null ? ' ' + Math.round(m.progress * 100) + '%' : ''));
      else { ocrLogs.shift(); ocrLogs.push(m.status); }
    },
  };
  try { if (fs.existsSync(TESS_CORE_DIR)) opts.corePath = TESS_CORE_DIR; } catch (e) { /* ignore */ }
  try { if (fs.existsSync(TESS_WORKER)) opts.workerPath = TESS_WORKER; } catch (e) { /* ignore */ }
  ocrWorker = await tesseract.createWorker(lang, 1, opts);
  return ocrWorker;
}

// 中文识别结果会在字之间插空格，这里还原成连读；英文行内多空格压成一个
function tidyOcrText(raw) {
  const CJK = '[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff]';
  let t = String(raw || '');
  t = t.replace(/\r\n/g, '\n');
  // 中文识别结果会在字之间插空格，连续替换几次把整行连起来
  const reCJK = new RegExp('(' + CJK + ')[ \u3000]+(?=' + CJK + ')', 'g');
  for (let i = 0; i < 3; i += 1) t = t.replace(reCJK, '$1');
  // 全角标点前、左括号后的多余空格
  t = t.replace(/[ \u3000]+(?=[，。、；：！？）】」』,.:;!?)\]}])/g, '');
  t = t.replace(/(?<=[（【「『(\[{])[ \u3000]+/g, '');
  // 行内多余空格（只压缩空格与制表符）
  t = t.replace(/ {2,}/g, ' ');
  return t
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function recognizeImageFile(file) {
  if (!file || !fs.existsSync(file)) return { ok: false, msg: '图片不存在' };
  const job = async () => {
    const t0 = Date.now();
    const worker = await getOcrWorker();
    // 一律传 Buffer：tesseract 的 is-url 会把 D://... 误判成网址去 fetch（实测踩过）
    let input = null;
    try {
      const img = nativeImage.createFromPath(file);
      if (!img.isEmpty()) {
        const size = img.getSize();
        if (size.width && size.width < 820) {
          const k = Math.min(2, 900 / size.width);
          input = img.resize({ width: Math.round(size.width * k), quality: 'best' }).toPNG();
        }
      }
    } catch (e) { /* 退回直接读文件 */ }
    if (!input) input = fs.readFileSync(file);
    const { data } = await worker.recognize(input);
    touchOcrIdle();
    if (process.argv.includes('--rawdump')) {
      try { fs.writeFileSync(path.join(DATA_DIR, 'raw-ocr.txt'), String(data.text || ''), 'utf8'); } catch (e) { /* ignore */ }
    }
    ocrDebugWrite('ok\nlangDir=' + TESS_LANG_DIR + '\ncoreDir=' + TESS_CORE_DIR + '\nlogs=' + JSON.stringify(ocrLogs));
    return {
      ok: true,
      text: tidyOcrText(data.text),
      confidence: Math.round(data.confidence || 0),
      ms: Date.now() - t0,
    };
  };
  const run = ocrChain.then(job, job);
  ocrChain = run.catch(() => {});
  try {
    const r = await run;
    if (!r.text) return { ok: false, msg: '这张图里没认出文字', confidence: r.confidence, ms: r.ms };
    return r;
  } catch (e) {
    // worker 崩溃后下次重新建
    try { if (ocrWorker) await ocrWorker.terminate(); } catch (err) { /* ignore */ }
    ocrWorker = null;
    ocrDebugWrite([
      'time=' + new Date().toISOString(),
      'packed=' + PACKED,
      'langDir=' + TESS_LANG_DIR + ' exists=' + fs.existsSync(TESS_LANG_DIR),
      'coreDir=' + TESS_CORE_DIR + ' exists=' + fs.existsSync(TESS_CORE_DIR),
      'worker=' + TESS_WORKER + ' exists=' + fs.existsSync(TESS_WORKER),
      'logs=' + JSON.stringify(ocrLogs),
      'msg=' + (e && e.message),
      'stack=' + String((e && e.stack) || '').slice(0, 1200),
    ].join('\n'));
    return { ok: false, msg: '识别失败：' + ocrErrText(e) };
  }
}

// ---------------------------------------------------------------- 翻译
// 说明：实测 MyMemory / Google / Edge / LibreTranslate 公共实例均不可用，
// 因此默认走用户自备通道（百度翻译 或 OpenAI 兼容接口），未配置时明确提示。
const BAIDU_LANG = { zh: 'zh', en: 'en', ja: 'jp', ko: 'kor', fr: 'fra', de: 'de', ru: 'ru', es: 'spa' };

function httpTimeout(ms) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  return { signal: ac.signal, done: () => clearTimeout(timer) };
}

async function translateViaBaidu(text, to) {
  const { baiduAppId: appid, baiduKey: key } = store.settings;
  if (!appid || !key) return { ok: false, msg: '没填百度翻译的 APPID / 密钥' };
  const salt = String(Date.now());
  const sign = crypto.createHash('md5').update(appid + text + salt + key).digest('hex');
  const body = new URLSearchParams({ q: text, from: 'auto', to: BAIDU_LANG[to] || 'zh', appid, salt, sign });
  const t = httpTimeout(15000);
  try {
    const r = await fetch('https://fanyi-api.baidu.com/api/trans/vip/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: t.signal,
    });
    const j = await r.json();
    if (j.error_code) return { ok: false, msg: '百度翻译返回错误：' + j.error_code + ' ' + (j.error_msg || '') };
    const out = (j.trans_result || []).map((x) => x.dst).join('\n');
    return out ? { ok: true, text: out } : { ok: false, msg: '没拿到译文' };
  } catch (e) {
    return { ok: false, msg: '连不上百度翻译：' + ocrErrText(e) };
  } finally { t.done(); }
}

async function translateViaLlm(text, to) {
  const { llmBaseUrl: base, llmKey: key, llmModel: model } = store.settings;
  if (!key) return { ok: false, msg: '没填大模型接口的密钥' };
  const langName = { zh: '简体中文', en: '英文', ja: '日文', ko: '韩文', fr: '法文', de: '德文', ru: '俄文', es: '西班牙文' }[to] || '简体中文';
  const url = String(base || '').replace(/\/+$/, '') + '/chat/completions';
  const t = httpTimeout(30000);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: model || 'deepseek-chat',
        temperature: 0,
        messages: [
          { role: 'system', content: '你是专业翻译。只输出译文本身，不要解释、不要加引号、保留原文的换行结构。目标语言：' + langName },
          { role: 'user', content: text },
        ],
      }),
      signal: t.signal,
    });
    if (!r.ok) {
      const raw = await r.text().catch(() => '');
      return { ok: false, msg: '接口返回 ' + r.status + ' ' + raw.slice(0, 120) };
    }
    const j = await r.json();
    const out = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return out ? { ok: true, text: String(out).trim() } : { ok: false, msg: '接口没返回内容' };
  } catch (e) {
    return { ok: false, msg: '连不上大模型接口：' + ocrErrText(e) };
  } finally { t.done(); }
}

async function translateViaMyMemory(text, to) {
  const t = httpTimeout(15000);
  try {
    const q = new URLSearchParams({ q: text.slice(0, 480), langpair: 'autodetect|' + (BAIDU_LANG[to] || 'zh-CN').replace('zh', 'zh-CN') });
    const r = await fetch('https://api.mymemory.translated.net/get?' + q.toString(), { signal: t.signal });
    const j = await r.json();
    const out = j && j.responseData && j.responseData.translatedText;
    if (!out) return { ok: false, msg: '免费通道没返回译文' };
    if (/MYMEMORY WARNING/i.test(out)) return { ok: false, msg: '免费通道今日配额已用完，换通道或明天再试' };
    return { ok: true, text: String(out) };
  } catch (e) {
    return { ok: false, msg: '连不上免费通道：' + ocrErrText(e) };
  } finally { t.done(); }
}

async function translateText(text, to) {
  const src = String(text || '').trim();
  if (!src) return { ok: false, msg: '没有可翻译的内容' };
  const target = to || store.settings.translateTo || 'zh';
  const prov = store.settings.translateProvider || 'none';
  if (prov === 'none') return { ok: false, msg: '还没选翻译通道，去设置里配一个' };
  const fn = prov === 'baidu' ? translateViaBaidu : prov === 'openai' ? translateViaLlm : translateViaMyMemory;
  const r = await fn(src, target);
  return Object.assign({ provider: prov, to: target }, r);
}

// ---------------------------------------------------------------- 图片剪贴板
function iconUrl(name) {
  if (!name) return '';
  if (name.indexOf('icons/') === 0) {
    const f = name.slice(6);
    return 'file:///' + path.join(ICON_DIR, f).replace(/\\/g, '/').replace(/#/g, '%23');
  }
  return '';
}

// ---------------------------------------------------------------- IPC
// 统一包装：任何 handler 的返回值都先验证可序列化，避免 Electron 内部报 clone 错误却定位不到来源
function handleIpc(channel, fn) {
  ipcMain.handle(channel, async (...args) => {
    const ret = await fn(...args);
    if (ret !== undefined) {
      try { structuredClone(ret); } catch (e) {
        console.log('[bad-return]', channel, e.message);
        return null;
      }
    }
    return ret;
  });
}

function registerIpc() {
  handleIpc('store:init', () => ({
    store,
    meta: {
      packed: PACKED,
      baseDir: BASE_DIR,
      dataDir: DATA_DIR,
      imgDir: IMG_DIR,
      imgUrlBase: 'file:///' + IMG_DIR.replace(/\\/g, '/').replace(/#/g, '%23'),
      version: app.getVersion(),
      theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      shellRadius: 18,
      pinIconUrl: iconUrl(store.settings.pinIcon),
      iconsUrlBase: 'file:///' + ICON_DIR.replace(/\\/g, '/').replace(/#/g, '%23'),
    },
  }));

  handleIpc('store:save', (_e, payload) => {
    if (!payload || typeof payload !== 'object') return false;
    if (Array.isArray(payload.boards)) store.boards = payload.boards;
    if (Array.isArray(payload.clipboard)) store.clipboard = payload.clipboard.slice(0, 200);
    if (typeof payload.activeBoardId === 'string') store.activeBoardId = payload.activeBoardId;
    if (payload.settings && typeof payload.settings === 'object') {
      const s = payload.settings;
      if (typeof s.hideOnBlur === 'boolean') store.settings.hideOnBlur = s.hideOnBlur;
      if (typeof s.clipboardWatch === 'boolean') store.settings.clipboardWatch = s.clipboardWatch;
      if (typeof s.clipboardMax === 'number') store.settings.clipboardMax = Math.max(5, Math.min(200, s.clipboardMax));
      if (typeof s.theme === 'string') store.settings.theme = s.theme;
      if (typeof s.palette === 'string') store.settings.palette = s.palette;
      if (typeof s.glass === 'boolean') store.settings.glass = s.glass;
      if (typeof s.glassAlpha === 'number') store.settings.glassAlpha = Math.max(0.45, Math.min(1, s.glassAlpha));
      const prevOcrLang = store.settings.ocrLang;
      for (const k of ['translateProvider', 'translateTo', 'baiduAppId', 'baiduKey', 'llmBaseUrl', 'llmModel', 'llmKey', 'ocrLang', 'pinIcon']) {
        if (typeof s[k] === 'string') store.settings[k] = s[k];
      }
      // 语言包换了，旧的引擎还揣着旧语言，直接丢掉重建
      if (store.settings.ocrLang !== prevOcrLang) releaseOcrWorker('lang-changed');
      if (typeof s.alwaysOnTop === 'boolean') store.settings.alwaysOnTop = s.alwaysOnTop;
      if (s.dock === 'top' || s.dock === 'normal') store.settings.dock = s.dock;
    }
    saveStore();
    return true;
  });

  handleIpc('img:fromDataUrl', (_e, dataUrl) => {
    const name = saveImageDataUrl(dataUrl, 'img');
    return name;
  });

  handleIpc('img:fromPath', (_e, p) => importImageFile(p));

  handleIpc('fs:probe', (_e, p) => {
    try {
      const stat = fs.statSync(p);
      return {
        exists: true,
        isDir: stat.isDirectory(),
        size: stat.size,
        name: path.basename(p),
        ext: path.extname(p).toLowerCase(),
        mtime: stat.mtimeMs,
      };
    } catch (e) {
      return { exists: false };
    }
  });

  handleIpc('shell:open', async (_e, p) => {
    if (!p) return 'empty';
    try {
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return await shell.openPath(p);
      return await shell.openPath(p);
    } catch (e) { return e.message; }
  });

  handleIpc('shell:reveal', (_e, p) => {
    try {
      if (fs.existsSync(p)) shell.showItemInFolder(p);
      else shell.openPath(path.dirname(p));
    } catch (e) { /* ignore */ }
  });

  handleIpc('clip:read', () => readClipText());

  handleIpc('clip:write', (_e, t) => { writeClip(t); return true; });

  handleIpc('clip:hasImage', async () => {
    try { return !!(await clipboard.has('image')); } catch (e) { return false; }
  });

  handleIpc('clip:pasteFront', async (_e, t) => {
    writeClip(t);
    // 要真的让位给前台应用：停靠模式下"滑上去"仍会保持焦点，粘贴会打回自己
    if (dockOn()) {
      hibernating = true;
      if (win && !win.isDestroyed()) win.hide();
    } else {
      hideWindow();
    }
    await new Promise((r) => setTimeout(r, 200));
    sendPasteToFront();
    if (dockOn()) {
      // 贴完再从顶部滑回来，保持"一直都在"的手感
      await new Promise((r) => setTimeout(r, 380));
      if (win && !win.isDestroyed()) {
        hibernating = false;
        win.showInactive();
        dockShown = true;
        dockSetY(dockTopY());
      }
    }
    return true;
  });

  handleIpc('win:hide', () => { hideWindow(); return true; });

  handleIpc('win:setSize', (_e, { width, height }) => {
    if (!win || win.isDestroyed()) return false;
    const b = win.getBounds();
    dockContentBox = null;
    win.setBounds(snapBounds({ x: b.x, y: b.y, width: Math.round(width), height: Math.round(height) }));
    return true;
  });

  // 拖边缩放三连：start 记下起始 bounds，step 汇报累计位移，end 收尾并落盘
  handleIpc('win:resizeStart', (_e, edge) => {
    if (!win || win.isDestroyed()) return false;
    resizeState = { edge: String(edge || 'se'), b: win.getBounds() };
    return true;
  });

  handleIpc('win:resizeStep', (_e, dx, dy) => {
    if (!win || win.isDestroyed() || !resizeState) return false;
    const { edge, b } = resizeState;
    let { x, y, width, height } = b;
    if (edge.indexOf('e') >= 0) width = Math.max(MIN_W, Math.round(b.width + dx));
    if (edge.indexOf('s') >= 0) height = Math.max(MIN_H, Math.round(b.height + dy));
    if (edge.indexOf('w') >= 0) {
      width = Math.max(MIN_W, Math.round(b.width - dx));
      x = b.x + (b.width - width);
    }
    if (edge.indexOf('n') >= 0) {
      height = Math.max(MIN_H, Math.round(b.height - dy));
      y = b.y + (b.height - height);
    }
    // 贴顶停靠时，上边缘只能改高度，不能把窗口从顶部拽下来
    if (dockOn()) y = dockTopY();
    win.setBounds(snapBounds({ x, y, width, height }));
    return true;
  });

  handleIpc('win:resizeEnd', () => {
    resizeState = null;
    dockContentBox = null; // 尺寸变了，下次滑动重新拍快照
    persistBoundsThrottled();
    return true;
  });

  handleIpc('shot:start', () => { startShot(); return true; });
  handleIpc('shot:cancel', () => { closeShot(); return true; });

  handleIpc('shot:select', async (_e, payload) => {
    const dataUrl = typeof payload === 'string' ? payload : (payload && payload.dataUrl);
    const mode = typeof payload === 'string' ? 'shot' : ((payload && payload.mode) || 'shot');
    const name = saveImageDataUrl(dataUrl, 'shot');
    closeShot(false);
    showWindow();
    if (!name) return null;
    if (mode === 'shot') {
      safeSend('shot:add', { name });
      return { name };
    }
    const file = path.join(IMG_DIR, name);
    const ocr = await recognizeImageFile(file);
    if (!ocr.ok) {
      safeSend('text:result', { kind: mode, name, error: ocr.msg || '识别失败', text: '', translated: '' });
      return { name, ok: false };
    }
    let translated = '';
    let translateError = '';
    if (mode === 'translate') {
      const tr = await translateText(ocr.text);
      if (tr.ok) translated = tr.text; else translateError = tr.msg;
    }
    safeSend('text:result', { kind: mode, name, text: ocr.text, translated, translateError, confidence: ocr.confidence });
    return { name, text: ocr.text, translated };
  });

  handleIpc('dialog:folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '选择文件夹' });
    if (r.canceled || !r.filePaths.length) return null;
    return r.filePaths[0];
  });

  handleIpc('dialog:files', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      title: '选择文件',
      filters: [
        { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif'] },
        { name: '全部文件', extensions: ['*'] },
      ],
    });
    if (r.canceled) return [];
    return r.filePaths;
  });

  handleIpc('settings:autostart', (_e, v) => setAutostart(v));
  handleIpc('settings:toggleWatch', (_e, v) => {
    store.settings.clipboardWatch = !!v;
    saveStore();
    refreshTray();
    return store.settings.clipboardWatch;
  });

  handleIpc('shortcut:set', (_e, { main, shot }) => {
    const prevMain = store.settings.shortcut;
    const prevShot = store.settings.shotShortcut;
    if (main) store.settings.shortcut = String(main);
    if (shot) store.settings.shotShortcut = String(shot);
    const ok = registerShortcuts();
    if (!ok) {
      store.settings.shortcut = prevMain;
      registerShortcuts();
    }
    saveStore();
    refreshTray();
    notifySettings();
    return { ok, shortcut: store.settings.shortcut, shotShortcut: store.settings.shotShortcut };
  });

  handleIpc('shortcut:get', () => ({
    shortcut: store.settings.shortcut,
    shotShortcut: store.settings.shotShortcut,
    ok: registerShortcuts(),
  }));

  handleIpc('app:dataDir', () => { shell.openPath(DATA_DIR); return DATA_DIR; });

  handleIpc('app:backup', () => {
    try {
      const t = new Date();
      const stamp = `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}-${String(t.getHours()).padStart(2, '0')}${String(t.getMinutes()).padStart(2, '0')}`;
      const target = path.join(BACKUP_DIR, `manual-${stamp}.json`);
      const tmp = target + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(store, null, 1), 'utf8');
      fs.renameSync(tmp, target);
      return target;
    } catch (e) { return null; }
  });

  handleIpc('app:export', async () => {
    const r = await dialog.showSaveDialog(win, {
      title: '导出白板数据',
      defaultPath: `deskboard-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    try {
      fs.writeFileSync(r.filePath, JSON.stringify(store, null, 1), 'utf8');
      return r.filePath;
    } catch (e) { return null; }
  });

  handleIpc('app:import', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '导入白板数据',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths.length) return null;
    try {
      const incoming = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
      if (!incoming || !Array.isArray(incoming.boards)) return null;
      store.boards = incoming.boards;
      store.activeBoardId = incoming.boards[0] ? incoming.boards[0].id : null;
      if (Array.isArray(incoming.clipboard)) store.clipboard = incoming.clipboard;
      saveStoreNow();
      return { store };
    } catch (e) { return null; }
  });

  // ---- OCR / 翻译 / 图片剪贴板 / 置顶 / 置顶图标
  handleIpc('ocr:image', async (_e, name) => {
    if (!name) return { ok: false, msg: '没有图片' };
    return recognizeImageFile(path.join(IMG_DIR, name));
  });

  handleIpc('ocr:translateImage', async (_e, name) => {
    if (!name) return { ok: false, msg: '没有图片' };
    const r = await recognizeImageFile(path.join(IMG_DIR, name));
    if (!r.ok) return r;
    const t = await translateText(r.text);
    return { ok: true, text: r.text, translated: t.ok ? t.text : '', translateError: t.ok ? '' : t.msg, confidence: r.confidence, ms: r.ms };
  });

  handleIpc('translate:text', async (_e, text, to) => translateText(text, to));

  handleIpc('translate:config', async (_e, cfg) => {
    if (cfg && typeof cfg === 'object') {
      for (const k of ['translateProvider', 'translateTo', 'baiduAppId', 'baiduKey', 'llmBaseUrl', 'llmModel', 'llmKey']) {
        if (typeof cfg[k] === 'string') store.settings[k] = cfg[k];
      }
      saveStore();
    }
    return { provider: store.settings.translateProvider, to: store.settings.translateTo };
  });

  handleIpc('translate:test', async () => {
    const r = await translateText('Good morning, nice to meet you.', store.settings.translateTo || 'zh');
    return r;
  });

  handleIpc('img:dataUrl', (_e, name) => {
    if (!name) return null;
    try {
      const f = path.join(IMG_DIR, name);
      const ext = path.extname(f).toLowerCase().replace('.', '');
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
      const buf = fs.readFileSync(f);
      return { mime, dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64') };
    } catch (e) { return null; }
  });

  handleIpc('img:copyText', (_e, name) => {
    if (!name) return false;
    writeClip(path.join(IMG_DIR, name));
    return true;
  });

  handleIpc('win:setTop', (_e, v) => {
    store.settings.alwaysOnTop = !!v;
    saveStore();
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(!!v, 'floating');
    return store.settings.alwaysOnTop;
  });

  // 停靠方式：normal = 常驻桌面；top = 贴顶自动收起（QQ 手感）
  handleIpc('win:setDock', (_e, mode) => applyDockMode(mode, true));

  handleIpc('pin:pick', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择置顶图标（建议方形 PNG）',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico'] }],
    });
    if (r.canceled || !r.filePaths.length) return null;
    try {
      const src = r.filePaths[0];
      const ext = path.extname(src).toLowerCase() || '.png';
      const name = 'pin-' + Date.now().toString(36) + ext;
      fs.copyFileSync(src, path.join(ICON_DIR, name));
      store.settings.pinIcon = 'icons/' + name;
      saveStore();
      return { value: store.settings.pinIcon, url: iconUrl(store.settings.pinIcon) };
    } catch (e) { return null; }
  });

  handleIpc('pin:reset', () => {
    store.settings.pinIcon = 'pin';
    saveStore();
    return { value: 'pin', url: '' };
  });

  handleIpc('app:quit', () => { quitting = true; app.quit(); });

  ipcMain.on('drag:out', (e, filePath) => {
    if (!filePath) return;
    try {
      let icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 48, height: 48 });
      const ext = path.extname(filePath).toLowerCase();
      if (IMAGE_EXT.has(ext)) {
        const im = nativeImage.createFromPath(filePath);
        if (!im.isEmpty()) icon = im.resize({ height: 64 });
      }
      e.sender.startDrag({ file: filePath, icon });
    } catch (err) { /* ignore */ }
  });
}

// ---------------------------------------------------------------- 生命周期
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(() => {
    app.setAppUserModelId('com.local.deskboard');
    const dp = screen.getPrimaryDisplay();
    if (!PACKED) console.log('[screen]', JSON.stringify({ scale: dp.scaleFactor, size: dp.size, workArea: dp.workArea }));
    logLine('boot', 'v' + app.getVersion() + ' packed=' + PACKED + ' scale=' + dp.scaleFactor);
    registerIpc();
    createWindow();
    createTray();
    registerShortcuts();
    startClipWatch();

    nativeTheme.on('updated', () => {
      safeSend('theme:changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
    });

    if (store.settings.autostart) {
      // 已勾选自启但快捷方式缺失时补一次
      if (PACKED && !fs.existsSync(startupShortcutPath())) setAutostart(true);
    }


    const testArg = process.argv.find((a) => a.indexOf('--selftest=') === 0);
    // 内部自测：只在显式传 --selftest=<图片路径> 时执行，结果写到 data/selftest.txt
    if (testArg) {
      const f = testArg.split('=')[1];
      recognizeImageFile(f).then((r) => {
        const line = JSON.stringify({ ok: r.ok, ms: r.ms, conf: r.confidence, msg: r.msg || '' });
        console.log('[selftest-ocr]', line);
        console.log('[selftest-text]\n' + String(r.text || '').slice(0, 400));
        try {
          fs.writeFileSync(path.join(DATA_DIR, 'selftest.txt'),
            line + '\n' + String(r.text || ''), 'utf8');
        } catch (e) { /* ignore */ }
      }).catch((e) => console.log('[selftest-err]', e.message));
    }

    // 开发期：--snap=<路径> / --snap2=<路径> 各抓一张整屏，用来核对视觉
    if (!PACKED) {
      const grab = async (file) => {
        if (!file) return;
        try {
          const d = screen.getPrimaryDisplay();
          const sf = d.scaleFactor || 1;
          const srcs = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width: Math.round(d.size.width * sf), height: Math.round(d.size.height * sf) },
          });
          const src = srcs.find((s) => String(s.display_id) === String(d.id)) || srcs[0];
          if (!src) return;
          fs.writeFileSync(file, src.thumbnail.toPNG());
          // 再裁一条顶部窄带，专门看清"收起后那条残边"
          try {
            const bb = win ? win.getBounds() : null;
            if (bb) {
              const x = Math.max(0, Math.round(bb.x * sf));
              const w = Math.min(Math.round(bb.width * sf), Math.round(d.size.width * sf) - x);
              const strip = src.thumbnail.crop({ x, y: 0, width: w, height: Math.round(90 * sf) });
              fs.writeFileSync(file.replace(/\.png$/i, '.top.png'), strip.toPNG());
            }
            console.log('[snap] bounds', JSON.stringify(bb), 'visible', win && win.isVisible());
          } catch (e2) { /* ignore */ }
          console.log('[snap]', file);
        } catch (e) { console.log('[snap-err]', e.message); }
      };
      const a = process.argv.find((x) => x.indexOf('--snap=') === 0);
      const b2 = process.argv.find((x) => x.indexOf('--snap2=') === 0);
      if (a) setTimeout(() => grab(a.slice(7)), 3400);
      if (b2) setTimeout(() => grab(b2.slice(8)), 5000);
    }

    // 开发期：--cap=<路径> 直接截"窗口本身"（带透明圆角，不含桌面），用来出文档配图
    if (!PACKED) {
      const c = process.argv.find((x) => x.indexOf('--cap=') === 0);
      if (c) {
        const file = c.slice(6);
        setTimeout(async () => {
          try {
            // 先把焦点从搜索框上移开，否则截图里会留一圈蓝色焦点环
            await win.webContents.executeJavaScript('document.activeElement && document.activeElement.blur(), 1').catch(() => {});
            await new Promise((r) => setTimeout(r, 260));
            const img = await win.webContents.capturePage();
            fs.writeFileSync(file, img.toPNG());
            console.log('[cap]', file, JSON.stringify(img.getSize()));
          } catch (e) { console.log('[cap-err]', e.message); }
        }, 2600);
      }
    }

    if (!PACKED && process.argv.includes('--docktop')) applyDockMode('top', false);
    if (!PACKED && process.argv.includes('--docknormal')) applyDockMode('normal', false);

    // 开发期自测：--docktest 用假光标跑一遍「离开→收起」「扫到顶部→滑下」
    if (!PACKED && process.argv.includes('--docktest')) {
      const at = (ms, fn) => setTimeout(() => {
        try { fn(); } catch (e) { console.log('[docktest] err', e.message); }
      }, ms);
      const st = (tag) => {
        const b = win.getBounds();
        console.log(`[docktest] ${tag} y=${b.y} h=${b.height} top=${dockTopY()} shown=${dockShown} busy=${dockBusy}`);
      };
      at(2200, () => { fakeCursor = { x: 400, y: 600 }; console.log('[docktest] 光标移开'); });
      at(3600, () => st('after-leave'));
      at(4200, () => {
        const b = win.getBounds();
        fakeCursor = { x: b.x + Math.round(b.width / 2), y: 0 };
        console.log('[docktest] 光标扫到屏幕上边缘');
      });
      at(5200, () => st('after-hover-top'));
      at(5800, () => { fakeCursor = { x: 400, y: 600 }; console.log('[docktest] 再次移开'); });
      at(7200, () => st('after-leave-2'));
      at(7600, () => { console.log('[docktest] 切回常驻桌面'); applyDockMode('normal', false); });
      at(8600, () => {
        const b = win.getBounds();
        console.log(`[docktest] after-normal y=${b.y} dock=${store.settings.dock} normalY=${JSON.stringify(store.settings.boundsNormal)}`);
      });
    }

    if (!PACKED && process.argv.includes('--testmin')) {
      const at = (ms, fn) => setTimeout(() => { try { fn(); } catch (e) { console.log('[testmin] err', e.message); } }, ms);
      const st = (tag) => console.log(`[testmin] ${tag} vis=${win.isVisible()} min=${win.isMinimized()}`);
      // 1) 被最小化 → 守卫应还原
      at(2600, () => { console.log('[testmin] minimize()'); win.setMinimizable(true); win.minimize(); });
      at(4200, () => st('after-minimize'));
      // 2) 被系统直接藏掉（模拟显示桌面里"hide 而不是 minimize"的实现差异）→ 守卫应 show
      at(5200, () => { console.log('[testmin] direct hide()'); win.hide(); });
      at(6800, () => st('after-hide'));
      // 3) 用户点「收起」→ 守卫必须闭嘴，不能抢回来
      at(7800, () => { console.log('[testmin] hideWindow() 用户收起'); hideWindow(); });
      at(9600, () => st('after-collapse'));
    }

    if (!PACKED && process.argv.includes('--shotdemo')) {
      setTimeout(() => startShot(), 1200);
    }

    setTimeout(() => safeSend('ready:ping'), 600);

    // 常驻桌面：每次启动都要亮面（"除非点收起，否则一直在"），
    // 只有显式传 --collapsed（开机自启想静默常驻时用）才不弹出来
    if (!process.argv.includes('--collapsed')) {
      setTimeout(() => showWindow(), 400);
    }
  });

  app.on('window-all-closed', () => { /* 托盘常驻 */ });
  app.on('will-quit', () => {
    quitting = true;
    releaseOcrWorker('quit');
    globalShortcut.unregisterAll();
    saveStoreNow();
  });
  app.on('before-quit', () => { quitting = true; });
}
