const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const net = require('net');
const dgram = require('dgram');
const dns = require('dns');
const { spawn, execFileSync } = require('child_process');

const hostDir = __dirname;
const publicSafeDir = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'HellDownloader');
const userPrivateDir = path.join(process.env.LOCALAPPDATA || os.homedir(), 'HellDownloader');
const logPath = path.join(hostDir, 'debug.log');

// Rotate debug.log on startup if larger than 256 KB
try {
  if (fs.existsSync(logPath) && fs.statSync(logPath).size > 262144) {
    fs.writeFileSync(logPath, '', 'utf8');
  }
} catch (_) {}

function getAsciiTempDir() {
  try {
    const pubTmp = path.join(publicSafeDir, 'temp');
    fs.mkdirSync(pubTmp, { recursive: true });
    return pubTmp;
  } catch (_) {
    return os.tmpdir();
  }
}

// Private per-user temp folder (%LOCALAPPDATA%\HellDownloader\temp) for sensitive session cookies
function getPrivateTempDir() {
  try {
    const privTmp = path.join(userPrivateDir, 'temp');
    fs.mkdirSync(privTmp, { recursive: true });
    return privTmp;
  } catch (_) {
    return os.tmpdir();
  }
}

function logDebug(msg) {
  try {
    const line = `[${new Date().toISOString()}] ${msg}\n`;
    fs.appendFileSync(logPath, line, 'utf8');
  } catch (_) {}
}

// Native Messaging protocol: 4-byte UInt32LE length + UTF-8 JSON
function sendMessage(obj) {
  try {
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    process.stdout.write(Buffer.concat([header, payload]));
  } catch (err) {
    logDebug(`sendMessage error: ${err.message}`);
  }
}

let inputBuffer = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  while (inputBuffer.length >= 4) {
    const msgLen = inputBuffer.readUInt32LE(0);
    if (inputBuffer.length < 4 + msgLen) break;
    const rawMsg = inputBuffer.slice(4, 4 + msgLen).toString('utf8');
    inputBuffer = inputBuffer.slice(4 + msgLen);
    try {
      const msg = JSON.parse(rawMsg);
      handleMessage(msg);
    } catch (err) {
      logDebug(`JSON parse error: ${err.message}`);
    }
  }
});

process.stdin.on('end', () => {
  const hadActiveProc = Boolean(activeProc && activeProc.pid);
  cleanupAll();
  if (hadActiveProc) {
    setTimeout(() => process.exit(0), 600);
  } else {
    process.exit(0);
  }
});

function findYtDlp() {
  // Prefer pure-ASCII path in C:\Users\Public\DevilDownload\bin first to avoid any non-ASCII path issues
  const publicBin = path.join(publicSafeDir, 'bin', 'yt-dlp.exe');
  if (fs.existsSync(publicBin)) return publicBin;

  const localBin = path.join(hostDir, 'bin', 'yt-dlp.exe');
  if (fs.existsSync(localBin)) return localBin;
  try {
    const out = execFileSync('where.exe', ['yt-dlp'], { encoding: 'utf8' }).trim().split(/\r?\n/)[0];
    if (out && fs.existsSync(out)) return out;
  } catch (_) {}
  return localBin;
}

// Silent 24h auto-updates from official GitHub repository (can be toggled via the Autoupdate checkbox in the UI)
const GITHUB_REPO = 'ArkadyYum/HellDownloader';
const LEGACY_SETTINGS_FILE = path.join(publicSafeDir, 'settings.json');
const SETTINGS_FILE = path.join(userPrivateDir, 'settings.json');
const HISTORY_FILE = path.join(userPrivateDir, 'history.json');
const MAX_HISTORY_ITEMS = 30;

function readSettingsObject() {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) || {};
    }
    // One-time transparent migration from legacy public settings.json
    if (fs.existsSync(LEGACY_SETTINGS_FILE)) {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_SETTINGS_FILE, 'utf8')) || {};
      fs.mkdirSync(userPrivateDir, { recursive: true });
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(legacy, null, 2), 'utf8');
      try { fs.unlinkSync(LEGACY_SETTINGS_FILE); } catch (_) {}
      return legacy;
    }
  } catch (_) {}
  return {};
}

function writeSettingsObject(patch) {
  try {
    const data = { ...readSettingsObject(), ...patch };
    fs.mkdirSync(userPrivateDir, { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (_) {}
}

function isAutoUpdateEnabled() {
  const data = readSettingsObject();
  if (typeof data.autoUpdate === 'boolean') return data.autoUpdate;
  return true;
}

function setAutoUpdateEnabled(enabled) {
  writeSettingsObject({ autoUpdate: Boolean(enabled) });
}

function getLastSaveDir() {
  const data = readSettingsObject();
  if (data && typeof data.lastSaveDir === 'string' && data.lastSaveDir.trim() && fs.existsSync(data.lastSaveDir)) {
    return data.lastSaveDir;
  }
  const dlDir = path.join(os.homedir(), 'Downloads');
  if (fs.existsSync(dlDir)) return dlDir;
  return os.homedir();
}

function setLastSaveDir(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return;
  writeSettingsObject({ lastSaveDir: dirPath });
}

function getLocalAppVersion() {
  try {
    const localManifestPath = path.join(publicSafeDir, 'extension', 'manifest.json');
    if (fs.existsSync(localManifestPath)) {
      return JSON.parse(fs.readFileSync(localManifestPath, 'utf8')).version || '1.3.2';
    }
  } catch (_) {}
  return '1.3.2';
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function readDownloadHistory() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      const arr = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
      if (Array.isArray(arr)) return arr.slice(0, MAX_HISTORY_ITEMS);
    }
  } catch (_) {}
  return [];
}

function recordDownloadHistory(entry) {
  try {
    if (!entry || !entry.filePath) return;
    const existing = readDownloadHistory().filter((item) => item && item.filePath !== entry.filePath);
    const nextItem = {
      id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: String(entry.title || path.basename(entry.filePath)).slice(0, 140),
      fileName: path.basename(entry.filePath),
      filePath: entry.filePath,
      mode: entry.mode || 'full',
      quality: entry.quality || '',
      ext: String(entry.ext || path.extname(entry.filePath).replace(/^\./, '')).toLowerCase(),
      timestamp: Date.now()
    };
    existing.unshift(nextItem);
    if (existing.length > MAX_HISTORY_ITEMS) existing.length = MAX_HISTORY_ITEMS;
    fs.mkdirSync(userPrivateDir, { recursive: true });
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(existing, null, 2), 'utf8');
  } catch (_) {}
}

// One-time startup sweep for orphaned temp/part/cookie files older than 30 minutes in both public and private temp folders
function sweepOrphanedTempFiles() {
  const dirs = [getAsciiTempDir(), getPrivateTempDir()];
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const tmpDir of dirs) {
    try {
      if (!fs.existsSync(tmpDir)) continue;
      const entries = fs.readdirSync(tmpDir);
      for (const name of entries) {
        if (!/^(vc_stage_|vc_full_|vc_unscaled_|vc_uncropped_|vc_cookies_|vc_shot_save_|vc_clip_|\.hd_tmp_)/i.test(name)) continue;
        const fullPath = path.join(tmpDir, name);
        try {
          const st = fs.statSync(fullPath);
          if (st.isFile() && st.mtimeMs < cutoff) {
            fs.unlinkSync(fullPath);
          }
        } catch (_) {}
      }
    } catch (_) {}
  }
}
sweepOrphanedTempFiles();

function fetchHttpsText(urlStr) {
  return new Promise((resolve) => {
    const req = https.get(urlStr, { timeout: 6000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(null);
        return;
      }
      let data = '';
      res.on('data', (c) => { data += c.toString('utf8'); });
      res.on('end', () => resolve(data));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

// Auto-update or check-only (when Autoupdate is turned off) against official GitHub repository once every 24h
async function maybeAutoUpdateFromGitHub(forceManual = false) {
  if (!GITHUB_REPO) return { ok: false, updated: false, version: getLocalAppVersion() };
  const autoEnabled = isAutoUpdateEnabled();
  try {
    const stampFile = path.join(getPrivateTempDir(), 'last_github_update.txt');
    const now = Date.now();
    if (!forceManual && fs.existsSync(stampFile)) {
      const last = Number(fs.readFileSync(stampFile, 'utf8').trim()) || 0;
      if (now - last < 24 * 3600 * 1000) {
        return { ok: true, updated: false, version: getLocalAppVersion() };
      }
    }
    const baseRaw = `https://raw.githubusercontent.com/${GITHUB_REPO}/main`;
    const remoteManifestStr = await fetchHttpsText(`${baseRaw}/extension/manifest.json`);
    if (!remoteManifestStr) {
      return { ok: false, updated: false, version: getLocalAppVersion(), error: 'Could not reach GitHub' };
    }
    const remoteManifest = JSON.parse(remoteManifestStr);
    const localManifestPath = path.join(publicSafeDir, 'extension', 'manifest.json');
    const localVer = getLocalAppVersion();
    const remoteVer = remoteManifest.version || '';

    if (!remoteVer || compareSemver(remoteVer, localVer) <= 0) {
      fs.writeFileSync(stampFile, String(now), 'utf8');
      writeSettingsObject({ availableUpdateVersion: '' });
      return { ok: true, updated: false, version: localVer };
    }

    // If Auto-update is disabled and this is a background check, NEVER overwrite local files — only flag the update badge
    if (!autoEnabled && !forceManual) {
      fs.writeFileSync(stampFile, String(now), 'utf8');
      writeSettingsObject({ availableUpdateVersion: remoteVer });
      logDebug(`New HellDownloader version available on GitHub (${localVer} -> ${remoteVer}); auto-update is off, notifying UI`);
      return { ok: true, updated: false, version: localVer, availableVersion: remoteVer };
    }

    const filesToSync = [
      { remote: 'native_host/host.js', local: path.join(publicSafeDir, 'host.js') },
      { remote: 'native_host/save_dialog.ps1', local: path.join(publicSafeDir, 'save_dialog.ps1') },
      { remote: 'extension/background.js', local: path.join(publicSafeDir, 'extension', 'background.js') },
      { remote: 'extension/content.js', local: path.join(publicSafeDir, 'extension', 'content.js') },
      { remote: 'extension/content.css', local: path.join(publicSafeDir, 'extension', 'content.css') },
      { remote: 'extension/unclose_shadow.js', local: path.join(publicSafeDir, 'extension', 'unclose_shadow.js') },
      { remote: 'extension/manifest.json', local: localManifestPath }
    ];

    let allOk = true;
    for (const item of filesToSync) {
      const content = await fetchHttpsText(`${baseRaw}/${item.remote}`);
      if (content && content.length > 50) {
        fs.mkdirSync(path.dirname(item.local), { recursive: true });
        fs.writeFileSync(item.local, content, 'utf8');
      } else {
        allOk = false;
      }
    }
    if (allOk) {
      fs.writeFileSync(stampFile, String(now), 'utf8');
      writeSettingsObject({ availableUpdateVersion: '' });
      logDebug(`Updated HellDownloader from GitHub (${localVer} -> ${remoteVer})`);
      return { ok: true, updated: true, version: remoteVer };
    }
    return { ok: false, updated: false, version: localVer, error: 'Partial download failure' };
  } catch (err) {
    return { ok: false, updated: false, version: getLocalAppVersion(), error: err.message };
  }
}

// Silently auto-update yt-dlp.exe in the background once every 24 hours so users never have to update it manually
function maybeAutoUpdateYtDlp(force = false) {
  try {
    const stampFile = path.join(getAsciiTempDir(), 'last_ytdlp_update.txt');
    const now = Date.now();
    if (!force && fs.existsSync(stampFile)) {
      const last = Number(fs.readFileSync(stampFile, 'utf8').trim()) || 0;
      if (now - last < 24 * 3600 * 1000) return;
    }
    const ytdlp = findYtDlp();
    if (fs.existsSync(ytdlp)) {
      // Run detached via cmd so Chrome's port.disconnect() never kills yt-dlp mid-update,
      // and write the 24h stamp ONLY if `yt-dlp -U` actually exited with code 0!
      const cmdLine = `"${ytdlp}" -U && echo ${now}> "${stampFile}"`;
      const child = spawn('cmd.exe', ['/d', '/s', '/c', cmdLine], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
    }
  } catch (_) {}
}

maybeAutoUpdateYtDlp();
maybeAutoUpdateFromGitHub();

function findFfmpegDir() {
  const publicFfmpeg = path.join(publicSafeDir, 'bin', 'ffmpeg.exe');
  if (fs.existsSync(publicFfmpeg)) return path.dirname(publicFfmpeg);

  const localFfmpeg = path.join(hostDir, 'bin', 'ffmpeg.exe');
  if (fs.existsSync(localFfmpeg)) return path.dirname(localFfmpeg);
  try {
    const out = execFileSync('where.exe', ['ffmpeg'], { encoding: 'utf8' }).trim().split(/\r?\n/)[0];
    if (out && fs.existsSync(out)) return path.dirname(out);
  } catch (_) {}
  const wingetBase = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  if (fs.existsSync(wingetBase)) {
    try {
      for (const entry of fs.readdirSync(wingetBase)) {
        if (entry.toLowerCase().includes('ffmpeg')) {
          const pkgPath = path.join(wingetBase, entry);
          const found = findFileRecursive(pkgPath, 'ffmpeg.exe', 3);
          if (found) return path.dirname(found);
        }
      }
    } catch (_) {}
  }
  return null;
}

let ffmpegDownloadPromise = null;
async function ensureFfmpegDir(requestId = null) {
  const existing = findFfmpegDir();
  if (existing) return existing;
  if (ffmpegDownloadPromise) return ffmpegDownloadPromise;

  const runTool = (cmd, args) => new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true });
    p.on('close', (code) => resolve(code === 0));
    p.on('error', () => resolve(false));
  });

  ffmpegDownloadPromise = (async () => {
    const zipPath = path.join(os.tmpdir(), `hd_ffmpeg_auto_${Date.now()}.zip`);
    const extDir = path.join(os.tmpdir(), `hd_ffmpeg_auto_ext_${Date.now()}`);
    try {
      const targetBinDir = path.join(publicSafeDir, 'bin');
      fs.mkdirSync(targetBinDir, { recursive: true });
      if (requestId) {
        sendMessage({
          requestId,
          type: 'progress',
          percent: 3,
          stage: 'Downloading FFmpeg from GitHub (first-time setup)...'
        });
      }
      logDebug('ffmpeg.exe missing; auto-downloading portable FFmpeg via curl.exe + tar.exe...');
      const urls = [
        'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip',
        'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
      ];
      let downloaded = false;
      for (const u of urls) {
        try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) {}
        const ok = await runTool('curl.exe', ['-fL', '--retry', '3', '--retry-delay', '2', '--connect-timeout', '15', '-o', zipPath, u]);
        if (ok && fs.existsSync(zipPath) && fs.statSync(zipPath).size > 5 * 1024 * 1024) {
          downloaded = true;
          break;
        }
        try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) {}
      }
      if (downloaded) {
        fs.mkdirSync(extDir, { recursive: true });
        const extracted = await runTool('tar.exe', ['-xf', zipPath, '-C', extDir]);
        if (extracted) {
          const foundExe = findFileRecursive(extDir, 'ffmpeg.exe', 5);
          if (foundExe) {
            const srcDir = path.dirname(foundExe);
            for (const entry of fs.readdirSync(srcDir)) {
              const s = path.join(srcDir, entry);
              const d = path.join(targetBinDir, entry);
              try {
                if (fs.statSync(s).isFile()) fs.copyFileSync(s, d);
              } catch (_) {}
            }
          }
        }
      }
    } catch (_) {
    } finally {
      try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) {}
      try { if (fs.existsSync(extDir)) fs.rmSync(extDir, { recursive: true, force: true }); } catch (_) {}
      ffmpegDownloadPromise = null;
    }
    return findFfmpegDir();
  })();
  return ffmpegDownloadPromise;
}

