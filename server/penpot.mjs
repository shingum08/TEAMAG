// v1.6.3 Penpot 연결 확인 — AI를 쓰지 않고 Penpot MCP 창구에 직접 묻는다.
// Penpot은 AI 작업이 "대표님 브라우저에서 MCP → Connect 한 탭" 안에서 돌아간다(공식 안내). 그래서
// 키가 맞아도 연결된 탭이 없으면 도구가 실패한다 → 디자인 일을 시작하기 전에 서버가 탭이 있는지 확인하고,
// 있을 때만 디자이너에게 Penpot 도구를 준다(없는데 시도하다 사용량을 버리지 않게).
// 확인 방법: initialize → tools/call execute_code("현재 파일·페이지 이름 돌려주기"). 탭이 없으면
// "No Penpot sessions are connected"가 온다 (12/10 학교 PC에서 실측).
import { getDataKeys } from './claude.mjs';

const UA = 'TeamAG-MCP/1.6 (+https://github.com/shingum08/TEAMAG)'; // 기본 UA는 Cloudflare가 막는다(1010) — 이름을 밝힌다
const CACHE_MS = 30_000;
let last = { at: 0, state: null };
let inflight = null;

export const penpotUrl = () => {
  const u = String(getDataKeys().penpot || '').trim();
  return /^https?:\/\//.test(u) ? u : '';
};

function parseRpc(text) {
  // 응답은 JSON 한 덩어리이거나 SSE("event: message\ndata: {...}")다
  const t = String(text || '').trim();
  if (t.startsWith('{')) { try { return JSON.parse(t); } catch { return null; } }
  for (const line of t.split('\n')) if (line.startsWith('data:')) { try { return JSON.parse(line.slice(5)); } catch { /* 다음 줄 */ } }
  return null;
}

async function rpc(url, body, sid, ms = 8000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA, ...(sid ? { 'mcp-session-id': sid } : {}) }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, sid: r.headers.get('mcp-session-id') || sid || null, msg: parseRpc(text), text };
  } finally { clearTimeout(timer); }
}

// 돌려주는 값: { key: bool, connected: bool, file, page, sessions, reason, at }
export async function penpotStatus({ force = false } = {}) {
  const url = penpotUrl();
  if (!url) return (last.state = { key: false, connected: false, reason: '키 없음 (18_Penpot_연결.bat)', at: new Date().toISOString() });
  if (!force && last.state && Date.now() - last.at < CACHE_MS) return last.state;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const init = await rpc(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'teamag-status', version: '1.6' } } });
      if (init.status !== 200 || !init.msg?.result) return { key: true, connected: false, reason: init.status === 401 || init.status === 403 ? `키가 거절됨 (${init.status}) — 키를 새로 만들어 18_Penpot_연결.bat` : `Penpot 응답 ${init.status}` };
      await rpc(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, init.sid).catch(() => null);
      const ex = await rpc(url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'execute_code', arguments: { code: 'return { file: penpot.currentFile ? penpot.currentFile.name : null, page: penpot.currentPage ? penpot.currentPage.name : null };' } } }, init.sid);
      const content = ex.msg?.result?.content || [];
      const txt = content.map((c) => c.text || '').join('\n');
      if (/No Penpot sessions are connected/i.test(txt)) return { key: true, connected: false, reason: '연결된 탭 없음 — Penpot에서 파일을 열고 MCP → Connect' };
      if (/several sessions|multiple sessions|sessionId/i.test(txt) && /fail|error/i.test(txt)) return { key: true, connected: true, multi: true, reason: '탭이 여러 개 연결됨 — 하나만 남겨 주세요', raw: txt.slice(0, 300) };
      if (ex.msg?.result?.isError || /Tool execution failed/i.test(txt)) return { key: true, connected: false, reason: `확인 실패: ${txt.slice(0, 160)}` };
      let info = {};
      try { const j = JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] || '{}'); info = j.result && typeof j.result === 'object' ? j.result : j; } catch { /* 이름 없이 */ }
      // 대시보드(파일 목록)에서 Connect하면 연결은 되지만 열린 파일이 없어 그릴 곳이 없다 (12/10 실측: file null)
      if (!info.file) return { key: true, connected: false, tab: true, reason: '탭은 연결됐지만 열린 파일이 없음 — 파일을 열고 그 안에서 MCP → Connect' };
      return { key: true, connected: true, file: info.file, page: info.page || null };
    } catch (err) {
      return { key: true, connected: false, reason: `연결 확인 실패: ${String(err.message || err).slice(0, 120)}` };
    }
  })().then((st) => { last = { at: Date.now(), state: { ...st, at: new Date().toISOString() } }; inflight = null; return last.state; });
  return inflight;
}

// 화면 상태 표시용: 기다리지 않고 마지막 값을 주고, 오래됐으면 뒤에서 새로 확인한다
export function penpotLive() {
  if (penpotUrl() && (!last.state || Date.now() - last.at > CACHE_MS)) penpotStatus().catch(() => null);
  return last.state;
}

// v1.6.6 한 번 연결해서 도구를 여러 번 부르는 세션 (서버가 직접 그릴 때)
export async function penpotRpcSession() {
  const url = penpotUrl();
  if (!url) throw new Error('Penpot 키 없음');
  const init = await rpc(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'teamag-export', version: '1.6' } } }, null, 15000);
  if (init.status !== 200 || !init.msg?.result) throw new Error(`Penpot 연결 실패 (${init.status})`);
  await rpc(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, init.sid).catch(() => null);
  let id = 10;
  return {
    async tool(name, args, ms = 120000) {
      const r = await rpc(url, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, init.sid, ms);
      if (r.msg?.error) throw new Error(r.msg.error.message || 'Penpot 오류');
      return r.msg?.result || null;
    },
  };
}
