#!/usr/bin/env node
/**
 * 创建 GitHub Release 并上传 portable exe。
 *
 * 用法（cmd 里逐行执行）：
 *   set GITHUB_TOKEN=ghp_xxxxxxxx
 *   node tools/make-release.js
 *
 * token 只需要一次 `repo` 权限（classic）或该仓库 Contents+Releases 写权限（fine-grained）。
 * 脚本不会把 token 写进任何文件，也不会打印它。
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const OWNER = '215-sys';
const REPO = 'deskboard';
const TAG = 'v1.3.2';
const TITLE = 'DeskBoard 1.3.2';
const ASSET = path.resolve(__dirname, '..', 'dist', 'DeskBoard.exe');
const NOTES = path.resolve(__dirname, '..', 'RELEASE-v1.3.2.md');

// 这台机器所在网络有代理替换证书链，GitHub 的证书校验在这里过不去；
// 与 git 那边用 http.sslVerify=false 是同一个原因，仅影响本脚本这一次请求。
const TLS = { rejectUnauthorized: false };
const TOKEN = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();

if (!TOKEN) {
  console.error('缺少 GITHUB_TOKEN。先在 cmd 里执行：set GITHUB_TOKEN=你的token');
  process.exit(1);
}
if (!fs.existsSync(ASSET)) {
  console.error('找不到产物：' + ASSET + '，先跑 npm run dist');
  process.exit(1);
}

function api(method, host, apiPath, body, extraHeaders) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = https.request({
      host,
      path: apiPath,
      method,
      rejectUnauthorized: TLS.rejectUnauthorized,
      headers: Object.assign({
        Authorization: 'Bearer ' + TOKEN,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'deskboard-release',
      }, payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}, extraHeaders || {}),
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch (e) { /* 可能是空响应 */ }
        resolve({ status: res.statusCode, data, text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function uploadAsset(releaseId, file, name) {
  const size = fs.statSync(file).size;
  const mb = (size / 1048576).toFixed(1);
  console.log(`上传 ${name}（${mb}MB）...`);
  return new Promise((resolve, reject) => {
    let sent = 0;
    let lastPct = -1;
    const req = https.request({
      host: 'uploads.github.com',
      path: `/repos/${OWNER}/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`,
      method: 'POST',
      rejectUnauthorized: TLS.rejectUnauthorized,
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/octet-stream',
        'Content-Length': size,
        'User-Agent': 'deskboard-release',
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch (e) { /* ignore */ }
        if (res.statusCode === 201) resolve(data);
        else reject(new Error(`HTTP ${res.statusCode} ${text.slice(0, 300)}`));
      });
    });
    req.on('error', reject);
    const rs = fs.createReadStream(file);
    rs.on('data', (chunk) => {
      sent += chunk.length;
      const pct = Math.floor((sent / size) * 100);
      if (pct >= lastPct + 10) {
        lastPct = pct;
        console.log(`  ${pct}% (${(sent / 1048576).toFixed(0)}/${mb}MB)`);
      }
    });
    rs.on('error', reject);
    rs.pipe(req);
  });
}

(async () => {
  const body = fs.existsSync(NOTES) ? fs.readFileSync(NOTES, 'utf8') : 'DeskBoard ' + TAG;

  console.log(`创建 Release ${TAG} ...`);
  let r = await api('POST', 'api.github.com', `/repos/${OWNER}/${REPO}/releases`, {
    tag_name: TAG,
    target_commitish: 'main',
    name: TITLE,
    body,
    draft: false,
    prerelease: false,
  });

  let release = r.data;
  if (r.status === 422) {
    console.log('该 tag 已有 Release，改为在其上补附件。');
    r = await api('GET', 'api.github.com', `/repos/${OWNER}/${REPO}/releases/tags/${TAG}`);
    release = r.data;
  }
  if (!release || !release.id) {
    console.error('创建失败：HTTP ' + r.status + ' ' + (r.text || '').slice(0, 400));
    process.exit(1);
  }
  console.log('Release 已就绪：' + release.html_url);

  const existing = (release.assets || []).filter((a) => a.name === 'DeskBoard.exe');
  for (const a of existing) {
    console.log('删除同名旧附件 ' + a.id);
    await api('DELETE', 'api.github.com', `/repos/${OWNER}/${REPO}/releases/assets/${a.id}`);
  }

  const asset = await uploadAsset(release.id, ASSET, 'DeskBoard.exe');
  const sizeMb = (asset.size / 1048576).toFixed(1);
  console.log('上传完成：' + asset.browser_download_url + '（' + sizeMb + 'MB）');
  console.log('下载页：https://github.com/' + OWNER + '/' + REPO + '/releases/latest');
})().catch((e) => {
  console.error('出错：' + e.message);
  process.exit(1);
});
