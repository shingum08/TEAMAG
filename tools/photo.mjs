// 사진 찾기 (v1.2) — Openverse(워드프레스가 운영하는 공개 라이선스 미디어 검색)에서 상업적으로 쓸 수 있는 사진을 찾아 내려받는다.
// 키가 필요 없다(익명 사용은 횟수 제한이 작다). 출처 표기가 필요한 사진(CC BY)은 출처 파일에 저자·라이선스를 함께 적는다.
//
// 사용법: node tools/photo.mjs "<검색어(영어가 잘 찾음)>" <저장 폴더> [개수=3] [cc0|by]
//   예) node tools/photo.mjs "jazz club neon night" work/photos 4
//       node tools/photo.mjs "vintage paper texture" work/photos 2 cc0   ← 출처 표기 없이 쓸 수 있는 것만
// 결과: <저장 폴더>/<검색어>_1.jpg … + <저장 폴더>/출처.md (사진마다 제목·저자·라이선스·원본 주소)
import fs from 'node:fs';
import path from 'node:path';

const [query, outArg, nArg, licArg] = process.argv.slice(2);
if (!query || !outArg) {
  console.error('사용법: node tools/photo.mjs "<검색어>" <저장 폴더> [개수=3] [cc0|by]');
  process.exit(2);
}
const n = Math.min(Math.max(parseInt(nArg, 10) || 3, 1), 8);
// 상업적 사용·수정이 되는 것만: cc0·pdm(퍼블릭 도메인), by(출처 표기). NC·ND·SA는 뺀다
const licenses = licArg === 'cc0' ? 'cc0,pdm' : 'cc0,pdm,by';
if (path.isAbsolute(outArg) || outArg.split(/[\\/]/).includes('..')) {
  console.error('저장 폴더는 방 폴더 안의 상대 경로로 적으세요 (예: work/photos).');
  process.exit(2);
}
const out = path.resolve(outArg);
fs.mkdirSync(out, { recursive: true });
const stem = query.replace(/[^\w가-힣]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'photo';

const api = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&license=${licenses}&page_size=${Math.min(20, n * 3)}&mature=false`;
let res;
try {
  res = await fetch(api, { headers: { 'User-Agent': 'TEAMAG/1.2 (https://github.com/shingum08/TEAMAG)' } });
} catch (err) {
  console.error(`사진 검색에 연결하지 못했습니다: ${err.message}`);
  process.exit(1);
}
if (res.status === 429) {
  console.error('사진 검색 횟수 제한에 걸렸습니다(익명 사용). 잠시 뒤 다시 하거나, 검색어를 줄여 한 번에 찾으세요. Canva 이미지 생성을 써도 됩니다.');
  process.exit(1);
}
if (!res.ok) {
  console.error(`사진 검색 오류 ${res.status}`);
  process.exit(1);
}
const data = await res.json();
const kind = (r) => String(r.filetype || (r.url.match(/\.(jpe?g|png|webp)(\?|$)/i) || [])[1] || '').toLowerCase().replace('jpeg', 'jpg');
const items = (data.results || []).filter((r) => r.url && /^(jpg|png|webp)$/.test(kind(r)) && ((r.width || 0) >= 600 || !r.width));
const saved = [];
for (const r of items) {
  if (saved.length >= n) break;
  try {
    const img = await fetch(r.url, { headers: { 'User-Agent': 'TEAMAG/1.2' } });
    if (!img.ok) continue;
    const buf = Buffer.from(await img.arrayBuffer());
    if (buf.length > 12 * 1024 * 1024 || buf.length < 8000) continue;
    const ext = `.${kind(r)}`;
    const file = path.join(out, `${stem}_${saved.length + 1}${ext}`);
    fs.writeFileSync(file, buf);
    saved.push({ file, r });
  } catch {
    /* 다음 사진 */
  }
}
if (!saved.length) {
  console.error(`"${query}"로 쓸 만한 사진을 찾지 못했습니다. 더 일반적인 영어 검색어로 다시 하거나 Canva 이미지 생성을 쓰세요.`);
  process.exit(1);
}
const credit = path.join(out, '출처.md');
const lines = saved.map(({ file, r }) => {
  const lic = `${String(r.license || '').toUpperCase()}${r.license_version ? ` ${r.license_version}` : ''}`;
  const need = /^(cc0|pdm)$/i.test(r.license) ? '출처 표기 필요 없음' : '출처 표기 필요';
  return `- ${path.basename(file)} — "${r.title || '제목 없음'}" · ${r.creator || '작자 미상'} · ${lic} (${need}) · ${r.foreign_landing_url || r.url}`;
});
fs.appendFileSync(credit, `${fs.existsSync(credit) ? '' : '# 사진 출처 (Openverse)\n\n'}${lines.join('\n')}\n`, 'utf8');
for (const { file, r } of saved) console.log(`저장: ${file} (${r.width}x${r.height}, ${String(r.license).toUpperCase()})`);
console.log(`출처: ${credit} — CC BY 사진을 쓰면 화면 아래나 정보 페이지에 출처를 적으세요. Read로 사진을 열어 보고 고르세요.`);
