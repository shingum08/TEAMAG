// 영상 도구: 팀원이 영상을 보고(분석), 자르고, 자막·배경음을 넣어 릴스로 만든다.
// 필요한 것: FFmpeg (자르기·합치기), Python + faster-whisper (자막). 15_영상도구_설치.bat이 설치한다.
//
// 사용법: node tools/video.mjs <명령> ...
//   check                                         설치 상태 확인
//   analyze  <영상> <저장 폴더>                    장면 모음 그림 + 대본 + 분석.md (릴스 분석용)
//   subtitle <영상> <저장할 .srt> [모델]            음성을 받아 적어 자막 파일 만들기
//   cut      <영상> <저장.mp4> [최소무음초=0.6]      말 없는 구간 잘라내기
//   burn     <영상> <자막.srt> <저장.mp4> [위치]     자막을 화면에 입히기 (위치: 안전구역|아래|가운데)
//   music    <영상> <배경음> <저장.mp4> [볼륨=0.18]   배경음 깔기 (말할 때는 자동으로 작아짐)
//   vertical <영상> <저장.mp4>                       세로 1080x1920으로 (남는 곳은 흐린 배경)
//   reels    <영상> <저장.mp4> [배경음]              무음 컷 → 자막 → (배경음) → 세로 영상까지 한 번에
//
// 저장 위치는 지금 작업 폴더(방 폴더) 안이어야 한다. 원본은 고치지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
// winget으로 설치한 FFmpeg는 PATH에 늦게 잡힐 수 있어 바로가기 폴더도 찾아본다
const WINGET_LINKS = WIN && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links') : '';
const findBin = (name, env) => process.env[env] || (WINGET_LINKS && fs.existsSync(path.join(WINGET_LINKS, `${name}.exe`)) ? path.join(WINGET_LINKS, `${name}.exe`) : name);
const FFMPEG = findBin('ffmpeg', 'TEAMAG_FFMPEG');
const FFPROBE = findBin('ffprobe', 'TEAMAG_FFPROBE');
const ENCODE = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart'];
const FONT = process.env.TEAMAG_SUB_FONT || (WIN ? 'Malgun Gothic' : process.platform === 'darwin' ? 'Apple SD Gothic Neo' : 'Noto Sans CJK KR');

function fail(msg) {
  console.error(`[실패] ${msg}`);
  process.exit(1);
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts });
  if (r.error) return { ok: false, out: '', err: String(r.error.message || r.error) };
  return { ok: r.status === 0, out: r.stdout || '', err: r.stderr || '' };
}
function ff(args, what) {
  const r = run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  if (!r.ok) fail(`${what}: ${r.err.trim().split('\n').slice(-3).join(' / ') || 'FFmpeg 오류'}`);
  return r;
}

// ---- 경로 ----
function input(p) {
  const full = path.resolve(String(p || ''));
  if (!p || !fs.existsSync(full) || !fs.statSync(full).isFile()) fail(`파일을 찾을 수 없습니다: ${p}`);
  return full;
}
function output(p, inputs = []) {
  if (!p) fail('저장할 경로가 필요합니다.');
  const full = path.resolve(String(p));
  const base = path.resolve(process.cwd());
  const rel = path.relative(base, full);
  if (!internalTemp && (rel.startsWith('..') || path.isAbsolute(rel))) fail(`작업 폴더 안에만 저장할 수 있습니다: ${p}`);
  if (inputs.includes(full)) fail('원본과 같은 파일에는 저장할 수 없습니다. 다른 이름을 쓰세요.');
  fs.mkdirSync(path.dirname(full), { recursive: true });
  return full;
}
let internalTemp = false; // reels가 중간 파일을 임시 폴더에 쓸 때만 켠다
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'teamag-video-'));
const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// ---- 정보 ----
function probe(file) {
  const r = run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate', '-of', 'json', file]);
  if (!r.ok) fail(`영상 정보를 읽지 못했습니다 (${r.err.trim() || 'ffprobe 없음'})`);
  const j = JSON.parse(r.out || '{}');
  const v = (j.streams || []).find((s) => s.codec_type === 'video');
  const hasAudio = (j.streams || []).some((s) => s.codec_type === 'audio');
  const [n, d] = String(v?.avg_frame_rate || '30/1').split('/').map(Number);
  return { duration: Number(j.format?.duration) || 0, width: v?.width || 0, height: v?.height || 0, fps: d && n / d < 240 ? n / d : 30, hasAudio, vertical: (v?.height || 0) > (v?.width || 0) };
}
const sec = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