function findFileRecursive(dir, targetName, maxDepth) {
  if (maxDepth < 0) return null;
  try {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isFile() && item.name.toLowerCase() === targetName.toLowerCase()) {
        return full;
      }
      if (item.isDirectory()) {
        const sub = findFileRecursive(full, targetName, maxDepth - 1);
        if (sub) return sub;
      }
    }
  } catch (_) {}
  return null;
}

function sanitizeFileName(name) {
  return (name || 'video')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140) || 'video';
}

function formatTimeForFilename(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 10);
  const parts = [];
  if (hrs > 0) parts.push(String(hrs).padStart(2, '0'));
  parts.push(String(mins).padStart(2, '0'));
  parts.push(String(secs).padStart(2, '0'));
  const base = parts.join('.');
  return ms > 0 ? `${base}_${ms}` : base;
}

function formatTimeForYtDlp(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = (s % 60).toFixed(2);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${secs.padStart(5, '0')}`;
}

function isVkUrl(urlStr) {
  return /(^|\.|\/)(vk\.com|vk\.ru|vkvideo\.ru)/i.test(urlStr || '');
}

function isYouTubeUrl(urlStr) {
  return /(^|\.|\/)(youtube\.com|youtu\.be)/i.test(urlStr || '');
}

function isBareFeedRootUrl(urlStr) {
  if (!urlStr || !/^https?:\/\//i.test(urlStr)) return true;
  try {
    const u = new URL(urlStr);
    const p = u.pathname.replace(/\/+$/, '') || '/';
    if (p === '/' && !u.searchParams.get('v') && !u.searchParams.get('z')) return true;
    if (/^\/(feed|home|explore|foryou|following|reels|clips|shorts|watch)$/i.test(p) && !u.searchParams.get('v')) return true;
    // Subreddit feeds (e.g. reddit.com/r/videos) are feed pages; only /comments/ post URLs are direct video pages
    if (/reddit\.com$/i.test(u.hostname) && !/\/comments\//i.test(p)) return true;
    if (/(^|\.)tiktok\.com$/i.test(u.hostname) && !/\/(?:video|photo)\/\d+|\/t\/[A-Za-z0-9]+/i.test(p) && !/^(vm|vt)\.tiktok\.com$/i.test(u.hostname)) return true;
    if (/(^|\.)facebook\.com$/i.test(u.hostname) && !/\/(?:reel|videos|share\/[rv]|permalink\.php|story\.php)/i.test(p) && !u.searchParams.get('v')) return true;
  } catch (_) {}
  return false;
}

function isDirectYtDlpSite(urlStr) {
  if (isBareFeedRootUrl(urlStr)) return false;
  return /(youtube\.com|youtu\.be|vk\.com|vk\.ru|vkvideo\.ru|rutube\.ru|twitch\.tv|clips\.twitch\.tv|tiktok\.com|instagram\.com|facebook\.com|fb\.watch|pinterest\.com|pin\.it|threads\.net|threads\.com|x\.com|twitter\.com|reddit\.com\/r\/[^/]+\/comments\/|v\.redd\.it|ok\.ru|vimeo\.com|nicovideo\.jp|bilibili\.com|dailymotion\.com|archive\.org|coub\.com)/i.test(urlStr || '');
}

function isMetaAudioOnlyUrl(urlStr) {
  if (!urlStr || !/(fbcdn\.net|cdninstagram\.com)/i.test(urlStr)) return false;
  try {
    const u = new URL(urlStr);
    if (/\/m78\//i.test(u.pathname)) return true;
    const efg = u.searchParams.get('efg');
    if (efg) {
      const decoded = Buffer.from(decodeURIComponent(efg), 'base64').toString('utf8').toLowerCase();
      if (/(audio|heaac|aac|opus)/i.test(decoded) && !/(video|h264|avc|vp9|av01|hevc|dash_vp9|dash_h264|progressive)/i.test(decoded)) {
        return true;
      }
    }
  } catch (_) {}
  return false;
}

function isAudioOnlyStreamUrl(urlStr) {
  if (!urlStr) return false;
  if (/(\/audio[-_][^/]*\.m3u8|[_-]audio\.m3u8(\?|$)|\/playlist_a\.m3u8|[?&]st=audio\b)/i.test(urlStr)) return true;
  if (isMetaAudioOnlyUrl(urlStr)) return true;
  return false;
}

function isAdNetworkUrl(urlStr) {
  if (!urlStr) return false;
  return /(serving-sys\.|eyeblaster\.|flashtalking\.|adriver\.ru|adfox\.ru|betweendigital\.|buzzoola\.|videonow\.ru|pladform\.ru|mradx\.net|target\.my\.com|ads\.vk\.com|googlesyndication\.com|doubleclick\.net|an\.yandex\.ru|yandexadexchange|2mdn\.net|livecampreview|\/roomad|thumb\.live\.mmcdn\.com|streams\.vcmdiawe\.com|s\.pemsrv\.com|crt\.livesex\.com|exoclick|trafficjunky|juicyads|\/videopreview\/|\/thumbs169\/|[_-]preview\.(mp4|webm|m3u8)(\?|$))/i.test(urlStr);
}

function isValidOutputFile(filePath) {
  try {
    return Boolean(filePath && fs.existsSync(filePath) && fs.statSync(filePath).size > 4096);
  } catch (_) {
    return false;
  }
}

function isKodikStreamUrl(urlStr) {
  return /\/(240|360|480|720|1080)\.mp4(:hls:manifest\.m3u8|\?|$)/i.test(urlStr || '');
}

function buildKodikResolutionUrl(urlStr, targetHeight) {
  return (urlStr || '').replace(/\/(240|360|480|720|1080)\.mp4/i, `/${targetHeight}.mp4`);
}

function isPikabuStreamUrl(urlStr) {
  return /^https?:\/\/cs\d*\.pikabu\.ru\/s\/[^"'?\s]+?_\d+x\d+_(hslp|hlp|slp|lp|sd|low)\.mp4(\?|$)/i.test(urlStr || '');
}

function buildPikabuResolutionUrl(urlStr, targetHeight) {
  if (!isPikabuStreamUrl(urlStr)) return urlStr;
  const suffix = targetHeight >= 720 ? '_hslp.mp4' : (targetHeight >= 480 ? '_sd.mp4' : '_low.mp4');
  return String(urlStr).replace(/_(hslp|hlp|slp|lp|sd|low)\.mp4(\?|$)/i, `${suffix}$2`);
}

let activeProc = null;
let activeTempCookie = null;
let activeTempVideo = null;
let activeTempFullVideo = null;
let activeWorkDir = null;
let activeStagePrefix = null;
let activeServer = null;
let downloadGeneration = 0;

function deleteMatchingTempFiles(dirPath, prefix) {
  if (!dirPath || !prefix) return;
  try {
    if (!fs.existsSync(dirPath)) return;
    const entries = fs.readdirSync(dirPath);
    for (const name of entries) {
      if (name.startsWith(prefix)) {
        try { fs.unlinkSync(path.join(dirPath, name)); } catch (_) {}
      }
    }
  } catch (_) {}
}

function cleanupAll() {
  downloadGeneration++;
  const killedProc = Boolean(activeProc && activeProc.pid);
  if (activeProc && activeProc.pid) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(activeProc.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch (_) {}
    activeProc = null;
  }
  if (activeServer) {
    try { activeServer.close(); } catch (_) {}
    activeServer = null;
  }

  const cookieToDel = activeTempCookie;
  const fullToDel = activeTempFullVideo;
  const videoToDel = activeTempVideo;
  const dirToClean = activeWorkDir;
  const prefixToClean = activeStagePrefix;
  const videoBasePrefix = videoToDel ? path.basename(videoToDel).replace(/\.[^.]+$/, '') : null;
  const videoDir = videoToDel ? path.dirname(videoToDel) : null;

  activeTempCookie = null;
  activeTempFullVideo = null;
  activeTempVideo = null;
  activeWorkDir = null;
  activeStagePrefix = null;

  const doDelete = () => {
    for (const f of [cookieToDel, fullToDel, videoToDel]) {
      if (f) {
        try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
      }
    }
    if (dirToClean && prefixToClean) {
      deleteMatchingTempFiles(dirToClean, prefixToClean);
    }
    if (videoDir && videoBasePrefix && /^(vc_stage_|\.hd_tmp_)/i.test(videoBasePrefix)) {
      deleteMatchingTempFiles(videoDir, videoBasePrefix);
    }
  };

  doDelete();
  if (killedProc) {
    // Windows may hold file locks on .part files for ~100-300ms after taskkill; retry cleanly
    setTimeout(doDelete, 450);
  }
}

function pickSavePathWindows(defaultFileName, ext) {
  return new Promise((resolve) => {
    const initialDir = getLastSaveDir();
    const extLower = String(ext || 'mp4').toLowerCase();
    let filter = 'All Files (*.*)|*.*';
    if (extLower === 'mp4') filter = 'MP4 Video (*.mp4)|*.mp4|All Files (*.*)|*.*';
    else if (extLower === 'mkv') filter = 'MKV Video (*.mkv)|*.mkv|MP4 Video (*.mp4)|*.mp4|All Files (*.*)|*.*';
    else if (extLower === 'mp3') filter = 'MP3 Audio (*.mp3)|*.mp3|All Files (*.*)|*.*';
    else if (extLower === 'png') filter = 'PNG Image (*.png)|*.png|All Files (*.*)|*.*';

    const scriptPath = fs.existsSync(path.join(hostDir, 'save_dialog.ps1'))
      ? path.join(hostDir, 'save_dialog.ps1')
      : path.join(publicSafeDir, 'save_dialog.ps1');
    if (!fs.existsSync(scriptPath)) {
      logDebug('save_dialog.ps1 not found; falling back to Chrome Save As dialog');
      resolve({ status: 'fallback', path: null });
      return;
    }

    const proc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-STA',
        '-File', scriptPath,
        '-InitialDir', initialDir,
        '-FileName', String(defaultFileName || `video.${extLower}`),
        '-DefaultExt', extLower,
        '-Filter', filter
      ],
      { windowsHide: true }
    );
    activeProc = proc;
    let out = '';
    proc.stdout.on('data', (d) => { out += d.toString('utf8'); });
    proc.on('close', (code) => {
      if (activeProc === proc) activeProc = null;
      const trimmed = out.trim();
      if (trimmed.startsWith('SELECTED:')) {
        const chosen = trimmed.slice('SELECTED:'.length).trim();
        if (chosen) {
          setLastSaveDir(path.dirname(chosen));
          resolve({ status: 'selected', path: chosen });
          return;
        }
      }
      if (trimmed === 'CANCELLED') {
        resolve({ status: 'cancelled', path: null });
        return;
      }
      logDebug(`save_dialog.ps1 did not complete cleanly (code=${code}); falling back to Chrome Save As dialog`);
      resolve({ status: 'fallback', path: null });
    });
    proc.on('error', () => {
      if (activeProc === proc) activeProc = null;
      logDebug('powershell.exe unavailable for save_dialog.ps1; falling back to Chrome Save As dialog');
      resolve({ status: 'fallback', path: null });
    });
  });
}

function probeVideoQualityTier(ffmpegDir, filePath) {
  return new Promise((resolve) => {
    try {
      const ffmpegExe = path.join(ffmpegDir, 'ffmpeg.exe');
      if (!fs.existsSync(ffmpegExe) || !fs.existsSync(filePath)) {
        resolve(0);
        return;
      }
      const proc = spawn(ffmpegExe, ['-hide_banner', '-i', filePath], { windowsHide: true });
      let stderr = '';
      proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      proc.on('close', () => {
        const videoLine = stderr.split(/\r?\n/).find((l) => /Stream\s+#\d+:\d+.*Video:/i.test(l));
        if (!videoLine) {
          resolve(0);
          return;
        }
        const m = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})(?:[\s,\[]|$)/);
        if (!m) {
          resolve(0);
          return;
        }
        const w = Number(m[1]) || 0;
        const h = Number(m[2]) || 0;
        const shortSide = Math.min(w, h);
        const longSide = Math.max(w, h);
        // Handle ultra-wide cinematic videos (e.g. 3840x1608 is 4K/2160p, 1920x804 is 1080p)
        let effective = shortSide;
        if (longSide >= 3700) effective = Math.max(effective, 2160);
        else if (longSide >= 2450) effective = Math.max(effective, 1440);
        else if (longSide >= 1850) effective = Math.max(effective, 1080);
        else if (longSide >= 1220) effective = Math.max(effective, 720);
        const TIERS = [144, 240, 360, 480, 540, 720, 1080, 1440, 2160, 4320];
        let best = TIERS[0];
        let bestDiff = Infinity;
        for (const t of TIERS) {
          const diff = Math.abs(t - effective);
          if (diff < bestDiff) {
            bestDiff = diff;
            best = t;
          }
        }
        resolve(best);
      });
      proc.on('error', () => resolve(0));
    } catch (_) {
      resolve(0);
    }
  });
}

function moveFileReplacing(srcPath, dstPath) {
  try {
    if (fs.existsSync(dstPath)) {
      fs.unlinkSync(dstPath);
    }
  } catch (_) {}
  try {
    fs.renameSync(srcPath, dstPath);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.copyFileSync(srcPath, dstPath);
      try { fs.unlinkSync(srcPath); } catch (_) {}
    } else {
      throw err;
    }
  }
}

function writeTempCookies(cookiesTxt) {
  if (!cookiesTxt || typeof cookiesTxt !== 'string' || !cookiesTxt.trim()) return null;
  const tmpFile = path.join(getPrivateTempDir(), `vc_cookies_${Date.now()}_${Math.random().toString(36).slice(2)}.txt`);
  fs.writeFileSync(tmpFile, cookiesTxt, 'utf8');
  return tmpFile;
}

function serveFileForChromeDownload(filePath, fileName, ext) {
  return new Promise((resolve, reject) => {
    const mimeMap = {
      mp4: 'video/mp4',
      mkv: 'video/x-matroska',
      mp3: 'audio/mpeg',
      png: 'image/png',
      jpg: 'image/jpeg'
    };
    const contentType = mimeMap[ext] || 'application/octet-stream';
    const asciiFallback = String(fileName || 'video.mp4').replace(/[^\x20-\x7E]|["\\]/g, '_');

    const server = http.createServer((req, res) => {
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const stat = fs.statSync(filePath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'Cache-Control': 'no-store'
      });
      const stream = fs.createReadStream(filePath);
      stream.pipe(res);
      req.on('close', () => {
        stream.destroy();
      });
    });

    server.on('error', (err) => reject(err));
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      activeServer = server;
      resolve(`http://127.0.0.1:${address.port}/${encodeURIComponent(fileName)}`);
    });
  });
}

