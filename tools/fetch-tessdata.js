// 从 node_modules 里的 @tesseract.js-data 复制 OCR 语言包到 tessdata/
// 用法：npm run tessdata（首次 npm install 之后跑一次，打包和运行都需要这两个文件）
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tessdata');
const LANGS = ['chi_sim', 'eng'];
const VARIANTS = ['4.0.0_best_int', '4.0.0'];

fs.mkdirSync(OUT, { recursive: true });

let ok = 0;
for (const lang of LANGS) {
  const target = path.join(OUT, lang + '.traineddata.gz');
  if (fs.existsSync(target)) {
    console.log('[skip]', lang, '已存在');
    ok++;
    continue;
  }
  let src = null;
  for (const v of VARIANTS) {
    const p = path.join(ROOT, 'node_modules', '@tesseract.js-data', lang, v, lang + '.traineddata.gz');
    if (fs.existsSync(p)) { src = p; break; }
  }
  if (!src) {
    console.error('[miss]', lang, '找不到语言包，先执行 npm install');
    continue;
  }
  fs.copyFileSync(src, target);
  console.log('[ok]', lang, (fs.statSync(target).size / 1048576).toFixed(1) + 'MB');
  ok++;
}

if (ok !== LANGS.length) process.exitCode = 1;
console.log('tessdata 就绪：' + OUT);
