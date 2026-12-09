// zip 첨부를 서버가 미리 풀고 목차를 만든다 (AI 사용량 0)
// 전에는 팀원이 압축 해제·목차 스크립트를 직접 만들고(도구 수십 번), 큰 파일을 통째로 읽었다.
// → uploads/이름.zip 이 오면 work/src_이름/ 에 풀고 work/목차_이름.md 에 파일·크기·함수 위치를 적어 둔다.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAX_ENTRIES = 5000;
const MINI_BYTES = 40 * 1024; // 테스트 모드에서 파일 하나에 남기는 양
const MAX_TOTAL = 300 * 1024 * 1024; // 풀었을 때 합계 300MB까지 (압축 폭탄 방지)
const TEXT_EXT = /\.(m?js|cjs|jsx|tsx?|vue|svelte|html?|css|scss|json|md|txt|py|java|kt|swift|go|rs|rb|php|c|cc|cpp|h|hpp|cs|sh|bat|ps1|ya?ml|toml|xml|svg|csv|sql|ini|env\.example|webmanifest)$/i;
// 확장자가 없거나 _·.로 시작하는 배포·보안 설정 파일 (_headers, _redirects 등)도 텍스트로 본다
export const CONFIG_NAME = /(^|\/)(_headers|_redirects|_routes\.json|wrangler\.(toml|jsonc?)|netlify\.toml|vercel\.json|firebase\.json|\.htaccess|robots\.txt|manifest\.json|[\w.-]*\.webmanifest|package\.json|\.env\.example|Dockerfile|Procfile|CNAME|_config\.yml)$/i;
export function isTextFile(rel, data) {
  if (TEXT_EXT.test(rel) || CONFIG_NAME.test(rel)) return true;
  const name = rel.split('/').pop();
  if (/\.[A-Za-z0-9]{1,6}$/.test(name) || !data || data.length > 64 * 1024) return false;
  return !data.subarray(0, 4096).includes(0); // 확장자 없는 작은 파일: NUL 바이트가 없으면 텍스트
}
export const SKIP_DIR = /(^|\/)(node_modules|\.git|__MACOSX|dist|build|\.next|\.cache)\//;

function decodeName(buf, utf8) {
  if (utf8) return buf.toString('utf8');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('euc-kr').decode(buf); // 한국어 Windows에서 만든 zip
    } catch {
      return buf.toString('latin1');
    }
  }
}

// zip 안의 파일 목록과 내용을 꺼낸다 (저장·deflate만. zip64·암호는 건너뜀)
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip 형식이 아닙니다');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new Error(`파일이 너무 많습니다 (${count}개)`);
  const out = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = decodeName(buf.subarray(p + 46, p + 46 + nlen), flags & 0x800).replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/') || flags & 1 || csize === 0xffffffff) continue;
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    total += usize;
    if (total > MAX_TOTAL) throw new Error('압축을 풀면 너무 큽니다');
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) + 1024 });
    else continue;
    out.push({ name, data });
  }
  return out;
}

const safeRel = (name) => {
  const parts = name.split('/').filter((x) => x && x !== '.' && x !== '..');
  return parts.length ? parts.join('/') : null;
};

// 큰 텍스트 파일의 위치 목차 (함수·제목·구역)
function indexOf(rel, text) {
  const lines = text.split('\n');
  const avg = text.length / Math.max(lines.length, 1);
  const marks = [];
  const add = (i, label) => { if (marks.length < 160) marks.push(`  - ${i + 1}: ${label.slice(0, 90)}`); };
  const isHtml = /\.html?$/i.test(rel);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length > 4000) continue;
    let m;
    if ((m = l.match(/^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)\s*\(/))) add(i, `function ${m[1]}`);
    else if ((m = l.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/))) add(i, `${m[1]} =`);
    else if ((m = l.match(/^\s*(?:export\s+)?class\s+([\w$]+)/))) add(i, `class ${m[1]}`);
    else if (/^\s*\/\/\s*[=─━#*-]{3,}/.test(l) || /^\s*\/\*\s*[=─━#*-]{3,}/.test(l)) add(i, `구역 ${l.replace(/[\/*=─━#-]+/g, ' ').trim()}`);
    if (isHtml) {
      if ((m = l.match(/<title>([^<]*)/i))) add(i, `<title> ${m[1]}`);
      else if ((m = l.match(/<h([1-3])[^>]*>([^<]{1,80})/i))) add(i, `<h${m[1]}> ${m[2].trim()}`);
      else if ((m = l.match(/<(section|main|nav|header|footer|dialog|form)\b[^>]*?(?:id|class)="([^"]{1,40})"/i))) add(i, `<${m[1]} ${m[2]}>`);
      else if (/<script\b/i.test(l)) add(i, '<script> 시작');
      else if (/<style\b/i.test(l)) add(i, '<style> 시작');
    }
  }
  return { lines: lines.length, minified: avg > 400, marks };
}

// uploads/이름.zip → work/src_이름/ (이미 풀었으면 그대로). 결과: { dir, outline } 상대 경로
// HTML에서 사람이 읽는 글만 꺼낸다 (스크립트·스타일 제거)
function htmlText(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/button|\/a)[^>]*>/gi, '\n')
    .replace(/<h([1-6])[^>]*>/gi, (m, n) => `\n${'#'.repeat(Math.min(Number(n) + 1, 6))} `)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 1)
    .join('\n');
}

