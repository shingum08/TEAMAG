// 파일 가드: 팀원 작업 전후로 파일 해시를 비교해, 허용 목록 밖에서 바뀐 파일을 되돌린다.
// 프롬프트를 어긴 결과(남의 파일 덮어쓰기, 다른 이름으로 저장, 대안 파일 남발)를 재시도 없이 잡는다.
// 범위(scope)는 방 폴더 기준 상대 폴더 목록. 2MB가 넘는 파일과 .snap 폴더는 보지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const MAX_BYTES = 2 * 1024 * 1024;
const toPosix = (p) => p.split(path.sep).join('/');

function walk(rootDir, relDir, out) {
  const abs = path.join(rootDir, relDir);
  let entries = [];
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const rel = toPosix(path.join(relDir, e.name));
    if (e.name === '.snap') continue;
    if (e.isDirectory()) walk(rootDir, rel, out);
    else if (e.isFile()) out.push(rel);
  }
}

// { tag, files: { rel: sha1 }, at, store }
export function snapshot(rootDir, tag, { scope = ['.'], store = null } = {}) {
  const rels = [];
  for (const d of scope) walk(rootDir, d, rels);
  const files = {};
  for (const rel of rels) {
    const abs = path.join(rootDir, rel);
    try {
      const st = fs.statSync(abs);
      if (st.size > MAX_BYTES) continue;
      const buf = fs.readFileSync(abs);
      files[rel] = createHash('sha1').update(buf).digest('hex');
      if (store) {
        const copy = path.join(store, tag, rel);
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        fs.writeFileSync(copy, buf);
      }
    } catch {
      /* 읽는 중 사라진 파일은 건너뛴다 */
    }
  }
  return { tag, files, at: new Date().toISOString(), store, scope };
}

export function diff(before, after) {
  const added = [];
  const changed = [];
  const removed = [];
  for (const [rel, h] of Object.entries(after.files)) {
    if (!(rel in before.files)) added.push(rel);
    else if (before.files[rel] !== h) changed.push(rel);
  }
  for (const rel of Object.keys(before.files)) if (!(rel in after.files)) removed.push(rel);
  return { added, changed, removed };
}

// 스냅샷 시점으로 되돌린다: 있던 파일은 복사본으로, 없던 파일은 지운다.
export function restore(rootDir, snap, rels) {
  const done = [];
  for (const rel of rels) {
    const abs = path.join(rootDir, rel);
    try {
      if (rel in snap.files) {
        if (!snap.store) continue;
        const copy = path.join(snap.store, snap.tag, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.copyFileSync(copy, abs);
      } else {
        fs.rmSync(abs, { force: true });
      }
      done.push(rel);
    } catch {
      /* 되돌리기 실패는 기록만 */
    }
  }
  return done;
}

const allowed = (rel, allow) => allow.some((a) => rel === a || (a.endsWith('/') && rel.startsWith(a)));

// run() 전후를 비교해 허용 밖 변경을 되돌린다. 반환 { res, violations: [{rel, action}], ok }
export async function guardTask(rootDir, { allow = [], tag, run, scope = ['.'], store, log = console.log }) {
  const before = snapshot(rootDir, tag, { scope, store });
  const res = await run();
  const after = snapshot(rootDir, `${tag}-after`, { scope });
  const d = diff(before, after);
  const bad = [...d.added, ...d.changed, ...d.removed].filter((rel) => !allowed(rel, allow));
  const restored = restore(rootDir, before, bad);
  for (const rel of restored) log(`GUARD ${tag}: 허용 밖 수정 ${rel} → 되돌림`);
  return { res, violations: restored.map((rel) => ({ rel, action: 'restored' })), ok: restored.length === 0, before };
}