function copyPngFileToWindowsClipboard(pngPath) {
  return new Promise((resolve) => {
    if (!pngPath || !fs.existsSync(pngPath)) {
      resolve(false);
      return;
    }
    const safePath = pngPath.replace(/'/g, "''");
    const psCmd = [
      'Add-Type -AssemblyName System.Windows.Forms;',
      'Add-Type -AssemblyName System.Drawing;',
      `$img = [System.Drawing.Image]::FromFile('${safePath}');`,
      'try { [System.Windows.Forms.Clipboard]::SetImage($img); } finally { $img.Dispose(); }'
    ].join(' ');
    const proc = spawn('powershell.exe', ['-STA', '-NoProfile', '-Command', psCmd], {
      windowsHide: true
    });
    const timer = setTimeout(() => {
      try { proc.kill(); } catch (_) {}
      resolve(false);
    }, 6000);
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

function normalizeTargetUrl(urlStr) {
  if (!urlStr) return '';
  let s = String(urlStr);
  // Normalize vk.ru -> vk.com so yt-dlp's VK extractor handles clips and videos directly
  s = s.replace(/^(https?:\/\/(?:www\.|m\.)?)vk\.ru(\/|$)/i, '$1vk.com$2');
  // Normalize Twitch recap/directory clip URLs (?clip=SLUG) to direct clips.twitch.tv/SLUG
  if (/twitch\.tv\//i.test(s) && /[?&]clip=([A-Za-z0-9_-]+)/.test(s)) {
    const clipMatch = s.match(/[?&]clip=([A-Za-z0-9_-]+)/);
    if (clipMatch && clipMatch[1]) {
      return `https://clips.twitch.tv/${clipMatch[1]}`;
    }
  }
  // Normalize YouTube embed URLs (youtube.com/embed/VIDEO_ID) to standard watch URLs
  const ytEmbedMatch = s.match(/^https?:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/i);
  if (ytEmbedMatch && ytEmbedMatch[1]) {
    return `https://www.youtube.com/watch?v=${ytEmbedMatch[1]}`;
  }
  const vimeoMatch = s.match(/^https?:\/\/(?:www\.)?vimeo\.com\/(\d+)(?:[/?#]|$)/i);
  if (vimeoMatch && vimeoMatch[1]) {
    return `https://player.vimeo.com/video/${vimeoMatch[1]}`;
  }
  // Strip HTML5 media-fragment hashes like #t=0.1 (e.g. DTF/VC leonardo.osnova.io/.../-/format/mp4/#t=0.1)
  // because yt-dlp's generic extractor misparses ".1" as an unsafe file extension!
  s = s.replace(/#t=[\d.,:-]+$/i, '');
  return s;
}

// ============================================================================
// Built-in DNS-over-HTTPS (DoH) Local Proxy for Zapret / Poisoned ISP DNS
// When VPN is off and Zapret is used, Chrome resolves domains via DoH while
// Windows system DNS (getaddrinfo) may fail with Errno 11001 for youtube.com.
// This local tunnel resolves hostnames via 1.1.1.1 / 8.8.8.8 DoH (raw IPv4,
// zero system DNS needed) and connects directly over TCP so Zapret's WinDivert
// driver still sees and desyncs the outbound port 443 TLS ClientHello!
// ============================================================================
const dohDnsCache = new Map();
let dohProxyServer = null;
let dohProxyPort = 0;
let forceDohProxyGlobal = false;
let bypassVpnForYouTube = false;
let ytSplitTunnelCache = { expires: 0, info: null };

function getRouteLocalIp(destIp) {
  return new Promise((resolve) => {
    if (!destIp || !/^\d+\.\d+\.\d+\.\d+$/.test(destIp)) {
      resolve(null);
      return;
    }
    try {
      const sock = dgram.createSocket('udp4');
      const timer = setTimeout(() => {
        try { sock.close(); } catch (_) {}
        resolve(null);
      }, 400);
      sock.on('error', () => {
        clearTimeout(timer);
        try { sock.close(); } catch (_) {}
        resolve(null);
      });
      sock.connect(443, destIp, () => {
        clearTimeout(timer);
        let localAddr = null;
        try { localAddr = sock.address().address; } catch (_) {}
        try { sock.close(); } catch (_) {}
        resolve(localAddr);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

async function detectYouTubeSplitTunnel() {
  if (ytSplitTunnelCache.info && ytSplitTunnelCache.expires > Date.now()) {
    return ytSplitTunnelCache.info;
  }
  const fallback = { active: false, vpnLocalIp: null, ispLocalIp: null, vpnGfeIp: null };
  try {
    const defaultLocalIp = await getRouteLocalIp('8.8.8.8');
    if (!defaultLocalIp) return fallback;

    const ytSysIp = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 1000);
      dns.lookup('www.youtube.com', { family: 4 }, (err, address) => {
        clearTimeout(timer);
        resolve(!err && address ? address : null);
      });
    });
    if (!ytSysIp) return fallback;

    const ytLocalIp = await getRouteLocalIp(ytSysIp);
    if (!ytLocalIp || ytLocalIp === defaultLocalIp) {
      ytSplitTunnelCache = { expires: Date.now() + 60 * 1000, info: fallback };
      return fallback;
    }

    // Split-tunnel mismatch detected: www.youtube.com (e.g. 142.251.157.4) is routed via physical ISP NIC
    // while default traffic / Google CDN (8.8.8.8 / 74.125.x.x / 173.194.x.x) is routed via VPN tunnel!
    const gfeCandidates = [];
    const sysGfe = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 800);
      dns.lookup('youtubei.googleapis.com', { family: 4 }, (err, address) => {
        clearTimeout(timer);
        resolve(!err && address ? address : null);
      });
    });
    if (sysGfe) gfeCandidates.push(sysGfe);
    gfeCandidates.push('172.217.115.4', '142.250.180.2', '172.217.16.142');

    let vpnGfeIp = null;
    for (const candIp of gfeCandidates) {
      const candLocal = await getRouteLocalIp(candIp);
      if (candLocal === defaultLocalIp) {
        vpnGfeIp = candIp;
        break;
      }
    }

    const info = {
      active: Boolean(vpnGfeIp),
      vpnLocalIp: defaultLocalIp,
      ispLocalIp: ytLocalIp,
      vpnGfeIp
    };
    if (info.active) {
      logDebug(`Split-tunnel VPN detected for YouTube (ISP NIC=${ytLocalIp} for ${ytSysIp}, VPN NIC=${defaultLocalIp}); using VPN GFE ${vpnGfeIp}`);
    }
    ytSplitTunnelCache = { expires: Date.now() + 60 * 1000, info };
    return info;
  } catch (_) {
    return fallback;
  }
}

function queryDohEndpoint(endpointUrl) {
  return new Promise((resolve) => {
    const req = https.get(
      endpointUrl,
      {
        headers: { accept: 'application/dns-json' },
        timeout: 2500
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            const ans = Array.isArray(data.Answer)
              ? data.Answer.find((a) => a.type === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(a.data))
              : null;
            resolve(ans ? ans.data : null);
          } catch (_) {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function resolveHostWithDoH(hostname) {
  if (!hostname) return '127.0.0.1';
  const cleanHost = hostname.replace(/^\[|\]$/g, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(cleanHost) || cleanHost === 'localhost') {
    return cleanHost;
  }
  const cached = dohDnsCache.get(cleanHost);
  if (cached && cached.expires > Date.now()) {
    return cached.ip;
  }

  // If a split-tunnel VPN is active where www.youtube.com's default IP (e.g. 142.251.128.0/17) bypasses the VPN
  // and lands on a dead regional ISP GGC cache, route YouTube front-end hosts through a VPN-routed Google GFE IP!
  if (!bypassVpnForYouTube && /(^|\.)(youtube\.com|youtu\.be|manifest\.googlevideo\.com)$/i.test(cleanHost)) {
    const splitInfo = await detectYouTubeSplitTunnel();
    if (splitInfo.active && splitInfo.vpnGfeIp) {
      dohDnsCache.set(cleanHost, { ip: splitInfo.vpnGfeIp, expires: Date.now() + 5 * 60 * 1000 });
      return splitInfo.vpnGfeIp;
    }
  }

  // For CDN edge domains (e.g. *.googlevideo.com), try fast system DNS first so ISP-local GGC edge servers are used
  if (!/(^|\.)(youtube\.com|youtu\.be)$/i.test(cleanHost)) {
    const sysIp = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 800);
      dns.lookup(cleanHost, { family: 4 }, (err, address) => {
        clearTimeout(timer);
        resolve(!err && address && !/^(127\.|0\.)/.test(address) ? address : null);
      });
    });
    if (sysIp) {
      dohDnsCache.set(cleanHost, { ip: sysIp, expires: Date.now() + 10 * 60 * 1000 });
      return sysIp;
    }
  }

  // Try Google (8.8.8.8) and Cloudflare (1.1.1.1) DoH in parallel using raw IPv4 literals
  const [ggIp, cfIp] = await Promise.all([
    queryDohEndpoint(`https://8.8.8.8/resolve?name=${encodeURIComponent(cleanHost)}&type=A`),
    queryDohEndpoint(`https://1.1.1.1/dns-query?name=${encodeURIComponent(cleanHost)}&type=A`)
  ]);
  const resolvedIp = ggIp || cfIp;
  if (resolvedIp && !/^(127\.|0\.|10\.|192\.168\.)/.test(resolvedIp)) {
    dohDnsCache.set(cleanHost, { ip: resolvedIp, expires: Date.now() + 10 * 60 * 1000 });
    return resolvedIp;
  }

  return new Promise((resolve) => {
    dns.lookup(cleanHost, { family: 4 }, (err, address) => {
      resolve(!err && address ? address : cleanHost);
    });
  });
}

function ensureDohProxyServer() {
  if (dohProxyServer && dohProxyPort > 0) {
    return Promise.resolve(`http://127.0.0.1:${dohProxyPort}`);
  }
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const parsed = new URL(req.url);
        const ip = await resolveHostWithDoH(parsed.hostname);
        const port = Number(parsed.port) || 80;
        const proxyReq = http.request(
          {
            host: ip,
            port,
            method: req.method,
            path: parsed.pathname + parsed.search,
            headers: { ...req.headers, host: parsed.host }
          },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
          }
        );
        proxyReq.on('error', () => {
          try { res.writeHead(502); res.end(); } catch (_) {}
        });
        req.pipe(proxyReq);
      } catch (_) {
        try { res.writeHead(500); res.end(); } catch (_) {}
      }
    });

    server.on('connect', async (req, clientSocket, head) => {
      try {
        const parts = String(req.url || '').split(':');
        const targetPort = Number(parts.pop()) || 443;
        const targetHost = parts.join(':');
        const resolvedIp = await resolveHostWithDoH(targetHost);

        const upstream = net.connect(targetPort, resolvedIp, () => {
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head && head.length > 0) upstream.write(head);
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });
        upstream.on('error', () => {
          try { clientSocket.destroy(); } catch (_) {}
        });
        clientSocket.on('error', () => {
          try { upstream.destroy(); } catch (_) {}
        });
      } catch (_) {
        try { clientSocket.destroy(); } catch (_) {}
      }
    });

    server.on('error', () => resolve(null));
    server.listen(0, '127.0.0.1', () => {
      dohProxyServer = server;
      dohProxyPort = server.address().port;
      server.unref();
      logDebug(`DoH local bridge listening on http://127.0.0.1:${dohProxyPort}`);
      resolve(`http://127.0.0.1:${dohProxyPort}`);
    });
  });
}

async function getDohProxyIfNeeded(targetUrl, forceProxy = false) {
  if (forceProxy || forceDohProxyGlobal) {
    return ensureDohProxyServer();
  }
  try {
    const normUrl = normalizeTargetUrl(targetUrl);
    if (isYouTubeUrl(normUrl) && !bypassVpnForYouTube) {
      const splitInfo = await detectYouTubeSplitTunnel();
      if (splitInfo.active && splitInfo.vpnGfeIp) {
        return ensureDohProxyServer();
      }
    }
    const u = new URL(normUrl);
    const host = u.hostname;
    if (!host || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host === 'localhost') return null;
    const systemOk = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 1200);
      dns.lookup(host, { family: 4 }, (err, address) => {
        clearTimeout(timer);
        if (err || !address || /^(127\.|0\.0\.0\.0)/.test(address)) {
          resolve(false);
        } else {
          resolve(true);
        }
      });
    });
    if (!systemOk) {
      logDebug(`System DNS lookup failed or poisoned for ${host}; activating DoH local bridge`);
      forceDohProxyGlobal = true;
      return ensureDohProxyServer();
    }
  } catch (_) {}
  return null;
}

function isDnsFailureText(text) {
  return /(getaddrinfo failed|Failed to resolve|Errno 11001|Name or service not known|Temporary failure in name resolution)/i.test(text || '');
}

function isProxyConnectionErrorText(text) {
  return /(Unable to connect to proxy|ProxyError|Cannot connect to proxy|WinError 10061)/i.test(text || '');
}

function isYouTubeNetworkBlockText(text) {
  return /(Read timed out|Connection timed out|HTTPSConnectionPool|UNEXPECTED_EOF_WHILE_READING|SSLError|EOF occurred in violation of protocol|ConnectionResetError|RemoteDisconnected|WinError 10054)/i.test(text || '');
}

let cachedLocalBypassProxy = { expires: 0, proxyUrl: null };

function probeSocks5Port(port, timeoutMs = 80) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (_) {}
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.on('connect', () => {
      try { sock.write(Buffer.from([0x05, 0x01, 0x00])); } catch (_) { finish(false); }
    });
    sock.on('data', (chunk) => {
      clearTimeout(timer);
      finish(Boolean(chunk && chunk.length >= 2 && chunk[0] === 0x05));
    });
    sock.on('error', () => { clearTimeout(timer); finish(false); });
    sock.on('close', () => { clearTimeout(timer); finish(false); });
  });
}

function probeHttpProxyPort(port, timeoutMs = 80) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (_) {}
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.on('connect', () => {
      try {
        sock.write('HEAD http://www.gstatic.com/generate_204 HTTP/1.1\r\nHost: www.gstatic.com\r\nConnection: close\r\n\r\n');
      } catch (_) {
        finish(false);
      }
    });
    sock.on('data', (chunk) => {
      clearTimeout(timer);
      const txt = chunk ? chunk.toString('ascii') : '';
      finish(/^HTTP\/1\.[01]\s+\d{3}/i.test(txt));
    });
    sock.on('error', () => { clearTimeout(timer); finish(false); });
    sock.on('close', () => { clearTimeout(timer); finish(false); });
  });
}

async function detectLocalBypassProxy() {
  if (cachedLocalBypassProxy.expires > Date.now()) {
    return cachedLocalBypassProxy.proxyUrl;
  }
  const candidates = [
    { port: 1080, type: 'socks5', url: 'socks5://127.0.0.1:1080' },   // ByeDPI / generic SOCKS5
    { port: 10808, type: 'socks5', url: 'socks5://127.0.0.1:10808' }, // v2rayN / Hiddify SOCKS5
    { port: 2080, type: 'socks5', url: 'socks5://127.0.0.1:2080' },   // Nekoray SOCKS5
    { port: 10809, type: 'http', url: 'http://127.0.0.1:10809' },     // v2rayN / Hiddify HTTP
    { port: 12334, type: 'http', url: 'http://127.0.0.1:12334' },     // Hiddify HTTP
    { port: 7890, type: 'http', url: 'http://127.0.0.1:7890' }        // Clash / Mihomo HTTP
  ];
  const results = await Promise.all(
    candidates.map(async (c) => {
      const ok = c.type === 'socks5' ? await probeSocks5Port(c.port) : await probeHttpProxyPort(c.port);
      return ok ? c.url : null;
    })
  );
  const found = results.find(Boolean) || null;
  if (found) {
    logDebug(`Auto-detected live local bypass proxy: ${found}`);
  }
  cachedLocalBypassProxy = { expires: Date.now() + 45 * 1000, proxyUrl: found };
  return found;
}