// 팀 공용 자료 (AI 사용량 0): 팀원마다 같은 원본을 따로 읽지 않도록 서버가 한 번 정리해 둔다
function writeDigests(base, dirRel, files, stem) {
  const out = [];
  const cap = (t, n) => (t.length > n ? `${t.slice(0, n)}\n…(이후 생략 — 원본에서 Grep으로 찾는다)` : t);
  const htmls = files.filter((f) => /\.html?$/i.test(f.rel));
  // ① 화면 문구: 사용자에게 보이는 글
  const screen = htmls.filter((f) => !/(terms|privacy|refund|licen|policy|약관|개인정보|환불)/i.test(f.rel));
  if (screen.length) {
    const body = screen.map((f) => `## ${f.rel}\n\n${cap(htmlText(f.data.toString('utf8')), 12000)}`).join('\n\n');
    out.push([`자료_화면문구_${stem}.md`, `# 화면 문구 (서버가 HTML에서 글만 뽑음)\n원본: ${dirRel}/\n\n${cap(body, 40000)}\n`]);
  }
  // ② 약관·정책 본문
  const rank = (r) => (/licen/i.test(r) ? 1 : 0);
  const policy = htmls.filter((f) => /(terms|privacy|refund|licen|policy|약관|개인정보|환불)/i.test(f.rel)).sort((a, b) => rank(a.rel) - rank(b.rel));
  if (policy.length) {
    const body = policy.map((f) => `## ${f.rel}\n\n${cap(htmlText(f.data.toString('utf8')), /licen/i.test(f.rel) ? 5000 : 20000)}`).join('\n\n');
    out.push([`자료_약관_${stem}.md`, `# 약관·정책 본문 (서버가 HTML에서 글만 뽑음)\n원본: ${dirRel}/\n\n${cap(body, 60000)}\n`]);
  }
  // ③ 요금·결제·한도 관련 줄 (위치 포함)
  const money = [];
  const re = /(₩|\d[\d,]*\s*원(?![가-힣])|요금|가격|구독|결제|환불|무료|유료|프리미엄|\b(premium|pricing|prices?|plans?|subscriptions?|checkout|trial|quota|toss|stripe|paddle|billing)\b)/i;
  for (const f of files) {
    if (!isTextFile(f.rel, f.data) || money.length >= 300) continue;
    const lines = f.data.toString('utf8').split('\n');
    for (let i = 0; i < lines.length && money.length < 300; i++) {
      const l = lines[i];
      if (l.length > 600 || !re.test(l)) continue;
      money.push(`- ${f.rel}:${i + 1}  ${l.trim().slice(0, 200)}`);
    }
  }
  if (money.length) out.push([`자료_요금_${stem}.md`, `# 요금·결제·한도 관련 줄 (파일:줄)\n원본: ${dirRel}/ — 300줄까지\n\n${money.join('\n')}\n`]);
  for (const [name, text] of out) fs.writeFileSync(path.join(base, 'work', name), text, 'utf8');
  return out.map(([name]) => `work/${name}`);
}

