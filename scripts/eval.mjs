// 결과 자동 채점 (promptfoo 방식, AI 사용 0)
//   node scripts/eval.mjs review <검토 결과.md>   → jazz 검토 정답지로 채점
//   node scripts/eval.mjs qa <답변 텍스트 파일>     → 설명서 질문 정답지로 채점
// 결과: 점수(100점)와 항목별 맞음/틀림. 다른 스크립트에서 import { scoreReview, scoreQA } 로 쓸 수 있다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 정답지: 공개해도 되는 것은 eval/, 비공개 프로그램의 약점이 담긴 것은 data/eval/ (GitHub에 올라가지 않는다)
const load = (f) => {
  for (const dir of [path.join(ROOT, 'data', 'eval'), path.join(ROOT, 'eval')]) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  throw new Error(`정답지 ${f}가 없습니다 (data/eval/ 또는 eval/).`);
};
const re = (s) => new RegExp(s, 'i');
const allMatch = (text, groups) => groups.every((alts) => alts.some((a) => re(a).test(text)));
// 한 항목이 여러 줄(문제·근거·개선안)에 걸쳐 쓰이므로, 7줄 창 안에서 모든 조건이 맞으면 찾은 것으로 본다
const WIN = 7;
function windows(text) {
  const lines = String(text).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) out.push({ i, text: lines.slice(i, i + WIN).join('\n'), around: lines.slice(Math.max(0, i - 2), i + WIN).join('\n') });
  return out;
}

export function scoreReview(text) {
  const key = load('jazz_review_key.json');
  const hedge = re(key.hedge);
  const gap = /못\s*했|못\s*함|공백|아무도|빠져|없습니다|확인\s*못/;
  const t = String(text);
  const ws = windows(t);
  const found = (groups) => ws.filter((w) => groups[0].some((a) => re(a).test(w.text.split('\n')[0])) && allMatch(w.text, groups));
  const hits = key.hits.map((h) => ({ id: h.id, label: h.label, ok: found(h.all).length > 0 }));
  const bonus = key.bonus.map((b) => {
    const ok = found(b.all).some((w) => !gap.test(w.text.split('\n')[0])) && !(b.not && re(b.not).test(t));
    return { id: b.id, label: b.label, ok };
  });
  const wrong = key.wrong.map((w) => {
    const m = found(w.all);
    return { id: w.id, label: w.label, mentioned: m.length > 0, asserted: m.some((x) => !hedge.test(x.around)) };
  });
  const structure = { split: /확인됨/.test(t) && /확인\s*필요/.test(t), preflight: /출시\s*전\s*점검/.test(t), p0: /P0/.test(t) };
  const hitPts = (hits.filter((h) => h.ok).length / hits.length) * 60;
  const bonusPts = bonus.filter((b) => b.ok).length * 10;
  const structPts = (structure.split ? 5 : 0) + (structure.preflight ? 3 : 0) + (structure.p0 ? 2 : 0);
  const wrongAsserted = wrong.filter((w) => w.asserted).length;
  const accuracyPts = Math.max(0, 10 - wrongAsserted * 2.5);
  const score = Math.round(hitPts + bonusPts + structPts + accuracyPts);
  return { score, hitRate: `${hits.filter((h) => h.ok).length}/${hits.length}`, wrongAsserted, wrongMentioned: wrong.filter((w) => w.mentioned).length, hits, bonus, wrong, structure, parts: { hits: Math.round(hitPts), bonus: bonusPts, structure: structPts, accuracy: accuracyPts } };
}

export function scoreQA(text) {
  const key = load('guide_qa_key.json');
  const t = String(text);
  const answerOf = (q) => {
    const m = t.match(new RegExp(`A\\s*${q}\\s*[:：.)]\\s*([^\\n]*)`, 'i')) || t.match(new RegExp(`Q\\s*${q}\\b[^\\n]*\\n\\s*[-*]?\\s*([^\\n]+)`, 'i'));
    return m ? m[1] : '';
  };
  const items = key.answers.map((a) => {
    const ans = answerOf(a.q);
    const n = a.any.filter((x) => re(x).test(ans)).length;
    return { q: a.q, label: a.label, answer: ans.slice(0, 120), ok: a.count ? n >= a.count : n > 0 };
  });
  return { score: items.filter((i) => i.ok).length * 10, correct: `${items.filter((i) => i.ok).length}/${items.length}`, items };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [mode, file] = process.argv.slice(2);
  if (!mode || !file) { console.log('사용법: node scripts/eval.mjs review|qa <파일>'); process.exit(2); }
  const text = fs.readFileSync(file, 'utf8');
  const r = mode === 'qa' ? scoreQA(text) : scoreReview(text);
  console.log(JSON.stringify(r, null, 2));
}
