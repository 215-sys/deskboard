# DeskBoard

[![Release](https://img.shields.io/github/v/release/215-sys/deskboard?label=release&color=2f81f7)](https://github.com/215-sys/deskboard/releases/latest)
[![Download](https://img.shields.io/badge/download-DeskBoard.exe-2ea44f)](https://github.com/215-sys/deskboard/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078d4)](https://github.com/215-sys/deskboard/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-yellow)](./LICENSE)

> 一块贴在桌面上的白板：随手扔笔记、图片、文件夹，截图取字，剪贴板历史。Electron 写的 Windows 桌面小组件，单文件免安装。

![DeskBoard 白板界面](./docs/screenshots/board-light.png)

## 为什么做它

写东西写到一半想起"这个文件等下要用"、"这句话先记一下"，就得切窗口、找文件夹、开备忘录 —— 思路断了。

DeskBoard 把这些动作压成**一次拖拽**：文件、文件夹、图片、一段文字，直接拖到白板上摆着；截图里的文字（教程、报错、外文段落）框一下就能变成可编辑文本。它一直在你桌面边上，不抢焦点，也不占任务栏。

## 功能

**白板**

- 三种块：文本、图片、文件/文件夹；拖进来就成块，块可拖动、可八向缩放（最小 380×300 的窗口，块自身更小）
- 文本块双击编辑、可上色（5 种淡色标签色）；文件块双击用系统程序打开，右键有"打开所在位置"
- 多白板分页 + 列表视图；顶栏搜索文本/文件名/路径；"一键整理"按网格排整齐
- 复制图片后 `Ctrl+V` 直接粘成图片块；拖入多张图会依次排开

**截图取字**

- `Ctrl+Alt+S` 框选屏幕任意区域 → 离线 OCR（中文简体 + 英文，tesseract.js）→ 文字可编辑
- 识别结果可复制、可翻译（百度翻译 / 任意 OpenAI 兼容接口 / MyMemory）、可一键存成白板上的文本块
- 识别全程不联网；OCR 引擎空闲 60 秒自动回收，不长期占内存

**剪贴板历史**

- 后台记录最近 30 条（可调），点一下复制回去，或"固定"成白板文本块

**外观**

- 浅色 / 深色 / 跟随系统；6 套配色（雾蓝、奶油、青瓷、樱粉、午夜、石墨）
- 可选半透明：透出桌面背景，透明度 45%–95% 可调

**窗口行为**

- 始终置顶；无边框圆角，边角可拖动缩放
- 两种停靠方式：**常驻桌面**（点右上角才收起）或 **顶部自动收起**（老版 QQ 手感：鼠标离开就向上滑走，留一条 4px 的细边，扫一下屏幕顶端再滑下来）
- 全局快捷键呼出/收起，托盘菜单，开机自启
- 数据全在 exe 同级的 `data/` 里，绿色便携，删目录即净

## 截图

深色主题，同一块白板：

![深色主题](./docs/screenshots/board-dark.png)

设置面板：

![设置面板](./docs/screenshots/settings.png)

## 下载

不想折腾编译的话，直接下打包好的单文件版本：

**[⬇ 下载 DeskBoard.exe](https://github.com/215-sys/deskboard/releases/latest)** — 约 125MB，Windows 10/11 x64，免安装。

双击就能用，不需要装 Node.js。数据存在 exe 同级的 `data/` 里，整个文件夹删掉即为干净卸载。

> 首次运行如果弹出「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」即可 —— exe 没有做代码签名，不是文件有问题。

## 快速开始

从源码跑，要求 Windows 10/11、Node.js 18+。

```bash
npm install
npm run tessdata   # 从依赖里取出中文/英文 OCR 语言包到 tessdata/
npm start
```

`npm run tessdata` 只做一次文件复制，产出 `tessdata/chi_sim.traineddata.gz` 和 `eng.traineddata.gz`（约 30MB）。没有这两个文件程序能开，但截图取字会失败。

## 打包

```bash
npm run dist
```

产出 `dist/DeskBoard.exe`，单文件便携版，约 125MB。首次构建需要下载 Electron 二进制，国内建议：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm run dist
```

## 快捷键

| 操作 | 默认键 |
| --- | --- |
| 呼出 / 收起窗口 | `Ctrl+Alt+B` |
| 框选截图取字 | `Ctrl+Alt+S` |
| 粘贴剪贴板里的图片 | `Ctrl+V` |
| 新建文本块 | 右键空白处 |
| 编辑文本块 | 双击 |

两个快捷键都能在设置里改。

## 项目结构

```
main.js              主进程：窗口壳、停靠动画、OCR、剪贴板监听、托盘、截图
preload.js           IPC 白名单桥（渲染层只能调这里列出的接口）
renderer/index.html  主界面
renderer/app.js      白板核心：块渲染、拖拽缩放、面板、主题
renderer/style.css   设计变量 + 布局
renderer/shot.html   全屏框选层
tools/afterPack.js   打包后删无用二进制（dxcompiler.dll）
tools/fetch-tessdata.js  取 OCR 语言包
tessdata/            OCR 语言包（不入库，用上面的脚本生成）
assets/              图标、托盘图标、收款码
```

## 几个踩过的坑

做这类"桌面挂件"的坑比功能本身多，都记在这里，改代码时别踩回去：

1. **窗口四周有白边**：`frame:false` + `resizable:true` 时 Windows 仍会画系统边框和投影。真正的解法是 `transparent:true` + `thickFrame:false` + `hasShadow:false` + `roundedCorners:false`，圆角和描边全部交给 CSS。
2. **窗口越开越大**：分数缩放（1.5×）下坐标落在半个设备像素上，每次重启长 1–2px。用 `snapBounds()` 对齐设备像素栅格，且 `screen` 模块必须在 app ready 之后才取。
3. **顶部收起时每滑一次长 2px**：`useContentSize` 下 `setBounds`/`setPosition` 每次都会重新校正。停靠期间把内容尺寸拍一次快照，之后只改 y 的整数值。
4. **OCR 常驻吃 250MB**：tesseract worker 不会自己退，加空闲 60 秒 `terminate()` 再按需重建（冷启约 0.6s）。
5. **"显示桌面"会把窗口弄没**：Win+D 无视置顶直接最小化顶层窗口，要用 `minimize` 事件 + `WM_SYSCOMMAND` 拦 `SC_MINIMIZE`，再配一个廉价看门狗兜底。程序自己收起时置 `hibernating` 标记，守卫才不会把用户关掉的窗口抢回来。
6. **截图把自己拍进去**：抓屏前必须先 `hide()`，且等 120ms 让窗口真正消失；取消截图要记得把窗口恢复回来。
7. **安装包 147MB → 125MB**：`electronLanguages` 只留 20 个常用语言、删 `dxcompiler.dll`、去掉 tesseract 的 `-lstm` 变体和文档、`compression: "maximum"`。

## 已知限制

- 打包产物只针对 Windows x64；macOS / Linux 没测过（透明窗口和停靠逻辑依赖 Win32 行为）
- exe 未签名，首次运行 SmartScreen 可能提示"未知发布者"，选"仍要运行"即可
- 翻译需要自备密钥（百度翻译免费额度或任意 OpenAI 兼容接口）；纯离线只能识别，不能翻译
- 界面目前只有中文
- `assets/pay/` 是"支持开发者"弹层用的收款码，编译前可换成自己的，或直接删掉该区块

## 开发期调试参数

藏在代码里的几个自测开关（仅未打包时生效），改窗口行为时很有用：

```bash
npm start -- --ui=set          # 直接打开设置面板
npm start -- --docktest         # 用假光标跑一遍「移开收起 → 扫顶端滑下」
npm start -- --docktop          # 强制以顶部收起模式启动
npm start -- --snap=shot.png    # 3.4 秒后抓一张整屏，核对视觉
npm start -- --cap=win.png      # 抓窗口自身（透明圆角，不含桌面），用来出文档配图
```

运行时日志写在 `data/app.log`（超过 256KB 自动截断），记录启动版本、窗口矩形、停靠落点、渲染进程崩溃。

## License

[MIT](./LICENSE)