export function ensureUnzipped(base, relZip, { mini = false } = {}) {
  if (!/\.zip$/i.test(relZip)) return null;
  const abs = path.join(base, relZip);
  if (!fs.existsSync(abs)) return null;
  const stem = path.basename(relZip).replace(/\.zip$/i, '').replace(/^\d{8}-\d{6}_/, '').replace(/[^\w가-힣.-]+/g, '_').slice(0, 60) || 'zip';
  const tag = mini ? `mini_${stem}` : stem;
  const dirRel = `work/src_${tag}`;
  const outlineRel = `work/목차_${tag}.md`;
  const digestsOf = () => fs.readdirSync(path.join(base, 'work')).filter((n) => n.startsWith('자료_') && n.endsWith(`_${tag}.md`)).map((n) => `work/${n}`);
  if (fs.existsSync(path.join(base, outlineRel))) return { dir: dirRel, outline: outlineRel, digests: digestsOf(), mini };
  const entries = readZip(fs.readFileSync(abs));
  const dirAbs = path.join(base, dirRel);
  const files = [];
  for (const e of entries) {
    const rel = safeRel(e.name);
    if (!rel || SKIP_DIR.test(`${rel}/`) || SKIP_DIR.test(rel)) continue;
    const to = path.join(dirAbs, rel);
    if (!to.startsWith(dirAbs + path.sep)) continue;
    // 테스트 모드: 텍스트 파일은 앞부분 40KB만 (줄 단위로 자름) — 같은 구조로 읽는 양을 줄여 반복 테스트
    let data = e.data;
    if (mini && TEXT_EXT.test(rel) && data.length > MINI_BYTES) {
      const t = data.toString('utf8');
      const cut = t.lastIndexOf('\n', MINI_BYTES);
      data = Buffer.from(`${t.slice(0, cut > 0 ? cut : MINI_BYTES)}\n/* …(테스트 모드: 이후 생략) */\n`, 'utf8');
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data);
    files.push({ rel, size: data.length, data });
  }
  return outlineFromFiles(base, dirRel, files, { title: path.basename(relZip), tag, outlineRel, how: '서버가 압축을 풀어', mini });
}

// 파일 목록 → 목차(work/목차_*.md) + 공용 자료(work/자료_*.md). zip과 GitHub 원본(v1.1)이 함께 쓴다.
export function outlineFromFiles(base, dirRel, files, { title, tag, outlineRel = `work/목차_${tag}.md`, how = '서버가', mini = false }) {
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
  const out = [
    `# 목차: ${title}`,
    '',
    `${how} \`${dirRel}/\` 에 두었다 (파일 ${files.length}개, 합계 ${kb(files.reduce((s, f) => s + f.size, 0))}). 다시 받지 않는다.`,
    '100KB가 넘는 파일은 통째로 읽을 수 없다. 아래 줄 번호를 보고 Grep으로 확인한 뒤 Read에 offset·limit(400줄 이하)을 붙여 필요한 곳만 읽는다.',
    '',
    '## 파일',
    '',
    '| 파일 | 크기 | 줄 |',
    '|---|---|---|',
  ];
  const big = [];
  for (const f of files) {
    const text = isTextFile(f.rel, f.data) ? f.data.toString('utf8') : null;
    const info = text != null ? indexOf(f.rel, text) : null;
    out.push(`| ${f.rel} | ${kb(f.size)} | ${info ? info.lines.toLocaleString() + (info.minified ? ' (한 줄이 매우 김)' : '') : '-'} |`);
    if (info && f.size > 30 * 1024 && info.marks.length) big.push({ f, info });
  }
  if (big.length) {
    out.push('', '## 큰 파일 안의 위치 (줄 번호: 이름)', '');
    for (const { f, info } of big) {
      out.push(`### ${f.rel} (${kb(f.size)}, ${info.lines.toLocaleString()}줄)`);
      if (info.minified) out.push('  - 한 줄이 매우 긴 파일이다. 줄 번호보다 Grep으로 찾는다.');
      out.push(...info.marks);
      if (info.marks.length >= 160) out.push('  - …(이후 생략, Grep으로 찾는다)');
      out.push('');
    }
  }
  let md = out.join('\n');
  if (md.length > 40000) md = `${md.slice(0, 40000)}\n…(목차가 길어 이후 생략. Grep으로 찾는다)\n`;
  fs.writeFileSync(path.join(base, outlineRel), md, 'utf8');
  const digests = writeDigests(base, dirRel, files, tag);
  return { dir: dirRel, outline: outlineRel, digests, mini };
}
