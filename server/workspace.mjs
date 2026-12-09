// 작업 폴더(workspace) 도우미. 방마다 workspace 안에 프로젝트 폴더가 하나씩 있다.
//   workspace/<방 폴더>/uploads  ← 사용자가 보낸 첨부 파일
//   workspace/<방 폴더>/outputs  ← 팀원이 만든 결과물
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './paths.mjs';

export const UPLOADS_DIR = 'uploads';
export const OUTPUTS_DIR = 'outputs';

const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

export function roomDir(room) {
  return path.join(PATHS.workspace, room.folder);
}

export function ensureRoomDir(room) {
  const base = roomDir(room);
  for (const dir of [UPLOADS_DIR, OUTPUTS_DIR]) fs.mkdirSync(path.join(base, dir), { recursive: true });
  return base;
}

// p가 base 폴더 안인지 확인한다. 상대 경로는 base 기준으로 본다.
export function insideDir(base, p) {
  if (!p) return true;
  const resolved = path.resolve(base, String(p));
  const rel = path.relative(norm(base), norm(resolved));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function resolveInDir(base, relPath) {
  const resolved = path.resolve(base, relPath);
  return insideDir(base, resolved) ? resolved : null;
}

export function toRel(base, full) {
  return path.relative(base, full).split(path.sep).join('/');
}

function safeFileName(name) {
  const base = path.basename(String(name || 'file'));
  const cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').replace(/^\.+/, '').trim();
  return (cleaned || 'file').slice(0, 100);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function saveUpload(base, originalName, buffer) {
  fs.mkdirSync(path.join(base, UPLOADS_DIR), { recursive: true });
  const name = safeFileName(originalName);
  const fileName = `${stamp()}_${name}`;
  fs.writeFileSync(path.join(base, UPLOADS_DIR, fileName), buffer);
  return { path: `${UPLOADS_DIR}/${fileName}`, name, size: buffer.length };
}

// since(ms) 이후에 만들어지거나 바뀐 파일 (uploads 제외)
export function changedFilesSince(base, sinceMs, { maxFiles = 50, maxDepth = 5 } = {}) {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth || out.length >= maxFiles) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= maxFiles) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if ((depth === 0 && e.name === UPLOADS_DIR) || ['node_modules', '.git', '.claude', '__pycache__', '.venv'].includes(e.name)) continue;
        walk(full, depth + 1);
      } else if (e.isFile()) {
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs >= sinceMs - 1000) out.push({ path: toRel(base, full), size: st.size });
        } catch {
          /* 무시 */
        }
      }
    }
  };
  walk(base, 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function fileInfo(base, rel) {
  const full = resolveInDir(base, rel);
  if (!full) return null;
  try {
    const st = fs.statSync(full);
    return st.isFile() ? { path: toRel(base, full), size: st.size } : null;
  } catch {
    return null;
  }
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/plain; charset=utf-8',
  '.mjs': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.css': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.srt': 'text/plain; charset=utf-8',
};

export function contentTypeFor(filePath) {
  return TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}
