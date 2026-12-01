// Canva에서 내보낸 파일(PNG·JPG·PDF·MP4·GIF·PPTX)을 방 폴더로 내려받는다.
// 사용법: node tools/fetch.mjs <https://...canva.com/... 주소> <저장 경로>
// 안전장치: canva.com(과 하위 도메인) 주소만, 현재 폴더(방 폴더) 안에만, 허용한 확장자만, 200MB까지.
import fs from 'node:fs';
import path from 'node:path';

const [url, out] = process.argv.slice(2);
const fail = (msg) => {
  console.error(`실패: ${msg}`);
  process.exit(1);
};
if (!url || !out) fail('사용법: node tools/fetch.mjs <Canva 내보내기 주소> <저장 경로>');

let u;
try {
  u = new URL(url);
} catch {
  fail('주소 형식이 올바르지 않습니다.');
}
const host = u.hostname.toLowerCase();
const okHost = /(^|\.)canva\.(com|cn)$/.test(host) || /(^|\.)canva-export[\w-]*\.s3[\w.-]*\.amazonaws\.com$/.test(host);
if (u.protocol !== 'https:' || !okHost) fail(`Canva 주소만 내려받을 수 있습니다 (${host}).`);

const target = path.resolve(process.cwd(), out);
const root = path.resolve(process.cwd());
if (!target.startsWith(root + path.sep)) fail('방 폴더 안에만 저장할 수 있습니다.');
const ext = path.extname(target).toLowerCase();
if (!['.png', '.jpg', '.jpeg', '.pdf', '.mp4', '.gif', '.pptx', '.webp'].includes(ext)) fail(`허용하지 않는 파일 형식입니다 (${ext}).`);

const res = await fetch(u, { redirect: 'follow' });
if (!res.ok) fail(`내려받기 오류 ${res.status}`);
const finalHost = new URL(res.url).hostname.toLowerCase();
if (!/(^|\.)canva\.(com|cn)$/.test(finalHost) && !/amazonaws\.com$/.test(finalHost)) fail(`예상하지 못한 주소로 이동했습니다 (${finalHost}).`);
const buf = Buffer.from(await res.arrayBuffer());
if (buf.length > 200 * 1024 * 1024) fail('파일이 200MB보다 큽니다.');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, buf);
console.log(`저장: ${path.relative(root, target)} (${Math.round(buf.length / 1024)}KB)`);