async function runDumpJsonOnce(ytdlp, ffmpegDir, targetUrl, cookieFile, userAgent, referer, forceProxy = false, customHeaders = null, explicitProxy = undefined) {
  const isYt = isYouTubeUrl(targetUrl);
  const proxyUrl = explicitProxy !== undefined ? explicitProxy : await getDohProxyIfNeeded(targetUrl, forceProxy);
  return new Promise((resolve) => {
    const args = [
      '--dump-single-json',
      '--no-playlist',
      '--no-warnings',
      '--force-ipv4',
      '--js-runtimes', `node:${process.execPath}`
    ];
    if (proxyUrl !== null && proxyUrl !== undefined) args.push('--proxy', proxyUrl);
    if (ffmpegDir) args.push('--ffmpeg-location', ffmpegDir);
    if (cookieFile && fs.existsSync(cookieFile)) args.push('--cookies', cookieFile);
    if (userAgent && !isYt) args.push('--user-agent', userAgent);
    if (referer && /^https?:\/\//i.test(referer) && !isYt) args.push('--referer', referer);
    if (customHeaders && typeof customHeaders === 'object') {
      for (const [hName, hVal] of Object.entries(customHeaders)) {
        if (hName && hVal) args.push('--add-header', `${hName}:${hVal}`);
      }
    }
    args.push(normalizeTargetUrl(targetUrl));

    const proc = spawn(ytdlp, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    proc.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
    proc.on('error', (err) => {
      resolve({ code: 1, stdout: '', stderr: err.message });
    });
  });
}

async function runDumpJsonWithCookieFallback(ytdlp, ffmpegDir, targetUrl, cookiesTxt, userAgent, referer, customHeaders = null) {
  const isYt = isYouTubeUrl(targetUrl);
  const splitInfo = isYt ? await detectYouTubeSplitTunnel() : { active: false };
  const preferNoCookieFirst = isVkUrl(targetUrl) || isYt;
  const firstUseCookie = !preferNoCookieFirst && Boolean(cookiesTxt);
  const secondUseCookie = preferNoCookieFirst && Boolean(cookiesTxt);

  const runAttempt = async (useCookie, forceProxy = false, bypassVpn = false) => {
    if (isYt && splitInfo.active) {
      bypassVpnForYouTube = Boolean(bypassVpn);
      dohDnsCache.clear();
    }
    const tmpCookie = useCookie ? writeTempCookies(cookiesTxt) : null;
    try {
      let r = await runDumpJsonOnce(ytdlp, ffmpegDir, targetUrl, tmpCookie, userAgent, referer, forceProxy, customHeaders);
      if (r.code !== 0 && isProxyConnectionErrorText(r.stderr)) {
        logDebug(`Dead system proxy detected in get_formats (${targetUrl}); retrying direct with --proxy ""`);
        r = await runDumpJsonOnce(ytdlp, ffmpegDir, targetUrl, tmpCookie, userAgent, referer, false, customHeaders, '');
      }
      if (r.code !== 0 && !forceProxy && isDnsFailureText(r.stderr)) {
        logDebug(`DNS failure detected in get_formats (${targetUrl}); retrying via DoH local bridge`);
        forceDohProxyGlobal = true;
        r = await runDumpJsonOnce(ytdlp, ffmpegDir, targetUrl, tmpCookie, userAgent, referer, true, customHeaders);
      }
      if (r.code !== 0 && isYt && isYouTubeNetworkBlockText(r.stderr)) {
        const localProxy = await detectLocalBypassProxy();
        if (localProxy) {
          logDebug(`YouTube timeout/SSL in get_formats; retrying via local proxy ${localProxy}`);
          r = await runDumpJsonOnce(ytdlp, ffmpegDir, targetUrl, tmpCookie, userAgent, referer, false, customHeaders, localProxy);
        }
      }
      return r;
    } finally {
      if (tmpCookie && fs.existsSync(tmpCookie)) {
        try { fs.unlinkSync(tmpCookie); } catch (_) {}
      }
    }
  };

  let res = await runAttempt(firstUseCookie, false, false);
  if ((res.code !== 0 || !res.stdout.trim()) && firstUseCookie !== secondUseCookie) {
    res = await runAttempt(secondUseCookie, false, false);
  }
  if ((res.code !== 0 || !res.stdout.trim()) && isYt && splitInfo.active) {
    res = await runAttempt(false, false, true);
  }
  return res;
}

const FEEDBACK_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbwkPMkhX8mCEWPhgxfpAeJytluBnNJs8-LKDZqEtUSfuvocZKHy9mOZLTEGYJQ7LULB2A/exec';
const APP_FEEDBACK_TAG = '#HellDownloader';

function getRecentDebugLogSnippet(maxLines = 18) {
  try {
    if (!fs.existsSync(logPath)) return 'No debug.log entries';
    const raw = fs.readFileSync(logPath, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .filter((l) => l.trim() && !/Received action: (send_feedback|set_autoupdate|cleanup|ping)\b/.test(l))
      .slice(-maxLines)
      .map((l) => l.replace(/vc_cookies_[a-z0-9_]+\.txt/gi, 'cookies.txt').slice(0, 320));
    return lines.join('\n') || 'Empty log';
  } catch (_) {
    return 'Could not read debug.log';
  }
}

function sendFeedbackViaWebhook(payloadObj, urlStr = FEEDBACK_WEBHOOK_URL, redirectsLeft = 3) {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const isPost = redirectsLeft === 3;
      const bodyStr = isPost
        ? JSON.stringify(typeof payloadObj === 'string' ? { text: payloadObj } : payloadObj)
        : '';
      const req = https.request(
        {
          hostname: u.hostname,
          path: u.pathname + u.search,
          port: 443,
          family: 4,
          method: isPost ? 'POST' : 'GET',
          headers: isPost
            ? {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': Buffer.byteLength(bodyStr, 'utf8')
              }
            : {},
          timeout: 22000
        },
        (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
            res.resume();
            resolve(sendFeedbackViaWebhook(payloadObj, res.headers.location, redirectsLeft - 1));
            return;
          }
          let data = '';
          res.on('data', (c) => { data += c; });
          res.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch (_) {
              resolve({ ok: res.statusCode >= 200 && res.statusCode < 300 });
            }
          });
        }
      );
      req.on('error', (err) => resolve({ ok: false, description: err.message }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, description: 'Feedback webhook timeout' });
      });
      if (isPost) req.write(bodyStr, 'utf8');
      req.end();
    } catch (err) {
      resolve({ ok: false, description: err.message });
    }
  });
}

