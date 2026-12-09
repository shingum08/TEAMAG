// 설치형 웹앱 지원: PC 켜면 자동 시작, 설치판 zip 만들기
// - 자동 시작: Windows 시작프로그램 폴더에 "Team AG (자동 시작).lnk" (TeamAG.vbs /background → 창 없이 서버만 켬)
// - 설치판: 코드·실행 파일만 묶은 zip (data·logs·workspace·node_modules·직접 만든 팀원은 넣지 않는다)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { PATHS } from './paths.mjs';

const LNK_NAME = 'Team AG (자동 시작).lnk';
function startupDir() {
  if (process.platform !== 'win32' || !process.env.APPDATA) return null;
  return path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

export function autostartState() {
  const dir = startupDir();
  if (!dir) return { supported: false, on: false };
  return { supported: true, on: fs.existsSync(path.join(dir, LNK_NAME)) };
}

export function setAutostart(on) {
  const dir = startupDir();
  if (!dir) return Promise.reject(Object.assign(new Error('Windows에서만 쓸 수 있습니다.'), { status: 400 }));
  const lnk = path.join(dir, LNK_NAME);
  if (!on) {
    try { fs.unlinkSync(lnk); } catch {}
    return Promise.resolve(autostartState());
  }
  const root = PATHS.root;
  const ps = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$s = $ws.CreateShortcut(${JSON.stringify(lnk)})`,
    "$s.TargetPath = 'wscript.exe'",
    `$s.Arguments = '"' + ${JSON.stringify(path.join(root, 'TeamAG.vbs'))} + '" /background'`,
    `$s.WorkingDirectory = ${JSON.stringify(root)}`,
    `$s.IconLocation = ${JSON.stringify(path.join(root, 'web', 'teamag.ico'))}`,
    "$s.Description = 'Team AG를 창 없이 켭니다'",
    '$s.Save()',
  ].join('; ');
  return new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { windowsHide: true }, (err) => {
      if (err) reject(Object.assign(new Error('자동 시작을 켜지 못했습니다.'), { status: 500 }));
      else resolve(autostartState());
    });
  });
}

// ---------- 설치판 zip ----------
const INCLUDE_DIRS = ['server', 'web', 'library', 'personas', 'scripts', 'tools', 'config'];
const SKIP = /(^|\/)(node_modules|\.git|data|logs|workspace|custom|bench-fixtures)(\/|$)/;

function listFiles(root) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (SKIP.test(r)) continue;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  for (const d of INCLUDE_DIRS) if (fs.existsSync(path.join(root, d))) walk(d);
  for (const f of fs.readdirSync(root)) {
    if (/\.(bat|vbs|md)$/i.test(f) || ['package.json', 'package-lock.json'].includes(f)) out.push(f);
  }
  return out;
}

// 표준 zip (deflate, UTF-8 파일 이름)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zipBuffers(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cenBuf, end]);
}

export function packageVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(PATHS.root, 'package.json'), 'utf8')).version || '0.0.0'; } catch { return '0.0.0'; }
}

// 설치판 zip을 만든다. 압축을 풀면 "TeamAG/" 폴더 하나가 나온다.
export function buildPackage(root = PATHS.root) {
  const files = listFiles(root);
  const entries = files.map((rel) => ({ name: `TeamAG/${rel}`, data: fs.readFileSync(path.join(root, rel)) }));
  return { buffer: zipBuffers(entries), count: files.length, version: packageVersion() };
}
