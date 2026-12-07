'use strict';

// 打包后裁剪 Electron 自带、但本项目用不到的大文件。
// dxcompiler.dll 是 D3D12 / WebGPU 的着色器编译器（约 25MB），本应用只用
// 普通合成（D3D11 + d3dcompiler_47.dll），不需要它。
const fs = require('fs');
const path = require('path');

const DROP = [
  'dxcompiler.dll',
];

exports.default = async function afterPack(context) {
  const dir = context.appOutDir;
  const removed = [];
  for (const name of DROP) {
    const p = path.join(dir, name);
    try {
      if (fs.existsSync(p)) {
        const size = fs.statSync(p).size;
        fs.unlinkSync(p);
        removed.push(name + ' (' + Math.round(size / 1048576) + 'MB)');
      }
    } catch (e) {
      console.warn('[afterPack] 跳过 ' + name + ': ' + e.message);
    }
  }
  if (removed.length) console.log('[afterPack] 已移除: ' + removed.join(', '));
};