// ---- Python + faster-whisper 찾기 ----
function findPython() {
  const cands = [process.env.TEAMAG_PYTHON && [process.env.TEAMAG_PYTHON], WIN && ['py', '-3'], ['python'], ['python3']].filter(Boolean);
  for (const [cmd, ...pre] of cands) {
    const r = run(cmd, [...pre, '-c', 'import faster_whisper']);
    if (r.ok) return [cmd, pre];
  }
  return null;
}
function toWav(file, dir) {
  const wav = path.join(dir, 'audio.wav');
  ff(['-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], '소리 꺼내기');
  return wav;
}
function transcribe(file, srt, model) {
  const py = findPython();
  if (!py) fail('자막 도구(faster-whisper)가 없습니다. 15_영상도구_설치.bat을 실행하세요.');
  const dir = tmpDir();
  try {
    const wav = toWav(file, dir);
    const [cmd, pre] = py;
    const r = run(cmd, [...pre, path.join(HERE, 'transcribe.py'), wav, srt, ...(model ? [model] : [])], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    if (!r.ok) fail(`자막 만들기: ${r.err.trim().split('\n').slice(-2).join(' / ')}`);
    return JSON.parse(r.out.trim().split('\n').pop() || '{}');
  } finally {
    cleanup(dir);
  }
}

// ---- 무음 구간 ----
function silences(file, minSilence = 0.6, noise = '-35dB') {
  const r = run(FFMPEG, ['-hide_banner', '-i', file, '-vn', '-af', `silencedetect=noise=${noise}:d=${minSilence}`, '-f', 'null', '-']);
  const out = [];
  let start = null;
  for (const line of r.err.split('\n')) {
    const s = line.match(/silence_start:\s*([\d.]+)/);
    const e = line.match(/silence_end:\s*([\d.]+)/);
    if (s) start = Number(s[1]);
    if (e && start !== null) {
      out.push([start, Number(e[1])]);
      start = null;
    }
  }
  return { list: out, openStart: start };
}
function keepSegments(info, sil, pad = 0.12) {
  const keep = [];
  let t = 0;
  const gaps = [...sil.list];
  if (sil.openStart !== null) gaps.push([sil.openStart, info.duration]);
  for (const [a, b] of gaps) {
    const end = Math.min(a + pad, info.duration);
    if (end - t > 0.25) keep.push([t, end]);
    t = Math.max(b - pad, 0);
  }
  if (info.duration - t > 0.25) keep.push([t, info.duration]);
  return keep;
}

// ---- 명령들 ----
function cmdCheck() {
  const f = run(FFMPEG, ['-version']);
  const p = findPython();
  console.log(`FFmpeg: ${f.ok ? '있음 (' + f.out.split('\n')[0].split(' ').slice(0, 3).join(' ') + ')' : '없음 → 15_영상도구_설치.bat'}`);
  console.log(`자막(faster-whisper): ${p ? '있음' : '없음 → 15_영상도구_설치.bat'}`);
  console.log(`자막 글꼴: ${FONT} (바꾸려면 TEAMAG_SUB_FONT)`);
  if (!f.ok || !p) process.exit(1);
}

function cmdCut(src, dst, minSilence) {
  const file = input(src);
  const out = output(dst, [file]);
  const info = probe(file);
  if (!info.hasAudio) fail('소리가 없는 영상이라 무음 구간을 찾을 수 없습니다.');
  const keep = keepSegments(info, silences(file, Number(minSilence) || 0.6));
  if (!keep.length) fail('말소리를 찾지 못했습니다. 최소무음초를 늘리거나 원본 소리를 확인하세요.');
  const kept = keep.reduce((s, [a, b]) => s + b - a, 0);
  if (keep.length === 1 && info.duration - kept < 0.3) {
    fs.copyFileSync(file, out);
    console.log(`잘라낼 무음 구간이 없어 그대로 저장했습니다: ${out}`);
    return out;
  }
  const parts = keep.map(([a, b], i) => `[0:v]trim=start=${a.toFixed(3)}:end=${b.toFixed(3)},setpts=PTS-STARTPTS[v${i}];[0:a]atrim=start=${a.toFixed(3)}:end=${b.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`);
  const cat = keep.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${keep.length}:v=1:a=1[v][a]`;
  ff(['-i', file, '-filter_complex', [...parts, cat].join(';'), '-map', '[v]', '-map', '[a]', ...ENCODE, out], '무음 구간 자르기');
  console.log(`무음 컷 완료: ${sec(info.duration)} → ${sec(kept)} (${keep.length}개 구간을 이음, ${Math.round((1 - kept / info.duration) * 100)}% 줄임)`);
  console.log(`저장: ${out}`);
  return out;
}

function cmdSubtitle(src, dst, model) {
  const file = input(src);
  const out = output(dst, [file]);
  if (!probe(file).hasAudio) fail('소리가 없는 영상입니다.');
  const r = transcribe(file, out, model);
  console.log(`자막 ${r.cues}줄 (문장 ${r.sentences}개, ${sec(r.duration || 0)})`);
  console.log(`저장: ${out}  ·  문장 대본: ${out.replace(/\.srt$/i, '')}.json`);
  return out;
}

// 자막 위치: 릴스 화면 오른쪽 버튼과 아래 캡션 영역을 피한 "안전구역"이 기본
function subStyle(info, where = '안전구역') {
  // SRT 자막은 화면 높이를 288로 보고 크기·여백을 정한다
  const v = info.vertical;
  const marginV = { 안전구역: v ? 92 : 22, 아래: v ? 60 : 14, 가운데: v ? 130 : 110 }[where] ?? (v ? 92 : 22);
  return [`FontName=${FONT}`, `FontSize=${v ? 12 : 16}`, 'Bold=1', 'PrimaryColour=&H00FFFFFF', 'OutlineColour=&H00000000', 'BackColour=&H80000000', 'BorderStyle=1', 'Outline=1.6', 'Shadow=0.8', 'Alignment=2', `MarginV=${marginV}`, `MarginL=${v ? 16 : 30}`, `MarginR=${v ? 34 : 30}`].join(',');
}
function cmdBurn(src, srt, dst, where) {
  const file = input(src);
  const sub = input(srt);
  const out = output(dst, [file, sub]);
  const info = probe(file);
  // 자막 필터는 경로의 \ : 를 특수문자로 읽어서, 임시 폴더에 단순한 이름으로 복사해 그 폴더에서 실행한다
  const dir = tmpDir();
  try {
    fs.copyFileSync(sub, path.join(dir, 'sub.srt'));
    const r = run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vf', `subtitles=sub.srt:charenc=UTF-8:force_style='${subStyle(info, where)}'`, ...ENCODE, out], { cwd: dir });
    if (!r.ok) fail(`자막 입히기: ${r.err.trim().split('\n').slice(-3).join(' / ')}`);
  } finally {
    cleanup(dir);
  }
  console.log(`자막을 입혔습니다 (${where || '안전구역'}, 글꼴 ${FONT}). 저장: ${out}`);
  return out;
}

function cmdMusic(src, bgm, dst, vol) {
  const file = input(src);
  const music = input(bgm);
  const out = output(dst, [file, music]);
  const info = probe(file);
  const v = Math.min(Math.max(Number(vol) || 0.18, 0.02), 1);
  const filter = info.hasAudio
    ? `[1:a]volume=${v}[b];[b][0:a]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[bd];[0:a][bd]amix=inputs=2:duration=first:normalize=0,afade=t=out:st=${Math.max(info.duration - 1.5, 0).toFixed(2)}:d=1.5[a]`
    : `[1:a]volume=${v},atrim=0:${info.duration.toFixed(2)},afade=t=out:st=${Math.max(info.duration - 1.5, 0).toFixed(2)}:d=1.5[a]`;
  ff(['-i', file, '-stream_loop', '-1', '-i', music, '-filter_complex', filter, '-map', '0:v', '-map', '[a]', '-t', info.duration.toFixed(2), ...ENCODE, out], '배경음 넣기');
  console.log(`배경음을 넣었습니다 (볼륨 ${v}, 말할 때 자동으로 줄어듦). 저장: ${out}`);
  return out;
}

function cmdVertical(src, dst) {
  const file = input(src);
  const out = output(dst, [file]);
  const info = probe(file);
  if (info.width === 1080 && info.height === 1920) {
    fs.copyFileSync(file, out);
    console.log(`이미 1080x1920 세로 영상입니다. 저장: ${out}`);
    return out;
  }
  const filter = '[0:v]split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2[bg];[b]scale=1080:1920:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v]';
  ff(['-i', file, '-filter_complex', filter, '-map', '[v]', ...(info.hasAudio ? ['-map', '0:a'] : []), ...ENCODE, out], '세로 영상 만들기');
  console.log(`세로 1080x1920으로 바꿨습니다 (${info.width}x${info.height} → 1080x1920). 저장: ${out}`);
  return out;
}

function cmdReels(src, dst, bgm) {
  const file = input(src);
  const out = output(dst, [file]);
  const music = bgm ? input(bgm) : null;
  const info = probe(file);
  const dir = tmpDir();
  const srt = output(out.replace(/\.[^.\\/]+$/, '') + '.srt', [file]);
  // 중간 파일은 임시 폴더에 둔다 (최종 파일과 자막 경로는 위에서 이미 확인했다)
  internalTemp = true;
  try {
    console.log(`원본: ${info.width}x${info.height}, ${sec(info.duration)}, 소리 ${info.hasAudio ? '있음' : '없음'}`);
    let cur = file;
    const step = (name) => path.join(dir, name);
    // 세로가 아니면 먼저 세로로 (자막 위치가 세로 기준이 되도록)
    if (!(info.width === 1080 && info.height === 1920)) {
      cur = cmdVertical(cur, step('1_세로.mp4'));
    }
    if (info.hasAudio) {
      cur = cmdCut(cur, step('2_무음컷.mp4'));
      const r = transcribe(cur, srt);
      console.log(`자막 ${r.cues}줄을 만들었습니다: ${srt}`);
      cur = r.cues ? cmdBurn(cur, srt, step('3_자막.mp4')) : cur;
    }
    if (music) cur = cmdMusic(cur, music, step('4_배경음.mp4'));
    fs.copyFileSync(cur, out);
    const done = probe(out);
    console.log(`\n릴스 완성: ${out}  (${done.width}x${done.height}, ${sec(done.duration)})`);
    if (fs.existsSync(srt)) console.log(`자막 파일: ${srt}  (틀린 글자를 고친 뒤 burn 명령으로 다시 입힐 수 있습니다)`);
  } finally {
    internalTemp = false;
    cleanup(dir);
  }
}

function cmdAnalyze(src, dstDir) {
  const file = input(src);
  const dir = output(path.join(String(dstDir || ''), '분석.md'), [file]);
  const outDir = path.dirname(dir);
  const info = probe(file);
  if (!info.duration) fail('영상 길이를 읽지 못했습니다.');
  // 장면 간격: 영상 길이에 맞춰 최대 36장 (장면 모음 2장)
  const step = Math.max(1, Math.ceil(info.duration / 36));
  const tmp = tmpDir();
  const lines = [];
  try {
    ff(['-i', file, '-vf', `fps=1/${step},scale=320:-2`, '-q:v', '4', path.join(tmp, '%03d.jpg')], '장면 뽑기');
    const frames = fs.readdirSync(tmp).filter((f) => f.endsWith('.jpg')).sort();
    const per = 18;
    const sheets = [];
    for (let i = 0; i * per < frames.length; i++) {
      const name = `장면모음_${i + 1}.jpg`;
      const list = path.join(tmp, `list${i}.txt`);
      fs.writeFileSync(list, frames.slice(i * per, (i + 1) * per).map((f) => `file '${path.join(tmp, f).replace(/\\/g, '/')}'`).join('\n'));
      ff(['-f', 'concat', '-safe', '0', '-i', list, '-vf', 'tile=6x3:padding=6:color=white', '-frames:v', '1', '-q:v', '3', path.join(outDir, name)], '장면 모음 만들기');
      sheets.push({ name, from: i * per * step, to: Math.min(((i + 1) * per - 1) * step, info.duration) });
    }
    ff(['-ss', '0.3', '-i', file, '-frames:v', '1', '-q:v', '3', path.join(outDir, '첫화면.jpg')], '첫 화면 저장');
    // 컷 전환 수 (장면이 크게 바뀌는 순간)
    const sc = run(FFMPEG, ['-hide_banner', '-i', file, '-vf', "select='gt(scene,0.32)',showinfo", '-an', '-f', 'null', '-']);
    const cuts = (sc.err.match(/pts_time:/g) || []).length;
    let talk = null;
    if (info.hasAudio) {
      const sil = silences(file, 0.5);
      const quiet = sil.list.reduce((s, [a, b]) => s + (b - a), 0) + (sil.openStart !== null ? info.duration - sil.openStart : 0);
      talk = Math.max(0, 1 - quiet / info.duration);
    }
    let script = null;
    if (info.hasAudio && findPython()) {
      const srt = path.join(outDir, '대본.srt');
      transcribe(file, srt);
      const j = JSON.parse(fs.readFileSync(srt.replace(/\.srt$/, '.json'), 'utf8'));
      script = j.sentences || [];
    }
    lines.push(`# 영상 분석: ${path.basename(file)}`, '');
    lines.push('## 기본 정보', `- 길이 ${sec(info.duration)} · ${info.width}x${info.height} (${info.vertical ? '세로' : '가로'}) · ${Math.round(info.fps)}fps`);
    lines.push(`- 컷 전환 약 ${cuts}회 · 평균 컷 길이 약 ${(info.duration / (cuts + 1)).toFixed(1)}초`);
    if (talk !== null) lines.push(`- 소리(말·음악)가 나는 구간 약 ${Math.round(talk * 100)}% · 완전히 조용한 구간 ${Math.round((1 - talk) * 100)}%`);
    lines.push('', '## 장면 모음 (Read로 열어 볼 것)', `- 왼쪽 위부터 오른쪽으로 ${step}초 간격. 화면 속 자막·글자도 여기서 읽는다.`);
    for (const s of sheets) lines.push(`- ${s.name}: ${sec(s.from)} ~ ${sec(s.to)}`);
    lines.push('- 첫화면.jpg: 0.3초 시점 (썸네일·첫인상 판단용)');
    if (script) {
      const hook = script.filter((s) => s.start < 3).map((s) => s.text).join(' ');
      lines.push('', '## 첫 3초 (훅)', hook ? `> ${hook}` : '- 첫 3초에 말소리 없음 (화면·음악으로만 시작)');
      lines.push('', '## 대본 (음성 받아쓰기, 고유명사는 틀릴 수 있음)');
      for (const s of script) lines.push(`- [${sec(s.start)}] ${s.text}`);
      lines.push('', '- 자막 파일: 대본.srt');
    } else if (info.hasAudio) {
      lines.push('', '## 대본', '- 자막 도구가 없어 받아 적지 못했습니다 (15_영상도구_설치.bat). 화면 속 자막은 장면 모음에서 읽으세요.');
    }
    fs.writeFileSync(dir, lines.join('\n') + '\n', 'utf8');
  } finally {
    cleanup(tmp);
  }
  console.log(lines.slice(0, 6).join('\n'));
  console.log(`\n저장: ${dir}  (장면 모음 그림을 Read로 열어 보고 분석하세요)`);
}

// ---- 실행 ----
const [cmd, ...a] = process.argv.slice(2);
const COMMANDS = {
  check: () => cmdCheck(),
  analyze: () => cmdAnalyze(a[0], a[1]),
  subtitle: () => cmdSubtitle(a[0], a[1], a[2]),
  cut: () => cmdCut(a[0], a[1], a[2]),
  burn: () => cmdBurn(a[0], a[1], a[2], a[3]),
  music: () => cmdMusic(a[0], a[1], a[2], a[3]),
  vertical: () => cmdVertical(a[0], a[1]),
  reels: () => cmdReels(a[0], a[1], a[2]),
};
if (!COMMANDS[cmd]) {
  const head = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
  console.error(head.slice(0, head.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(2);
}
if (cmd !== 'check' && !run(FFMPEG, ['-version']).ok) fail('FFmpeg가 없습니다. 15_영상도구_설치.bat을 실행하세요.');
COMMANDS[cmd]();
