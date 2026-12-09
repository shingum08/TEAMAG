// 문서 첨부 → Markdown (MarkItDown 연동). 스위치: 설정 '문서 변환(MarkItDown)' (prefs.markitdown)
// 효과: 팀원이 PDF·Word·Excel·PPT를 도구로 여러 번 열어 보는 대신, 서버가 한 번 글로 바꾼 변환본을 읽는다.
//       무료 체험판(Gemini)은 파일을 열 수 없어서, 변환본 글을 대화에 직접 넣어 준다.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PATHS } from './paths.mjs';

export const DOC_EXT = /\.(pdf|docx|xlsx|xls|pptx|epub)$/i;
const SCRIPT = path.join(PATHS.root, 'tools', 'convert.py');
const WIN = process.platform === 'win32';
let pyCache;
function python() {
  if (pyCache !== undefined) return pyCache;
  const cands = [process.env.TEAMAG_PYTHON && [process.env.TEAMAG_PYTHON], WIN && ['py', '-3'], ['python'], ['python3']].filter(Boolean);
  for (const [cmd, ...pre] of cands) {
    const r = spawnSync(cmd, [...pre, '-c', 'import markitdown'], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    if (r.status === 0) return (pyCache = [cmd, ...pre]);
  }
  return (pyCache = null);
}
export const markitdownReady = () => Boolean(python());

// base: 방 폴더, rel: uploads/... → { path, chars } | null
export function convertDoc(base, rel) {
  if (!DOC_EXT.test(rel)) return null;
  const src = path.join(base, rel);
  const outRel = `${rel}.md`;
  const out = path.join(base, outRel);
  if (fs.existsSync(out)) return { path: outRel.replace(/\\/g, '/'), chars: fs.statSync(out).size };
  const py = python();
  if (!py) return null;
  const r = spawnSync(py[0], [...py.slice(1), SCRIPT, src, out], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (r.status !== 0 || !fs.existsSync(out)) {
    console.warn('[문서 변환] 실패:', rel, String(r.stderr || '').trim().slice(0, 200));
    return null;
  }
  return { path: outRel.replace(/\\/g, '/'), chars: fs.statSync(out).size };
}