async function handleMessage(msg) {
  const { action, requestId } = msg;
  if (!['set_autoupdate', 'get_update_status', 'get_history', 'cleanup', 'ping', 'send_feedback'].includes(action)) {
    logDebug(`Received action: ${action} for url=${msg.url || ''}, candidates=${(msg.streamCandidates || []).length}`);
  }

  if (action === 'send_feedback') {
    try {
      const logSnippet = getRecentDebugLogSnippet(18);
      const tagsStr = Array.isArray(msg.tags) && msg.tags.length > 0 ? msg.tags.join(', ') : '';
      const rangeInfo = msg.mode === 'fragment' ? `Cut Fragment (${msg.startTime} — ${msg.endTime})` : 'Full Video';

      const entry = {
        timestamp: new Date().toISOString(),
        app: APP_FEEDBACK_TAG,
        url: msg.url || msg.pageHref || '',
        pageHref: msg.pageHref || '',
        title: msg.title || '',
        mode: rangeInfo,
        quality: msg.quality || '',
        tags: msg.tags || [],
        comment: msg.comment || '',
        lastError: msg.lastError || '',
        logSnippet
      };

      // Save locally to feedback_history.jsonl so the AI assistant can inspect reports anytime
      try {
        const historyFile = path.join(publicSafeDir, 'feedback_history.jsonl');
        fs.appendFileSync(historyFile, `${JSON.stringify(entry)}\n`, 'utf8');
      } catch (_) {}

      // Short, clean notification for Telegram (without the debug.log wall; full log is stored in Google Script & feedback_history.jsonl)
      const lines = [
        `📦 ${APP_FEEDBACK_TAG} — новый баг-репорт`,
        `🌐 Ссылка: ${msg.url || msg.pageHref || '—'}`,
        `🎬 Видео: ${(msg.title || '—').slice(0, 140)}`,
        `⚙️ Режим: ${rangeInfo} • ${msg.quality || '—'}`
      ];
      if (tagsStr) {
        lines.push(`🏷 Причина: ${tagsStr}`);
      }
      if (msg.comment && msg.comment.trim()) {
        lines.push(`💬 Комментарий: ${msg.comment.trim().slice(0, 500)}`);
      }
      if (msg.lastError && msg.lastError.trim()) {
        lines.push(`❌ Ошибка: ${msg.lastError.trim().slice(0, 220)}`);
      }
      lines.push(`🗂 Полный лог сохранён в хранилище скрипта`);

      const shortTelegramText = lines.join('\n').slice(0, 1500);
      const webhookRes = await sendFeedbackViaWebhook({
        text: shortTelegramText,
        fullReport: entry
      });

      if (webhookRes?.ok) {
        sendMessage({ requestId, type: 'feedback_result', ok: true });
      } else {
        logDebug(`Feedback webhook warning (report saved locally to feedback_history.jsonl): ${webhookRes?.description || webhookRes?.error || 'unknown'}`);
        sendMessage({ requestId, type: 'feedback_result', ok: true, savedLocally: true });
      }
    } catch (err) {
      sendMessage({ requestId, type: 'feedback_result', ok: false, error: err.message });
    }
    return;
  }

  if (action === 'set_autoupdate') {
    const enabled = Boolean(msg.enabled);
    setAutoUpdateEnabled(enabled);
    if (enabled) {
      writeSettingsObject({ availableUpdateVersion: '' });
    }
    sendMessage({ requestId, type: 'autoupdate_set', ok: true, enabled });
    return;
  }

  if (action === 'get_update_status') {
    const settings = readSettingsObject();
    const currentVersion = getLocalAppVersion();
    const autoUpdate = typeof settings.autoUpdate === 'boolean' ? settings.autoUpdate : true;
    let updateAvailableVersion = settings.availableUpdateVersion || '';
    if (updateAvailableVersion && compareSemver(updateAvailableVersion, currentVersion) <= 0) {
      updateAvailableVersion = '';
      writeSettingsObject({ availableUpdateVersion: '' });
    }
    if (!autoUpdate && !updateAvailableVersion) {
      const checkRes = await maybeAutoUpdateFromGitHub(false);
      if (checkRes && checkRes.availableVersion) {
        updateAvailableVersion = checkRes.availableVersion;
      }
    }
    sendMessage({
      requestId,
      type: 'update_status',
      ok: true,
      autoUpdate,
      currentVersion,
      updateAvailableVersion: autoUpdate ? '' : updateAvailableVersion
    });
    return;
  }

  if (action === 'manual_update') {
    const updRes = await maybeAutoUpdateFromGitHub(true);
    sendMessage({
      requestId,
      type: 'manual_update_result',
      ok: Boolean(updRes.ok),
      updated: Boolean(updRes.updated),
      version: updRes.version || getLocalAppVersion(),
      error: updRes.error || ''
    });
    return;
  }

  if (action === 'get_history') {
    const items = readDownloadHistory().map((item) => ({
      ...item,
      exists: Boolean(item.filePath && fs.existsSync(item.filePath))
    }));
    sendMessage({
      requestId,
      type: 'history_result',
      ok: true,
      items
    });
    return;
  }

  if (action === 'clear_history') {
    try {
      fs.mkdirSync(userPrivateDir, { recursive: true });
      fs.writeFileSync(HISTORY_FILE, '[]', 'utf8');
      sendMessage({ requestId, type: 'history_result', ok: true, items: [] });
    } catch (err) {
      sendMessage({ requestId, type: 'history_result', ok: false, items: [], error: err.message });
    }
    return;
  }

  if (action === 'open_file') {
    try {
      const targetPath = typeof msg.filePath === 'string' ? msg.filePath.trim().replace(/\//g, '\\') : '';
      if (targetPath && fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
        const safePath = targetPath.replace(/"/g, '');
        const p = spawn('cmd.exe', ['/d', '/c', 'start', '""', `"${safePath}"`], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          windowsVerbatimArguments: true
        });
        p.unref();
        sendMessage({ requestId, type: 'open_file_result', ok: true });
      } else {
        sendMessage({ requestId, type: 'open_file_result', ok: false, error: 'File moved or deleted' });
      }
    } catch (err) {
      sendMessage({ requestId, type: 'open_file_result', ok: false, error: err.message });
    }
    return;
  }

  if (action === 'ping') {
    const ytdlp = findYtDlp();
    const ffmpegDir = findFfmpegDir();
    sendMessage({
      requestId,
      type: 'pong',
      ok: fs.existsSync(ytdlp) && Boolean(ffmpegDir),
      ytdlpFound: fs.existsSync(ytdlp),
      ffmpegFound: Boolean(ffmpegDir)
    });
    return;
  }

  if (action === 'cleanup') {
    cleanupAll();
    return;
  }

  if (action === 'cancel') {
    cleanupAll();
    sendMessage({ requestId, type: 'cancelled', message: 'Operation cancelled' });
    return;
  }

  if (action === 'reveal_file') {
    try {
      const targetPath = typeof msg.filePath === 'string' ? msg.filePath.trim().replace(/\//g, '\\') : '';
      if (targetPath && fs.existsSync(targetPath)) {
        const safePath = targetPath.replace(/"/g, '');
        const p = spawn('explorer.exe', [`/select,"${safePath}"`], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          windowsVerbatimArguments: true
        });
        p.unref();
        sendMessage({ requestId, type: 'reveal_result', ok: true });
      } else if (targetPath && fs.existsSync(path.dirname(targetPath))) {
        const safeDir = path.dirname(targetPath).replace(/"/g, '');
        const p = spawn('explorer.exe', [`"${safeDir}"`], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          windowsVerbatimArguments: true
        });
        p.unref();
        sendMessage({ requestId, type: 'reveal_result', ok: true });
      } else {
        sendMessage({ requestId, type: 'reveal_result', ok: false, error: 'File not found' });
      }
    } catch (err) {
      sendMessage({ requestId, type: 'reveal_result', ok: false, error: err.message });
    }
    return;
  }

  if (action === 'get_formats') {
    const ytdlp = findYtDlp();
    const ffmpegDir = findFfmpegDir();
    const candidates = Array.isArray(msg.streamCandidates) ? msg.streamCandidates : [];

    try {
      // Check if the active top candidate is a Kodik multi-resolution stream URL (e.g. aniru.pro / AnimeGO Kodik tab)
      const kodikCand = candidates[0] && isKodikStreamUrl(candidates[0].url) ? candidates[0] : null;
      if (kodikCand && !isDirectYtDlpSite(msg.url)) {
        const qualities = [1080, 720, 480, 360].map((h) => ({
          height: h,
          fps: 30,
          container: 'mp4',
          vcodec: 'avc1'
        }));
        sendMessage({
          requestId,
          type: 'formats_result',
          ok: true,
          title: '',
          duration: 0,
          qualities
        });
        return;
      }

      let res = { code: 1, stdout: '', stderr: '' };

      // 0.5. On Instagram audio/feed pages (e.g. /reels/audio/...), if a captured stream carries a canonical /p/<code/ or /reel/<code/ referer, query that canonical post first so we get full video+audio!
      const igCanonicalReferer = (() => {
        if (!/instagram\.com/i.test(msg.url || '')) return '';
        if (/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels)\/[A-Za-z0-9_-]{8,15}(?:\/|\?|$)/i.test(msg.url || '') && !/\/reels\/audio\//i.test(msg.url || '')) return '';
        for (const cand of candidates) {
          const ref = cand?.referer || '';
          if (/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels)\/[A-Za-z0-9_-]{8,15}(?:\/|\?|$)/i.test(ref) && !/\/reels\/audio\//i.test(ref)) {
            return ref.split('?')[0];
          }
        }
        return '';
      })();
      if (igCanonicalReferer) {
        logDebug(`Resolved canonical Instagram post URL from stream referer: ${igCanonicalReferer}`);
        res = await runDumpJsonWithCookieFallback(ytdlp, ffmpegDir, igCanonicalReferer, msg.cookiesTxt, msg.userAgent, igCanonicalReferer);
      }

      // 1. If known yt-dlp site with a specific video URL (YouTube, VK, TikTok post, Instagram Reel, etc.), try page URL first
      if ((res.code !== 0 || !res.stdout.trim()) && isDirectYtDlpSite(msg.url)) {
        res = await runDumpJsonWithCookieFallback(ytdlp, ffmpegDir, msg.url, msg.cookiesTxt, msg.userAgent, msg.url);
      }

      // 2. Try direct <video src> of the currently visible <video> element before generic tab candidates
      if ((res.code !== 0 || !res.stdout.trim()) && msg.videoSrc && /^https?:\/\//i.test(msg.videoSrc) && !isAdNetworkUrl(msg.videoSrc) && !(/archive\.org\/details\//i.test(msg.url || '') && /archive\.org\/download\//i.test(msg.videoSrc))) {
        res = await runDumpJsonWithCookieFallback(ytdlp, ffmpegDir, msg.videoSrc, msg.cookiesTxt, msg.userAgent, msg.url);
      }

      // 3. Try captured .m3u8 / .mpd / .mp4 / embed iframe candidates (Yandex Video, VK embeds, Kodik, Ivi, etc.)
      const isPinterestPinPage = /(^|\.)pinterest\.[a-z.]+\/pin\/\d+/i.test(msg.url || '');
      if (res.code !== 0 || !res.stdout.trim()) {
        for (const cand of candidates.slice(0, 6)) {
          if (isAudioOnlyStreamUrl(cand.url) || isAdNetworkUrl(cand.url)) continue;
          // On open Pinterest pin pages, never fall back to random v1.pinimg.com recommendation feed streams from tab webRequest
          if (isPinterestPinPage && /pinimg\.com/i.test(cand.url || '') && !cand.fromActiveVideo) continue;
          // On Archive.org /details/ pages, don't stop at a single .mp4 derivative candidate so step 4 can query the full /details/ item
          if (/archive\.org\/details\//i.test(msg.url || '') && /archive\.org\/download\//i.test(cand.url || '')) continue;
          logDebug(`get_formats trying stream candidate: ${cand.url}`);
          res = await runDumpJsonWithCookieFallback(
            ytdlp,
            ffmpegDir,
            cand.url,
            msg.cookiesTxt,
            msg.userAgent,
            cand.referer || msg.url,
            cand.headers || null
          );
          if (res.code === 0 && res.stdout.trim()) break;
        }
      }

      // 4. If non-standard site wasn't tried by page URL yet (and isn't a bare feed homepage), try page URL last
      if ((res.code !== 0 || !res.stdout.trim()) && !isDirectYtDlpSite(msg.url) && !isBareFeedRootUrl(msg.url)) {
        res = await runDumpJsonWithCookieFallback(ytdlp, ffmpegDir, msg.url, msg.cookiesTxt, msg.userAgent, msg.url);
      }

      if (res.code !== 0 || !res.stdout.trim()) {
        sendMessage({
          requestId,
          type: 'formats_result',
          ok: false,
          error: res.stderr.trim() || 'Could not retrieve quality list'
        });
        return;
      }

      const info = JSON.parse(res.stdout);
      const STANDARD_TIERS = [144, 240, 270, 360, 480, 540, 720, 1080, 1440, 2160, 4320];
      const normalizeQualityHeight = (f) => {
        const rawH = Number(f.height) || 0;
        const rawW = Number(f.width) || 0;
        if (rawH <= 0 && rawW <= 0) return 0;

        // If format_id explicitly ends with a standard tier (e.g. VK url1080, url720, url480), use it
        const idMatch = String(f.format_id || '').match(/^url(\d{3,4})$/i);
        if (idMatch) return Number(idMatch[1]);

        // For portrait 9:16 videos (e.g. 1080x1920, 720x1280, 576x1024 on TikTok/Reels/Shorts), use the short dimension (width)
        // For landscape videos with non-standard aspect ratio (e.g. 1920x1030, 1920x800, 1280x686),
        // map the horizontal width (1920 -> 1080p, 1280 -> 720p, 852 -> 480p, 640 -> 360p, 426 -> 240p, 256 -> 144p)
        let candidateH = (rawW > 0 && rawH > rawW) ? rawW : rawH;
        if (rawW > rawH && rawW >= 240) {
          const equiv16x9 = Math.round((rawW * 9) / 16);
          if (equiv16x9 > candidateH) {
            candidateH = equiv16x9;
          }
        }

        for (const tier of STANDARD_TIERS) {
          if (Math.abs(candidateH - tier) / tier <= 0.08) {
            return tier;
          }
        }
        for (const tier of STANDARD_TIERS) {
          if (Math.abs(rawH - tier) / tier <= 0.08) {
            return tier;
          }
        }
        return candidateH;
      };

      const heightsMap = new Map();
      for (const f of info.formats || []) {
        if (f.vcodec !== 'none' && (f.height || f.width)) {
          const h = normalizeQualityHeight(f);
          if (h < 144) continue;
          const prev = heightsMap.get(h);
          const fps = Math.round(Number(f.fps) || 30);
          if (!prev || fps > prev.fps) {
            heightsMap.set(h, {
              height: h,
              fps,
              container: h <= 1080 ? 'mp4' : 'mkv',
              vcodec: f.vcodec || 'avc1'
            });
          }
        }
      }

      // Only if heightsMap is completely empty (0 heights reported in manifest), use nativeVideoHeight if known or fallback choices
      if (heightsMap.size === 0) {
        const nativeH = Number(msg.nativeVideoHeight) || Number(info.height) || 0;
        if (nativeH >= 144) {
          heightsMap.set(nativeH, {
            height: nativeH,
            fps: 30,
            container: nativeH <= 1080 ? 'mp4' : 'mkv',
            vcodec: 'avc1'
          });
        } else {
          for (const h of [1080, 720, 480, 360]) {
            heightsMap.set(h, { height: h, fps: 30, container: 'mp4', vcodec: 'avc1' });
          }
        }
      }

      const qualities = Array.from(heightsMap.values()).sort((a, b) => b.height - a.height);
      const chapters = Array.isArray(info.chapters)
        ? info.chapters
            .filter((c) => typeof c.start_time === 'number' && typeof c.end_time === 'number' && c.end_time > c.start_time)
            .map((c) => ({
              startTime: Number(c.start_time),
              endTime: Number(c.end_time),
              title: c.title || ''
            }))
        : [];
      const igUploader = info.uploader_id || info.uploader || info.channel || '';
      const resolvedTitle = (/instagram\.com/i.test(msg.url || '') && igUploader)
        ? igUploader
        : (info.title || igUploader || '');
      sendMessage({
        requestId,
        type: 'formats_result',
        ok: true,
        title: resolvedTitle,
        uploader: igUploader,
        duration: Number(info.duration) || 0,
        isLive: Boolean(info.is_live),
        qualities,
        chapters
      });
    } catch (err) {
      sendMessage({
        requestId,
        type: 'formats_result',
        ok: false,
        error: err.message
      });
    }
    return;
  }

  if (action === 'copy_image_clipboard') {
    const tmpPng = path.join(getAsciiTempDir(), `vc_clip_${Date.now()}.png`);
    try {
      const b64 = String(msg.base64Png || '').replace(/^data:image\/png;base64,/i, '');
      if (!b64) {
        sendMessage({ requestId, type: 'copy_image_result', ok: false, error: 'Empty image data' });
        return;
      }
      fs.writeFileSync(tmpPng, Buffer.from(b64, 'base64'));
      const copied = await copyPngFileToWindowsClipboard(tmpPng);
      sendMessage({ requestId, type: 'copy_image_result', ok: copied });
    } catch (err) {
      sendMessage({ requestId, type: 'copy_image_result', ok: false, error: err.message });
    } finally {
      try { if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng); } catch (_) {}
    }
    return;
  }

  if (action === 'save_screenshot') {
    cleanupAll();
    const myGen = ++downloadGeneration;
    try {
      const cleanTitle = sanitizeFileName(msg.title || 'screenshot');
      const timeTag = formatTimeForFilename(Number(msg.currentTime) || 0);
      const qualityTag = `${Number(msg.height) || 1080}p`;
      const defaultFileName = `${cleanTitle}_[${timeTag}]_[${qualityTag}].png`;

      const hasCached = Boolean(msg.cachedFilePath && typeof msg.cachedFilePath === 'string' && msg.cachedFilePath.startsWith(getAsciiTempDir()) && fs.existsSync(msg.cachedFilePath));
      const hasBase64 = Boolean(msg.base64Png && typeof msg.base64Png === 'string');
      if (!hasCached && !hasBase64) {
        sendMessage({ requestId, type: 'error', error: 'No screenshot available to save' });
        return;
      }

      sendMessage({ requestId, type: 'progress', percent: 15, stage: 'Choose where to save...' });
      const pickRes = await pickSavePathWindows(defaultFileName, 'png');
      if (myGen !== downloadGeneration) return;
      if (pickRes.status === 'cancelled') {
        sendMessage({ requestId, type: 'cancelled', message: 'Save cancelled' });
        return;
      }

      if (pickRes.status === 'selected' && pickRes.path) {
        const chosenPath = pickRes.path;
        if (hasCached) {
          fs.copyFileSync(msg.cachedFilePath, chosenPath);
        } else {
          const b64 = msg.base64Png.replace(/^data:image\/png;base64,/i, '');
          fs.writeFileSync(chosenPath, Buffer.from(b64, 'base64'));
        }

        recordDownloadHistory({
          title: msg.title || 'Screenshot',
          filePath: chosenPath,
          mode: 'screenshot',
          quality: qualityTag,
          ext: 'png'
        });

        sendMessage({
          requestId,
          type: 'complete',
          savedFilePath: chosenPath,
          fileName: path.basename(chosenPath)
        });
      } else {
        // Automatic fallback to Chrome Save As dialog if PowerShell dialog was blocked by AV/policy
        const stageShotPath = hasCached
          ? msg.cachedFilePath
          : path.join(getAsciiTempDir(), `vc_shot_save_${Date.now()}.png`);
        if (!hasCached) {
          const b64 = msg.base64Png.replace(/^data:image\/png;base64,/i, '');
          fs.writeFileSync(stageShotPath, Buffer.from(b64, 'base64'));
          activeTempVideo = stageShotPath;
        }
        const downloadUrl = await serveFileForChromeDownload(stageShotPath, defaultFileName, 'png');
        sendMessage({
          requestId,
          type: 'ready_for_chrome_download',
          downloadUrl,
          fileName: defaultFileName
        });
      }
    } catch (err) {
      cleanupAll();
      sendMessage({ requestId, type: 'error', error: `Failed to save screenshot: ${err.message}` });
    }
    return;
  }

  if (action === 'capture_screenshot') {
    const ytdlp = findYtDlp();
    const ffmpegDir = await ensureFfmpegDir(requestId);
    if (!fs.existsSync(ytdlp) || !ffmpegDir) {
      sendMessage({ requestId, type: 'screenshot_result', ok: false, error: 'yt-dlp or ffmpeg not found' });
      return;
    }

    const height = Number(msg.height) || 1080;
    const seekSec = Math.max(0, Number(msg.currentTime) || 0);
    const hasCookies = Boolean(msg.cookiesTxt && typeof msg.cookiesTxt === 'string' && msg.cookiesTxt.trim());
    const candidates = Array.isArray(msg.streamCandidates) ? msg.streamCandidates : [];
    const ytSplitInfo = isYouTubeUrl(msg.url) ? await detectYouTubeSplitTunnel() : { active: false };
    const outPng = path.join(getAsciiTempDir(), `vc_shot_${Date.now()}.png`);
    const ffmpegExe = path.join(ffmpegDir, 'ffmpeg.exe');

    // Clean up older vc_shot_*.png cache files (keep last 3)
    try {
      const tmpDir = getAsciiTempDir();
      const oldShots = fs.readdirSync(tmpDir)
        .filter((f) => /^vc_shot_\d+\.png$/i.test(f))
        .sort()
        .slice(0, -3);
      for (const f of oldShots) {
        try { fs.unlinkSync(path.join(tmpDir, f)); } catch (_) {}
      }
    } catch (_) {}

    const extractStreamUrlForShot = async (targetUrl, useCookies, referer, customHeaders = null) => {
      const isYt = isYouTubeUrl(targetUrl);
      if (isYt && ytSplitInfo.active) {
        bypassVpnForYouTube = !useCookies;
        dohDnsCache.clear();
      }
      const proxyUrl = await getDohProxyIfNeeded(targetUrl, false);
      const tmpCookie = (useCookies && hasCookies) ? writeTempCookies(msg.cookiesTxt) : null;
      try {
        const args = [
          '--no-playlist',
          '--no-warnings',
          '--force-ipv4',
          '--socket-timeout', isYt ? '4' : '8',
          '--js-runtimes', `node:${process.execPath}`,
          '-S', `res:${height},proto:https,vcodec:h264`,
          '-f', isYt ? 'bv*[protocol=https][vcodec^=avc]/bv*[protocol=https]/b[protocol=https]/bv*/b' : 'bv*[vcodec^=avc]/bv*/b',
          '-g'
        ];
        if (isYt) args.push('--extractor-args', 'youtube:player_skip=hls');
        if (proxyUrl) args.push('--proxy', proxyUrl);
        if (tmpCookie && fs.existsSync(tmpCookie)) args.push('--cookies', tmpCookie);
        if (msg.userAgent && !isYt) args.push('--user-agent', msg.userAgent);
        if (referer && /^https?:\/\//i.test(referer) && !isYt) args.push('--referer', referer);
        if (customHeaders && typeof customHeaders === 'object') {
          for (const [hName, hVal] of Object.entries(customHeaders)) {
            if (hName && hVal) args.push('--add-header', `${hName}:${hVal}`);
          }
        }
        args.push(normalizeTargetUrl(targetUrl));

        const res = await new Promise((resolve) => {
          const proc = spawn(ytdlp, args, { windowsHide: true });
          let out = '';
          let err = '';
          const timer = setTimeout(() => {
            try { execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
            resolve({ code: 1, out, err: 'Timeout getting stream URL' });
          }, 15000);
          proc.stdout.on('data', (d) => { out += d.toString('utf8'); });
          proc.stderr.on('data', (d) => { err += d.toString('utf8'); });
          proc.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
          proc.on('error', (e) => { clearTimeout(timer); resolve({ code: 1, out, err: e.message }); });
        });

        const firstLine = (res.out || '').split(/\r?\n/).map((l) => l.trim()).find((l) => /^https?:\/\//i.test(l));
        return firstLine || null;
      } finally {
        if (tmpCookie && fs.existsSync(tmpCookie)) {
          try { fs.unlinkSync(tmpCookie); } catch (_) {}
        }
      }
    };

    const grabFrameWithFfmpeg = (streamUrl, referer, customHeaders = null) => new Promise((resolve) => {
      const hdrLines = [];
      if (msg.userAgent && !isYouTubeUrl(msg.url)) hdrLines.push(`User-Agent: ${msg.userAgent}`);
      if (referer && /^https?:\/\//i.test(referer) && !isYouTubeUrl(msg.url)) hdrLines.push(`Referer: ${referer}`);
      if (customHeaders && typeof customHeaders === 'object') {
        for (const [k, v] of Object.entries(customHeaders)) {
          if (k && v) hdrLines.push(`${k}: ${v}`);
        }
      }
      const needsRelaxedFfmpegTls = (u) => /(vk\.com|vk\.ru|vkvideo\.ru|okcdn\.ru|vkuservideo|rtbcdn\.ru|rutube\.ru|strm\.yandex\.ru)/i.test(u || '');
      const ffArgs = ['-y', '-loglevel', 'error'];
      if (needsRelaxedFfmpegTls(streamUrl) || needsRelaxedFfmpegTls(msg.url)) {
        ffArgs.push('-tls_verify', '0');
      }
      ffArgs.push('-rw_timeout', '12000000');
      if (hdrLines.length > 0) {
        ffArgs.push('-headers', `${hdrLines.join('\r\n')}\r\n`);
      }
      if (seekSec > 0.05) {
        ffArgs.push('-ss', seekSec.toFixed(3));
      }
      ffArgs.push('-i', streamUrl, '-frames:v', '1', '-q:v', '1', '-f', 'image2', '-vcodec', 'png', outPng);

      const proc = spawn(ffmpegExe, ffArgs, { windowsHide: true });
      const timer = setTimeout(() => {
        try { execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
        resolve(false);
      }, 15000);
      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0 && fs.existsSync(outPng) && fs.statSync(outPng).size > 2048);
      });
      proc.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });

    try {
      const shotAttempts = [];
      const addShotAtt = (u, ref, hdrs = null) => {
        if (!u || !/^https?:\/\//i.test(u)) return;
        const preferNoCookie = isVkUrl(u) || (isYouTubeUrl(u) && !ytSplitInfo.active);
        shotAttempts.push({ url: u, useCookies: !preferNoCookie && hasCookies, referer: ref, headers: hdrs });
        if (hasCookies) shotAttempts.push({ url: u, useCookies: preferNoCookie, referer: ref, headers: hdrs });
      };

      if (isDirectYtDlpSite(msg.url)) addShotAtt(msg.url, msg.url);
      if (msg.videoSrc && /^https?:\/\//i.test(msg.videoSrc) && !isAdNetworkUrl(msg.videoSrc) && !isAudioOnlyStreamUrl(msg.videoSrc)) {
        addShotAtt(msg.videoSrc, msg.url);
      }
      for (const cand of candidates.slice(0, 4)) {
        if (isAdNetworkUrl(cand.url) || isAudioOnlyStreamUrl(cand.url)) continue;
        addShotAtt(cand.url, cand.referer || msg.url, cand.headers || null);
      }
      if (!isDirectYtDlpSite(msg.url) && !isBareFeedRootUrl(msg.url)) addShotAtt(msg.url, msg.url);

      let captured = false;
      const tried = new Set();
      for (const att of shotAttempts) {
        const k = `${att.url}|${att.useCookies}`;
        if (tried.has(k)) continue;
        tried.add(k);

        let mediaUrl = null;
        if (/\.(mp4|webm|m3u8)(\?|$)/i.test(att.url) && !isDirectYtDlpSite(att.url)) {
          mediaUrl = att.url;
        } else {
          mediaUrl = await extractStreamUrlForShot(att.url, att.useCookies, att.referer, att.headers);
        }
        if (mediaUrl) {
          captured = await grabFrameWithFfmpeg(mediaUrl, att.referer, att.headers);
          if (captured) break;
        }
      }

      if (captured) {
        const copied = await copyPngFileToWindowsClipboard(outPng);
        sendMessage({
          requestId,
          type: 'screenshot_result',
          ok: true,
          copiedToClipboard: copied,
          cachedFilePath: outPng,
          height
        });
      } else {
        try { if (fs.existsSync(outPng)) fs.unlinkSync(outPng); } catch (_) {}
        sendMessage({
          requestId,
          type: 'screenshot_result',
          ok: false,
          error: 'Could not capture frame at selected quality'
        });
      }
    } catch (err) {
      try { if (fs.existsSync(outPng)) fs.unlinkSync(outPng); } catch (_) {}
      sendMessage({ requestId, type: 'screenshot_result', ok: false, error: err.message });
    }
    return;
  }

  if (action === 'download') {
    cleanupAll();
    const myGen = ++downloadGeneration;

    const ytdlp = findYtDlp();
    if (!fs.existsSync(ytdlp)) {
      sendMessage({ requestId, type: 'error', error: 'yt-dlp.exe not found in native_host/bin' });
      return;
    }
    const ffmpegDir = await ensureFfmpegDir(requestId);
    if (!ffmpegDir) {
      sendMessage({ requestId, type: 'error', error: 'ffmpeg.exe not found on this system (please run install.bat)' });
      return;
    }

    const height = Number(msg.height) || 1080;
    const audioOnly = Boolean(msg.audioOnly);
    const isFragment = msg.mode === 'fragment';
    const startTime = Number(msg.startTime) || 0;
    const endTime = Number(msg.endTime) || 0;

    // Container rule: <= 1080p -> mp4, > 1080p -> mkv, audioOnly -> mp3
    const ext = audioOnly ? 'mp3' : (height <= 1080 ? 'mp4' : 'mkv');
    let rawTitle = msg.title || 'video';
    if (/^(instagram|video)$/i.test(String(rawTitle).trim()) && /instagram\.com/i.test(msg.url || '')) {
      const igReserved = /^(p|reel|reels|stories|explore|direct|accounts|audio|tv)$/i;
      const candUrls = [msg.url, ...(Array.isArray(msg.streamCandidates) ? msg.streamCandidates.map((c) => c?.referer || '') : [])];
      for (const u of candUrls) {
        const m = String(u || '').match(/instagram\.com\/([A-Za-z0-9._]{2,35})\/(?:reel|reels|p)\//i);
        if (m && m[1] && !igReserved.test(m[1])) {
          rawTitle = m[1];
          break;
        }
      }
    }
    const cleanTitle = sanitizeFileName(rawTitle);
    const qualityTag = audioOnly ? 'Audio' : `${height}p`;
    const rangeTag = isFragment
      ? `_[${formatTimeForFilename(startTime)}-${formatTimeForFilename(endTime)}]`
      : '';
    const defaultFileName = `${cleanTitle}${rangeTag}_[${qualityTag}].${ext}`;

    // Ask the user where to save BEFORE starting download so temporary files stage directly on the target drive
    sendMessage({
      requestId,
      type: 'progress',
      percent: 1,
      stage: 'Choose where to save...'
    });
    const pickRes = await pickSavePathWindows(defaultFileName, ext);
    if (myGen !== downloadGeneration) return;
    if (pickRes.status === 'cancelled') {
      sendMessage({ requestId, type: 'cancelled', message: 'Save cancelled' });
      return;
    }
    const useChromeFallback = pickRes.status !== 'selected' || !pickRes.path;
    const chosenSavePath = useChromeFallback ? null : pickRes.path;

    // Stage all temporary yt-dlp/ffmpeg files directly inside the chosen destination folder (avoiding C: drive exhaustion)
    let workDir = chosenSavePath ? path.dirname(chosenSavePath) : getAsciiTempDir();
    try {
      fs.accessSync(workDir, fs.constants.W_OK);
    } catch (_) {
      workDir = getAsciiTempDir();
    }
    const stagePrefix = `.hd_tmp_${Date.now()}`;
    const tempVideoPath = path.join(workDir, `${stagePrefix}.${ext}`);
    activeWorkDir = workDir;
    activeStagePrefix = stagePrefix;
    activeTempVideo = tempVideoPath;
    const hasCookies = Boolean(msg.cookiesTxt && typeof msg.cookiesTxt === 'string' && msg.cookiesTxt.trim());

    const candidates = Array.isArray(msg.streamCandidates) ? msg.streamCandidates : [];
    const ytSplitInfo = isYouTubeUrl(msg.url) ? await detectYouTubeSplitTunnel() : { active: false };

    const buildYtDlpArgs = (targetUrl, useCookies, referer, forceFullDownload = false, customOutPath = tempVideoPath, proxyUrl = null, ytClientOverride = null, customHeaders = null) => {
      const isArchiveOrg = /archive\.org\//i.test(targetUrl || '');
      const isYt = isYouTubeUrl(targetUrl);
      const isLiveStream = Boolean(msg.isLive);
      const sortSpec = isYt
        ? (ytClientOverride
            ? (height <= 1080 ? `res:${height},proto:m3u8,vcodec:h264` : `res:${height},proto:m3u8`)
            : (height <= 1080 ? `res:${height},proto:https,vcodec:h264` : `res:${height},proto:https`))
        : `res:${height},proto:https`;
      const needsRelaxedFfmpegTls = /(vk\.com|vk\.ru|vkvideo\.ru|okcdn\.ru|vkuservideo|rtbcdn\.ru|rutube\.ru|strm\.yandex\.ru)/i.test(`${targetUrl || ''} ${msg.url || ''}`);
      const ffInputArgs = `${needsRelaxedFfmpegTls ? '-tls_verify 0 ' : ''}-multiple_requests 1 -reconnect 1 -reconnect_streamed 1 -reconnect_on_network_error 1 -reconnect_on_http_error 5xx -reconnect_delay_max 5 -rw_timeout 15000000`;
      const args = [
        '--no-playlist',
        '--newline',
        '--progress',
        '--force-overwrites',
        '--force-ipv4',
        '--socket-timeout', isYt ? '4' : '8',
        '--retries', isYt ? '2' : '3',
        '--fragment-retries', isYt ? '2' : '3',
        '--concurrent-fragments', isArchiveOrg ? '16' : (isYt ? '3' : '8'),
        '--js-runtimes', `node:${process.execPath}`,
        '--ffmpeg-location', ffmpegDir,
        '--downloader-args', `ffmpeg_i:${ffInputArgs}`
      ];
      if (isYt && ytClientOverride) {
        args.push('--extractor-args', `youtube:player_client=${ytClientOverride}`);
      } else if (isYt && !isLiveStream) {
        args.push('--extractor-args', 'youtube:player_skip=hls');
      }
      if (proxyUrl !== null && proxyUrl !== undefined) {
        args.push('--proxy', proxyUrl);
      }

      if (useCookies && activeTempCookie && fs.existsSync(activeTempCookie)) {
        args.push('--cookies', activeTempCookie);
      }
      if (msg.userAgent && !isYt) {
        args.push('--user-agent', msg.userAgent);
      }
      if (referer && /^https?:\/\//i.test(referer) && !isYt) {
        args.push('--referer', referer);
      }
      if (customHeaders && typeof customHeaders === 'object') {
        for (const [hName, hVal] of Object.entries(customHeaders)) {
          if (hName && hVal) args.push('--add-header', `${hName}:${hVal}`);
        }
      }

      if (audioOnly) {
        args.push('-f', isYt ? 'ba[protocol=https][ext=m4a]/ba[protocol=https]/ba[ext=m4a]/ba/b' : 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
      } else if (isLiveStream) {
        // On live broadcasts, always prefer a single muxed video+audio stream (b) so ffmpeg captures both video and audio in sync
        args.push(
          '-S', `res:${height}`,
          '-f', 'b/bv*+ba',
          '--merge-output-format',
          height <= 1080 ? 'mp4' : 'mkv'
        );
      } else if (isArchiveOrg && height <= 480) {
        // On Archive.org, formats are single muxed files (.ia.mp4 480p @ 700kbps vs .mp4 1080p @ 8000kbps)
        args.push(
          '-S', `res:${height}`,
          '-f', `b[height<=${height}]/b/bv*+ba`,
          '--merge-output-format', 'mp4'
        );
      } else if (height <= 1080) {
        const ytFormatSpec = ytClientOverride
          ? 'bv*[protocol^=m3u8][vcodec^=avc]+ba[protocol^=m3u8]/b[protocol^=m3u8]/bv*[vcodec^=avc]+ba[ext=m4a]/bv*[vcodec^=avc]+ba/bv*+ba/b'
          : 'bv*[protocol=https][vcodec^=avc]+ba[protocol=https][ext=m4a]/bv*[protocol=https]+ba[protocol=https]/b[protocol=https]/bv*[vcodec^=avc]+ba[ext=m4a]/bv*+ba/b';
        args.push(
          '-S', sortSpec,
          '-f',
          isYt ? ytFormatSpec : 'bv*[vcodec^=avc]+ba[ext=m4a]/bv*[vcodec^=avc]+ba/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b',
          '--merge-output-format',
          'mp4',
          '--ppa',
          'Merger+ffmpeg_o:-c:v copy -c:a aac'
        );
      } else {
        const ytHighSpec = ytClientOverride
          ? 'bv*[protocol^=m3u8]+ba[protocol^=m3u8]/bv*+ba/b'
          : 'bv*[protocol=https]+ba[protocol=https]/bv*+ba/b';
        args.push(
          '-S', sortSpec,
          '-f',
          isYt ? ytHighSpec : 'bv*+ba/b',
          '--merge-output-format',
          'mkv'
        );
      }

      if (!forceFullDownload && isFragment && endTime > startTime) {
        const fragDuration = Math.max(1, endTime - startTime);
        if (isLiveStream) {
          const endLiveStr = formatTimeForYtDlp(fragDuration);
          args.push('--download-sections', `*00:00:00.00-${endLiveStr}`);
        } else {
          const startStr = formatTimeForYtDlp(startTime);
          const endStr = formatTimeForYtDlp(endTime);
          args.push('--download-sections', `*${startStr}-${endStr}`);
          // Re-encode at cut points for clips <= 10 minutes so start/end timestamps are frame-accurate,
          // A/V stays in tight sync, and no silent keyframe tail remains at the end!
          if (fragDuration <= 600) {
            args.push('--force-keyframes-at-cuts');
            args.push('--downloader-args', 'ffmpeg_o:-avoid_negative_ts make_zero -shortest');
          }
        }
      }

      args.push('-o', customOutPath, normalizeTargetUrl(targetUrl));
      return args;
    };

    const needsLocalResolutionScale = (targetUrl) => {
      if (audioOnly || Boolean(msg.hasExactQualityStream)) return false;
      const nativeH = Number(msg.nativeVideoHeight) || 0;
      if (nativeH <= height + 40) return false;
      return /\/video\/tos\/|mime_type=video_mp4/i.test(targetUrl || '');
    };

    const runLocalFfmpegCut = (inputPath, outputPath, applyScale = false) => new Promise((resolve) => {
      const ffmpegExe = path.join(ffmpegDir, 'ffmpeg.exe');
      const durationSec = Math.max(0.1, endTime - startTime);
      const ffArgs = [
        '-y',
        '-ss', startTime.toFixed(3),
        '-i', inputPath,
        '-t', durationSec.toFixed(3)
      ];
      if (audioOnly) {
        ffArgs.push('-vn', '-c:a', 'libmp3lame', '-q:a', '0');
      } else {
        if (applyScale) {
          ffArgs.push('-vf', `scale='if(lt(iw,ih),${height},-2)':'if(lt(iw,ih),-2,${height})'`);
        }
        ffArgs.push('-c:v', 'libx264', '-preset', 'superfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-avoid_negative_ts', 'make_zero', '-shortest', '-movflags', '+faststart');
      }
      ffArgs.push(outputPath);

      logDebug(`Running local ffmpeg cut: ${ffmpegExe} ${ffArgs.join(' ')}`);
      sendMessage({
        requestId,
        type: 'progress',
        percent: 90,
        stage: `Cutting fragment locally (${durationSec.toFixed(1)}s)...`
      });

      activeProc = spawn(ffmpegExe, ffArgs, { windowsHide: true });
      activeProc.on('close', (code) => {
        activeProc = null;
        resolve(code);
      });
      activeProc.on('error', () => {
        activeProc = null;
        resolve(1);
      });
    });

    const runLocalFfmpegScale = (inputPath, outputPath) => new Promise((resolve) => {
      const ffmpegExe = path.join(ffmpegDir, 'ffmpeg.exe');
      const ffArgs = [
        '-y',
        '-i', inputPath,
        '-vf', `scale='if(lt(iw,ih),${height},-2)':'if(lt(iw,ih),-2,${height})'`,
        '-c:v', 'libx264',
        '-preset', 'superfast',
        '-crf', '19',
        '-c:a', 'copy',
        '-movflags', '+faststart',
        outputPath
      ];

      logDebug(`Running local ffmpeg scale to ${height}p: ${ffmpegExe} ${ffArgs.join(' ')}`);
      sendMessage({
        requestId,
        type: 'progress',
        percent: 92,
        stage: `Converting resolution to ${height}p...`
      });

      activeProc = spawn(ffmpegExe, ffArgs, { windowsHide: true });
      activeProc.on('close', (code) => {
        activeProc = null;
        resolve(code);
      });
      activeProc.on('error', () => {
        activeProc = null;
        resolve(1);
      });
    });

    const normalizeCropRect = (rawCrop) => {
      if (!rawCrop || typeof rawCrop !== 'object') return null;
      const x = Math.max(0, Math.min(0.95, Number(rawCrop.x) || 0));
      const y = Math.max(0, Math.min(0.95, Number(rawCrop.y) || 0));
      const w = Math.max(0.05, Math.min(1 - x, Number(rawCrop.w) || 1));
      const h = Math.max(0.05, Math.min(1 - y, Number(rawCrop.h) || 1));
      if (x <= 0.002 && y <= 0.002 && w >= 0.996 && h >= 0.996) return null;
      return { x, y, w, h };
    };
    const activeCrop = (!audioOnly && isFragment) ? normalizeCropRect(msg.crop) : null;

    const runLocalFfmpegCrop = (inputPath, outputPath, cropRect) => new Promise((resolve) => {
      const ffmpegExe = path.join(ffmpegDir, 'ffmpeg.exe');
      const xStr = cropRect.x.toFixed(6);
      const yStr = cropRect.y.toFixed(6);
      const wStr = cropRect.w.toFixed(6);
      const hStr = cropRect.h.toFixed(6);
      const cropFilter = `crop=w=max(16\\,trunc(iw*${wStr}/2)*2):h=max(16\\,trunc(ih*${hStr}/2)*2):x=trunc(iw*${xStr}/2)*2:y=trunc(ih*${yStr}/2)*2`;
      const ffArgs = [
        '-y',
        '-i', inputPath,
        '-vf', cropFilter,
        '-c:v', 'libx264',
        '-preset', 'superfast',
        '-crf', '18',
        '-pix_fmt', 'yuv420p'
      ];
      if (ext === 'mp4') {
        ffArgs.push('-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
      } else {
        ffArgs.push('-c:a', 'copy');
      }
      ffArgs.push(outputPath);

      logDebug(`Running local ffmpeg crop (${cropFilter}): ${ffmpegExe} ${ffArgs.join(' ')}`);
      sendMessage({
        requestId,
        type: 'progress',
        percent: 93,
        stage: 'Cropping video area...'
      });

      const proc = spawn(ffmpegExe, ffArgs, { windowsHide: true });
      activeProc = proc;
      let cropErrTail = '';
      proc.stderr.on('data', (d) => {
        const s = d.toString('utf8');
        cropErrTail = (cropErrTail + s).slice(-600);
        const tm = s.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (tm && endTime > startTime) {
          const curSec = Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]);
          const dur = Math.max(1, endTime - startTime);
          const pct = Math.min(98, 92 + Math.round((curSec / dur) * 6));
          sendMessage({
            requestId,
            type: 'progress',
            percent: pct,
            stage: `Cropping video area (${Math.min(100, Math.round((curSec / dur) * 100))}%)...`
          });
        }
      });
      proc.on('close', (code) => {
        if (activeProc === proc) activeProc = null;
        if (code !== 0) {
          logDebug(`Local ffmpeg crop failed (code=${code}): ${cropErrTail.trim().slice(-240)}`);
        }
        resolve(code);
      });
      proc.on('error', () => {
        if (activeProc === proc) activeProc = null;
        resolve(1);
      });
    });

    sendMessage({
      requestId,
      type: 'progress',
      percent: 3,
      stage: isFragment
        ? `Downloading & cutting fragment (${ext.toUpperCase()})...`
        : `Downloading video (${ext.toUpperCase()})...`
    });

    let lastPercent = 3;
    let errorLines = [];

    const runYtDlpProcess = (args, isFallbackFull = false) => new Promise((resolve) => {
      logDebug(`Starting yt-dlp with args: ${args.join(' ')}`);
      // Note: Do not set HTTPS_PROXY in process.env because yt-dlp already receives --proxy, while ffmpeg's GnuTLS
      // fails with code 4294967158 when HTTPS_PROXY env var is set (and CDN hosts resolve directly via system DNS).
      const proc = spawn(ytdlp, args, { windowsHide: true });
      activeProc = proc;
      let ffmpegStallTimer = null;
      let networkTimeoutCount = 0;

      const resetFfmpegStallWatchdog = (ms = 18000) => {
        if (ffmpegStallTimer) clearTimeout(ffmpegStallTimer);
        if (!isFragment || isFallbackFull) return;
        ffmpegStallTimer = setTimeout(() => {
          if (activeProc === proc && proc.pid) {
            logDebug(`ffmpeg --download-sections network stall detected (${ms}ms with no progress); terminating to trigger fast local fallback`);
            errorLines.push('ERROR: ffmpeg exited with code 1 (network stall timeout)');
            try {
              execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
            } catch (_) {}
          }
        }, ms);
      };

      const clearFfmpegStallWatchdog = () => {
        if (ffmpegStallTimer) {
          clearTimeout(ffmpegStallTimer);
          ffmpegStallTimer = null;
        }
      };

      let isTestingFormats = false;
      let isMerging = false;

      const parseOutput = (chunkStr) => {
        const lines = chunkStr.split(/\r?\n/);
        for (const line of lines) {
          if (!line.trim()) continue;

          if (/\[info\]\s+Testing format\b/i.test(line)) {
            isTestingFormats = true;
            sendMessage({
              requestId,
              type: 'progress',
              percent: Math.max(4, lastPercent),
              stage: 'Selecting working CDN stream...'
            });
            continue;
          }

          if (/\[info\].*Downloading \d+ format\(s\):|\[download\]\s+Destination:|\[hlsnative\]\s+Downloading/i.test(line)) {
            isTestingFormats = false;
            networkTimeoutCount = 0;
          }

          if (isFragment && !isFallbackFull && /Downloading \d+ time ranges/i.test(line)) {
            resetFfmpegStallWatchdog(18000);
          }

          if (/getaddrinfo failed|Failed to resolve/i.test(line) || /Read timed out|Connection timed out|fragment \d+ not found/i.test(line)) {
            networkTimeoutCount++;
            if (networkTimeoutCount >= 2 && lastPercent <= 8 && activeProc === proc && proc.pid) {
              logDebug(`Early CDN/GGC stall detected (${line.trim().slice(0, 120)}); aborting stalled yt-dlp to switch route`);
              errorLines.push(`ERROR: ${line.trim()}`);
              try {
                execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
              } catch (_) {}
              return;
            }
          }

          if (line.includes('[Merger]') || line.includes('Merging formats into') || line.includes('[ExtractAudio]') || line.includes('[Fixup')) {
            clearFfmpegStallWatchdog();
            isMerging = true;
            const mergeStage = isFallbackFull
              ? 'Preparing local fragment cut...'
              : (line.includes('[ExtractAudio]') ? 'Extracting MP3 audio...' : `Merging video & audio (.${ext.toUpperCase()})...`);
            sendMessage({
              requestId,
              type: 'progress',
              percent: isFallbackFull ? 88 : 98,
              stage: mergeStage
            });
            continue;
          }

          const pctMatch = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
          if (pctMatch) {
            if (isMerging) continue;
            resetFfmpegStallWatchdog(18000);
            const rawPct = parseFloat(pctMatch[1]);
            const scaledPct = isFallbackFull ? Math.round(rawPct * 0.85) : rawPct;
            const pct = Math.min(97, Math.max(lastPercent, scaledPct));
            lastPercent = pct;
            const speedMatch = line.match(/at\s+([^\s]+)\s+/);
            const etaMatch = line.match(/ETA\s+([^\s]+)/);
            const extra = [
              speedMatch ? speedMatch[1] : '',
              etaMatch ? `ETA ${etaMatch[1]}` : ''
            ].filter(Boolean).join(' • ');

            sendMessage({
              requestId,
              type: 'progress',
              percent: Math.round(pct),
              stage: `Downloading: ${Math.round(pct)}%${extra ? ` (${extra})` : ''}`
            });
            continue;
          }

          const timeMatch = line.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
          if (timeMatch && isFragment && endTime > startTime) {
            resetFfmpegStallWatchdog(18000);
            const curSec = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
            const totalDur = Math.max(1, endTime - startTime);
            const pct = Math.min(96, Math.max(lastPercent, Math.round((curSec / totalDur) * 95)));
            lastPercent = pct;
            const curClock = formatTimeForFilename(curSec).replace(/-/g, ':');
            const totClock = formatTimeForFilename(totalDur).replace(/-/g, ':');
            sendMessage({
              requestId,
              type: 'progress',
              percent: pct,
              stage: `${msg.isLive ? 'Recording live' : 'Cutting fragment'}: ${pct}% (${curClock} / ${totClock})`
            });
            continue;
          }

          if (/n challenge solving failed|Signature extraction failed/i.test(line)) {
            maybeAutoUpdateYtDlp(true);
          }

          if (line.startsWith('ERROR:') || /^yt-dlp(?:\.exe)?:\s*error:/i.test(line)) {
            logDebug(`[yt-dlp] ${line}`);
            errorLines.push(line);
          }
        }
      };

      proc.stdout.on('data', (d) => parseOutput(d.toString('utf8')));
      proc.stderr.on('data', (d) => parseOutput(d.toString('utf8')));
      proc.on('close', (code) => {
        clearFfmpegStallWatchdog();
        if (activeProc === proc) activeProc = null;
        resolve(code);
      });
      proc.on('error', () => {
        clearFfmpegStallWatchdog();
        if (activeProc === proc) activeProc = null;
        resolve(1);
      });
    });

    const runDownloadAttempt = async (targetUrl, useCookies, referer, customHeaders = null, forceBypassVpn = false) => {
      if (myGen !== downloadGeneration) return 1;
      errorLines = [];
      if (activeTempCookie && fs.existsSync(activeTempCookie)) {
        try { fs.unlinkSync(activeTempCookie); } catch (_) {}
        activeTempCookie = null;
      }
      if (useCookies && hasCookies) {
        activeTempCookie = writeTempCookies(msg.cookiesTxt);
      }

      const isYt = isYouTubeUrl(targetUrl);
      if (isYt && ytSplitInfo.active) {
        bypassVpnForYouTube = Boolean(forceBypassVpn);
        dohDnsCache.clear();
      }

      let proxyUrl = await getDohProxyIfNeeded(targetUrl, false);
      if (myGen !== downloadGeneration) return 1;

      const isYtShort = isYt && /\/shorts\//i.test(targetUrl || '');
      const shouldScaleSingleStream = needsLocalResolutionScale(targetUrl);

      // For YouTube Shorts in Cut Fragment mode (or direct single-stream URLs needing resolution scaling in fragment mode),
      // downloading the full clip and cutting locally via ffmpeg is faster and avoids network demuxer stalls
      if ((isYtShort || shouldScaleSingleStream) && isFragment && endTime > startTime) {
        const tempFullPath = path.join(workDir, `${stagePrefix}_full.${ext}`);
        activeTempFullVideo = tempFullPath;
        try {
          let fullArgs = buildYtDlpArgs(targetUrl, useCookies, referer, true, tempFullPath, proxyUrl, null, customHeaders);
          let fullCode = await runYtDlpProcess(fullArgs, true);
          if (fullCode !== 0 && isYt && myGen === downloadGeneration) {
            errorLines = [];
            fullArgs = buildYtDlpArgs(targetUrl, useCookies, referer, true, tempFullPath, proxyUrl, 'web_embedded,ios,web_safari,tv,default', customHeaders);
            fullCode = await runYtDlpProcess(fullArgs, true);
          }
          if (myGen === downloadGeneration && fullCode === 0 && isValidOutputFile(tempFullPath)) {
            const cutCode = await runLocalFfmpegCut(tempFullPath, tempVideoPath, shouldScaleSingleStream);
            if (myGen === downloadGeneration && cutCode === 0 && isValidOutputFile(tempVideoPath)) {
              return 0;
            }
          }
        } finally {
          if (fs.existsSync(tempFullPath)) {
            try { fs.unlinkSync(tempFullPath); } catch (_) {}
          }
          activeTempFullVideo = null;
        }
      }

      let args = buildYtDlpArgs(targetUrl, useCookies, referer, false, tempVideoPath, proxyUrl, null, customHeaders);
      let code = await runYtDlpProcess(args, false);
      if (myGen !== downloadGeneration) return 1;

      // If yt-dlp hit a dead Windows system proxy (e.g. leftover 127.0.0.1:10809 from closed v2rayN/Hiddify), bypass it with --proxy ""!
      if (code !== 0 && isProxyConnectionErrorText(errorLines.join('\n')) && myGen === downloadGeneration) {
        logDebug(`Dead system proxy error during download (${targetUrl}); retrying direct with --proxy ""`);
        errorLines = [];
        proxyUrl = '';
        args = buildYtDlpArgs(targetUrl, useCookies, referer, false, tempVideoPath, proxyUrl, null, customHeaders);
        code = await runYtDlpProcess(args, false);
        if (myGen !== downloadGeneration) return 1;
      }

      // If yt-dlp failed with DNS resolution error (e.g. getaddrinfo failed under Zapret without VPN), retry immediately through our built-in DoH bridge!
      if (code !== 0 && !proxyUrl && errorLines.some((l) => isDnsFailureText(l))) {
        logDebug(`DNS failure during download (${targetUrl}); retrying via built-in DoH bridge`);
        forceDohProxyGlobal = true;
        errorLines = [];
        proxyUrl = await ensureDohProxyServer();
        if (myGen !== downloadGeneration) return 1;
        args = buildYtDlpArgs(targetUrl, useCookies, referer, false, tempVideoPath, proxyUrl, null, customHeaders);
        code = await runYtDlpProcess(args, false);
        if (myGen !== downloadGeneration) return 1;
      }

      // If YouTube timed out or hit a TLS reset, auto-detect any running local bypass proxy (ByeDPI / v2rayN / Nekoray / Hiddify / Clash) and retry transparently!
      if (code !== 0 && isYt && isYouTubeNetworkBlockText(errorLines.join('\n')) && myGen === downloadGeneration) {
        const localProxy = await detectLocalBypassProxy();
        if (localProxy && localProxy !== proxyUrl) {
          logDebug(`YouTube connection blocked; retrying automatically through local proxy ${localProxy}`);
          errorLines = [];
          proxyUrl = localProxy;
          args = buildYtDlpArgs(targetUrl, useCookies, referer, false, tempVideoPath, proxyUrl, null, customHeaders);
          code = await runYtDlpProcess(args, false);
          if (myGen !== downloadGeneration) return 1;
        }
      }

      // If YouTube stalled or failed on a blackholed ISP GGC server (Read timed out / fragment not found / 403 / 503 / ffmpeg network exit), immediately retry with HLS-capable clients!
      if (code !== 0 && isYt && errorLines.some((l) => /timed out|fragment \d+ not found|empty|HTTP Error (403|503)|ffmpeg exited with code|bytes read,\s*\d+\s*more expected|Requested format is not available/i.test(l)) && myGen === downloadGeneration) {
        logDebug(`YouTube GGC edge error on ${targetUrl}; retrying with alternate player_client=web_embedded,ios,web_safari,tv,default (HLS enabled)`);
        errorLines = [];
        args = buildYtDlpArgs(targetUrl, useCookies, referer, false, tempVideoPath, proxyUrl, 'web_embedded,ios,web_safari,tv,default', customHeaders);
        code = await runYtDlpProcess(args, false);
        if (myGen !== downloadGeneration) return 1;
      }

      // Reject 0-frame / empty MP4 headers (<= 4KB) caused by ad-stream fallbacks or out-of-range timestamps
      if (code === 0 && !isValidOutputFile(tempVideoPath)) {
        logDebug(`Output file too small or invalid (${tempVideoPath}), treating as failed attempt`);
        if (fs.existsSync(tempVideoPath)) {
          try { fs.unlinkSync(tempVideoPath); } catch (_) {}
        }
        code = 1;
      }

      // Automatic Two-Step Local Cut Fallback:
      // If cutting a fragment directly over the network failed because FFmpeg's internal HLS/DASH demuxer
      // rejected segment TLS or manifest seeking (e.g. strm.yandex.ru/*.mpd), download full stream via yt-dlp and cut locally!
      // Note: Do not trigger full-video download fallback on non-Short YouTube videos because long YouTube videos on a stalled GGC node will stall at 2MB.
      const hadFfmpegNetworkError = errorLines.some((l) => /ffmpeg exited with code|fragment \d+ not found|Read timed out/i.test(l));
      if (code !== 0 && isFragment && endTime > startTime && hadFfmpegNetworkError && (!isYt || isYtShort) && myGen === downloadGeneration) {
        logDebug(`Direct --download-sections failed with network/ffmpeg error on ${targetUrl}; falling back to full download + local ffmpeg cut`);
        errorLines = [];
        const tempFullPath = path.join(workDir, `${stagePrefix}_full.${ext}`);
        activeTempFullVideo = tempFullPath;
        try {
          const fullArgs = buildYtDlpArgs(targetUrl, useCookies, referer, true, tempFullPath, proxyUrl, isYt ? 'web_embedded,ios,web_safari,tv,default' : null, customHeaders);
          const fullCode = await runYtDlpProcess(fullArgs, true);
          if (myGen === downloadGeneration && fullCode === 0 && isValidOutputFile(tempFullPath)) {
            const cutCode = await runLocalFfmpegCut(tempFullPath, tempVideoPath, shouldScaleSingleStream);
            if (myGen === downloadGeneration && cutCode === 0 && isValidOutputFile(tempVideoPath)) {
              code = 0;
            } else {
              if (fs.existsSync(tempVideoPath)) {
                try { fs.unlinkSync(tempVideoPath); } catch (_) {}
              }
              code = 1;
            }
          }
        } finally {
          if (fs.existsSync(tempFullPath)) {
            try { fs.unlinkSync(tempFullPath); } catch (_) {}
          }
          activeTempFullVideo = null;
        }
      }

      // If full-video download came from a single-resolution direct stream (e.g. TikTok CDN) and user selected a lower resolution (e.g. 540p or 720p), scale locally
      if (code === 0 && !isFragment && shouldScaleSingleStream && isValidOutputFile(tempVideoPath) && myGen === downloadGeneration) {
        const tempUnscaledPath = path.join(workDir, `${stagePrefix}_unscaled.${ext}`);
        try {
          fs.renameSync(tempVideoPath, tempUnscaledPath);
          const scaleCode = await runLocalFfmpegScale(tempUnscaledPath, tempVideoPath);
          if (scaleCode !== 0 || !isValidOutputFile(tempVideoPath)) {
            if (fs.existsSync(tempVideoPath)) {
              try { fs.unlinkSync(tempVideoPath); } catch (_) {}
            }
            fs.renameSync(tempUnscaledPath, tempVideoPath);
          }
        } catch (_) {
          if (!fs.existsSync(tempVideoPath) && fs.existsSync(tempUnscaledPath)) {
            try { fs.renameSync(tempUnscaledPath, tempVideoPath); } catch (_) {}
          }
        } finally {
          if (fs.existsSync(tempUnscaledPath)) {
            try { fs.unlinkSync(tempUnscaledPath); } catch (_) {}
          }
        }
      }

      return code;
    };

    const addUrlAttempts = (attemptsArr, url, referer, headers = null) => {
      if (!url || !/^https?:\/\//i.test(url)) return;
      if (isYouTubeUrl(url) && ytSplitInfo.active) {
        // Under Split-Tunnel VPN:
        // 1) Try WITH cookies over the VPN route first (VPN datacenter IPs require cookies to pass "not a bot" check)
        // 2) Try WITHOUT cookies over the VPN route (in case cookies are stale / logged out)
        // 3) Fallback WITHOUT cookies over direct ISP/Zapret route
        if (hasCookies) {
          attemptsArr.push({ url, useCookies: true, referer, headers, bypassVpn: false });
        }
        attemptsArr.push({ url, useCookies: false, referer, headers, bypassVpn: false });
        attemptsArr.push({ url, useCookies: false, referer, headers, bypassVpn: true });
        return;
      }
      const preferNoCookie = isVkUrl(url) || isYouTubeUrl(url);
      attemptsArr.push({ url, useCookies: !preferNoCookie && hasCookies, referer, headers, bypassVpn: false });
      if (hasCookies) {
        attemptsArr.push({ url, useCookies: preferNoCookie, referer, headers, bypassVpn: false });
      }
    };

    // Build ordered list of download attempts
    const attempts = [];
    const hasKodikCandidate = Boolean(candidates[0] && isKodikStreamUrl(candidates[0].url));
    const isArchivePage = /archive\.org\/details\//i.test(msg.url || '');
    const isTikTokPage = /tiktok\.com\//i.test(msg.url || '');

    // Fast path for Archive.org fragment cuts: if the browser <video src> is already a direct .mp4 on Archive.org's CDN
    // (e.g. https://dn720301.ca.archive.org/.../video.ia.mp4 for <=480p or video.mp4 for 1080p), use it directly to skip
    // yt-dlp's 15-second collection metadata scrape and HTTP 302 redirect overhead!
    if (isArchivePage && isFragment && msg.videoSrc && /^https?:\/\//i.test(msg.videoSrc)) {
      const isIa480Src = /\.ia\.mp4(\?|$)/i.test(msg.videoSrc);
      if (height <= 480 && isIa480Src) {
        addUrlAttempts(attempts, msg.videoSrc, msg.url);
      } else if (height > 480 && isIa480Src) {
        // Also try replacing .ia.mp4 with .mp4 directly on the resolved Archive CDN node!
        addUrlAttempts(attempts, msg.videoSrc.replace(/\.ia\.mp4(\?|$)/i, '.mp4$1'), msg.url);
      }
    }

    // On TikTok, direct CDN stream URLs from the browser player (videoSrc) bypass TikTok's regional IP block on yt-dlp webpage scraping
    if (isTikTokPage && msg.videoSrc && /^https?:\/\//i.test(msg.videoSrc) && !isAdNetworkUrl(msg.videoSrc)) {
      addUrlAttempts(attempts, msg.videoSrc, msg.url);
    }

    // On Instagram audio/feed pages (e.g. /reels/audio/...), prioritize any canonical /p/<code> or /reel/<code> URL carried in stream referers so yt-dlp downloads BOTH video + audio instead of falling back to a video-only DASH m367 stream!
    if (/instagram\.com/i.test(msg.url || '') && (!/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels)\/[A-Za-z0-9_-]{8,15}(?:\/|\?|$)/i.test(msg.url || '') || /\/reels\/audio\//i.test(msg.url || ''))) {
      for (const cand of candidates) {
        const ref = cand?.referer || '';
        if (/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels)\/[A-Za-z0-9_-]{8,15}(?:\/|\?|$)/i.test(ref) && !/\/reels\/audio\//i.test(ref)) {
          const cleanIgRef = ref.split('?')[0];
          logDebug(`Using canonical Instagram post URL from stream referer for download: ${cleanIgRef}`);
          addUrlAttempts(attempts, cleanIgRef, cleanIgRef);
          break;
        }
      }
    }

    if (isDirectYtDlpSite(msg.url)) {
      addUrlAttempts(attempts, msg.url, msg.url);
    }

    // Try the active <video>'s own direct stream URL before generic tab candidates (unless Kodik resolution switching is active)
    if (!hasKodikCandidate && msg.videoSrc && /^https?:\/\//i.test(msg.videoSrc) && !isAdNetworkUrl(msg.videoSrc) && (!audioOnly ? !isAudioOnlyStreamUrl(msg.videoSrc) : true)) {
      if (isPikabuStreamUrl(msg.videoSrc) && !audioOnly) {
        const pkbUrl = buildPikabuResolutionUrl(msg.videoSrc, height);
        if (pkbUrl !== msg.videoSrc) {
          addUrlAttempts(attempts, pkbUrl, msg.url);
        }
      }
      addUrlAttempts(attempts, msg.videoSrc, msg.url);
    }

    // Add captured stream candidates (with Kodik / Pikabu resolution substitution if applicable)
    const isPinterestPinDownload = /(^|\.)pinterest\.[a-z.]+\/pin\/\d+/i.test(msg.url || '');
    for (const cand of candidates.slice(0, 6)) {
      if (isAdNetworkUrl(cand.url)) continue;
      if (!audioOnly && isAudioOnlyStreamUrl(cand.url)) continue;
      // On open Pinterest pin pages, never fall back to random v1.pinimg.com recommendation streams from tab webRequest
      if (isPinterestPinDownload && /pinimg\.com/i.test(cand.url || '') && !cand.fromActiveVideo) continue;
      const ref = cand.referer || msg.url;
      const hdrs = cand.headers || null;
      if (isKodikStreamUrl(cand.url) && !audioOnly && height <= 1080) {
        const resUrl = buildKodikResolutionUrl(cand.url, height);
        if (resUrl !== cand.url) {
          addUrlAttempts(attempts, resUrl, ref, hdrs);
        }
      } else if (isPikabuStreamUrl(cand.url) && !audioOnly) {
        const pkbUrl = buildPikabuResolutionUrl(cand.url, height);
        if (pkbUrl !== cand.url) {
          addUrlAttempts(attempts, pkbUrl, ref, hdrs);
        }
      }
      addUrlAttempts(attempts, cand.url, ref, hdrs);
    }

    if (hasKodikCandidate && msg.videoSrc && /^https?:\/\//i.test(msg.videoSrc) && !isAdNetworkUrl(msg.videoSrc)) {
      addUrlAttempts(attempts, msg.videoSrc, msg.url);
    }

    if (!isDirectYtDlpSite(msg.url) && !isBareFeedRootUrl(msg.url)) {
      addUrlAttempts(attempts, msg.url, msg.url);
    }

    let exitCode = 1;
    let firstErrorLines = [];
    const triedUrls = new Set();
    for (const att of attempts) {
      if (myGen !== downloadGeneration) return;
      const key = `${att.url}|${att.useCookies}|${Boolean(att.bypassVpn)}`;
      if (triedUrls.has(key)) continue;
      triedUrls.add(key);

      exitCode = await runDownloadAttempt(att.url, att.useCookies, att.referer, att.headers || null, Boolean(att.bypassVpn));
      if (myGen !== downloadGeneration) return;
      if (exitCode === 0 && isValidOutputFile(tempVideoPath)) {
        break;
      }
      if (firstErrorLines.length === 0 && errorLines.length > 0) {
        firstErrorLines = [...errorLines];
      }
    }

    if (myGen !== downloadGeneration) return;

    if (activeTempCookie && fs.existsSync(activeTempCookie)) {
      try { fs.unlinkSync(activeTempCookie); } catch (_) {}
      activeTempCookie = null;
    }

    if (exitCode === 0 && isValidOutputFile(tempVideoPath)) {
      if (activeCrop && myGen === downloadGeneration) {
        const tempUncroppedPath = path.join(workDir, `${stagePrefix}_uncropped.${ext}`);
        try {
          fs.renameSync(tempVideoPath, tempUncroppedPath);
          const cropCode = await runLocalFfmpegCrop(tempUncroppedPath, tempVideoPath, activeCrop);
          if (myGen !== downloadGeneration) return;
          if (cropCode !== 0 || !isValidOutputFile(tempVideoPath)) {
            if (fs.existsSync(tempVideoPath)) {
              try { fs.unlinkSync(tempVideoPath); } catch (_) {}
            }
            fs.renameSync(tempUncroppedPath, tempVideoPath);
          }
        } catch (_) {
          if (!fs.existsSync(tempVideoPath) && fs.existsSync(tempUncroppedPath)) {
            try { fs.renameSync(tempUncroppedPath, tempVideoPath); } catch (_) {}
          }
        } finally {
          if (fs.existsSync(tempUncroppedPath)) {
            try { fs.unlinkSync(tempUncroppedPath); } catch (_) {}
          }
        }
      }

      if (myGen !== downloadGeneration) return;

      try {
        const actualHeight = (!audioOnly && !activeCrop)
          ? await probeVideoQualityTier(ffmpegDir, tempVideoPath)
          : 0;
        if (myGen !== downloadGeneration) return;

        if (useChromeFallback) {
          const downloadUrl = await serveFileForChromeDownload(tempVideoPath, defaultFileName, ext);
          sendMessage({
            requestId,
            type: 'ready_for_chrome_download',
            downloadUrl,
            fileName: defaultFileName,
            requestedHeight: audioOnly ? 0 : height,
            actualHeight: actualHeight || 0,
            cropped: Boolean(activeCrop)
          });
        } else {
          moveFileReplacing(tempVideoPath, chosenSavePath);
          activeTempVideo = null;
          deleteMatchingTempFiles(workDir, stagePrefix);
          activeWorkDir = null;
          activeStagePrefix = null;

          recordDownloadHistory({
            title: msg.title || path.basename(chosenSavePath),
            filePath: chosenSavePath,
            mode: audioOnly ? 'audio' : (isFragment ? 'fragment' : 'full'),
            quality: audioOnly ? 'MP3' : `${actualHeight || height}p`,
            ext
          });

          sendMessage({
            requestId,
            type: 'complete',
            savedFilePath: chosenSavePath,
            fileName: path.basename(chosenSavePath),
            requestedHeight: audioOnly ? 0 : height,
            actualHeight: actualHeight || 0,
            cropped: Boolean(activeCrop)
          });
        }
      } catch (err) {
        cleanupAll();
        sendMessage({
          requestId,
          type: 'error',
          error: `Failed to save final file: ${err.message}`
        });
      }
    } else {
      cleanupAll();
      const finalErrors = firstErrorLines.length > 0 ? firstErrorLines : errorLines;
      let errText = finalErrors.join('\n') || 'Could not download video stream (make sure video playback has started)';
      if (/getaddrinfo failed|Failed to resolve/i.test(errText)) {
        errText = 'System DNS blocked this domain for external apps. Please enable a system-wide VPN or set Windows DNS to 8.8.8.8 / 1.1.1.1.';
      } else if (isYouTubeUrl(msg.url) && /(Read timed out|Connection timed out|HTTPSConnectionPool|UNEXPECTED_EOF_WHILE_READING|SSLError|EOF occurred in violation of protocol|ConnectionResetError|RemoteDisconnected|WinError 10054)/i.test(errText)) {
        errText = 'YouTube connection failed or timed out. Browser proxy extensions or QUIC-only Zapret rules only work inside Chrome — please enable a system-wide VPN or a TCP-compatible Zapret strategy.';
      } else if (/HTTP Error 403:\s*Forbidden/i.test(errText) && /(stravers\.live|userplay\.live|allplay|token_movie=)/i.test(`${msg.url || ''} ${errText}`)) {
        errText = 'This embedded player protects its stream with one-time session tokens (403 Forbidden). Try switching to another player on the page (e.g. Player 1 / Kodik / CVH).';
      }
      sendMessage({
        requestId,
        type: 'error',
        error: errText
      });
    }
  }
}
