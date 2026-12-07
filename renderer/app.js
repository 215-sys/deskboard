'use strict';

(() => {
  const api = window.api;
  if (!api) return;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const MAX_TEXT_H = 360;
  const MIN_W = { text: 110, image: 70, file: 150 };
  const MIN_H = { text: 46, image: 60, file: 56 };

  const S = { boards: [], activeBoardId: null, settings: {}, clipboard: [] };
  let meta = {};
  let view = 'board';
  let query = '';
  let selectedId = null;
  let sortMode = 'updated';
  let lastDeleted = null;
  let capturing = null;
  let ctxOpen = false;

  const el = {
    body: document.body,
    canvas: $('#canvas'),
    stage: $('#stage'),
    tabs: $('#tabs'),
    empty: $('#empty'),
    list: $('#listView'),
    search: $('#search'),
    searchWrap: $('#searchWrap'),
    panelClip: $('#panelClip'),
    panelSet: $('#panelSet'),
    clipList: $('#clipList'),
    clipCount: $('#clipCount'),
    toast: $('#toast'),
    ctx: $('#ctx'),
    preview: $('#preview'),
    stat: $('#statText'),
    hint: $('#hintText'),
    btnClip: $('#btnClip'),
    btnSet: $('#btnSet'),
    btnTidy: $('#btnTidy'),
    btnTop: $('#btnTop'),
    pinIco: $('#pinIco'),
    panelText: $('#panelText'),
    textArea: $('#textArea'),
    textAlt: $('#textAlt'),
    textAltWrap: $('#textAltWrap'),
    textErr: $('#textErr'),
    textMeta: $('#textMeta'),
    textTitle: $('#textTitle'),
    textHint: $('#textHint'),
  };

  const uid = (p = 'b') => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const now = () => Date.now();

  // ------------------------------------------------------------ 数据访问
  const board = () => S.boards.find((b) => b.id === S.activeBoardId) || S.boards[0];
  const blocks = () => (board() ? board().blocks : []);
  const findBlock = (id) => blocks().find((b) => b.id === id);

  let saveTimer = null;
  function save() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api.save({
        boards: S.boards,
        activeBoardId: S.activeBoardId,
        clipboard: S.clipboard,
        settings: {
          hideOnBlur: !!S.settings.hideOnBlur,
          clipboardWatch: !!S.settings.clipboardWatch,
          clipboardMax: Number(S.settings.clipboardMax) || 30,
          theme: S.settings.theme || 'system',
          palette: S.settings.palette || 'mist',
          glass: !!S.settings.glass,
          glassAlpha: Number(S.settings.glassAlpha) || 0.72,
          dock: S.settings.dock === 'top' ? 'top' : 'normal',
        },
      });
    }, 180);
  }

  // ------------------------------------------------------------ 工具
  const pad2 = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const hm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

  function relTime(ts) {
    if (!ts) return '';
    const diff = now() - ts;
    if (diff < 60e3) return '刚刚';
    if (diff < 3600e3) return Math.floor(diff / 60e3) + ' 分钟前';
    if (diff < 86400e3) return Math.floor(diff / 3600e3) + ' 小时前';
    if (diff < 7 * 86400e3) return Math.floor(diff / 86400e3) + ' 天前';
    return ymd(new Date(ts));
  }

  function imgUrl(name) {
    if (!name) return '';
    return meta.imgUrlBase + '/' + encodeURIComponent(name).replace(/%2F/g, '/');
  }

  function absPath(blk) {
    if (!blk) return null;
    if (blk.type === 'image') return meta.imgDir + '\\' + blk.src;
    if (blk.type === 'file') return blk.path;
    return null;
  }

  const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.ico', '.avif']);
  const isImgExt = (ext) => IMG_EXT.has(String(ext || '').toLowerCase());

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.toast.classList.remove('show'), 1500);
  }

  function flash(node) {
    if (!node) return;
    node.classList.remove('hit');
    void node.offsetWidth;
    node.classList.add('hit');
    setTimeout(() => node.classList.remove('hit'), 520);
  }

  function readFileAsDataUrl(file) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.onerror = rej;
      r.readAsDataURL(file);
    });
  }

  async function expandVars(text) {
    let s = String(text || '');
    const d = new Date();
    if (s.includes('${date}')) s = s.replace(/\$\{date\}/g, ymd(d));
    if (s.includes('${time}')) s = s.replace(/\$\{time\}/g, hm(d));
    if (s.includes('${datetime}')) s = s.replace(/\$\{datetime\}/g, ymd(d) + ' ' + hm(d));
    if (s.includes('${clipboard}')) {
      let c = '';
      try { c = await api.getClipboardText(); } catch (e) { c = ''; }
      s = s.replace(/\$\{clipboard\}/g, c || '');
    }
    return s;
  }

  // ------------------------------------------------------------ 主题
  // 每套配色只给「底色 rgb + 强调色」，明暗由透明度与深色令牌决定
  const PALETTES = [
    { id: 'mist', name: '雾蓝', light: [246, 247, 252], dark: [17, 18, 22], accent: '#5a5ad6', accentDark: '#9c9aff' },
    { id: 'cream', name: '奶油', light: [251, 246, 236], dark: [28, 23, 18], accent: '#b9762f', accentDark: '#e8a868' },
    { id: 'sage', name: '青瓷', light: [240, 247, 243], dark: [15, 23, 21], accent: '#2b8468', accentDark: '#63c19c' },
    { id: 'sakura', name: '樱粉', light: [252, 244, 247], dark: [26, 18, 22], accent: '#c25479', accentDark: '#f089ac' },
    { id: 'midnight', name: '午夜', light: [20, 23, 33], dark: [11, 13, 21], accent: '#7aa2ff', accentDark: '#8fb2ff', darkOnly: true },
    { id: 'graphite', name: '石墨', light: [228, 229, 233], dark: [19, 20, 22], accent: '#6455c8', accentDark: '#a99cff' },
  ];

  function paletteOf() {
    const id = (S.settings && S.settings.palette) || 'mist';
    return PALETTES.find((p) => p.id === id) || PALETTES[0];
  }

  function hexRgba(hex, a) {
    const h = String(hex || '').replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }

  function applyTheme(mode) {
    let t = mode || 'system';
    const pal = paletteOf();
    if (pal.darkOnly) t = 'dark';
    else if (t === 'system') {
      t = meta.theme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    }
    el.body.dataset.theme = t;
    el.body.dataset.palette = pal.id;
    const root = document.documentElement.style;
    root.setProperty('--bg-tint', (t === 'dark' ? pal.dark : pal.light).join(', '));

    // 透明窗口下 --bg-alpha 就是真实不透明度：普通模式几乎不透（看起来是实心面板），
    // 半透明模式由滑杆决定，桌面会透出来。
    const glass = !!S.settings.glass;
    const raw = Number(S.settings.glassAlpha);
    const ga = Math.max(0.45, Math.min(0.96, Number.isFinite(raw) ? raw : 0.72));
    const alpha = glass ? ga : 1;
    el.body.dataset.glass = glass ? '1' : '0';
    root.setProperty('--bg-alpha', String(alpha));

    const acc = t === 'dark' ? pal.accentDark : pal.accent;
    root.setProperty('--accent', acc);
    root.setProperty('--accent-soft', hexRgba(acc, t === 'dark' ? 0.2 : 0.13));
    $$('#themeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.theme === (mode || 'system')));
    renderPalettes();
  }

  function renderPalettes() {
    const wrap = $('#palettePick');
    if (!wrap) return;
    wrap.innerHTML = '';
    const cur = paletteOf().id;
    for (const p of PALETTES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = p.name + (p.darkOnly ? '（深色）' : '');
      b.className = p.id === cur ? 'on' : '';
      b.dataset.p = p.id;
      b.style.background = 'rgb(' + p.light.join(',') + ')';
      b.innerHTML = '<i></i><i class="acc" style="background:' + p.accent + '"></i>';
      b.addEventListener('click', () => {
        S.settings.palette = p.id;
        applyTheme(S.settings.theme || 'system');
        save();
        toast('配色：' + p.name);
      });
      wrap.appendChild(b);
    }
  }

  // ------------------------------------------------------------ 渲染：标签
  function renderTabs() {
    el.tabs.innerHTML = '';
    for (const b of S.boards) {
      const t = document.createElement('button');
      t.className = 'tab' + (b.id === S.activeBoardId ? ' on' : '');
      t.dataset.id = b.id;
      t.title = b.name + '（双击重命名）';
      t.innerHTML = `<span>${esc(b.name)}</span>${b.blocks.length ? `<span class="count">${b.blocks.length}</span>` : ''}`;
      t.addEventListener('click', () => {
        if (b.id === S.activeBoardId) return;
        S.activeBoardId = b.id;
        selectedId = null;
        closeCtx();
        renderAll();
        save();
      });
      t.addEventListener('dblclick', (e) => { e.preventDefault(); renameBoard(b); });
      t.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const items = [
          { label: '重命名', act: () => renameBoard(b) },
          { label: '复制这个白板', act: () => duplicateBoard(b) },
          { sep: true },
          { label: '删除白板', danger: true, disabled: S.boards.length <= 1, act: () => deleteBoard(b) },
        ];
        showCtx(e.clientX, e.clientY, items);
      });
      el.tabs.appendChild(t);
    }
  }

  function renameBoard(b) {
    const tabEl = el.tabs.querySelector(`.tab[data-id="${b.id}"]`);
    if (!tabEl) return;
    const input = document.createElement('input');
    input.value = b.name;
    input.style.cssText = 'width:100%;border:none;background:transparent;color:inherit;font:inherit;outline:none;padding:0;';
    tabEl.innerHTML = '';
    tabEl.appendChild(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      if (commit) {
        b.name = (input.value || '').trim() || '白板';
        save();
      }
      renderTabs();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }

  function newBoard(name) {
    const b = { id: uid('board'), name: name || '新白板', blocks: [], createdAt: now() };
    S.boards.push(b);
    S.activeBoardId = b.id;
    selectedId = null;
    renderAll();
    save();
    return b;
  }

  function duplicateBoard(b) {
    const copy = {
      id: uid('board'),
      name: b.name + ' 副本',
      createdAt: now(),
      blocks: b.blocks.map((x) => ({ ...x, id: uid('blk'), createdAt: now(), updatedAt: now() })),
    };
    S.boards.push(copy);
    S.activeBoardId = copy.id;
    selectedId = null;
    renderAll();
    save();
  }

  function deleteBoard(b) {
    if (S.boards.length <= 1) return;
    const i = S.boards.indexOf(b);
    S.boards.splice(i, 1);
    if (S.activeBoardId === b.id) S.activeBoardId = S.boards[Math.max(0, i - 1)].id;
    selectedId = null;
    renderAll();
    save();
    toast('白板已删除');
  }

  // ------------------------------------------------------------ 渲染：块
  function renderAll() {
    renderTabs();
    if (view === 'board') {
      el.canvas.style.display = '';
      el.list.classList.add('hidden');
      renderBlocks();
    } else {
      el.canvas.style.display = 'none';
      el.list.classList.remove('hidden');
      renderList();
    }
    renderClip();
    updateStat();
  }

  function growStage() {
    let maxR = 0;
    let maxB = 0;
    for (const blk of blocks()) {
      maxR = Math.max(maxR, blk.x + blk.w);
      maxB = Math.max(maxB, blk.y + blk.h);
    }
    // 画布左右内边距合计 20px、上下 6px；留 1px 余量，避免"差一点点"就冒出滚动条
    const w = Math.max(el.canvas.clientWidth - 22, maxR + 24);
    const h = Math.max(el.canvas.clientHeight - 8, maxB + 24);
    el.stage.style.width = w + 'px';
    el.stage.style.height = h + 'px';
  }

  function renderBlocks() {
    el.stage.innerHTML = '';
    const list = blocks().slice().sort((a, b) => (a.z || 0) - (b.z || 0));
    for (const blk of list) {
      el.stage.appendChild(makeBlockNode(blk));
    }
    autoSizeText();
    growStage();
    el.empty.classList.toggle('hidden', blocks().length > 0);
    applySearch();
  }

  function autoSizeText() {
    for (const blk of blocks()) {
      if (blk.type !== 'text' || !blk.autoH) continue;
      const node = el.stage.querySelector(`.block[data-id="${blk.id}"]`);
      if (!node) continue;
      const txt = node.querySelector('.block-text');
      if (!txt) continue;
      const prevH = node.style.height;
      node.style.height = 'auto';
      const h = node.offsetHeight;
      node.style.height = prevH;
      blk.h = Math.min(MAX_TEXT_H, Math.max(MIN_H.text, Math.round(h)));
      node.style.height = blk.h + 'px';
      blk.autoH = false;
    }
  }

  function makeBlockNode(blk) {
    const n = document.createElement('div');
    n.className = 'block';
    n.dataset.id = blk.id;
    n.dataset.type = blk.type;
    if (blk.color && blk.color !== 'default') n.dataset.color = blk.color;
    n.style.left = blk.x + 'px';
    n.style.top = blk.y + 'px';
    n.style.width = blk.w + 'px';
    n.style.height = blk.h + 'px';
    if (blk.id === selectedId) n.classList.add('sel');

    if (blk.type === 'text') {
      const d = document.createElement('div');
      d.className = 'block-text';
      if (!blk.text) {
        d.classList.add('placeholder');
        d.textContent = '空白文本块 · 双击编辑';
      } else {
        d.textContent = blk.text;
        if (blk.text.length > 240) d.classList.add('tall');
      }
      n.appendChild(d);
    } else if (blk.type === 'image') {
      const wrap = document.createElement('div');
      wrap.className = 'block-img';
      const img = document.createElement('img');
      img.src = imgUrl(blk.src);
      img.draggable = false;
      img.alt = '';
      wrap.appendChild(img);
      n.appendChild(wrap);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'block-file';
      const ic = document.createElement('div');
      ic.className = 'fi';
      ic.innerHTML = blk.isDir ? ICON_FOLDER : ICON_FILE;
      const fx = document.createElement('div');
      fx.className = 'fx';
      const nm = document.createElement('div');
      nm.className = 'fname';
      nm.textContent = blk.name || '';
      const pa = document.createElement('div');
      pa.className = 'fpath';
      pa.textContent = blk.path || '';
      fx.appendChild(nm);
      fx.appendChild(pa);
      wrap.appendChild(ic);
      wrap.appendChild(fx);
      n.appendChild(wrap);
    }

    const rz = document.createElement('div');
    rz.className = 'rz';
    n.appendChild(rz);

    bindBlockEvents(n, blk);
    return n;
  }

  const ICON_FOLDER =
    '<svg viewBox="0 0 20 20" width="17" height="17"><path d="M2.5 5.4c0-.7.6-1.2 1.2-1.2h3.1l1.4 1.6h7.1c.7 0 1.2.6 1.2 1.2v7.4c0 .7-.6 1.2-1.2 1.2H3.7c-.7 0-1.2-.6-1.2-1.2z" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/></svg>';
  const ICON_FILE =
    '<svg viewBox="0 0 20 20" width="17" height="17"><path d="M5 2.6h6l4 4v10.2c0 .6-.5 1.1-1.1 1.1H5c-.6 0-1.1-.5-1.1-1.1V3.7c0-.6.5-1.1 1.1-1.1z" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/><path d="M11 2.8v4h4" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/></svg>';

  // ------------------------------------------------------------ 块交互
  let drag = null;
  let clickTimer = null;

  function bindBlockEvents(n, blk) {
    const rz = n.querySelector('.rz');

    rz.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      startResize(e, n, blk);
    });

    n.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.rz')) return;
      if (e.target.tagName === 'TEXTAREA') return;

      if (e.altKey && (blk.type === 'image' || blk.type === 'file')) {
        const p = absPath(blk);
        if (p) { e.preventDefault(); api.startDragOut(p); return; }
      }
      startMove(e, n, blk);
    });

    n.addEventListener('click', (e) => {
      if (e.target.tagName === 'TEXTAREA') return;
      // 拖缩放手柄后浏览器仍会补一个 click，不能把它当成"点开"
      if (e.target.closest && e.target.closest('.rz')) return;
      if (n.dataset.suppress === '1') return;
      select(blk.id);
      if (blk.type === 'text') {
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => copyText(blk, n), 210);
      }
    });

    n.addEventListener('dblclick', (e) => {
      if (e.target.tagName === 'TEXTAREA') return;
      if (e.target.closest && e.target.closest('.rz')) return;
      if (n.dataset.suppress === '1') return;
      clearTimeout(clickTimer);
      if (blk.type === 'text') {
        e.stopPropagation();
        editText(blk, n);
      } else if (blk.type === 'image' || blk.type === 'file') {
        openBlock(blk);
      }
    });

    n.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      select(blk.id);
      blockMenu(e, blk, n);
    });

    if (blk.type === 'image') {
      n.addEventListener('mouseenter', () => schedulePreview(blk, n));
      n.addEventListener('mouseleave', hidePreview);
    }
  }

  function startMove(e, n, blk) {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const ox = blk.x;
    const oy = blk.y;
    let moved = false;
    n.classList.add('dragging');
    try { n.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    bringToFront(blk);

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;
      hidePreview();
      blk.x = Math.max(0, Math.round(ox + dx));
      blk.y = Math.max(0, Math.round(oy + dy));
      n.style.left = blk.x + 'px';
      n.style.top = blk.y + 'px';
      growStage();
    };
    const onUp = () => {
      n.classList.remove('dragging');
      n.removeEventListener('pointermove', onMove);
      n.removeEventListener('pointerup', onUp);
      n.removeEventListener('pointercancel', onUp);
      if (moved) {
        n.dataset.suppress = '1';
        setTimeout(() => delete n.dataset.suppress, 260);
        blk.updatedAt = now();
        save();
      }
    };
    n.addEventListener('pointermove', onMove);
    n.addEventListener('pointerup', onUp);
    n.addEventListener('pointercancel', onUp);
  }

  function startResize(e, n, blk) {
    const startX = e.clientX;
    const startY = e.clientY;
    const ow = blk.w;
    const oh = blk.h;
    n.classList.add('dragging');
    try { n.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }

    const onMove = (ev) => {
      const w = Math.max(MIN_W[blk.type] || 80, Math.round(ow + ev.clientX - startX));
      const h = Math.max(MIN_H[blk.type] || 46, Math.round(oh + ev.clientY - startY));
      blk.w = w;
      blk.h = h;
      blk.autoH = false;
      n.style.width = w + 'px';
      n.style.height = h + 'px';
      growStage();
    };
    const onUp = () => {
      n.classList.remove('dragging');
      n.removeEventListener('pointermove', onMove);
      n.removeEventListener('pointerup', onUp);
      n.removeEventListener('pointercancel', onUp);
      // 松开手柄后屏蔽紧接着的那次 click / dblclick，避免误打开文件夹
      n.dataset.suppress = '1';
      setTimeout(() => { delete n.dataset.suppress; }, 260);
      blk.updatedAt = now();
      save();
    };
    n.addEventListener('pointermove', onMove);
    n.addEventListener('pointerup', onUp);
    n.addEventListener('pointercancel', onUp);
  }

  let zTop = 10;
  function bringToFront(blk) {
    zTop += 1;
    blk.z = zTop;
    const n = el.stage.querySelector(`.block[data-id="${blk.id}"]`);
    if (n) n.style.zIndex = String(zTop);
  }

  function select(id) {
    selectedId = id;
    $$('.block.sel').forEach((x) => x.classList.remove('sel'));
    if (!id) return;
    const n = el.stage.querySelector(`.block[data-id="${id}"]`);
    if (n) n.classList.add('sel');
  }

  // ------------------------------------------------------------ 文本编辑
  function editText(blk, n) {
    if (n.querySelector('textarea')) return;
    const d = n.querySelector('.block-text');
    if (!d) return;
    n.dataset.suppress = '1';
    const ta = document.createElement('textarea');
    ta.value = blk.text || '';
    ta.spellcheck = false;
    d.style.display = 'none';
    n.appendChild(ta);
    ta.focus();
    const len = ta.value.length;
    ta.setSelectionRange(len, len);

    let closed = false;
    const close = (commit) => {
      if (closed) return;
      closed = true;
      if (commit) {
        blk.text = ta.value;
        blk.updatedAt = now();
        blk.usedAt = now();
        blk.autoH = true;
        save();
      }
      ta.remove();
      d.style.display = '';
      delete n.dataset.suppress;
      if (commit) {
        // 重新渲染该块以更新尺寸
        const nb = makeBlockNode(blk);
        n.replaceWith(nb);
        autoSizeText();
        growStage();
        renderList();
      }
    };
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(false); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); close(true); }
    });
    ta.addEventListener('blur', () => close(true));
  }

  // ------------------------------------------------------------ 动作
  async function copyText(blk, node) {
    const raw = blk.text || '';
    if (!raw.trim()) { toast('这个文本块是空的'); return; }
    const text = await expandVars(raw);
    try {
      await api.writeClipboard(text);
    } catch (e) { /* ignore */ }
    blk.usedAt = now();
    blk.useCount = (blk.useCount || 0) + 1;
    save();
    flash(node);
    toast(raw !== text ? '已复制（变量已展开）' : '已复制');
  }

  async function pasteToFront(blk) {
    const raw = blk.text || '';
    if (!raw.trim()) return;
    const text = await expandVars(raw);
    blk.usedAt = now();
    blk.useCount = (blk.useCount || 0) + 1;
    save();
    await api.pasteToFront(text);
  }

  function openBlock(blk) {
    const p = absPath(blk);
    if (!p) return;
    blk.usedAt = now();
    blk.useCount = (blk.useCount || 0) + 1;
    save();
    api.openPath(p).then((err) => {
      if (err) toast('打不开：文件可能已移动');
    });
  }

  function deleteBlock(blk) {
    const b = board();
    const i = b.blocks.findIndex((x) => x.id === blk.id);
    if (i < 0) return;
    b.blocks.splice(i, 1);
    lastDeleted = { block: blk, index: i, boardId: b.id };
    if (selectedId === blk.id) selectedId = null;
    renderAll();
    save();
    toast('已删除 · Ctrl+Z 撤销');
  }

  function undoDelete() {
    if (!lastDeleted) { toast('没有可撤销的操作'); return; }
    const { block, index, boardId } = lastDeleted;
    const b = S.boards.find((x) => x.id === boardId) || board();
    b.blocks.splice(Math.min(index, b.blocks.length), 0, block);
    lastDeleted = null;
    if (S.activeBoardId !== b.id) S.activeBoardId = b.id;
    renderAll();
    save();
    toast('已恢复');
  }

  // ------------------------------------------------------------ 新建块
  function nextZ() {
    zTop += 1;
    return zTop;
  }

  function overlap(a, b) {
    return !(a.x + a.w + 10 < b.x || b.x + b.w + 10 < a.x || a.y + a.h + 10 < b.y || b.y + b.h + 10 < a.y);
  }

  function freeSpot(w, h) {
    const list = blocks();
    for (let row = 0; row < 60; row++) {
      for (let col = 0; col < 4; col++) {
        const cand = { x: 16 + col * 18, y: 14 + row * 34, w, h };
        if (!list.some((b) => overlap(cand, b))) return { x: cand.x, y: cand.y };
      }
    }
    return { x: 16, y: 14 };
  }

  function addTextBlock(text, at) {
    const w = 226;
    const h = 96;
    const spot = at || freeSpot(w, h);
    const blk = {
      id: uid('blk'),
      type: 'text',
      x: spot.x,
      y: spot.y,
      w,
      h,
      text: text || '',
      autoH: true,
      color: 'default',
      z: nextZ(),
      createdAt: now(),
      updatedAt: now(),
      useCount: 0,
    };
    board().blocks.push(blk);
    selectedId = blk.id;
    renderAll();
    save();
    const n = el.stage.querySelector(`.block[data-id="${blk.id}"]`);
    if (n && !text) editText(blk, n);
    return blk;
  }

  function addImageBlock(src, at, w, h) {
    const W = w || 200;
    const H = h || 140;
    const spot = at || freeSpot(W, H);
    const blk = {
      id: uid('blk'),
      type: 'image',
      x: spot.x,
      y: spot.y,
      w: W,
      h: H,
      src,
      z: nextZ(),
      createdAt: now(),
      updatedAt: now(),
      useCount: 0,
    };
    board().blocks.push(blk);
    selectedId = blk.id;
    renderAll();
    save();
    return blk;
  }

  function addFileBlock(p, info, at) {
    const W = 244;
    const H = 62;
    const spot = at || freeSpot(W, H);
    const blk = {
      id: uid('blk'),
      type: 'file',
      x: spot.x,
      y: spot.y,
      w: W,
      h: H,
      path: p,
      name: info && info.name ? info.name : p.split(/[\\/]/).pop(),
      isDir: !!(info && info.isDir),
      z: nextZ(),
      createdAt: now(),
      updatedAt: now(),
      useCount: 0,
    };
    board().blocks.push(blk);
    selectedId = blk.id;
    renderAll();
    save();
    return blk;
  }

  async function addPaths(paths, cx, cy) {
    let i = 0;
    for (const p of paths) {
      if (!p) continue;
      const info = await api.probe(p);
      if (!info || !info.exists) { toast('路径不存在：' + p); continue; }
      const at = { x: Math.max(0, cx + i * 24), y: Math.max(0, cy + i * 24) };
      if (info.isDir) {
        addFileBlock(p, info, at);
      } else if (isImgExt(info.ext)) {
        const name = await api.addImagePath(p);
        if (name) addImageBlock(name, at);
        else addFileBlock(p, info, at);
      } else {
        addFileBlock(p, info, at);
      }
      i += 1;
    }
  }

  // ------------------------------------------------------------ 搜索
  function matchBlock(blk, q) {
    if (!q) return true;
    const s = q.toLowerCase();
    if (blk.type === 'text') return String(blk.text || '').toLowerCase().includes(s);
    if (blk.type === 'file') return (String(blk.name || '') + ' ' + String(blk.path || '')).toLowerCase().includes(s);
    if (blk.type === 'image') return String(blk.src || '').toLowerCase().includes(s);
    return false;
  }

  function applySearch() {
    const q = query.trim();
    let hit = 0;
    $$('.block', el.stage).forEach((n) => {
      const blk = findBlock(n.dataset.id);
      if (!blk) return;
      const ok = matchBlock(blk, q);
      n.classList.toggle('dim', !!q && !ok);
      if (ok) hit += 1;
    });
    updateStat(hit);
  }

  function updateStat(hit) {
    const total = blocks().length;
    if (query.trim()) {
      const n = typeof hit === 'number' ? hit : blocks().filter((b) => matchBlock(b, query.trim())).length;
      el.stat.textContent = `命中 ${n} / ${total}`;
    } else {
      el.stat.textContent = total ? `${total} 个块` : '';
    }
  }

  // ------------------------------------------------------------ 列表视图
  function renderList() {
    if (view !== 'list') return;
    const b = board();
    let items = b.blocks.slice();
    const q = query.trim();
    if (q) items = items.filter((x) => matchBlock(x, q));

    if (sortMode === 'updated') {
      items.sort((a, c) => (c.usedAt || c.updatedAt || c.createdAt || 0) - (a.usedAt || a.updatedAt || a.createdAt || 0));
    } else if (sortMode === 'created') {
      items.sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0));
    } else if (sortMode === 'name') {
      items.sort((a, c) => labelOf(a).localeCompare(labelOf(c), 'zh-Hans-CN'));
    } else if (sortMode === 'uses') {
      items.sort((a, c) => (c.useCount || 0) - (a.useCount || 0));
    }

    el.list.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'lhead';
    head.innerHTML = `<span>${items.length} 项</span><div class="sortsel">
      <button data-s="updated" class="${sortMode === 'updated' ? 'on' : ''}">最近</button>
      <button data-s="created" class="${sortMode === 'created' ? 'on' : ''}">新建</button>
      <button data-s="uses" class="${sortMode === 'uses' ? 'on' : ''}">常用</button>
      <button data-s="name" class="${sortMode === 'name' ? 'on' : ''}">名称</button>
    </div>`;
    head.querySelectorAll('.sortsel button').forEach((btn) => {
      btn.addEventListener('click', () => { sortMode = btn.dataset.s; renderList(); });
    });
    el.list.appendChild(head);

    if (!items.length) {
      const d = document.createElement('div');
      d.className = 'empty';
      d.style.position = 'static';
      d.style.padding = '40px 0';
      d.textContent = q ? '没有匹配的块' : '这个白板还没有内容';
      el.list.appendChild(d);
      updateStat(0);
      return;
    }

    for (const blk of items) {
      const row = document.createElement('div');
      row.className = 'lrow';
      const chip = blk.type === 'text' ? '文' : blk.type === 'image' ? '图' : blk.isDir ? '夹' : '件';
      row.innerHTML = `<div class="chip">${chip}</div>
        <div class="lmain"><div class="ltitle">${esc(labelOf(blk))}</div>
        <div class="lsub">${esc(subOf(blk))}</div></div>
        <div class="lacts">
          ${blk.type === 'text' ? '<button data-a="paste" title="粘到当前窗口">贴</button>' : ''}
          <button data-a="copy" title="${blk.type === 'text' ? '复制' : '打开'}">${blk.type === 'text' ? '复' : '开'}</button>
          <button data-a="reveal" title="定位">位</button>
          <button data-a="del" class="danger" title="删除">删</button>
        </div>`;
      row.addEventListener('dblclick', () => {
        if (blk.type === 'text') {
          S.activeBoardId = board().id;
          setView('board');
          const n = el.stage.querySelector(`.block[data-id="${blk.id}"]`);
          if (n) { select(blk.id); editText(blk, n); }
        } else openBlock(blk);
      });
      row.querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const a = btn.dataset.a;
          if (a === 'copy') { blk.type === 'text' ? copyText(blk, row) : openBlock(blk); }
          if (a === 'paste') pasteToFront(blk);
          if (a === 'reveal') revealBlock(blk);
          if (a === 'del') deleteBlock(blk);
        });
      });
      el.list.appendChild(row);
    }
    updateStat(items.length);
  }

  function labelOf(blk) {
    if (blk.type === 'text') {
      const t = String(blk.text || '').replace(/\s+/g, ' ').trim();
      return t ? t.slice(0, 80) : '（空白文本）';
    }
    if (blk.type === 'file') return blk.name || blk.path || '文件';
    return blk.src || '图片';
  }

  function subOf(blk) {
    const parts = [];
    if (blk.type === 'file') parts.push(blk.path);
    if (blk.type === 'image') parts.push('图片');
    if (blk.useCount) parts.push(`用过 ${blk.useCount} 次`);
    parts.push(relTime(blk.updatedAt || blk.createdAt));
    return parts.filter(Boolean).join(' · ');
  }

  function revealBlock(blk) {
    const p = absPath(blk);
    if (p) api.revealPath(p);
  }

  function setView(v) {
    view = v;
    $$('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
    renderAll();
  }

  // ------------------------------------------------------------ 剪贴板面板
  function renderClip() {
    const items = S.clipboard || [];
    el.clipCount.textContent = items.length ? `${items.length} 条` : '空';
    el.clipList.innerHTML = '';
    if (!items.length) {
      const d = document.createElement('div');
      d.style.cssText = 'padding:28px 10px;text-align:center;color:var(--muted);font-size:11.5px;';
      d.textContent = S.settings.clipboardWatch ? '复制点什么，这里就会出现' : '剪贴板监听已关闭';
      el.clipList.appendChild(d);
      return;
    }
    for (const it of items) {
      const d = document.createElement('div');
      d.className = 'citem';
      d.innerHTML = `<div class="ctext">${esc(String(it.text).slice(0, 400))}</div>
        <div class="cmeta"><span>${relTime(it.ts)}</span>
        <span class="acts">
          <button data-a="pin">固定到白板</button>
          <button data-a="copy">复制</button>
          <button data-a="del">删</button>
        </span></div>`;
      d.addEventListener('click', async (e) => {
        const btn = e.target.closest('button');
        if (btn) {
          e.stopPropagation();
          const a = btn.dataset.a;
          if (a === 'copy') { await api.writeClipboard(it.text); toast('已复制'); }
          if (a === 'del') { S.clipboard = S.clipboard.filter((x) => x.id !== it.id); renderClip(); save(); }
          if (a === 'pin') {
            addTextBlock(it.text);
            closePanel(el.panelClip);
            setView('board');
            toast('已固定到白板');
          }
          return;
        }
        await api.writeClipboard(it.text);
        toast('已复制');
      });
      d.draggable = true;
      d.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', it.text);
        e.dataTransfer.effectAllowed = 'copy';
      });
      el.clipList.appendChild(d);
    }
  }

  // ------------------------------------------------------------ 上下文菜单
  function closeCtx() {
    el.ctx.classList.add('hidden');
    ctxOpen = false;
  }

  function showCtx(x, y, items) {
    el.ctx.innerHTML = '';
    for (const it of items) {
      if (!it) continue;
      if (it.sep) {
        const s = document.createElement('div');
        s.className = 'sep';
        el.ctx.appendChild(s);
        continue;
      }
      if (it.swatches) {
        const wrap = document.createElement('div');
        wrap.className = 'swatches';
        for (const c of ['default', 'amber', 'rose', 'violet', 'sky', 'mint']) {
          const i = document.createElement('i');
          i.dataset.c = c;
          if (it.current === c) i.classList.add('on');
          i.title = c === 'default' ? '无颜色' : c;
          i.addEventListener('click', () => { it.onPick(c); closeCtx(); });
          wrap.appendChild(i);
        }
        el.ctx.appendChild(wrap);
        continue;
      }
      const d = document.createElement('div');
      d.className = 'it' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : '');
      if (it.disabled) d.style.opacity = '.4', d.style.pointerEvents = 'none';
      d.innerHTML = `<span>${esc(it.label)}</span>${it.kbd ? `<span class="k">${esc(it.kbd)}</span>` : ''}`;
      d.addEventListener('click', () => {
        closeCtx();
        try { it.act && it.act(); } catch (e) { console.error(e); }
      });
      el.ctx.appendChild(d);
    }

    el.ctx.classList.remove('hidden');
    ctxOpen = true;
    const rect = el.ctx.getBoundingClientRect();
    const pad = 8;
    let left = x;
    let top = y;
    if (left + rect.width + pad > window.innerWidth) left = window.innerWidth - rect.width - pad;
    if (top + rect.height + pad > window.innerHeight) top = window.innerHeight - rect.height - pad;
    el.ctx.style.left = Math.max(pad, left) + 'px';
    el.ctx.style.top = Math.max(pad, top) + 'px';
  }

  function blockMenu(e, blk, node) {
    const items = [];
    if (blk.type === 'text') {
      items.push({ label: '复制内容', kbd: '单击', act: () => copyText(blk, node) });
      items.push({ label: '粘到当前窗口', kbd: 'Ctrl+↵', act: () => pasteToFront(blk) });
      items.push({ label: '编辑', kbd: '双击', act: () => editText(blk, node) });
      items.push({ label: '复制为新块', act: () => addTextBlock(blk.text) });
      items.push({ sep: true });
      items.push({ label: '翻译这段文字', act: () => translateTextBlock(blk) });
    } else {
      items.push({ label: blk.type === 'file' ? '打开' : '用默认程序打开', act: () => openBlock(blk) });
      items.push({ label: '在文件夹中显示', act: () => revealBlock(blk) });
      if (blk.type === 'file') {
        items.push({ label: '复制路径', act: async () => { await api.writeClipboard(blk.path); toast('路径已复制'); } });
        items.push({ label: '做成新块（副本）', act: () => addFileBlock(blk.path, { name: blk.name, isDir: blk.isDir }) });
      }
      if (blk.type === 'image') {
        items.push({ label: '复制图片', kbd: 'Ctrl+C', act: () => copyImageBlock(blk) });
        items.push({ label: '复制图片路径', act: async () => { await api.writeClipboard(absPath(blk) || ''); toast('路径已复制'); } });
        items.push({ sep: true });
        items.push({ label: '提取文字', act: () => ocrBlockImage(blk, false) });
        items.push({ label: '提取并翻译', act: () => ocrBlockImage(blk, true) });
        items.push({ label: '粘贴图片即替换此块', act: () => toast('选中这个块，按 Ctrl+V 会把粘贴的图片替换进来') });
      }
    }
    items.push({ sep: true });
    items.push({ swatches: true, current: blk.color || 'default', onPick: (c) => { blk.color = c; renderBlocks(); save(); } });
    items.push({ sep: true });
    items.push({ label: '删除', kbd: 'Del', danger: true, act: () => deleteBlock(blk) });
    showCtx(e.clientX, e.clientY, items);
  }

  function boardMenu() {}

  function emptyMenu(e) {
    const px = e.clientX;
    const py = e.clientY;
    const at = pointToStage(px, py);
    const items = [
      { label: '新建文本块', kbd: 'Ctrl+N', act: () => addTextBlock('', at) },
      { label: '从剪贴板新建', act: async () => { const t = await api.getClipboardText(); if (t) addTextBlock(t); else toast('剪贴板里没有文本'); } },
      { label: '添加图片…', act: async () => { const fs2 = await api.pickFiles(); if (fs2 && fs2.length) await addPaths(fs2, at.x, at.y); } },
      { label: '添加文件夹…', act: async () => { const p = await api.pickFolder(); if (p) await addPaths([p], at.x, at.y); } },
      { label: '框选截图', kbd: 'Ctrl+Alt+S', act: () => api.startShot() },
      { sep: true },
      { label: '一键整理…', act: () => tidyMenu(px, py) },
      { label: '清空这块白板', danger: true, act: () => clearBoard() },
    ];
    showCtx(px, py, items);
  }

  function pointToStage(clientX, clientY) {
    const r = el.stage.getBoundingClientRect();
    return { x: Math.max(0, Math.round(clientX - r.left)), y: Math.max(0, Math.round(clientY - r.top)) };
  }

  function tidy() {
    const list = blocks().slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
    const gap = 12;
    const startX = 14;
    let x = startX;
    let y = 14;
    let rowH = 0;
    const maxW = Math.max(240, el.canvas.clientWidth - 40);
    for (const b of list) {
      if (x + b.w > maxW && x > startX) {
        x = startX;
        y += rowH + gap;
        rowH = 0;
      }
      b.x = x;
      b.y = y;
      x += b.w + gap;
      rowH = Math.max(rowH, b.h);
      b.updatedAt = now();
    }
    renderAll();
    save();
    toast('已整理对齐');
  }

  function clearBoard() {
    const b = board();
    if (!b.blocks.length) return;
    b.blocks = [];
    selectedId = null;
    renderAll();
    save();
    toast('白板已清空（可在数据目录找回备份）');
  }

  // ------------------------------------------------------------ 图片预览
  let previewTimer = null;

  function schedulePreview(blk, n) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      const img = el.preview.querySelector('img');
      img.src = imgUrl(blk.src);
      el.preview.classList.remove('hidden');
      const br = n.getBoundingClientRect();
      const pr = el.preview.getBoundingClientRect();
      let left = br.right + 10;
      if (left + pr.width > window.innerWidth - 8) left = br.left - pr.width - 10;
      if (left < 8) left = 8;
      let top = br.top;
      if (top + pr.height > window.innerHeight - 8) top = window.innerHeight - pr.height - 8;
      el.preview.style.left = left + 'px';
      el.preview.style.top = Math.max(8, top) + 'px';
    }, 320);
  }

  function hidePreview() {
    clearTimeout(previewTimer);
    el.preview.classList.add('hidden');
  }

  // ------------------------------------------------------------ 面板
  function openPanel(p) {
    $$('.panel.open').forEach((x) => { if (x !== p) x.classList.remove('open'); });
    p.classList.remove('hidden');
    p.classList.add('open');
    el.btnClip.classList.toggle('on', p === el.panelClip);
    el.btnSet.classList.toggle('on', p === el.panelSet);
    if (p === el.panelText) el.textMeta.classList.remove('hidden');
    if (p === el.panelClip) renderClip();
  }

  function closePanel(p) {
    p.classList.remove('open');
    p.classList.add('hidden');
    el.btnClip.classList.remove('on');
    el.btnSet.classList.remove('on');
  }

  function togglePanel(p) {
    if (p.classList.contains('open')) closePanel(p);
    else openPanel(p);
  }

  // ------------------------------------------------------------ 设置交互
  function syncSettingsUI() {
    const s = S.settings;
    $('#swAuto').dataset.on = s.autostart ? '1' : '0';
    $('#swClip').dataset.on = s.clipboardWatch === false ? '0' : '1';
    $('#selClipMax').value = String(s.clipboardMax || 30);
    const swTop = $('#swTop');
    if (swTop) swTop.dataset.on = s.alwaysOnTop !== false ? '1' : '0';
    const dockCur = s.dock === 'top' ? 'top' : 'normal';
    $$('#dockSeg button').forEach((b) => b.classList.toggle('on', b.dataset.dock === dockCur));
    const selT = $('#selTrans');
    if (selT) selT.value = s.translateProvider || 'none';
    const selTT = $('#selTransTo');
    if (selTT) selTT.value = s.translateTo || 'zh';
    const bId = $('#inBaiduId'); if (bId) bId.value = s.baiduAppId || '';
    const bKey = $('#inBaiduKey'); if (bKey) bKey.value = s.baiduKey || '';
    const lUrl = $('#inLlmUrl'); if (lUrl) lUrl.value = s.llmBaseUrl || '';
    const lModel = $('#inLlmModel'); if (lModel) lModel.value = s.llmModel || '';
    const lKey = $('#inLlmKey'); if (lKey) lKey.value = s.llmKey || '';
    syncTransCfg();
    renderPinIcon();
    const swG = $('#swGlass');
    if (swG) swG.dataset.on = s.glass ? '1' : '0';
    const rgG = $('#rgGlass');
    if (rgG) {
      const ga = Math.round((Number.isFinite(Number(s.glassAlpha)) ? Number(s.glassAlpha) : 0.72) * 100);
      rgG.value = String(ga);
      $('#glassVal').textContent = ga + '%';
      $('#glassRow').classList.toggle('off', !s.glass);
    }
    applyTheme(s.theme || 'system');
  }

  function syncTransCfg() {
    const prov = (S.settings.translateProvider || 'none');
    const b = $('#cfgBaidu');
    const l = $('#cfgLlm');
    if (b) b.classList.toggle('on', prov === 'baidu');
    if (l) l.classList.toggle('on', prov === 'openai');
  }

  function collectTransCfg() {
    return {
      translateProvider: $('#selTrans').value,
      translateTo: $('#selTransTo').value,
      baiduAppId: $('#inBaiduId').value.trim(),
      baiduKey: $('#inBaiduKey').value.trim(),
      llmBaseUrl: $('#inLlmUrl').value.trim(),
      llmModel: $('#inLlmModel').value.trim(),
      llmKey: $('#inLlmKey').value.trim(),
    };
  }

  async function pushTransCfg(silent) {
    const cfg = collectTransCfg();
    Object.assign(S.settings, cfg);
    await api.setTranslateConfig(cfg);
    syncTransCfg();
    save();
    if (!silent) toast('翻译设置已保存');
  }

  function captureShortcut(btn, which) {
    if (capturing === which) { capturing = null; btn.classList.remove('capturing'); return; }
    capturing = which;
    btn.classList.add('capturing');
    btn.textContent = '按下组合键…';
  }

  function keyToAccel(e) {
    const mods = [];
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Super');
    const k = e.key;
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(k)) return null;
    let key = '';
    if (/^[a-z]$/i.test(k)) key = k.toUpperCase();
    else if (/^[0-9]$/.test(k)) key = k;
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(k)) key = k;
    else if (k === ' ') key = 'Space';
    else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) key = k.replace('Arrow', '');
    else if (k.length === 1) key = k.toUpperCase();
    else return null;
    if (!mods.length) return null;
    return mods.join('+') + '+' + key;
  }

  // ------------------------------------------------------------ 事件绑定
  function bind() {
    $('#btnMin').addEventListener('click', () => api.hideWindow());
    $('#btnShot').addEventListener('click', () => api.startShot());
    $('#btnNewBoard').addEventListener('click', () => {
      const b = newBoard();
      renameBoard(b);
    });

    $('#btnTidy').addEventListener('click', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      tidyMenu(Math.round(r.left - 96), Math.round(r.bottom + 6));
    });
    $('#btnTop').addEventListener('click', () => toggleTop());

    $('#btnTextClose').addEventListener('click', () => closePanel(el.panelText));
    $('#btnTextCopy').addEventListener('click', async () => {
      const t = el.textArea.value || el.textAlt.value;
      if (!t.trim()) { toast('没有可复制的内容'); return; }
      await api.writeClipboard(t);
      toast('已复制');
    });
    $('#btnTextTranslate').addEventListener('click', async () => {
      const t = (el.textArea.value || '').trim();
      if (!t) { toast('先有文字再翻译'); return; }
      el.textErr.classList.add('hidden');
      el.textAltWrap.classList.remove('hidden');
      el.textAlt.value = '翻译中…';
      const r = await api.translateText(t, S.settings.translateTo || 'zh');
      if (r && r.ok) {
        el.textAlt.value = r.text;
        el.textErr.classList.add('hidden');
      } else {
        el.textAlt.value = '';
        el.textAltWrap.classList.add('hidden');
        el.textErr.textContent = (r && r.msg) || '翻译失败';
        el.textErr.classList.remove('hidden');
      }
    });
    $('#btnTextToBlock').addEventListener('click', () => {
      const t = el.textArea.value || '';
      if (!t.trim()) { toast('没有文字可存'); return; }
      setView('board');
      addTextBlock(t);
      closePanel(el.panelText);
      toast('已存为文本块');
    });

    $('#swTop').addEventListener('click', () => toggleTop());
    $('#btnPinPick').addEventListener('click', async () => {
      const r = await api.pickPinIcon();
      if (r && r.value) {
        S.settings.pinIcon = r.value;
        renderPinIcon();
        save();
        toast('置顶图标已更换');
      }
    });
    $('#btnPinReset').addEventListener('click', async () => {
      const r = await api.resetPinIcon();
      S.settings.pinIcon = (r && r.value) || 'pin';
      renderPinIcon();
      save();
      toast('已恢复默认图标');
    });

    $('#selTrans').addEventListener('change', () => pushTransCfg(true));
    $('#selTransTo').addEventListener('change', () => pushTransCfg(true));
    ['#inBaiduId', '#inBaiduKey', '#inLlmUrl', '#inLlmModel', '#inLlmKey'].forEach((sel) => {
      $(sel).addEventListener('change', () => pushTransCfg(true));
      $(sel).addEventListener('blur', () => pushTransCfg(true));
    });
    $('#btnTransTest').addEventListener('click', async () => {
      await pushTransCfg(true);
      toast('正在试翻一句…');
      const r = await api.translateTest();
      if (r && r.ok) toast('通道可用：' + String(r.text).slice(0, 40));
      else toast('通道不可用：' + ((r && r.msg) || '未知原因'));
    });

    $('#btnClip').addEventListener('click', () => togglePanel(el.panelClip));
    $('#btnSet').addEventListener('click', () => togglePanel(el.panelSet));
    $('#btnCloseClip').addEventListener('click', () => closePanel(el.panelClip));
    $('#btnCloseSet').addEventListener('click', () => closePanel(el.panelSet));
    $('#btnClearClip').addEventListener('click', () => {
      S.clipboard = [];
      renderClip();
      save();
      toast('剪贴板历史已清空');
    });

    $$('#viewSeg button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

    el.search.addEventListener('input', () => {
      query = el.search.value;
      el.searchWrap.classList.toggle('has-text', !!query);
      if (view === 'list') renderList();
      else applySearch();
    });
    $('#btnClearSearch').addEventListener('click', () => {
      el.search.value = '';
      query = '';
      el.searchWrap.classList.remove('has-text');
      if (view === 'list') renderList(); else applySearch();
    });

    // 画布右键 / 点击空白
    el.canvas.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.block')) return;
      e.preventDefault();
      emptyMenu(e);
    });
    el.canvas.addEventListener('pointerdown', (e) => {
      if (e.target === el.canvas || e.target === el.stage) {
        select(null);
        closeCtx();
      }
    });

    // 拖入文件
    el.canvas.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      el.body.classList.add('drop-active');
    });
    el.canvas.addEventListener('dragleave', (e) => {
      if (e.target === el.canvas || !el.canvas.contains(e.relatedTarget)) el.body.classList.remove('drop-active');
    });
    el.canvas.addEventListener('drop', async (e) => {
      e.preventDefault();
      el.body.classList.remove('drop-active');
      const at = pointToStage(e.clientX, e.clientY);
      const files = Array.from(e.dataTransfer.files || []);
      if (files.length) {
        await handleDropFiles(files, at);
        return;
      }
      const txt = e.dataTransfer.getData('text/plain');
      if (txt) addTextBlock(txt, at);
    });

    // 粘贴
    document.addEventListener('paste', async (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      const items = Array.from(e.clipboardData ? e.clipboardData.items : []);
      for (const it of items) {
        if (it.kind === 'file' && it.type.startsWith('image/')) {
          e.preventDefault();
          const file = it.getAsFile();
          if (!file) continue;
          const dataUrl = await readFileAsDataUrl(file);
          const name = await api.addImageDataUrl(dataUrl);
          if (!name) return;
          const sel = selectedId ? findBlock(selectedId) : null;
          if (sel && sel.type === 'image') {
            sel.src = name;
            sel.updatedAt = now();
            renderAll();
            save();
            toast('已替换选中图片块');
          } else {
            addImageBlock(name);
          }
          return;
        }
      }
      const txt = e.clipboardData ? e.clipboardData.getData('text') : '';
      if (txt) {
        e.preventDefault();
        addTextBlock(txt);
      }
    });

    // 全局键盘
    window.addEventListener('keydown', (e) => {
      if (capturing) {
        e.preventDefault();
        const target = capturing === 'main' ? $('#scMain') : $('#scShot');
        if (e.key === 'Escape') {
          capturing = null;
          target.classList.remove('capturing');
          syncShortcutText();
          return;
        }
        const accel = keyToAccel(e);
        if (!accel) return;
        const which = capturing;
        capturing = null;
        target.classList.remove('capturing');
        const main = which === 'main' ? accel : S.settings.shortcut;
        const shot = which === 'shot' ? accel : S.settings.shotShortcut;
        api.setShortcut(main, shot).then((r) => {
          if (r && r.ok) {
            S.settings.shortcut = r.shortcut;
            S.settings.shotShortcut = r.shotShortcut;
            syncShortcutText();
            save();
            toast('快捷键已更新');
          } else {
            toast('这个组合被占用了，换一个');
            syncShortcutText();
          }
        });
        return;
      }

      const inField = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable);

      if (e.key === 'Escape') {
        if (ctxOpen) { closeCtx(); return; }
        if ($('.panel.open')) { $$('.panel.open').forEach(closePanel); return; }
        if (inField && e.target.tagName === 'TEXTAREA') return;
        if (query) {
          el.search.value = '';
          query = '';
          el.searchWrap.classList.remove('has-text');
          if (view === 'list') renderList(); else applySearch();
          return;
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        el.search.focus();
        el.search.select();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        addTextBlock('');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        api.startShot();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'c' && !inField && selectedId) {
        const blk = findBlock(selectedId);
        if (blk && blk.type === 'image') { e.preventDefault(); copyImageBlock(blk); return; }
        if (blk && blk.type === 'text') { e.preventDefault(); copyText(blk, el.stage.querySelector('.block.sel')); return; }
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !inField) {
        e.preventDefault();
        undoDelete();
        return;
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && selectedId) {
        const blk = findBlock(selectedId);
        if (blk && blk.type === 'text') {
          e.preventDefault();
          pasteToFront(blk);
        }
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !inField && selectedId) {
        const blk = findBlock(selectedId);
        if (blk) { e.preventDefault(); deleteBlock(blk); }
      }
    });

    // 点击空白关闭菜单
    document.addEventListener('pointerdown', (e) => {
      if (ctxOpen && !e.target.closest('#ctx')) closeCtx();
    });

    // 设置面板控件
    $('#btnPay').addEventListener('click', () => {
      const box = $('#payBox');
      const open = !box.classList.contains('hidden');
      box.classList.toggle('hidden', open);
      $('#btnPay').textContent = open ? '收款码' : '收起';
      if (!open) box.scrollIntoView({ block: 'end', behavior: 'smooth' });
    });
    $('#swClip').addEventListener('click', async () => {
      const next = S.settings.clipboardWatch === false;
      S.settings.clipboardWatch = next;
      await api.setClipboardWatch(next);
      syncSettingsUI();
      renderClip();
      save();
    });
    $('#swAuto').addEventListener('click', async () => {
      const next = !S.settings.autostart;
      S.settings.autostart = next;
      const ok = await api.setAutostart(next);
      if (next && ok === false) toast('便携版未打包，暂时无法设置自启');
      syncSettingsUI();
      save();
    });
    $('#selClipMax').addEventListener('change', (e) => {
      S.settings.clipboardMax = Number(e.target.value) || 30;
      S.clipboard = S.clipboard.slice(0, S.settings.clipboardMax);
      save();
      renderClip();
    });
    $$('#themeSeg button').forEach((b) => {
      b.addEventListener('click', () => {
        S.settings.theme = b.dataset.theme;
        applyTheme(S.settings.theme);
        syncSettingsUI();
        save();
      });
    });
    $$('#dockSeg button').forEach((b) => {
      b.addEventListener('click', async () => {
        const mode = b.dataset.dock === 'top' ? 'top' : 'normal';
        if ((S.settings.dock || 'normal') === mode) return;
        S.settings.dock = mode;
        syncSettingsUI();
        await api.setDock(mode);
        toast(mode === 'top'
          ? '已改为贴顶自动收起：鼠标扫一下屏幕上边缘就会滑下来'
          : '已改回常驻桌面');
      });
    });
    $('#swGlass').addEventListener('click', () => {
      S.settings.glass = !S.settings.glass;
      applyTheme(S.settings.theme || 'system');
      syncSettingsUI();
      save();
      toast(S.settings.glass ? '半透明已开启（可拖动滑杆调透明度）' : '半透明已关闭');
    });
    $('#rgGlass').addEventListener('input', (e) => {
      const v = Number(e.target.value) || 72;
      S.settings.glassAlpha = v / 100;
      $('#glassVal').textContent = v + '%';
      applyTheme(S.settings.theme || 'system');
    });
    $('#rgGlass').addEventListener('change', () => save());

    $('#btnDataDir').addEventListener('click', () => api.openDataDir());
    $('#btnBackup').addEventListener('click', async () => {
      const p = await api.backupNow();
      toast(p ? '已备份' : '备份失败');
    });
    $('#btnExport').addEventListener('click', async () => {
      const p = await api.exportData();
      if (p) toast('已导出');
    });
    $('#btnImport').addEventListener('click', async () => {
      const r = await api.importData();
      if (r && r.store) {
        S.boards = r.store.boards;
        S.activeBoardId = r.store.activeBoardId || (S.boards[0] && S.boards[0].id);
        S.clipboard = r.store.clipboard || [];
        renderAll();
        toast('已导入');
      }
    });
    $('#btnClearBoard').addEventListener('click', () => clearBoard());
    $('#btnQuit').addEventListener('click', () => api.quit());
    $('#scMain').addEventListener('click', () => captureShortcut($('#scMain'), 'main'));
    $('#scShot').addEventListener('click', () => captureShortcut($('#scShot'), 'shot'));

    window.addEventListener('resize', () => {
      if (view === 'board') growStage();
    });
    // 窗口尺寸变化（含自定义拖边缩放、滚动条出现）后重新摊平画布
    if (window.ResizeObserver) {
      try { new ResizeObserver(() => { if (view === 'board') growStage(); }).observe(el.canvas); } catch (e) { /* ignore */ }
    }

    // 主进程消息
    api.on('win:shown', () => {
      hidePreview();
      closeCtx();
      if (!query) {
        el.search.focus();
      }
      if (view === 'board') growStage();
    });
    api.on('ui:hint', (text) => { if (text) toast(String(text)); });
    api.on('clip:changed', (list) => {
      S.clipboard = list || [];
      if (el.panelClip.classList.contains('open')) renderClip();
    });
    api.on('settings:changed', (s) => {
      S.settings = Object.assign({}, S.settings, s || {});
      syncSettingsUI();
    });
    api.on('theme:changed', (t) => {
      meta.theme = t;
      if ((S.settings.theme || 'system') === 'system') applyTheme('system');
    });
    api.on('shot:add', (payload) => {
      const name = typeof payload === 'string' ? payload : (payload && payload.name);
      if (!name) return;
      setView('board');
      addImageBlock(name);
      toast('截图已加入白板');
    });
    api.on('text:result', (p) => {
      if (!p) return;
      setView('board');
      showTextPanel(p);
    });
  }

  function syncShortcutText() {
    $('#scMain').textContent = S.settings.shortcut || 'Ctrl+Alt+B';
    $('#scShot').textContent = S.settings.shotShortcut || 'Ctrl+Alt+S';
  }

  async function handleDropFiles(files, at) {
    let i = 0;
    for (const f of files) {
      let p = null;
      try { p = api.getFilePath(f); } catch (e) { p = null; }
      if (!p && f.path) p = f.path;
      const pos = { x: at.x + i * 22, y: at.y + i * 22 };
      if (p) {
        const info = await api.probe(p);
        if (!info || !info.exists) continue;
        if (info.isDir) addFileBlock(p, info, pos);
        else if (isImgExt(info.ext)) {
          const name = await api.addImagePath(p);
          if (name) addImageBlock(name, pos);
          else addFileBlock(p, info, pos);
        } else addFileBlock(p, info, pos);
      } else if (f.type && f.type.startsWith('image/')) {
        const dataUrl = await readFileAsDataUrl(f);
        const name = await api.addImageDataUrl(dataUrl);
        if (name) addImageBlock(name, pos);
      } else if (f.name) {
        // 无路径的纯文本类文件（少见），退化成文本块
        try {
          const t = await f.text();
          if (t) addTextBlock(t.slice(0, 2000), pos);
        } catch (e) { /* ignore */ }
      }
      i += 1;
    }
  }

  // ------------------------------------------------------------ 一键整理
  const TYPE_ORDER = [
    { k: 'text', label: '文本' },
    { k: 'image', label: '图片' },
    { k: 'file', label: '文件' },
  ];
  const COLOR_ORDER = ['default', 'amber', 'rose', 'violet', 'sky', 'mint'];

  function groupBy(list, keyFn, order) {
    const map = new Map();
    for (const o of order) map.set(o, []);
    for (const b of list) {
      const k = keyFn(b) || (order[0]);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(b);
    }
    return Array.from(map.entries()).map(([k, items]) => ({
      key: k,
      items: items.sort((a, c) => (a.y - c.y) || (a.x - c.x)),
    }));
  }

  // 按列分区摆放：每组占一列，列内纵向堆叠；列宽不够时自动折到下一行，避免顶出可视区
  function layoutColumns(groups) {
    const gap = 12;
    const availW = Math.max(260, el.canvas.clientWidth - 30);
    let x = 14;
    let yTop = 14;
    let bottom = 14;
    let placed = 0;
    for (const g of groups) {
      if (!g.items.length) continue;
      const colW = Math.max(120, ...g.items.map((b) => b.w));
      if (x > 14 && x + colW > availW) {
        x = 14;
        yTop = bottom + 16;
        bottom = yTop;
      }
      let y = yTop;
      for (const b of g.items) {
        b.x = x;
        b.y = y;
        b.updatedAt = now();
        y += b.h + gap;
        placed += 1;
      }
      bottom = Math.max(bottom, y - gap);
      x += colW + gap + 8;
    }
    return placed;
  }

  function arrange(mode) {
    const list = blocks().slice();
    if (!list.length) { toast('这块白板还是空的'); return; }
    if (mode === 'compact') { tidy(); return; }
    if (mode === 'type') {
      const groups = groupBy(list, (b) => b.type, TYPE_ORDER.map((t) => t.k));
      const n = layoutColumns(groups);
      renderAll();
      save();
      toast('已按类型分区：' + TYPE_ORDER.filter((t) => groups.some((g) => g.key === t.k && g.items.length)).map((t) => t.label).join(' / '));
      return;
    }
    if (mode === 'color') {
      const groups = groupBy(list, (b) => b.color || 'default', COLOR_ORDER);
      const used = groups.filter((g) => g.items.length).length;
      layoutColumns(groups);
      renderAll();
      save();
      toast(used > 1 ? '已按颜色分成 ' + used + ' 组' : '所有块都还没上色，先右键给块上色');
      return;
    }
  }

  function tidyMenu(x, y) {
    showCtx(x, y, [
      { label: '紧凑排列（按当前位置顺排）', act: () => arrange('compact') },
      { label: '按类型分区（文本 / 图片 / 文件）', act: () => arrange('type') },
      { label: '按颜色分组', act: () => arrange('color') },
    ]);
  }

  // ------------------------------------------------------------ 文字结果面板
  let textState = { kind: 'ocr', name: '' };

  function showTextPanel(p) {
    textState = { kind: p.kind || 'ocr', name: p.name || '' };
    const isTr = p.kind === 'translate';
    el.textTitle.textContent = isTr ? '翻译结果' : '识别结果';
    el.textArea.value = p.text || '';
    el.textAlt.value = p.translated || '';
    el.textAltWrap.classList.toggle('hidden', !p.translated);
    const metaBits = [];
    if (typeof p.confidence === 'number' && p.confidence > 0) metaBits.push('置信度 ' + p.confidence + '%');
    if (p.name) metaBits.push('图已存到 data/images');
    el.textMeta.textContent = metaBits.join(' · ');
    const err = p.error || p.translateError || '';
    el.textErr.textContent = err;
    el.textErr.classList.toggle('hidden', !err);
    el.textHint.textContent = err ? '通道没配好时可以先复制原文' : '文字可直接编辑';
    openPanel(el.panelText);
    setTimeout(() => { try { el.textArea.focus(); } catch (e) { /* ignore */ } }, 60);
    if (!p.text && !err) toast('这张图里没认出文字');
  }

  async function ocrBlockImage(blk, withTranslate) {
    if (!blk || blk.type !== 'image' || !blk.src) return;
    toast(withTranslate ? '正在识别并翻译…' : '正在识别文字…');
    let r;
    try {
      r = withTranslate ? await api.ocrTranslateImage(blk.src) : await api.ocrImage(blk.src);
    } catch (e) {
      showTextPanel({ kind: withTranslate ? 'translate' : 'ocr', text: '', error: '识别失败：' + (e && e.message) });
      return;
    }
    if (!r) { toast('识别失败'); return; }
    showTextPanel({
      kind: withTranslate ? 'translate' : 'ocr',
      name: blk.src,
      text: r.text || '',
      translated: r.translated || '',
      translateError: r.translateError || '',
      error: r.ok === false ? (r.msg || '识别失败') : '',
      confidence: r.confidence,
    });
  }

  async function translateTextBlock(blk) {
    const raw = String(blk.text || '').trim();
    if (!raw) { toast('这个文本块是空的'); return; }
    toast('正在翻译…');
    const r = await api.translateText(raw, S.settings.translateTo || 'zh');
    if (r && r.ok) {
      showTextPanel({ kind: 'translate', text: raw, translated: r.text });
    } else {
      showTextPanel({ kind: 'translate', text: raw, translated: '', translateError: (r && r.msg) || '翻译失败' });
    }
  }

  // ------------------------------------------------------------ 置顶与图标
  const PIN_SVG = '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M9.6 1.9l4.5 4.5-2.2.6-2.7 2.7.3 2.4-1 1-2.3-2.3-3.4 3.4-.7-.7 3.4-3.4L3.2 7.9l1-1 2.4.3L9.3 4.5z" stroke="currentColor" stroke-width="1.15" fill="none" stroke-linejoin="round"/></svg>';

  function pinIconUrl(v) {
    if (v && v.indexOf('icons/') === 0 && meta.iconsUrlBase) {
      return meta.iconsUrlBase + '/' + encodeURIComponent(v.slice(6));
    }
    return '';
  }

  function renderPinIcon() {
    const v = S.settings.pinIcon || 'pin';
    const url = pinIconUrl(v);
    el.pinIco.innerHTML = url ? '<img alt="" src="' + url + '" />' : PIN_SVG;
    const prev = $('#pinPreview');
    if (prev) prev.innerHTML = url ? '<img alt="" src="' + url + '" />' : PIN_SVG;
    el.btnTop.classList.toggle('on', S.settings.alwaysOnTop !== false);
  }

  async function toggleTop() {
    const next = !(S.settings.alwaysOnTop !== false);
    S.settings.alwaysOnTop = next;
    await api.setAlwaysOnTop(next);
    renderPinIcon();
    syncSettingsUI();
    toast(next ? '已置顶，会一直浮在最上面' : '已取消置顶');
  }

  // ------------------------------------------------------------ 图片复制
  // 这个 Electron 版本的剪贴板是 Web 式异步 API，写图只能在渲染层用 ClipboardItem
  function dataUrlToBlob(dataUrl, mime) {
    const base64 = String(dataUrl).split(',')[1] || '';
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime || 'image/png' });
  }

  async function copyImageBlock(blk) {
    if (!blk || blk.type !== 'image') return false;
    let pack = null;
    try { pack = await api.getImageDataUrl(blk.src); } catch (e) { pack = null; }
    if (!pack || !pack.dataUrl) { toast('读不到这张图'); return false; }
    // 优先用异步剪贴板 API（需要窗口聚焦 + 用户手势，点击/快捷键触发时天然满足）
    try {
      const blob = dataUrlToBlob(pack.dataUrl, pack.mime);
      if (window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({ [pack.mime]: blob })]);
        toast('图片已复制到剪贴板');
        return true;
      }
    } catch (e) { /* 走下面的兜底 */ }

    // 兜底一：老式 execCommand + 选中图片
    try {
      const img = new Image();
      img.src = pack.dataUrl;
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
      const holder = document.createElement('div');
      holder.style.cssText = 'position:fixed;left:-9999px;top:0;';
      holder.appendChild(img);
      document.body.appendChild(holder);
      const range = document.createRange();
      range.selectNode(img);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const ok = document.execCommand('copy');
      sel.removeAllRanges();
      holder.remove();
      if (ok) { toast('图片已复制到剪贴板'); return true; }
    } catch (e) { /* 继续兜底 */ }

    // 兜底二：至少把路径给你，拖进别的程序也能用
    const abs = absPath(blk) || '';
    try { await api.writeClipboard(abs); } catch (e) { /* ignore */ }
    toast('图片剪贴板写入被系统拒绝，已复制图片路径');
    return false;
  }


  // ------------------------------------------------------------ 拖边缩放
  // 系统调整边框被关掉了（否则窗口会自带一圈浅灰边框 + 投影），
  // 这里用 8 个透明把手接管：只把「屏幕坐标位移」报给主进程，窗口尺寸由主进程算。
  function installResizers() {
    const shell = $('#shell');
    if (!shell) return;
    const edges = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'];
    for (const edge of edges) {
      const h = document.createElement('div');
      h.className = 'rz rz-' + edge;
      h.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const sx = e.screenX;
        const sy = e.screenY;
        try { h.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        document.body.classList.add('resizing', 'rzg-' + edge);
        api.resizeStart(edge);
        const onMove = (ev) => {
          api.resizeStep(Math.round(ev.screenX - sx), Math.round(ev.screenY - sy));
        };
        const onUp = () => {
          document.body.classList.remove('resizing', 'rzg-' + edge);
          h.removeEventListener('pointermove', onMove);
          h.removeEventListener('pointerup', onUp);
          h.removeEventListener('pointercancel', onUp);
          api.resizeEnd();
        };
        h.addEventListener('pointermove', onMove);
        h.addEventListener('pointerup', onUp);
        h.addEventListener('pointercancel', onUp);
      });
      shell.appendChild(h);
    }
  }

  // ------------------------------------------------------------ 启动
  async function boot() {
    const r = await api.init();
    meta = r.meta || {};
    S.boards = (r.store && r.store.boards) || [];
    S.activeBoardId = (r.store && r.store.activeBoardId) || (S.boards[0] && S.boards[0].id);
    S.settings = (r.store && r.store.settings) || {};
    S.clipboard = (r.store && r.store.clipboard) || [];

    $('#verText').textContent = 'v' + (meta.version || '1.0.0') + (meta.packed ? ' · 便携版' : ' · 开发版');
    if (Number.isFinite(meta.shellRadius)) {
      document.documentElement.style.setProperty('--shell-radius', meta.shellRadius + 'px');
    }
    applyTheme(S.settings.theme || 'system');
    syncSettingsUI();
    syncShortcutText();
    bind();
    installResizers();
    renderPinIcon();
    renderAll();

    try {
      const sc = await api.getShortcut();
      if (sc) {
        S.settings.shortcut = sc.shortcut || S.settings.shortcut;
        S.settings.shotShortcut = sc.shotShortcut || S.settings.shotShortcut;
        syncShortcutText();
      }
    } catch (e) { /* ignore */ }
  }

  boot().catch((e) => {
    console.error(e);
    document.body.innerHTML = '<pre style="padding:20px;color:#c33;font:12px/1.6 monospace;">启动出错：' + esc(e && e.message) + '</pre>';
  });
})();
