// Team AG 화면 (2단계: 팀으로 일하기)
(() => {
  const $ = (id) => document.getElementById(id);
  const HDR = { 'X-TeamAG': '1' };
  const JSON_HDR = { ...HDR, 'Content-Type': 'application/json' };

  const state = {
    members: [],
    byId: {},
    rooms: [],
    currentRoomId: null,
    view: 'chat', // 'chat' | 'team'
    tab: 'chat', // 방 안의 탭: 'chat' | 'files' | 'project'
    messages: {}, // roomId → [message]
    hasMore: {}, // roomId → 이전 메시지가 더 있는지
    jobs: {}, // jobId → job
    approvals: [],
    projects: {}, // roomId → 프로젝트 (킥오프·계획·작업 보드·모델 배정)
    kickDraft: {}, // roomId → { 질문 id: 답변 }
    openLogs: new Set(), // 펼쳐 둔 팀 회의 기록 (이전 버전 메시지)
    thread: null, // 열린 스레드 { roomId, rootId, root, replies, loading }
    modelDraft: {}, // roomId → { 팀원 id: 모델 }
    status: null,
    attach: {}, // roomId → [{name, path, size, uploading}]
    drafts: {}, // roomId → 입력 중인 글
    search: '',
    connected: true,
  };

  const MODEL_LABEL = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable' };
  const PROJECT_STATUS = {
    asking: '킥오프 질문 준비 중', answering: '킥오프 답변 대기', planning: '계획 세우는 중', approval: '승인 대기',
    running: '진행 중', paused: '멈춤', reviewing: '추가 검수 중', reviewed: '보고서 완성', done: '완료', cancelled: '취소됨',
  };
  const PHASE_LABEL = { meeting: '회의', work: '섹션 작성', feedback: '상호 피드백', compile: '정리' };
  const TASK_STATUS = { todo: '할 일', doing: '진행 중', done: '완료' };
  const STAGES = [['meeting', '팀 회의'], ['work', '섹션 작성'], ['feedback', '상호 피드백'], ['compile', '보고서 정리']];
  const CAP_LABEL = { web: '웹', files: '파일', code: '명령 실행', shot: '화면 캡처', video: '영상 편집', canva: 'Canva', figma: 'Figma', penpot: 'Penpot', law: '법령·판례', dart: 'DART 공시', kosis: 'KOSIS 통계' };

  // ---------- 공통 도우미 ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const modelKey = (m) => {
    const s = String(m || '').toLowerCase();
    return s.includes('opus') ? 'opus' : s.includes('haiku') ? 'haiku' : s.includes('fable') ? 'fable' : 'sonnet';
  };
  const room = (id = state.currentRoomId) => state.rooms.find((r) => r.id === id) || null;
  const proj = (id = state.currentRoomId) => state.projects[id] || null;
  const projectActive = (p) => Boolean(p && !['done', 'cancelled', 'none'].includes(p.status));
  const projectWorking = (p) => Boolean(p && ['asking', 'planning', 'running', 'reviewing'].includes(p.status));
  const roomMembers = (r) => (r ? r.memberIds.map((id) => state.byId[id]).filter(Boolean) : []);
  const sizeText = (n) => (n < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);
  const fileUrl = (roomId, p, download) =>
    `/files/${encodeURIComponent(roomId)}/${p.split('/').map(encodeURIComponent).join('/')}${download ? '?download=1' : ''}`;
  const baseName = (p) => String(p).split('/').pop();
  const isImage = (p) => /\.(png|jpe?g|gif|webp|svg)$/i.test(p);
  const isVideo = (p) => /\.(mp4|m4v|webm|mov)$/i.test(p);
  // 영상·소리 파일은 서버가 200MB까지 받는다 (그 밖의 파일은 25MB)
  const maxUpload = (file) => (/\.(mp4|mov|m4v|webm|mkv|mp3|m4a|wav|aac)$/i.test(file.name || '') ? 200 : 25) * 1024 * 1024;

  function timeText(iso, withDate) {
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const t = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
    if (withDate && !sameDay) return `${d.getMonth() + 1}월 ${d.getDate()}일`;
    return t;
  }
  function dayText(iso) {
    const d = new Date(iso);
    return d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  }

  function avatarHtml(memberOrRoom, cls = '') {
    if (!memberOrRoom) return `<div class="avatar ${cls}">?</div>`;
    if (memberOrRoom === 'me') return `<div class="avatar me ${cls}">나</div>`;
    if (memberOrRoom.kind === 'group') return `<div class="avatar group ${cls}">${esc(memberOrRoom.name.charAt(0))}</div>`;
    if (memberOrRoom.kind === 'dm') return avatarHtml(state.byId[memberOrRoom.memberIds[0]], cls);
    const m = memberOrRoom;
    if (window.TeamAvatar && (m.id || m.nick)) {
      const tight = /\b(xs|sm)\b/.test(cls);
      return `<div class="avatar face ${cls}" style="--c:${esc(m.color || '#64748B')}" title="${esc(dn(m))}${m.nick ? ` · ${esc(m.name)}` : ''}">${window.TeamAvatar.svg(m, { tight })}</div>`;
    }
    return `<div class="avatar ${cls}" style="--c:${esc(m.color || '#64748B')}">${esc(String(m.name || '?').charAt(0))}</div>`;
  }
  // 팀원을 부르는 이름: 닉네임이 있으면 닉네임, 없으면 역할 이름
  function dn(m) {
    return (m && (m.nick || m.name)) || '';
  }
  // "윤슬 · 디자이너" 처럼 이름과 역할을 함께
  function whoLabel(m) {
    if (!m) return '';
    return m.nick ? `<b>${esc(m.nick)}</b><span class="role-tag">${esc(m.name)}</span>` : `<b>${esc(m.name)}</b>`;
  }
  // 방 이름: 1:1 방은 팀원 이름으로
  function roomTitle(r) {
    if (r && r.kind === 'dm') {
      const m = state.byId[r.memberIds[0]];
      if (m?.nick) return `${m.nick} · ${m.name}`;
    }
    return r?.name || '';
  }

  // 설치형 앱: 서비스 워커(서버가 꺼져 있으면 안내 화면) + 브라우저의 설치 제안을 설정에 버튼으로
  let installPrompt = null;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; try { renderUsage(); } catch {} });
  window.addEventListener('appinstalled', () => { installPrompt = null; try { renderUsage(); } catch {} });

  async function api(path, opts = {}) {
    const res = await fetch(path, opts);
    let data = {};
    try {
      data = await res.json();
    } catch {
      /* 본문 없음 */
    }
    if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data;
  }
  const post = (path, body) => api(path, { method: 'POST', headers: JSON_HDR, body: JSON.stringify(body || {}) });

  function toast(text) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    el.addEventListener('click', () => el.remove());
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 12000);
  }

  // ---------- 마크다운 (안전하게: 먼저 이스케이프) ----------
  let mentionRe = null;
  function buildMentionRe() {
    const names = state.members
      .flatMap((m) => [m.name, m.name.replace(/[\s·]/g, ''), m.nick])
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map((n) => esc(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    mentionRe = names.length ? new RegExp(`@(${names.join('|')})`, 'g') : null;
  }
  function inline(t) {
    let s = esc(t);
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/(?<!href=")(https?:\/\/[^\s<"]+[^\s<".,)\]])/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*(?!\*)/g, '$1<em>$2</em>');
    if (mentionRe) s = s.replace(mentionRe, '<span class="mention">@$1</span>');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
    return s;
  }
  function md(src) {
    const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
    let html = '';
    let i = 0;
    const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l || '');
    const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        const buf = [];
        i += 1;
        while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
        i += 1;
        html += `<pre><code>${esc(buf.join('\n'))}</code></pre>`;
        continue;
      }
      if (!line.trim()) { i += 1; continue; }
      const h = line.match(/^(#{1,4})\s+(.*)$/);
      if (h) { const lv = Math.min(h[1].length + 2, 5); html += `<h${lv}>${inline(h[2])}</h${lv}>`; i += 1; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { html += '<hr>'; i += 1; continue; }
      if (line.includes('|') && isTableSep(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
        html += `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`;
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
        html += `<blockquote>${md(buf.join('\n'))}</blockquote>`;
        continue;
      }
      if (/^\s*([-*•])\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        const re = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/;
        const items = [];
        while (i < lines.length && (re.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
          if (re.test(lines[i])) items.push(lines[i].replace(re, ''));
          else items[items.length - 1] += `\n${lines[i].trim()}`;
          i += 1;
        }
        const tag = ordered ? 'ol' : 'ul';
        html += `<${tag}>${items.map((it) => `<li>${inline(it).replace(/\n/g, '<br>')}</li>`).join('')}</${tag}>`;
        continue;
      }
      const buf = [];
      while (
        i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^(#{1,4})\s/.test(lines[i]) &&
        !/^\s*([-*•])\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i]) && !/^\s*>/.test(lines[i]) &&
        !(lines[i].includes('|') && isTableSep(lines[i + 1]))
      ) buf.push(lines[i++]);
      html += `<p>${buf.map(inline).join('<br>')}</p>`;
    }
    return html;
  }

  // ---------- 데이터 불러오기 ----------
  async function bootstrap() {
    const data = await api('/api/bootstrap');
    applyMembers(data);
    state.templates = data.personaTemplates || [];
    state.rooms = data.rooms;
    state.approvals = data.approvals;
    state.projects = Object.fromEntries((data.projects || []).map((p) => [p.roomId, p]));
    state.status = data.status;
    state.jobs = Object.fromEntries(data.jobs.map((j) => [j.id, j]));
    buildMentionRe();
    if (!state.currentRoomId || !room()) {
      const saved = localStorageGet('teamag.lastRoom');
      state.currentRoomId = (saved && room(saved) ? saved : state.rooms.find((r) => r.id === 'team-all')?.id) || state.rooms[0]?.id;
    }
    renderAll();
    if (state.currentRoomId) await loadMessages(state.currentRoomId, true);
  }

  // 팀원 목록 반영 (숨긴 팀원도 이름은 알아야 지난 메시지를 그릴 수 있다)
  function applyMembers(data) {
    state.members = data.members;
    state.allMembers = data.allMembers || data.members;
    state.byId = Object.fromEntries([...state.allMembers, ...data.members].map((m) => [m.id, m]));
    buildMentionRe();
  }

  async function loadMessages(roomId, reset) {
    const list = state.messages[roomId] || [];
    const before = !reset && list.length ? list[0].id : undefined;
    const data = await api(`/api/rooms/${encodeURIComponent(roomId)}/messages?limit=60${before ? `&before=${before}` : ''}`);
    state.hasMore[roomId] = data.messages.length === 60;
    state.messages[roomId] = reset ? data.messages : [...data.messages, ...list];
    if (roomId === state.currentRoomId) {
      renderMain(reset ? 'bottom' : 'keep-top');
      markRead();
    }
  }

  function localStorageGet(k) {
    try { return localStorage.getItem(k); } catch { return null; }
  }
  function localStorageSet(k, v) {
    try { localStorage.setItem(k, v); } catch { /* 저장 못 해도 계속 */ }
  }

  async function refreshStatus() {
    try {
      state.status = await api('/api/status');
      renderUsage();
    } catch { /* 다음에 */ }
  }

  function markRead() {
    const r = room();
    const list = state.messages[state.currentRoomId] || [];
    if (!r || !list.length || document.hidden) return;
    const lastId = list[list.length - 1].id;
    if (r.unread || lastId > r.lastReadId) {
      r.unread = 0;
      r.lastReadId = lastId;
      renderRoomList();
      post(`/api/rooms/${encodeURIComponent(r.id)}/read`, { lastId }).catch(() => {});
    }
  }

  // ---------- 실시간 이벤트 ----------
  function connect() {
    const es = new EventSource('/api/events');
    es.onopen = () => {
      if (!state.connected) {
        state.connected = true;
        document.querySelector('.conn-lost')?.remove();
        bootstrap().catch(() => {});
      }
    };
    es.onerror = () => {
      if (state.connected) {
        state.connected = false;
        const bar = document.createElement('div');
        bar.className = 'conn-lost';
        bar.textContent = 'Team AG 서버와 연결이 끊겼습니다. 다시 연결하는 중… (서버가 꺼졌다면 Team AG를 다시 실행하세요)';
        document.body.appendChild(bar);
      }
    };
    es.addEventListener('message', (e) => onMessage(JSON.parse(e.data)));
    es.addEventListener('job', (e) => onJob(JSON.parse(e.data)));
    es.addEventListener('approvals', (e) => {
      state.approvals = JSON.parse(e.data);
      renderApprovalsAndWorking();
      renderBanner();
      renderRoomList();
    });
    es.addEventListener('project', (e) => {
      const p = JSON.parse(e.data);
      if (p.status === 'none') delete state.projects[p.roomId];
      else state.projects[p.roomId] = p;
      if (p.roomId === state.currentRoomId && state.view === 'chat') {
        renderHeader();
        if (state.tab === 'chat') renderProjectSlot();
        if (state.tab === 'project') renderProjectView();
      }
      renderRoomList();
    });
    es.addEventListener('thread', (e) => {
      const t = JSON.parse(e.data);
      const list = state.messages[t.roomId];
      const root = list && list.find((m) => m.id === t.rootId);
      if (root) {
        root.thread = { count: t.count, lastAt: t.lastAt, authors: t.authors };
        if (t.roomId === state.currentRoomId && state.tab === 'chat') renderMessages('keep');
      }
    });
    es.addEventListener('message-update', (e) => {
      const msg = JSON.parse(e.data);
      if (msg.threadId && state.thread?.replies) {
        const k = state.thread.replies.findIndex((m) => m.id === msg.id);
        if (k >= 0) { state.thread.replies[k] = msg; renderThread('keep'); }
        return;
      }
      const list = state.messages[msg.roomId];
      const i = list ? list.findIndex((m) => m.id === msg.id) : -1;
      if (i >= 0) {
        list[i] = msg;
        if (msg.roomId === state.currentRoomId && state.tab === 'chat') renderMessages('keep');
      }
    });
    es.addEventListener('members', (e) => {
      applyMembers(JSON.parse(e.data));
      renderAll();
    });
    es.addEventListener('rooms', (e) => {
      const fresh = JSON.parse(e.data);
      state.rooms = fresh;
      if (!room()) state.currentRoomId = 'team-all';
      renderAll();
    });
    es.addEventListener('status', (e) => {
      state.status = JSON.parse(e.data);
      renderUsage();
    });
  }

  function onMessage(msg) {
    if (msg.threadId) {
      // 스레드 답글: 채널에는 넣지 않고, 열려 있는 스레드 창에만 붙인다.
      const t = state.thread;
      if (t && t.roomId === msg.roomId && t.rootId === msg.threadId && t.replies && !t.replies.some((m) => m.id === msg.id)) {
        t.replies.push(msg);
        renderThread('stick');
      }
      const r = room(msg.roomId);
      if (r) r.lastMessage = msg;
      renderRoomList();
      return;
    }
    const list = state.messages[msg.roomId];
    if (list && !list.some((m) => m.id === msg.id)) list.push(msg);
    const r = room(msg.roomId);
    if (r) {
      r.lastMessage = msg;
      if (msg.roomId !== state.currentRoomId || document.hidden) {
        if (msg.authorKind === 'agent') r.unread = (r.unread || 0) + 1;
      }
    }
    renderRoomList();
    if (msg.roomId === state.currentRoomId) {
      if (state.tab === 'chat') renderMessages('stick');
      else renderFiles();
      markRead();
    }
  }

  function onJob(job) {
    state.jobs[job.id] = job;
    if (!['queued', 'running'].includes(job.status)) {
      setTimeout(() => {
        delete state.jobs[job.id];
        renderApprovalsAndWorking();
        renderRoomList();
        renderHeader();
      }, 300);
      refreshStatus();
    }
    renderRoomList();
    if (job.roomId === state.currentRoomId) {
      renderApprovalsAndWorking();
      renderHeader();
      if (state.thread && job.threadId === state.thread.rootId) renderThreadWorking();
    }
  }

  const activeJobsIn = (roomId) =>
    Object.values(state.jobs).filter((j) => j.roomId === roomId && ['queued', 'running'].includes(j.status));

  // ---------- 그리기 ----------
  function renderAll() {
    renderRoomList();
    renderUsage();
    renderMain('bottom');
  }

  function previewText(r) {
    const m = r.lastMessage;
    if (!m) return r.kind === 'dm' ? (state.byId[r.memberIds[0]]?.role || '') : `팀원 ${r.memberIds.length}명`;
    const who = m.authorKind === 'user' ? '나' : m.authorKind === 'system' ? '안내' : state.byId[m.authorId]?.name || '';
    const text = m.text.replace(/[#*`>|]/g, '').replace(/\s+/g, ' ').trim() || (m.files.length ? '파일' : m.attachments.length ? '첨부' : '');
    return `${who}: ${text}`;
  }

  function roomItemHtml(r) {
    const working = activeJobsIn(r.id).length > 0;
    const pending = state.approvals.some((a) => a.roomId === r.id);
    const del = r.kind === 'group' && r.id !== 'team-all'
      ? `<button class="room-del" data-del-room="${esc(r.id)}" type="button" title="방 삭제" aria-label="${esc(r.name)} 방 삭제"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>`
      : '';
    return `<div class="room-row">${del}<button class="room-item ${r.id === state.currentRoomId && state.view === 'chat' ? 'active' : ''}${r.unread ? ' unread' : ''}" data-room="${esc(r.id)}" type="button">
      ${avatarHtml(r)}
      <div class="info">
        <div class="row1"><span class="name">${esc(roomTitle(r))}</span>${r.kind === 'group' ? `<span class="time">${r.memberIds.length}명</span>` : ''}
          ${r.lastMessage ? `<span class="time">${esc(timeText(r.lastMessage.createdAt, true))}</span>` : ''}</div>
        <div class="row2"><span class="preview">${esc(previewText(r))}</span>
          ${pending ? '<span class="badge" title="승인 대기" style="background:#F59E0B">!</span>' : ''}
          ${working ? '<span class="working-dot" title="작업 중"></span>' : ''}
          ${r.unread ? `<span class="badge">${r.unread > 99 ? '99+' : r.unread}</span>` : ''}</div>
      </div>
    </button></div>`;
  }

  function renderRoomList() {
    const q = state.search.trim().toLowerCase();
    const match = (r) =>
      !q || r.name.toLowerCase().includes(q) || roomMembers(r).some((m) => m.name.toLowerCase().includes(q) || (m.nick || '').toLowerCase().includes(q) || m.role.toLowerCase().includes(q));
    const groups = state.rooms.filter((r) => r.kind === 'group' && match(r));
    const order = (a, b) => (b.pinned - a.pinned) || ((b.lastMessage?.id || 0) - (a.lastMessage?.id || 0));
    groups.sort(order);
    const dms = state.rooms.filter((r) => r.kind === 'dm' && match(r));
    $('roomList').innerHTML = `
      <div class="section-title">단체방 · ${groups.length}</div>
      ${groups.map(roomItemHtml).join('') || '<div class="section-title" style="font-weight:400">검색 결과 없음</div>'}
      <div class="section-title">팀원 1:1 · ${dms.length}</div>
      ${dms.map(roomItemHtml).join('')}`;
  }

  function dataLabel(s) {
    const names = { law: '법령', dart: 'DART', kosis: 'KOSIS' };
    const parts = Object.entries(names).map(([k, n]) => {
      if (!s.dataKeys?.[k]) return `${n} –`;
      const st = s.mcp?.[k];
      if (st?.status === 'failed' || st?.status === 'needs-auth') return `${n} ✕`;
      return `${n} ${st?.tools > 0 ? '✓' : '·'}`;
    });
    return parts.join(' · ');
  }
  async function openCompany() {
    const { text } = await api('/api/company');
    const dlg = document.createElement('dialog');
    dlg.className = 'company-dlg';
    dlg.innerHTML = `<form method="dialog"><h3>회사·사용자 정보</h3><p class="muted">모든 팀원이 일할 때 참고합니다. 아는 것만 채우세요.</p>
      <textarea spellcheck="false"></textarea><div class="row"><button value="cancel">닫기</button><button value="save" class="primary">저장</button></div></form>`;
    dlg.querySelector('textarea').value = text;
    document.body.append(dlg);
    dlg.addEventListener('close', async () => {
      if (dlg.returnValue === 'save') {
        try {
          await post('/api/company', { text: dlg.querySelector('textarea').value });
          toast('저장했습니다. 다음 요청부터 모든 팀원이 참고합니다.');
        } catch (err) {
          toast(err.message);
        }
      }
      dlg.remove();
    });
    dlg.showModal();
  }
  // AI 연결: 무료 체험판(Gemini 무료 키) 또는 Claude
  function openAi() {
    const ai = state.status?.ai || { provider: 'claude', gemini: {} };
    const dlg = document.createElement('dialog');
    dlg.className = 'company-dlg ai-dlg';
    dlg.innerHTML = `<form method="dialog">
      <h3>AI 연결</h3>
      <label class="ai-opt"><input type="radio" name="prov" value="gemini" ${ai.provider === 'gemini' ? 'checked' : ''}>
        <span><b>무료 체험판 — Google Gemini</b><br><span class="muted">카드 등록 없이 받은 Gemini 키로, 무료 모델만 씁니다(무료 잠금). 팀원은 글과 파일 결과물을 만들고, 파일 고치기·웹 검색·명령 실행은 하지 않습니다. 무료 등급에 넣은 내용은 Google 제품 개선에 쓰일 수 있으니 회사 기밀은 넣지 마세요.</span></span></label>
      <div class="ai-key"><input type="password" name="gemini" placeholder="${ai.gemini?.connected ? '연결됨 — 바꾸려면 새 키를 붙여 넣기' : 'Gemini API 키 붙여 넣기 (AIza…)'}" autocomplete="off">
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">무료 키 받기</a></div>
      <label class="ai-opt"><input type="radio" name="prov" value="claude" ${ai.provider !== 'gemini' ? 'checked' : ''}>
        <span><b>Claude</b><br><span class="muted">가장 좋은 품질. 이 PC의 Claude Code 로그인을 쓰거나, Claude API 키를 넣으면 쓴 만큼 결제됩니다(구독과 별도).</span></span></label>
      <div class="ai-key"><input type="password" name="anthropic" placeholder="${ai.claudeApiKey ? 'API 키 사용 중 — 바꾸려면 새 키, 지우려면 \'지우기\' 입력' : 'Claude API 키 (선택, sk-ant-…)'}" autocomplete="off">
        <a href="https://platform.claude.com/" target="_blank" rel="noopener">API 키 받기</a></div>
      <p class="muted"><a href="https://shingum08.github.io/TEAMAG/guide.html" target="_blank" rel="noopener">처음이라면 설명서 보기</a></p>
      <div class="row"><button value="cancel">닫기</button><button value="save" class="primary">저장</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', async () => {
      if (dlg.returnValue === 'save') {
        const f = dlg.querySelector('form');
        const body = { provider: f.prov.value };
        if (f.gemini.value.trim()) body.geminiKey = f.gemini.value.trim();
        const ak = f.anthropic.value.trim();
        if (ak) body.anthropicKey = ak === '지우기' ? '' : ak;
        try {
          toast('확인하는 중…');
          const r = await post('/api/ai', body);
          if (state.status) state.status.ai = r.ai;
          renderUsage();
          toast(r.ai.provider === 'gemini' ? `무료 체험판으로 연결했습니다 (${r.ai.gemini.model}).` : 'Claude로 연결했습니다.');
        } catch (err) {
          toast(err.message);
        }
      }
      dlg.remove();
    });
    dlg.showModal();
  }
  function canvaLabel(st, bat) {
    if (!st) return '· 아직 확인 전';
    if (st.status === 'needs-auth') return `· 로그인 필요 (${bat})`;
    if (st.status === 'failed') return '· 연결 실패';
    if (st.acct) return '· 연결됨 (Claude 계정의 Canva 연결)';
    if (st.tools > 0) return '· 연결됨';
    return '· 확인 중';
  }
  function renderUsage() {
    const s = state.status;
    if (!s) return;
    const sub = s.usage.subscription;
    const bar = (v, warnAt) => `<div class="meter"><i class="${v >= warnAt ? 'warn' : ''}" style="width:${Math.min(100, v || 0)}%"></i></div>`;
    const top = Math.max(...(s.alerts?.weeklyPercent || [80]));
    const ai = s.ai || { provider: 'claude' };
    const free = ai.provider === 'gemini';
    const aiLabel = free
      ? `무료 체험판 · Gemini${ai.gemini?.today ? ` · 오늘 ${ai.gemini.today.calls}회` : ''}`
      : ai.claudeApiKey ? 'Claude · API 키 (쓴 만큼 결제)' : 'Claude · 이 PC의 Claude 로그인';
    $('usage').innerHTML = `
      <div class="ai-line"><span>AI <b>${esc(aiLabel)}</b>${free ? ' <span class="lock" title="Gemini 무료 모델만 부르고 Claude·유료 모델은 부르지 않습니다">무료 잠금</span>' : ''}</span><button type="button" class="pref-link" data-ai-open>바꾸기</button></div>
      ${free ? '' : `<label class="pref" title="5시간 사용량 %는 플랜마다 크기가 다릅니다. 바꾼 시각부터 새 플랜 기준으로 환산합니다 (TEAMAG 안의 %p는 Pro 기준).">구독 플랜 <select data-plan>${[['pro', 'Pro'], ['max5', 'Max 5x'], ['max20', 'Max 20x']].map(([v, l]) => `<option value="${v}" ${s.plan?.current === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`}
      ${free ? '' : `${sub.fiveHour !== null ? `<div>현재 세션 <b>${sub.fiveHour}%</b></div>${bar(sub.fiveHour, 80)}` : '<div>구독 사용률: 첫 작업 후 표시</div>'}
      ${sub.weekly !== null ? `<div>이번 주 <b class="${sub.weekly >= top ? 'warn' : ''}">${sub.weekly}%</b></div>${bar(sub.weekly, top)}` : ''}
      `}
      <div>동시 작업 <b>${s.concurrency.running}/${s.concurrency.limit}</b>${s.concurrency.waiting ? ` · 대기 ${s.concurrency.waiting}` : ''} · 오늘 ${s.usage.today.calls}회</div>
      <details class="pref-group" ${state.prefsOpen ? 'open' : ''}><summary>⚙ 팀 운영 설정 <span class="pref-sum">팀장 ${esc((s.prefs?.leaderModel || 'opus').replace(/^./, (c) => c.toUpperCase()))}·${{ high: '높음', medium: '보통', low: '낮음' }[s.prefs?.leaderEffort || 'high'] || ''}${s.prefs?.topicShare !== false ? ' · 토픽 공유' : ''}</span><span class="pref-open">${state.prefsOpen ? '접기' : '열기'}</span></summary>
      <label class="pref"><input type="checkbox" data-pref="autoApprove" ${s.prefs?.autoApprove ? 'checked' : ''}> 명령 실행 자동 승인</label>
      <label class="pref">5시간 사용량
        <select data-pref="pauseAtFiveHour">${[0, 70, 80, 85, 90, 95].map((v) => `<option value="${v}" ${Number(s.prefs?.pauseAtFiveHour) === v ? 'selected' : ''}>${v ? `${v}% 넘으면 멈춤` : '멈추지 않음'}</option>`).join('')}</select></label>
      <label class="pref" title="팀장은 팀의 중심입니다. 요청을 설계하고, 누구에게 어떤 등급으로 맡길지 정합니다.">팀장
        <select data-pref="leaderModel" data-pref-kind="text">${['opus', 'sonnet', ...((s.models || []).some((m) => m.key === 'fable') ? ['fable'] : [])].map((v) => `<option value="${v}" ${(s.prefs?.leaderModel || 'opus') === v ? 'selected' : ''}>${v[0].toUpperCase()}${v.slice(1)}</option>`).join('')}</select>
        <select data-pref="leaderEffort" data-pref-kind="text">${[['high', '높음'], ['medium', '보통'], ['low', '낮음']].map(([v, t]) => `<option value="${v}" ${(s.prefs?.leaderEffort || 'high') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="pref" title="새 요청을 모든 팀원이 보고 한 줄 판단을 남깁니다(가벼운 모델). 실제 작업은 팀장이 정합니다."><input type="checkbox" data-pref="topicShare" ${s.prefs?.topicShare !== false ? 'checked' : ''}> 토픽 공유 (팀원 한 줄 판단)</label>
      <label class="pref" title="결과를 낸 팀원이 2명 이상이면 서로 @댓글을 남기고 결과물에 반영합니다."><input type="checkbox" data-pref="crossComments" ${s.prefs?.crossComments !== false ? 'checked' : ''}> 팀원 상호 코멘트</label>
      <label class="pref" title="PDF·Word·Excel·PPT 첨부를 서버가 글(Markdown)로 바꿔 팀원에게 줍니다. 사용량이 줄고, 무료 체험판에서도 문서를 볼 수 있습니다. 16_문서도구_설치.bat 필요."><input type="checkbox" data-pref="markitdown" ${s.prefs?.markitdown !== false ? 'checked' : ''}> 문서 변환 (MarkItDown)</label>
      <label class="pref" title="디자이너가 HTML 시안을 내면 서버가 PC·모바일로 열어 캡처하고 대비·넘침·잘린 글자·작은 단추를 잽니다. 디자이너는 그 화면을 보고 한 번 고칩니다. AI 사용량은 들지 않습니다(고치기 1회 제외)."><input type="checkbox" data-pref="visualCheck" ${s.prefs?.visualCheck !== false ? 'checked' : ''}> 서버 화면 점검 (디자인)</label>
      <label class="pref" title="팀장이 Claude Code의 기본 지침(확인하고 말하기·도구 쓰는 법) 위에 팀장 인격을 덧붙여 일합니다. 끄면 예전처럼 인격 글만으로 일합니다 — 전후 비교용."><input type="checkbox" data-pref="leaderPreset" ${s.prefs?.leaderPreset !== false ? 'checked' : ''}> 팀장 기본 지침 유지</label>
      <label class="pref" title="대화에서 📌로 시작하는 줄(또는 '기억: …')을 서버가 방 기억 파일에 모읍니다. 모든 팀원이 매번 읽어서, 대화가 길어져 예전 말이 밀려나도 결정사항을 잊지 않습니다. 지우기: '기억 지우기: 낱말'. AI 사용량은 들지 않습니다."><input type="checkbox" data-pref="roomMemory" ${s.prefs?.roomMemory !== false ? 'checked' : ''}> 방 기억 (📌)</label>
      <label class="pref" title="디자인·UI '개선' 요청에 자료(zip)를 붙이면: 검토 전에 서버가 지금 화면을 PC·모바일로 찍어 전문가들에게 보여 주고, 검토가 끝나면 디자이너 1명이 그 결론으로 시안까지 만듭니다. 끄면 예전처럼 진단 보고서까지만 만듭니다."><input type="checkbox" data-pref="reviewThenMake" ${s.prefs?.reviewThenMake !== false ? 'checked' : ''}> 검토 뒤 시안까지 (디자인 개선)</label>
      <label class="pref" title="요청에 '스킨'이나 '테마'가 있고 원본(zip)이 있으면: 다시 그리지 않고 실제 홈·앱 화면에 스킨 4벌을 입혀 봅니다. 서버가 원본의 색·글꼴 변수를 뽑고, 디자이너들이 서로 다른 방향으로 한 벌씩 만들고, 서버가 입혀서 찍고, 한결이 캡처를 보고 판정한 뒤 한 번 고칩니다. 고르는 건 대표님이 합니다."><input type="checkbox" data-pref="skinStudio" ${s.prefs?.skinStudio !== false ? 'checked' : ''}> 스킨 요청은 실제 화면에 스킨 입혀 보기</label>
      <label class="pref" title="앱·화면 디자인을 만들 때: 컨셉 카드(글)만으로 고르지 않고, 카드마다 첫 화면 한 장을 실제로 그려 서버가 찍고 팀장이 그림을 보고 고릅니다. 예쁜지는 글로 고를 수 없어서입니다. 사용량이 조금(약 3~5%p) 늘어납니다."><input type="checkbox" data-pref="visualDrafts" ${s.prefs?.visualDrafts !== false ? 'checked' : ''}> 화면 시안은 그림으로 보고 고르기</label>
      <label class="pref" title="CanAG(디자인 뼈대 308장·분위기 872장 창고)에서 서로 다른 뼈대와 분위기를 짝지어 디자이너마다 출발점으로 줍니다. 실제 템플릿에서 잰 숫자와 실제 작품의 색·글꼴이라 흔한 AI 디자인에서 멀어집니다. AI 사용량 0, 결과물에 출처 표기가 붙습니다."><input type="checkbox" data-pref="canag" ${s.prefs?.canag !== false ? 'checked' : ''}> CanAG 디자인 카드로 출발</label>
      <label class="pref" title="zip 검토 때 파일별 함수 구조와 참조 수(코드 지도)를 팀장·팀원에게 줍니다. 같은 사용량으로 더 정확한 곳을 봅니다."><input type="checkbox" data-pref="codeMap" ${s.prefs?.codeMap !== false ? 'checked' : ''}> 코드 지도</label>
      <label class="pref" title="리서치·기획·마케팅·콘텐츠·BM 결과물을 분야별 점검표로 검사하고, 숫자는 실제 조회한 자료와 대조합니다. 크게 빠진 게 있으면 한 번 고치게 합니다."><input type="checkbox" data-pref="qualityGate" ${s.prefs?.qualityGate !== false ? 'checked' : ''}> 결과물 품질 검사</label>
      <label class="pref" title="켜면 팀장이 한 요청에 팀원 1명까지 Opus를 붙일 수 있습니다(판단 단계). 끄면 팀원은 Sonnet 이하로만 일합니다."><input type="checkbox" data-pref="memberOpus" ${s.prefs?.memberOpus !== false ? 'checked' : ''}> 팀원 1명 Opus 허용</label>
      <label class="pref" title="요청 하나에 쓸 5시간 사용량 예산입니다. 팀원별로 나누고, 80%에 마무리 안내, 다 쓰면 더 조사하지 않고 결과를 씁니다. 남은 사용량이 예산보다 적으면 시작 전에 묻습니다.">요청당 예산
        <select data-pref="requestBudgetPct">${[10, 15, 20, 25, 35, 50].map((v) => `<option value="${v}" ${Number(s.prefs?.requestBudgetPct || 25) === v ? 'selected' : ''}>${v}%p</option>`).join('')}</select></label>
      <label class="pref" title="반복 테스트용: 첨부 zip의 파일마다 앞부분만 쓰고, 팀원은 2명까지, 예산은 아래 값. 끝나면 팀원별 사용량을 자세히 보여 줍니다."><input type="checkbox" data-pref="testMode" ${s.prefs?.testMode ? 'checked' : ''}> 테스트 모드
        <select data-pref="testBudgetPct">${[4, 6, 8, 10, 15].map((v) => `<option value="${v}" ${Number(s.prefs?.testBudgetPct || 8) === v ? 'selected' : ''}>${v}%p</option>`).join('')}</select></label>
      <label class="pref" title="팀원마다 가벼운 탐색원이 근거를 먼저 모읍니다. 구독 사용량은 모델보다 읽는 양에 비례해서 보통은 끄는 편이 쌉니다."><input type="checkbox" data-pref="explorer" ${s.prefs?.explorer ? 'checked' : ''}> 팀원별 탐색원 (사용량 많음)</label>
      <label class="pref" title="마케팅·콘텐츠 결과물을 타깃 기반 가상 고객 3명에게 보여 주고 반응(멈춤·선호·망설임·의향)을 붙입니다. 실제 고객이 아닌 AI 시뮬레이션입니다."><input type="checkbox" data-pref="customerPanel" ${s.prefs?.customerPanel !== false ? 'checked' : ''}> 가상 고객 패널</label>
      <label class="pref" title="디자이너가 포스터·카드뉴스·배너 같은 그래픽을 Canva로 만듭니다. 처음 한 번 9_Canva_연결.bat으로 로그인해야 합니다."><input type="checkbox" data-pref="canva" ${s.prefs?.canva !== false ? 'checked' : ''}> Canva 사용 <span class="pref-sum">${canvaLabel(s.mcp?.['claude.ai Canva']?.tools > 0 || s.mcp?.['claude.ai Canva']?.status === 'connected' ? { status: 'connected', tools: 1, acct: true } : s.mcp?.canva, '9_Canva_연결.bat')}</span></label>
      <label class="pref" title="디자이너가 웹·앱 화면을 편집 가능한 Figma 원본으로 만듭니다. 처음 한 번 10_Figma_연결.bat으로 로그인해야 하고, Figma 유료 플랜이 필요합니다."><input type="checkbox" data-pref="figma" ${s.prefs?.figma !== false ? 'checked' : ''}> Figma 사용 <span class="pref-sum">${canvaLabel(s.mcp?.figma, '10_Figma_연결.bat')}</span></label>
      <label class="pref" title="오픈소스 디자인 도구 Penpot(피그마 대신, 무료)에 디자이너가 편집 가능한 원본을 그립니다. 18_Penpot_연결.bat으로 서버 주소를 한 번 넣어야 합니다."><input type="checkbox" data-pref="penpot" ${s.prefs?.penpot !== false ? 'checked' : ''}> Penpot 사용 <span class="pref-sum">${s.penpotLive?.connected ? `· 탭 연결됨${s.penpotLive.file ? ` (${esc(s.penpotLive.file)})` : ''}` : s.penpotLive?.key ? `· ${esc(s.penpotLive.reason || '연결된 탭 없음')}` : '· 18_Penpot_연결.bat으로 키를 넣어 주세요'}</span></label>
      <label class="pref" title="Penpot 탭이 연결돼 있으면, 디자인을 다 만든 뒤 서버가 시안 첫 화면(PC 1440)을 Penpot 파일의 새 페이지에 편집 가능한 레이어(글자·상자·악보·아이콘)로 옮깁니다. AI를 쓰지 않아 사용량이 늘지 않고 30초 안팎 걸립니다. 탭이 없으면 건너뜁니다."><input type="checkbox" data-pref="penpotHandoff" ${s.prefs?.penpotHandoff !== false ? 'checked' : ''}> 다 만든 시안을 Penpot에도 옮기기</label>
      <div class="pref" title="법률·리서치·기획 팀원이 법제처·DART·KOSIS 원천 데이터를 직접 조회합니다. 11_데이터_연결.bat에서 키를 넣습니다.">공공 데이터 <span class="pref-sum">${dataLabel(s)}</span></div>
      <button type="button" class="pref-link" data-company>회사·사용자 정보 편집</button>
      <label class="pref" title="디자이너가 2명 이상 불리면 함께 작업합니다. 사용량이 늘어납니다.">디자인 잼
        <select data-pref="designJamSize">${[[0, '끄기'], [2, '최대 2명'], [3, '최대 3명']].map(([v, t]) => `<option value="${v}" ${Number(s.prefs?.designJamSize ?? 3) === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      ${Number(s.prefs?.designJamSize ?? 3) >= 2 ? `
      <label class="pref" title="만드는 1명 + 점검(추천): 대표 디자이너가 Opus로 끝까지 만들고, 나머지는 서버 캡처를 보고 짧게 점검만 합니다. 여럿이 만들기: 예전 방식(함께 만들기·각자 시안).">디자인 방식
        <select data-pref="designMode" data-pref-kind="text">${[['maker', '만드는 1명 + 점검 (추천)'], ['team', '여럿이 만들기']].map(([v, t]) => `<option value="${v}" ${(s.prefs?.designMode || 'maker') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      ${(s.prefs?.designMode || 'maker') === 'team' ? `
      <label class="pref" title="함께 만들기: 하나의 시안을 디자이너들이 구역을 나눠 돌아가며 고칩니다. 각자 시안: 각자 만들고 비평 후 통합합니다.">여럿이 만드는 방식
        <select data-pref="designJamMode" data-pref-kind="text">${[['relay', '함께 만들기'], ['bakeoff', '각자 시안']].map(([v, t]) => `<option value="${v}" ${(s.prefs?.designJamMode || 'relay') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      ${(s.prefs?.designJamMode || 'relay') === 'relay' ? `
      <label class="pref" title="고칠 점이 없으면 일찍 끝납니다">라운드
        <select data-pref="designRelayRounds">${[1, 2, 3].map((v) => `<option value="${v}" ${Number(s.prefs?.designRelayRounds ?? 2) === v ? 'selected' : ''}>${v}회</option>`).join('')}</select></label>
      <label class="pref" title="방향 스펙이 나오면 5분 동안 직접 고를 수 있습니다. 끄면 팀장이 고릅니다."><input type="checkbox" data-pref="designRelayOwnerGate" ${s.prefs?.designRelayOwnerGate ? 'checked' : ''}> 디자인 방향 직접 고르기</label>` : ''}` : ''}` : ''}
      </details>
      <div class="pref-app">
        ${installPrompt ? '<button type="button" class="pref-link" data-install-app>이 PC에 앱으로 설치</button>' : ''}
        ${s.autostart?.supported ? `<label class="pref" title="PC가 켜질 때 Team AG를 창 없이 켜 둡니다. 앱 아이콘을 누르면 바로 열립니다."><input type="checkbox" data-autostart ${s.autostart.on ? 'checked' : ''}> PC 켜면 자동 시작</label>` : ''}
        <a class="pref-link" href="/download" target="_blank" rel="noopener">설치·내려받기 안내${s.version ? ` · v${esc(s.version)}` : ''}</a>
      </div>`;
    $('usage').querySelector('.pref-group')?.addEventListener('toggle', (e) => {
      state.prefsOpen = e.target.open;
      const lab = e.target.querySelector('.pref-open'); if (lab) lab.textContent = e.target.open ? '접기' : '열기';
      if (e.target.open) e.target.scrollIntoView({ block: 'start', behavior: 'smooth' }); // 연 설정이 바로 보이게
    });
    checkUsageAlerts(sub, s.alerts || {});
  }

  // 설정한 기준(예: 10·50·80%)을 새로 넘을 때마다 한 번씩 알린다
  function checkUsageAlerts(sub, alerts) {
    const check = (kind, label, value, levels, resetsAt) => {
      if (value === null || value === undefined || !levels || !levels.length) return;
      const crossed = levels.filter((l) => value >= l);
      if (!crossed.length) return;
      const top = Math.max(...crossed);
      const key = `teamag.alert.${kind}`;
      let saved = {};
      try { saved = JSON.parse(localStorageGet(key) || '{}'); } catch { saved = {}; }
      if (saved.resetsAt !== resetsAt) saved = { resetsAt, level: 0 };
      if (top > saved.level) {
        saved.level = top;
        localStorageSet(key, JSON.stringify(saved));
        const when = resetsAt
          ? ` · ${new Date(resetsAt * 1000).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' })} 초기화`
          : '';
        toast(`구독 ${label} 한도의 ${top}%를 넘었습니다 (현재 ${value}%)${when}`);
      }
    };
    check('weekly', '주간', sub.weekly, alerts.weeklyPercent, sub.weeklyResetsAt);
    check('fiveHour', '5시간', sub.fiveHour, alerts.fiveHourPercent, sub.fiveHourResetsAt);
  }

  function renderMain(scroll) {
    const main = $('main');
    document.getElementById('navChat').classList.toggle('active', state.view === 'chat');
    document.getElementById('navTeam').classList.toggle('active', state.view === 'team');
    if (state.view === 'team') {
      const hidden = (state.allMembers || []).filter((m) => m.hidden);
      const sel = state.byId[state.profileId] && !state.byId[state.profileId].hidden ? state.byId[state.profileId] : state.members[0];
      if (sel) state.profileId = sel.id;
      main.innerHTML = `<div class="room-head team-head"><button class="icon-btn back-btn" data-back type="button" aria-label="뒤로">‹</button>
        <div class="title"><h2>팀원 <span class="count">${state.members.length}</span></h2><div class="sub">얼굴을 누르면 그 팀원이 해 온 일을 볼 수 있어요.</div></div>
        <div class="head-actions"><button class="btn primary" data-persona-new type="button">＋ 새 팀원</button></div></div>
        <div class="team-scroll">
          <div class="pick-row" role="tablist" aria-label="팀원 고르기">${state.members.map((m) => `<button type="button" role="tab" class="pick-m ${m.id === state.profileId ? 'on' : ''}" data-profile="${esc(m.id)}" aria-selected="${m.id === state.profileId}" title="${esc(dn(m))} · ${esc(m.role)}">${avatarHtml(m, 'lg')}<span>${esc(dn(m))}</span></button>`).join('')}
            <button type="button" class="pick-m add" data-persona-new><span class="pick-plus" aria-hidden="true">＋</span><span>새 팀원</span></button></div>
          <div id="profSlot">${sel ? profileHtml(sel, state.profiles?.[sel.id]) : ''}</div>
        ${hidden.length ? `<h3 class="hidden-title">숨긴 팀원 · ${hidden.length}</h3><div class="member-grid">${hidden.map((m) => `<article class="mcard dim" style="--c:${esc(m.color)}">
          <div class="mcard-top">${avatarHtml(m, 'xl')}<div class="mcard-title"><h4>${esc(dn(m))}</h4><p>${esc(m.nick ? `${m.name} · ${m.role}` : m.role)}</p></div></div>
          <div class="mcard-foot"><button class="btn small soft" data-persona-show="${esc(m.id)}" type="button">다시 보이기</button></div></article>`).join('')}</div>` : ''}</div>`;
      bindSpot(main);
      if (sel) loadProfile(sel.id);
      return;
    }
    const r = room();
    if (!r) {
      main.innerHTML = '<div class="empty-state"><div class="big">방이 없습니다</div></div>';
      return;
    }
    main.innerHTML = `
      <div class="room-head" id="roomHead"></div>
      <div id="crewSlot"></div>
      <div id="bandSlot"></div>
      <div id="bannerSlot"></div>
      <div class="messages ${state.tab === 'chat' ? '' : 'hidden'}" id="messages"></div>
      <div class="files-view ${state.tab === 'files' ? '' : 'hidden'}" id="filesView"></div>
      <div class="project-view ${state.tab === 'project' ? '' : 'hidden'}" id="projectView"></div>
      <div id="projectSlot" class="${state.tab === 'chat' ? '' : 'hidden'}"></div>
      <div id="approvalSlot" class="${state.tab === 'chat' ? '' : 'hidden'}"></div>
      <div class="working ${state.tab === 'chat' ? '' : 'hidden'}" id="working"></div>
      <aside class="thread-panel hidden" id="threadPanel" aria-label="스레드"></aside>
      <aside class="stage-panel hidden" id="stagePanel" aria-label="결과물"></aside>
      <div class="composer ${state.tab === 'chat' ? '' : 'hidden'}" id="composer">
        <div class="mention-pop hidden" id="mentionPop"></div>
        <div class="composer-box">
          <div class="att-row" id="attRow"></div>
          <textarea id="input" rows="1" placeholder="${r.kind === 'group' ? '메시지 입력 · @로 팀원 호출 (멘션이 없으면 팀장이 받습니다)' : `${esc(dn(state.byId[r.memberIds[0]]) || r.name)}에게 메시지 보내기`}"></textarea>
          <div class="tools">
            <input type="file" id="fileInput" multiple hidden>
            <button class="icon-btn" id="attachBtn" type="button" title="파일 첨부 (끌어다 놓기, Ctrl+V도 됩니다)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"/></svg>
            </button>
            ${r.kind === 'group' ? `<button class="icon-btn" id="atBtn" type="button" title="팀원 멘션"><b style="font-size:16px">@</b></button>` : ''}
            <span class="hint">Enter 보내기 · Shift+Enter 줄바꿈 · 25MB 이하 파일 (영상 200MB)</span>
            <button class="btn primary" id="sendBtn" type="button">보내기</button>
          </div>
        </div>
      </div>`;
    renderHeader();
    renderBanner();
    if (state.thread && state.thread.roomId !== r.id) state.thread = null;
    renderThread('bottom');
    if (state.tab === 'chat') {
      renderMessages(scroll);
      renderProjectSlot();
      renderApprovalsAndWorking();
      renderAttachments();
      bindComposer();
    } else if (state.tab === 'project') renderProjectView();
    else renderFiles();
  }

  const CAP_ICON = {
    web: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>',
    files: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4M9 13h6M9 17h4"/></svg>',
    shot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/></svg>',
    canva: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M15.5 9.5a4 4 0 1 0 0 5"/></svg>',
    figma: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h3v6H9a3 3 0 0 1 0-6zM12 3h3a3 3 0 0 1 0 6h-3zM9 9h3v6H9a3 3 0 0 1 0-6zM9 15h3v3a3 3 0 1 1-3-3z"/><circle cx="15" cy="12" r="3"/></svg>',
    code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v14H4z"/><path d="M8 10l3 2-3 2M13 14h3"/></svg>',
  };
  function memberCardHtml(m) {
    const k = modelKey(m.model);
    const busy = (state.jobs ? Object.values(state.jobs) : []).find((j) => j.memberId === m.id && ['running', 'queued'].includes(j.status));
    return `<article class="mcard person" style="--c:${esc(m.color || '#64748B')}">
      <div class="mcard-top">
        <div class="pa-wrap">${avatarHtml(m, 'xxl')}<i class="presence ${busy ? 'busy' : 'idle'}" title="${busy ? '작업 중' : '대기 중'}"></i></div>
        <div class="mcard-title"><h4>${esc(dn(m))}</h4><p class="role-line">${esc(m.nick ? m.name : '')}${m.nick ? ' · ' : ''}${esc(m.role)}</p>
          <p class="status-line">${busy ? `<span class="dot busy"></span>${esc(busy.activity?.[busy.activity.length - 1]?.text || '작업 중')}` : '<span class="dot"></span>대기 중'}</p></div>
        <span class="model-pill ${k}" title="모델">${MODEL_LABEL[k]}</span>
      </div>
      ${m.bio ? `<p class="mcard-bio">${esc(m.bio)}</p>` : m.perspective ? `<blockquote class="mcard-persp">${esc(m.perspective)}</blockquote>` : ''}
      <dl class="mcard-info">
        ${m.style ? `<div><dt>일하는 방식</dt><dd>${esc(m.style)}</dd></div>` : `<div><dt>말투</dt><dd>${esc(m.tone)}</dd></div>`}
        <div><dt>할 수 있는 일</dt><dd class="cap-list">${(m.capabilities || []).map((c) => `<span class="cap-chip">${CAP_ICON[c] || ''}${CAP_LABEL[c] || esc(c)}</span>`).join('') || '<span class="muted">대화만</span>'}</dd></div>
      </dl>
      <div class="mcard-foot">
        <button class="btn small soft" data-open-dm="${esc(m.id)}" type="button">대화하기</button>
        <button class="btn small ghost" data-persona-edit="${esc(m.id)}" type="button">프로필 편집</button>
        <span class="spacer"></span>
        ${m.custom ? '<span class="origin-tag">내가 만든 팀원</span>' : m.changed ? '<span class="origin-tag">수정됨</span>' : ''}
      </div>
    </article>`;
  }

  // ── 팀원 프로필 (대안_그래픽디자이너 시안: 어두운 무대 + 커서를 따라가는 빛) ──
  function bindSpot(scope) {
    (scope || document).querySelectorAll('.spot').forEach((el) => {
      if (el._spot) return;
      el._spot = true;
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${e.clientX - r.left}px`);
        el.style.setProperty('--my', `${e.clientY - r.top}px`);
      });
    });
  }
  async function loadProfile(id) {
    try {
      const p = await api(`/api/members/${encodeURIComponent(id)}/profile`);
      state.profiles = { ...(state.profiles || {}), [id]: p };
      const slot = $('profSlot');
      if (slot && state.view === 'team' && state.profileId === id && state.byId[id]) {
        slot.innerHTML = profileHtml(state.byId[id], p);
        bindSpot(slot);
      }
    } catch (err) { /* 기록을 못 불러와도 프로필은 보인다 */ }
  }
  const mixHex = (a, b, t) => {
    const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const x = p(a); const y = p(b);
    return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
  };
  function workKind(path) {
    if (/\.(csv|xlsx?|tsv)$/i.test(path)) return ['table', '표'];
    if (/\.(pptx?|key)$/i.test(path)) return ['banner', '발표'];
    if (/\.(json|m?js|ts|py|css|sh|bat)$/i.test(path)) return ['shot', '코드'];
    if (/\.(svg|png|jpe?g|gif|webp)$/i.test(path)) return ['card', '이미지'];
    if (/\.(mp4|m4v|webm|mov)$/i.test(path)) return ['banner', '영상'];
    return ['doc', '문서'];
  }
  function workArt(kind, a) {
    const w = '#FFFDF9';
    const paper = `<rect x="16" y="16" width="68" height="92" rx="4" fill="${w}"/>`;
    const L = (y, wd, c = '#D9D2C4') => `<rect x="24" y="${y}" width="${wd}" height="4" rx="2" fill="${c}"/>`;
    if (kind === 'doc') return paper + `<rect x="24" y="24" width="32" height="6" rx="3" fill="${a}"/>` + L(40, 52) + L(48, 46) + L(56, 52) + L(64, 38) + L(76, 52) + L(84, 44);
    if (kind === 'table') return paper + [0, 1, 2, 3, 4].map((i) => `<rect x="24" y="${26 + i * 14}" width="52" height="10" rx="2" fill="${i ? '#EFEAE0' : a}"/>`).join('') + '<path d="M44 26 V92 M60 26 V92" stroke="#fff" stroke-width="2"/>';
    if (kind === 'banner') return `<rect x="8" y="30" width="84" height="56" rx="5" fill="${a}"/><circle cx="72" cy="58" r="18" fill="#fff" opacity=".28"/><rect x="16" y="46" width="34" height="8" rx="2" fill="#fff"/><rect x="16" y="60" width="24" height="4" rx="2" fill="#fff" opacity=".7"/>`;
    if (kind === 'card') return `<rect x="12" y="12" width="76" height="96" rx="6" fill="${a}"/><circle cx="62" cy="44" r="22" fill="#fff" opacity=".3"/><rect x="20" y="76" width="44" height="8" rx="2" fill="#fff"/>`;
    return `<rect x="10" y="22" width="80" height="78" rx="6" fill="${w}"/><rect x="10" y="22" width="80" height="12" rx="6" fill="${a}"/><rect x="18" y="44" width="40" height="4" rx="2" fill="${a}"/><rect x="24" y="54" width="46" height="4" rx="2" fill="#D9D2C4"/><rect x="24" y="64" width="34" height="4" rx="2" fill="#D9D2C4"/><rect x="18" y="74" width="28" height="4" rx="2" fill="${a}"/>`;
  }
  function workTileHtml(w, m, i) {
    const name = baseName(w.path);
    const c = m.color || '#7456E8';
    let media;
    if (isHtml(w.path)) media = `<div class="wt-frame"><iframe src="${fileUrl(w.roomId, w.path)}" sandbox="allow-scripts" loading="lazy" tabindex="-1" title="${esc(name)} 미리보기" scrolling="no"></iframe></div>`;
    else if (isImage(w.path)) media = `<img src="${fileUrl(w.roomId, w.path)}" alt="" loading="lazy">`;
    else if (isVideo(w.path)) media = `<video src="${fileUrl(w.roomId, w.path)}#t=0.5" muted playsinline preload="metadata"></video>`;
    else {
      const [k] = workKind(w.path);
      media = `<div class="wt-art" style="background:linear-gradient(${150 + i * 23}deg,${mixHex(c, '#FFFFFF', 0.55)},${mixHex(c, '#1F1633', 0.25)})"><svg viewBox="0 0 100 125" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${workArt(k, mixHex(c, '#1F1633', 0.1))}</svg></div>`;
    }
    const kindLabel = isHtml(w.path) ? '화면' : workKind(w.path)[1];
    const room = state.rooms.find((r) => r.id === w.roomId);
    return `<button type="button" class="wtile" data-preview="${esc(w.path)}" data-preview-room="${esc(w.roomId)}" title="${esc(w.path)}">${media}
      <span class="wt-cap">${esc(name)}<small>${kindLabel}${room ? ` · ${esc(room.name)}` : ''}</small></span></button>`;
  }
  function profileHtml(m, p) {
    const busy = (state.jobs ? Object.values(state.jobs) : []).find((j) => j.memberId === m.id && ['running', 'queued'].includes(j.status));
    const stat = (label, v, hint) => `<div class="pstat" title="${esc(hint)}"><span>${label}</span><div class="b"><i style="width:${v}%"></i></div><b>${v}</b></div>`;
    const stats = !p ? '<p class="pstat-note">기록을 불러오는 중…</p>'
      : p.checked ? stat('품질 통과', p.passRate, `품질 검사를 받은 결과물 ${p.checked}개 중 최종 통과 비율`)
        + stat('한 번에', p.firstPassRate, '보완 없이 첫 검사에서 통과한 비율')
        + (p.checklist != null ? stat('체크리스트', p.checklist, '분야 체크리스트 평균 충족률') : '')
      : '<p class="pstat-note">아직 품질 검사를 거친 결과물이 없어요. 기획·마케팅·콘텐츠·개발 같은 일을 맡기면 여기에 쌓여요.</p>';
    const intro = m.bio || m.perspective || m.style || '';
    const works = p?.works || [];
    const groupRoom = state.rooms.find((r) => r.id === 'team-all') || state.rooms.find((r) => r.kind === 'group' && r.memberIds.includes(m.id));
    return `<div class="prof">
      <section class="phero spot" aria-label="${esc(dn(m))} 프로필">
        <div class="pedestal">${avatarHtml(m, 'hero')}</div>
        <h2>${esc(dn(m))}<span class="pchip ${busy ? 'on' : ''}">${busy ? esc(busy.activity?.[busy.activity.length - 1]?.text?.slice(0, 18) || '작업 중') : '대기 중'}</span></h2>
        <div class="prole">${esc(m.nick ? `${m.name} · ${m.role}` : m.role)}</div>
        ${intro ? `<q>${esc(intro)}</q>` : ''}
        <div class="pstats">${stats}</div>
        <div class="pnums"><div><strong>${p ? p.done : '–'}</strong>완료한 일</div><div><strong>${p ? p.files : '–'}</strong>만든 결과물</div><div><strong>${p ? p.rooms : '–'}</strong>함께한 방</div></div>
        <div class="pacts">
          ${groupRoom ? `<button class="btn primary" data-assign="${esc(m.id)}" data-assign-room="${esc(groupRoom.id)}" type="button">${esc(dn(m))}에게 일 맡기기</button>` : ''}
          <button class="btn on-dark" data-open-dm="${esc(m.id)}" type="button">대화하기</button>
          <button class="btn on-dark ghost" data-persona-edit="${esc(m.id)}" type="button">프로필 편집</button>
        </div>
      </section>
      <section class="pside">
        <h3>결과물<small>${p ? (works.length ? `최근 ${works.length}개` : '') : ''}</small></h3>
        ${!p ? '<div class="pworks-empty">불러오는 중…</div>'
          : works.length ? `<div class="pworks">${works.map((w, i) => workTileHtml(w, m, i)).join('')}</div>`
          : `<div class="pworks-empty">아직 ${esc(dn(m))} 님이 만든 파일이 없어요.</div>`}
        <dl class="pinfo">
          ${m.style ? `<div><dt>일하는 방식</dt><dd>${esc(m.style)}</dd></div>` : ''}
          ${m.perspective && m.perspective !== intro ? `<div><dt>관점</dt><dd>${esc(m.perspective)}</dd></div>` : ''}
          <div><dt>말투</dt><dd>${esc(m.tone || '')}</dd></div>
          <div><dt>할 수 있는 일</dt><dd class="cap-list">${(m.capabilities || []).map((c) => `<span class="cap-chip">${CAP_ICON[c] || ''}${CAP_LABEL[c] || esc(c)}</span>`).join('') || '<span class="muted">대화만</span>'}</dd></div>
          <div><dt>모델</dt><dd>${MODEL_LABEL[modelKey(m.model)] || esc(m.model || '')}</dd></div>
        </dl>
      </section>
    </div>`;
  }

  // ── 결과물 카드 (최종_디자인 시안의 .stage): 이 방의 최신 결과물을 오른쪽에 ──
  // ≥1360px 432px · 1100~1359px 360px 로 늘 보이고, 그보다 좁으면 머리줄 [결과물] 버튼으로 연다.
  // 스레드와 같이 열지 않는다 (스레드가 열리면 잠시 숨긴다).
  state.stagePref = state.stagePref || {};
  function stageFile(roomId) {
    // 최근 메시지부터: 최종본 > 화면(HTML)·이미지 > 그 밖의 파일. 최종본·화면은 최근 20개 메시지 안에서 찾는다.
    const list = (state.messages[roomId] || []).filter((m) => m.authorKind === 'agent' && (m.files || []).some((f) => !/(^|\/)(uploads|\.work)\//.test(f.path)));
    if (!list.length) return null;
    const recent = list.slice(-20).reverse();
    const filesOf = (m) => m.files.filter((f) => !/(^|\/)(uploads|\.work)\//.test(f.path));
    for (const test of [(f, m) => fileStage(f, m).key === 'final', (f) => isHtml(f.path) || isImage(f.path)]) {
      for (const m of recent) {
        const f = filesOf(m).find((x) => test(x, m));
        if (f) return { f, m, count: filesOf(m).length };
      }
    }
    const m = recent[0];
    return { f: filesOf(m)[0], m, count: filesOf(m).length };
  }
  const stageWide = () => window.innerWidth >= 1100;
  function stageShown(roomId) {
    if (!stageFile(roomId) || state.tab !== 'chat' || state.view !== 'chat') return false;
    const pref = state.stagePref[roomId];
    return pref === undefined ? stageWide() : pref;
  }
  function renderStage() {
    const panel = $('stagePanel');
    const main = $('main');
    if (!panel || !main) return;
    const r = room();
    const show = r && stageShown(r.id) && !state.thread;
    main.classList.toggle('stage-open', Boolean(show));
    main.classList.toggle('stage-drawer', Boolean(show) && !stageWide());
    const btn = main.querySelector('[data-stage-toggle]');
    if (btn) { btn.classList.toggle('on', Boolean(show)); btn.setAttribute('aria-pressed', String(Boolean(show))); }
    if (!show) { panel.classList.add('hidden'); panel.innerHTML = ''; return; }
    const { f, m, count } = stageFile(r.id);
    const top = $('messages')?.offsetTop || 64;
    panel.style.top = window.innerWidth > 860 ? `${top}px` : '0px';
    const name = baseName(f.path);
    const author = state.byId[m.authorId];
    const makers = [...new Set([m.authorId, ...(m.thread?.authors || [])])].filter((a) => a && a !== 'null' && state.byId[a]);
    const live = activeJobsIn(r.id).filter((j) => j.status === 'running');
    const kind = isHtml(f.path) ? '화면' : isImage(f.path) ? '이미지' : workKind(f.path)[1];
    const st = fileStage(f, m);
    const media = isHtml(f.path)
      ? `<div class="sg-frame"><iframe src="${fileUrl(r.id, f.path)}" sandbox="allow-scripts" loading="lazy" tabindex="-1" title="${esc(name)} 미리보기" scrolling="no"></iframe></div>`
      : isImage(f.path) ? `<div class="sg-frame img"><img src="${fileUrl(r.id, f.path)}" alt="${esc(name)}"></div>`
      : `<div class="sg-frame art" style="background:linear-gradient(150deg,${mixHex(author?.color || '#7456E8', '#FFFFFF', 0.55)},${mixHex(author?.color || '#7456E8', '#1F1633', 0.25)})"><svg viewBox="0 0 100 125" aria-hidden="true">${workArt(workKind(f.path)[0], mixHex(author?.color || '#7456E8', '#1F1633', 0.1))}</svg></div>`;
    const prev = panel.querySelector('.sg-frame iframe')?.getAttribute('src');
    const html = `<div class="stage">
      <div class="sg-top"><span class="sg-tag">${st.label} · ${kind}</span>${!stageWide() || window.innerWidth <= 860 ? '<button class="icon-btn" data-stage-close type="button" aria-label="결과물 닫기">✕</button>' : '<button class="icon-btn" data-stage-close type="button" aria-label="결과물 접기" title="접기">›</button>'}</div>
      <h3 title="${esc(f.path)}">${esc(name.replace(/\.[^.]+$/, ''))}</h3>
      <div class="sg-sub">${esc(dn(author) || '')} · ${esc(timeText(m.createdAt, true))}${count > 1 ? ` · 파일 ${count}개 중 하나` : ''}</div>
      <button type="button" class="sg-view" data-preview="${esc(f.path)}" data-preview-room="${esc(r.id)}" aria-label="${esc(name)} 크게 보기">${media}
        ${live.length ? `<span class="sg-live"><i></i>${esc(dn(state.byId[live[0].memberId]) || live[0].memberName)} 작업 중${live.length > 1 ? ` 외 ${live.length - 1}명` : ''}</span>` : ''}</button>
      ${makers.length ? `<div class="sg-makers"><span class="tc-stack">${makers.slice(0, 5).map((id) => avatarHtml(state.byId[id], 'sm')).join('')}</span><span><b>만든 사람</b> ${makers.slice(0, 3).map((id) => esc(dn(state.byId[id]))).join(', ')}${makers.length > 3 ? ` 외 ${makers.length - 3}명` : ''}</span></div>` : ''}
      <div class="sg-acts"><button class="btn" type="button" data-preview="${esc(f.path)}" data-preview-room="${esc(r.id)}">미리 보기</button>
        <button class="btn primary" type="button" data-stage-fix="${esc(m.authorId || '')}" data-stage-name="${esc(name)}">수정 요청</button></div>
    </div>`;
    // 같은 파일이면 iframe을 다시 불러오지 않는다 (깜빡임 방지)
    if (prev && prev === fileUrl(r.id, f.path) && panel.dataset.key === `${f.path}|${live.length}|${makers.length}`) return;
    panel.dataset.key = `${f.path}|${live.length}|${makers.length}`;
    panel.innerHTML = html;
    panel.classList.remove('hidden');
    fitStage();
  }
  function fitStage() {
    const fr = document.querySelector('.sg-frame:not(.img):not(.art)');
    if (fr) fr.style.setProperty('--sg-s', String(fr.clientWidth / 1440));
  }
  addEventListener('resize', () => { if (state.view === 'chat' && $('stagePanel')) renderStage(); });

  // ── 빈 방 화면: 팀이 자리에 앉아 기다린다 ──
  function emptyRoomHtml(r) {
    const members = roomMembers(r);
    if (r.kind === 'group') {
      const leader = members.find((m) => m.id === 'leader') || members[0];
      const others = members.filter((m) => m !== leader);
      const scene = [others[0], leader, others[1]].filter(Boolean);
      const sugg = [
        ['앱 기획 시작하기', '시장 조사부터 메인 화면 시안까지', '재즈 즉흥연주 연습 앱 기획을 시작해줘. 시장 조사와 메인 화면 시안까지'],
        ['카드뉴스 만들기', '문구·디자인·검수까지 한 번에', '신제품 런칭 카드뉴스 5장 만들어줘. 제품: '],
        ['사이트 첫 화면 점검', '고칠 점과 개선 시안', '이 사이트 첫 화면에서 고칠 점을 찾고 개선 시안을 만들어줘: '],
      ];
      return `<div class="room-empty">
        <div class="re-scene" aria-hidden="true"><div class="re-floor"></div>${scene.map((m) => avatarHtml(m, 'scene')).join('')}<div class="re-desk"></div></div>
        <h2>팀이 자리에 앉았어요</h2>
        <p class="re-lead">무엇을 만들어 볼까요? 한 줄만 써 주시면 ${esc(dn(leader))} 님이 팀원에게 나눠 맡겨요.</p>
        <div class="re-sugg">${sugg.map(([b, sm, t]) => `<button type="button" data-suggest="${esc(t)}"><b>${b}</b><small>${sm}</small></button>`).join('')}</div>
        <div class="re-wait" aria-label="대기 중인 팀원 ${members.length}명">${members.map((m) => avatarHtml(m, 'md')).join('')}</div>
        <div class="re-cap">${members.length}명 모두 대기 중이에요 · @이름으로 한 사람을 바로 부를 수도 있어요</div>
      </div>`;
    }
    const m = members[0];
    const sugg = [
      ['자기소개 듣기', '맡길 수 있는 일을 알려줘요', '자기소개와 내가 맡길 수 있는 일을 알려줘'],
      ['아이디어 검토', `${m?.role || '전문가'} 관점에서`, '내 아이디어를 검토해줘: '],
      ['이번 주 할 일', '같이 할 일을 정리해요', '이번 주에 너와 같이 할 일을 정리해줘'],
    ];
    return `<div class="room-empty">
      <div class="re-scene one" aria-hidden="true"><div class="re-floor"></div>${m ? avatarHtml(m, 'scene') : ''}<div class="re-desk"></div></div>
      <h2>${esc(dn(m) || r.name)} 님이 기다리고 있어요</h2>
      <p class="re-lead">${esc(m?.role || '')}</p>
      <div class="re-sugg">${sugg.map(([b, sm, t]) => `<button type="button" data-suggest="${esc(t)}"><b>${b}</b><small>${esc(sm)}</small></button>`).join('')}</div>
    </div>`;
  }

  function renderHeader() {
    const head = $('roomHead');
    const r = room();
    if (!head || !r) return;
    const members = roomMembers(r);
    const running = activeJobsIn(r.id).length;
    const p = proj(r.id);
    const sub = r.kind === 'group' ? `팀원 ${members.length}명` : esc(members[0]?.role || '');
    head.innerHTML = `
      <button class="icon-btn back-btn" data-back type="button" aria-label="목록으로">‹</button>
      ${avatarHtml(r, 'lg')}
      <div class="title"><h2>${esc(roomTitle(r))}</h2><div class="sub">${sub}</div></div>
      ${r.kind === 'group' && state.tab !== 'chat' ? `<div class="stack" title="${esc(members.map(dn).join(', '))}">${members.slice(0, 6).map((m) => avatarHtml(m, 'sm')).join('')}${members.length > 6 ? `<div class="avatar sm group">+${members.length - 6}</div>` : ''}</div>` : ''}
      <div class="tabs">
        <button class="tab ${state.tab === 'chat' ? 'active' : ''}" data-tab="chat" type="button">채팅</button>
        <button class="tab ${state.tab === 'files' ? 'active' : ''}" data-tab="files" type="button">파일</button>
        ${r.kind === 'group' ? `<button class="tab ${state.tab === 'project' ? 'active' : ''}" data-tab="project" type="button">프로젝트${projectActive(p) ? '<span class="tab-dot"></span>' : ''}</button>` : ''}
      </div>
      <div class="head-actions">
        ${state.tab === 'chat' && stageFile(r.id) ? `<button class="btn stage-btn ${stageShown(r.id) && !state.thread ? 'on' : ''}" data-stage-toggle type="button" aria-pressed="${stageShown(r.id) && !state.thread}" title="이 방의 최신 결과물">결과물</button>` : ''}
        ${running || projectWorking(p) ? `<button class="btn stop" data-stop type="button">작업 중단${running ? ` (${running})` : ''}</button>` : ''}
        ${r.kind === 'group' && !projectActive(p) ? '<button class="btn primary" data-kickoff type="button" title="각 파트가 질문하고, 팀장이 계획과 모델 배정을 짠 뒤 승인받고 시작합니다">킥오프</button>' : ''}
        ${r.kind === 'group' ? '<button class="btn" data-manage type="button">방 설정</button>' : '<button class="btn" data-reset type="button" title="이 팀원이 이전 대화를 잊고 새로 시작합니다">새 대화</button>'}
      </div>`;
    renderCrew();
    renderBand();
    renderStage();
  }

  // 팀원 줄: 그룹 방 위쪽에 얼굴과 지금 상태. 누르면 그 팀원을 @멘션한다.
  const lastAct = (j) => j?.activity?.[j.activity.length - 1]?.text || '';
  function jobLabel(j) {
    if (j.status === 'queued') return '차례 기다림';
    if (j.waitingApproval) return '승인 대기';
    let t = lastAct(j).trim();
    if (!t) return '생각 중';
    if (t.includes(':')) return t.split(':')[0].trim().slice(0, 8); // "웹 검색: …" → "웹 검색"
    t = t.replace(/\s*(하는\s*)?중(입니다)?\.?$/, '').trim();
    const w = t.split(/\s+/);
    if (w.length > 1 && /는$/.test(w[w.length - 1])) w.pop(); // "쓰는", "기다리는" 같은 끝말은 뺀다
    w[w.length - 1] = w[w.length - 1].replace(/(을|를)$/, '');
    const two = w.slice(-2).join(' ');
    return two.length <= 7 ? two : w[w.length - 1].slice(0, 7);
  }
  function renderCrew() {
    const slot = $('crewSlot');
    const r = room();
    if (!slot) return;
    if (!r || r.kind !== 'group' || state.tab !== 'chat') { slot.className = ''; slot.innerHTML = ''; return; }
    const jobs = activeJobsIn(r.id);
    const members = roomMembers(r).sort((a, b) => (b.id === 'leader') - (a.id === 'leader'));
    slot.className = 'crew';
    slot.innerHTML = members.map((m) => {
      const j = jobs.find((x) => x.memberId === m.id);
      const tip = `${dn(m)}${m.nick ? ` · ${m.name}` : ''}${j ? ` — ${lastAct(j) || '작업 중'}` : ' — 대기 중'} (누르면 @멘션)`;
      return `<button class="crew-m ${j ? 'work' : 'idle'}" data-crew="${esc(m.id)}" type="button" title="${esc(tip)}">
        <span class="crew-ring">${avatarHtml(m)}</span><b>${esc(dn(m))}</b><em>${esc(j ? jobLabel(j) : m.id === 'leader' ? '팀장' : '대기')}</em></button>`;
    }).join('');
  }

  // 진행 띠: 프로젝트면 진행률과 단계, 아니면 지금 일하는 사람
  function renderBand() {
    const slot = $('bandSlot');
    const r = room();
    if (!slot) return;
    if (!r || state.tab !== 'chat') { slot.innerHTML = ''; return; }
    const p = proj(r.id);
    if (r.kind === 'group' && p && ['running', 'paused', 'reviewing', 'reviewed'].includes(p.status)) { slot.innerHTML = progressBarHtml(p); return; }
    const jobs = activeJobsIn(r.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (!jobs.length) { slot.innerHTML = ''; return; }
    const people = [...new Set(jobs.map((j) => j.memberId))].map((id) => state.byId[id]).filter(Boolean);
    const mins = Math.max(0, Math.round((Date.now() - new Date(jobs[0].createdAt).getTime()) / 60000));
    const steps = jobs.slice(0, 6).map((j) => `<div class="${j.status === 'queued' ? '' : 'run'}" title="${esc(lastAct(j))}">${esc(dn(state.byId[j.memberId]) || j.memberName)}</div>`).join('');
    slot.innerHTML = `<div class="band"><div class="band-big">${people.length}<small>명</small></div>
      <div class="band-t">지금 ${people.length}명이 일하고 있어요<span>${mins ? `${mins}분째 진행 중` : '방금 시작'} · ${esc(people.map(dn).join(', '))}</span></div>
      <div class="band-steps">${steps}</div></div>`;
  }

  function renderBanner() {
    const slot = $('bannerSlot');
    if (!slot) return;
    const others = state.approvals.filter((a) => a.roomId !== state.currentRoomId);
    if (!others.length) { slot.innerHTML = ''; return; }
    const target = others[0];
    const rname = room(target.roomId)?.name || '';
    slot.innerHTML = `<button class="banner" data-goto="${esc(target.roomId)}" type="button">승인 대기 ${others.length}건 · ${esc(target.memberName)} (${esc(rname)}) · 눌러서 확인</button>`;
  }

  function fileCardHtml(roomId, f, st) {
    const ext = (baseName(f.path).split('.').pop() || '').toLowerCase();
    const cls = isImage(f.path) ? 'img' : ['html', 'htm'].includes(ext) ? 'html' : ext === 'md' ? 'md' : ext === 'csv' ? 'csv' : ext === 'pdf' ? 'pdf' : ['js', 'mjs', 'ts', 'py', 'json', 'css'].includes(ext) ? 'code' : '';
    const name = f.name || baseName(f.path);
    const mdAttr = ext === 'md' ? ` data-md-view="${esc(f.path)}" data-md-room="${esc(roomId)}"` : '';
    return `<a class="file-card" href="${fileUrl(roomId, f.path)}" target="_blank" rel="noopener" title="${esc(f.path)}"${mdAttr}>
      <span class="ext ${cls}">${esc(ext.toUpperCase().slice(0, 4) || 'FILE')}</span>
      <span class="txt"><div class="fn">${st && st.key !== 'result' ? `<span class="stage-badge ${st.key}">${st.label}</span>` : ''}${esc(name)}</div><div class="fs">${f.size !== undefined ? sizeText(f.size) : ''}${ext === 'html' ? ' · 브라우저로 열림' : ext === 'md' ? ' · 앱에서 바로 읽기' : ''}</div></span>
    </a>`;
  }

  // ---- 디자인 함께 만들기: 방향 카드, 라운드 기록 ----
  function specOptionHtml(o, attrs = '') {
    return `<span class="gate-axis">${esc(o.axis)} · ${esc(o.member)}</span>
      <span class="gate-name">${o.id}. ${esc(o.name)}</span>
      <span class="gate-swatches">${(o.palette || []).map((c) => `<i style="background:${esc(c)}" title="${esc(c)}"></i>`).join('')}</span>
      ${o.concept ? `<span class="gate-concept">${esc(o.concept)}</span>` : ''}
      ${o.risk ? `<span class="gate-risk">위험: ${esc(o.risk)}</span>` : ''}${attrs}`;
  }
  function designChooseHtml(m) {
    const d = m.meta.designChoose;
    const waiting = d.status === 'waiting';
    const head = waiting
      ? '디자인 방향을 골라 주세요 <span class="gate-sub">5분 안에 고르지 않으면 팀장이 고른 방향으로 진행합니다</span>'
      : d.status === 'chosen' ? `${d.chosen}번 방향으로 진행합니다` : d.status === 'cancelled' ? '디자인 작업이 중단되었습니다' : '시간이 지나 팀장이 고른 방향으로 진행합니다';
    return `<div class="gate-card ${waiting ? '' : 'done'}" data-gate="${esc(d.stamp)}">
      <div class="gate-head">${head}</div>
      <div class="gate-grid">${d.options.map((o) => `<button type="button" class="gate-opt ${d.chosen === o.id ? 'chosen' : ''}" ${waiting ? `data-choose="${o.id}"` : 'disabled'}>${specOptionHtml(o)}</button>`).join('')}</div>
      ${waiting ? '<input class="gate-note" maxlength="300" placeholder="덧붙일 말 (선택) 예: 2번 골격 + 1번의 CTA">' : ''}
    </div>`;
  }
  function jamRoundHtml(m) {
    const r = m.meta.jamRound;
    const who = state.byId[r.writer];
    if (r.kind === 'specs') {
      return `<div class="jam-round specs"><div class="jr-head">방향 스펙 ${r.options.length}개 <a href="${fileUrl(m.roomId, r.file)}" target="_blank" rel="noopener">카드로 보기</a></div>
        <div class="gate-grid">${r.options.map((o) => `<div class="gate-opt static">${specOptionHtml(o)}</div>`).join('')}</div></div>`;
    }
    const thumb = r.shot ? `<button type="button" class="jr-shot" data-preview="${esc(r.shot)}" data-preview-room="${esc(m.roomId)}"><img src="${fileUrl(m.roomId, r.shot)}" alt="라운드 캡처" loading="lazy"></button>` : '';
    const label = r.kind === 'skeleton' ? '골격' : `라운드 ${r.round}`;
    const badges = r.kind === 'round' && !r.early ? `<span class="jr-badge ok">반영 ${r.applied}</span><span class="jr-badge">보류 ${r.held}</span><span class="jr-badge">고칠 점 ${r.mustFix}</span>` : r.early ? '<span class="jr-badge ok">고칠 점 없음 · 일찍 마침</span>' : '';
    return `<div class="jam-round">${thumb}<div class="jr-body">
      <div class="jr-head">${who ? avatarHtml(who) : ''}<b>${esc(label)}</b>${who ? ` · ${esc(who.name)} 편집` : ''}</div>
      <div class="jr-badges">${badges}</div>
      ${(r.mustFixLines || []).length ? `<ul class="jr-fix">${r.mustFixLines.map((l) => `<li>${esc(l.replace(/^\s*[-*]\s*/, ''))}</li>`).join('')}</ul>` : ''}
    </div></div>`;
  }

  // 팀장 정리 답의 내부 구분 표시를 읽기 좋게
  const cleanText = (t) => String(t || '').replace(/<<<요약>>>/g, '**보고서 요약**').replace(/<<<보고>>>/g, '**최종 보고**');
  function messageHtml(m, prev) {
    const sameAuthor = prev && prev.authorKind === m.authorKind && prev.authorId === m.authorId && prev.authorKind !== 'system' &&
      new Date(m.createdAt) - new Date(prev.createdAt) < 5 * 60 * 1000;
    let dayLine = '';
    if (!prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString()) {
      dayLine = `<div class="day">${esc(dayText(m.createdAt))}</div>`;
    }
    if (m.authorKind === 'system') {
      if (m.meta?.designChoose) return `${dayLine}${designChooseHtml(m)}`;
      if (m.meta?.jamRound) return `${dayLine}${jamRoundHtml(m)}`;
      if (m.meta?.usageReport) return `${dayLine}<div class="system usage-report">${String(m.text).split('\n').map((l) => `<div>${inline(l)}</div>`).join('')}</div>`;
      return `${dayLine}<div class="system ${m.meta?.error ? 'error' : ''}">${inline(m.text)}</div>`;
    }
    const files = [...(m.attachments || []), ...(m.files || [])];
    const filesHtml = m.authorKind === 'agent' && (m.files || []).length
      ? outputsHtml(m)
      : files.length
        ? `<div class="files">${files.map((f) => fileCardHtml(m.roomId, f)).join('')}</div>${files.filter((f) => isImage(f.path)).slice(0, 3).map((f) => `<img class="thumb" src="${fileUrl(m.roomId, f.path)}" alt="${esc(baseName(f.path))}" loading="lazy" data-preview="${esc(f.path)}" data-preview-room="${esc(m.roomId)}">`).join('')}`
        : '';
    if (m.authorKind === 'user') {
      const cont = sameAuthor && !dayLine;
      return `${dayLine}<div class="msg mine ${cont ? 'cont' : 'first'}">${avatarHtml(ME)}<div class="body">
        ${cont ? '' : `<div class="who"><b>나</b><time>${esc(timeText(m.createdAt))}</time></div>`}
        ${m.text ? `<div class="bubble md">${md(m.text)}</div>` : ''}${filesHtml}${threadChipHtml(m)}</div></div>`;
    }
    const who = state.byId[m.authorId] || { name: m.authorId, color: '#64748B' };
    const meta = m.meta || {};
    const metaBits = [];
    if (meta.model) metaBits.push(MODEL_LABEL[modelKey(meta.model)]);
    if (meta.durationMs) metaBits.push(`${(meta.durationMs / 1000).toFixed(0)}초`);
    if (meta.toolCalls) metaBits.push(`도구 ${meta.toolCalls}회`);
    if (meta.tokens) metaBits.push(`토큰 ${Number(meta.tokens).toLocaleString('ko-KR')}`);
    if (meta.usage?.calls > 1 || meta.project === 'final') {
      const u = meta.usage || {};
      const five = u.fiveStart !== null && u.fiveStart !== undefined && u.fiveEnd !== null && u.fiveEnd !== undefined ? ` · 5시간 ${u.fiveStart}%→${u.fiveEnd}%` : '';
      metaBits.push(`이번 요청 전체: 호출 ${u.calls || 0}회 · 토큰 ${Number(u.tokens || 0).toLocaleString('ko-KR')}${five}`);
    }
    const cont = sameAuthor && !dayLine;
    return `${dayLine}<div class="msg ${cont ? 'cont' : 'first'}">${avatarHtml(who)}<div class="body">
      ${cont ? '' : `<div class="who">${whoLabel(who)}<span class="ai-badge">AI</span><time>${esc(timeText(m.createdAt))}</time></div>`}
      <div class="bubble md">${md(cleanText(m.text))}</div>${filesHtml}
      ${threadChipHtml(m)}
      <div class="meta">${esc(metaBits.join(' · '))}${feedbackHtml(m)}</div></div></div>`;
  }

  const ME = { name: '나', color: '#334155' };

  // ---------- 결과물 보기 (채팅 안 미리보기 + 최종/작업 중 구분) ----------
  const isHtml = (p) => /\.html?$/i.test(p);
  // 최종본 / 대안 / 작업 중 / 결과물
  function fileStage(f, m) {
    const name = baseName(f.path);
    if (/^최종[_\s-]/.test(name) || m?.meta?.project === 'final' || f.finalReport) return { key: 'final', label: '최종본' };
    if (/^대안/.test(name)) return { key: 'alt', label: '대안' };
    if (m ? m.threadId : f.stage === 'process') return { key: 'work', label: '작업 중' };
    return { key: 'result', label: '결과물' };
  }
  const STAGE_ORDER = { final: 0, result: 1, alt: 2, work: 3 };
  function previewTileHtml(roomId, f, st) {
    const name = f.name || baseName(f.path);
    const media = isHtml(f.path)
      ? `<div class="pv-frame"><iframe src="${fileUrl(roomId, f.path)}" sandbox="allow-scripts" loading="lazy" tabindex="-1" title="${esc(name)} 미리보기" scrolling="no"></iframe></div>`
      : isVideo(f.path)
        ? `<div class="pv-frame img video"><video src="${fileUrl(roomId, f.path)}#t=0.5" muted playsinline preload="metadata"></video></div>`
        : `<div class="pv-frame img"><img src="${fileUrl(roomId, f.path)}" alt="${esc(name)}" loading="lazy"></div>`;
    return `<div class="pv-tile ${st.key}">
      <button class="pv-open" type="button" data-preview="${esc(f.path)}" data-preview-room="${esc(roomId)}" aria-label="${esc(name)} 크게 보기">${media}</button>
      <div class="pv-meta"><span class="stage-badge ${st.key}">${st.label}</span><span class="pv-name" title="${esc(f.path)}">${esc(name)}</span>
        <a class="pv-link" href="${fileUrl(roomId, f.path)}" target="_blank" rel="noopener" title="새 창으로 열기">↗</a></div>
    </div>`;
  }
  function outputsHtml(m) {
    const list = (m.files || []).map((f) => ({ f, st: fileStage(f, m) })).sort((a, b) => STAGE_ORDER[a.st.key] - STAGE_ORDER[b.st.key]);
    const visual = list.filter(({ f }) => isHtml(f.path) || isImage(f.path) || isVideo(f.path));
    const others = list.filter(({ f }) => !isHtml(f.path) && !isImage(f.path) && !isVideo(f.path));
    const shown = visual.slice(0, m.threadId ? 2 : 4);
    const rest = [...visual.slice(shown.length), ...others];
    return `${shown.length ? `<div class="pv-grid ${shown.length === 1 ? 'one' : ''}">${shown.map(({ f, st }) => previewTileHtml(m.roomId, f, st)).join('')}</div>` : ''}
      ${rest.length ? `<div class="files">${rest.map(({ f, st }) => fileCardHtml(m.roomId, f, st)).join('')}</div>` : ''}`;
  }
  // 크게 보기: PC·태블릿·모바일 너비를 바꿔 가며 본다
  function openPreview(roomId, rel) {
    const root = $('modalRoot');
    const html = isHtml(rel);
    let width = 1440;
    const render = () => {
      root.innerHTML = `<div class="modal-bg" data-close-modal><div class="modal preview-modal" role="dialog" aria-modal="true">
        <div class="mdv-head"><b>${esc(baseName(rel))}</b><span class="spacer"></span>
          ${html ? `<div class="seg">${[[1440, 'PC'], [820, '태블릿'], [390, '모바일']].map(([w, l]) => `<button type="button" class="${w === width ? 'on' : ''}" data-pw="${w}">${l}</button>`).join('')}</div>` : ''}
          <a class="btn small" href="${fileUrl(roomId, rel)}" target="_blank" rel="noopener">새 창</a>
          <a class="btn small" href="${fileUrl(roomId, rel, true)}">내려받기</a>
          <button class="btn small" data-close-modal type="button">닫기</button></div>
        <div class="pv-stage" id="pvStage">${html
          ? `<div class="pv-device" style="--w:${width}px"><iframe src="${fileUrl(roomId, rel)}" sandbox="allow-scripts allow-popups" title="미리보기"></iframe></div>`
          : isVideo(rel)
            ? `<video class="pv-video" src="${fileUrl(roomId, rel)}" controls autoplay playsinline></video>`
            : `<img src="${fileUrl(roomId, rel)}" alt="${esc(baseName(rel))}">`}</div></div></div>`;
      fitPreview();
    };
    root.onclick = (e) => {
      if (e.target.matches('[data-close-modal]')) { root.innerHTML = ''; root.onclick = null; return; }
      const b = e.target.closest('[data-pw]');
      if (b) { width = Number(b.dataset.pw); render(); }
    };
    render();
  }
  // PC 너비가 창보다 넓으면 줄여서 맞춘다
  function fitPreview() {
    const stage = $('pvStage');
    const dev = stage?.querySelector('.pv-device');
    if (!dev) return;
    const w = parseInt(dev.style.getPropertyValue('--w'), 10);
    const scale = Math.min(1, (stage.clientWidth - 24) / w);
    dev.style.transform = `scale(${scale})`;
    dev.style.height = `${(stage.clientHeight - 24) / scale}px`;
  }
  addEventListener('resize', () => fitPreview());
  // 채널 메시지 아래 "답글 N개" (GenTeam처럼 팀 대화는 스레드에)
  function threadChipHtml(m) {
    if (m.threadId) return '';
    const t = m.thread;
    const working = Object.values(state.jobs).some((j) => j.threadId === m.id && ['queued', 'running'].includes(j.status));
    if (t?.count || working) {
      const authors = (t?.authors || []).filter((a) => a && a !== 'null').slice(0, 5);
      return `<button class="thread-chip ${state.thread?.rootId === m.id ? 'on' : ''}" data-thread="${m.id}" type="button">
        <span class="tc-stack">${authors.map((a) => avatarHtml(state.byId[a] || ME, 'xs')).join('')}</span>
        <b>답글 ${t?.count || 0}개</b>${working ? '<span class="dots"><i></i><i></i><i></i></span><span class="muted">팀이 작업 중</span>' : t?.lastAt ? `<span class="muted">마지막 답글 ${esc(timeText(t.lastAt))}</span>` : ''}
      </button>`;
    }
    if (m.meta?.threadRoot) return `<button class="thread-chip" data-thread="${m.meta.threadRoot}" type="button"><b>팀 대화 보기</b><span class="muted">회의·작성·피드백 과정</span></button>`;
    return '';
  }

  const THUMB = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2.2 2.6L12.6 10H18a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 16.8 20H7"/></svg>';
  function feedbackHtml(m) {
    const v = m.meta?.feedback?.value || 0;
    const note = m.meta?.feedback?.note;
    return `<span class="fb ${v ? 'set' : ''}">
      <button type="button" class="${v === 1 ? 'on' : ''}" data-fb="${m.id}" data-val="1" title="좋아요 (팀원 취향 학습에 쓰입니다)" aria-label="좋아요">${THUMB}</button>
      <button type="button" class="down ${v === -1 ? 'on' : ''}" data-fb="${m.id}" data-val="-1" title="${note ? `아쉬운 점: ${esc(note)}` : '아쉬워요 (이유를 남길 수 있습니다)'}" aria-label="아쉬워요">${THUMB}</button>
    </span>`;
  }

  function renderMessages(scroll) {
    const box = $('messages');
    if (!box) return;
    const list = state.messages[state.currentRoomId];
    const r = room();
    if (!list) { box.innerHTML = '<div class="empty-state">불러오는 중…</div>'; return; }
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    const prevHeight = box.scrollHeight;
    if (!list.length) {
      box.innerHTML = emptyRoomHtml(r);
      renderStage();
      return;
    }
    let html = state.hasMore[state.currentRoomId] ? '<button class="btn small load-more" data-more type="button">이전 메시지 더 보기</button>' : '';
    // 팀원끼리 주고받은 내부 메시지(회의·작성·피드백)는 "팀 회의 기록"으로 접는다.
    let i = 0;
    while (i < list.length) {
      const m = list[i];
      if (m.meta?.internal) {
        const grp = [];
        while (i < list.length && list[i].meta?.internal) grp.push(list[i++]);
        const key = `${grp[0].id}`;
        const open = state.openLogs.has(key);
        const names = [...new Set(grp.map((x) => state.byId[x.authorId]?.name).filter(Boolean))];
        const phases = [...new Set(grp.map((x) => PHASE_LABEL[x.meta?.phase]).filter(Boolean))];
        html += `<div class="team-log ${open ? 'open' : ''}">
          <button class="team-log-head" data-log="${key}" type="button" aria-expanded="${open}">
            <span class="tl-stack">${names.slice(0, 5).map((n) => avatarHtml(state.members.find((x) => x.name === n) || { name: n }, 'sm')).join('')}</span>
            <span><b>팀 회의 기록</b> · ${grp.length}개${phases.length ? ` · ${esc(phases.join(', '))}` : ''}</span>
            <span class="muted">${esc(names.join(', '))}</span><span class="tl-caret">${open ? '접기' : '펼치기'}</span>
          </button>
          ${open ? `<div class="team-log-body">${grp.map((x, k) => messageHtml(x, k ? grp[k - 1] : { authorKind: '-', createdAt: x.createdAt })).join('')}</div>` : ''}
        </div>`;
        continue;
      }
      const prev = list[i - 1];
      // 접힌 기록 바로 다음 메시지는 새 묶음으로 보이게 (작성자 이름 표시)
      html += messageHtml(m, prev?.meta?.internal ? { authorKind: '-', createdAt: prev.createdAt } : prev);
      i += 1;
    }
    box.innerHTML = html;
    if (scroll === 'bottom' || (scroll === 'stick' && nearBottom)) box.scrollTop = box.scrollHeight;
    else if (scroll === 'keep-top') box.scrollTop = box.scrollHeight - prevHeight;
    // 결과물이 처음 생기면 머리줄 [결과물] 버튼도 다시 그린다
    if (Boolean($('main')?.querySelector('[data-stage-toggle]')) !== Boolean(state.tab === 'chat' && stageFile(r.id))) renderHeader();
    else renderStage();
  }

  function renderApprovalsAndWorking() {
    const slot = $('approvalSlot');
    const work = $('working');
    if (!slot || !work) return;
    const mine = state.approvals.filter((a) => a.roomId === state.currentRoomId);
    slot.innerHTML = mine.map((a) => `<div class="approval">
        <h4>${esc(a.memberName)}: ${esc(a.summary)} 승인 요청</h4>
        ${a.note ? `<p>${esc(a.note)}</p>` : ''}
        <pre>${esc(a.detail)}</pre>
        <div class="row"><button class="btn small danger" data-approve="${esc(a.id)}" data-allow="0" type="button">거부</button>
        <button class="btn small allow" data-approve="${esc(a.id)}" data-allow="1" type="button">허용</button></div>
      </div>`).join('');
    const jobs = activeJobsIn(state.currentRoomId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    work.innerHTML = jobs.map((j) => {
      const m = state.byId[j.memberId];
      const last = j.activity[j.activity.length - 1]?.text;
      const label = j.status === 'queued' ? '차례를 기다리는 중' : j.waitingApproval ? '승인을 기다리는 중' : last || (j.reason === 'resume' ? '팀원 결과를 정리하는 중' : '생각하는 중');
      return `<div class="work-row">${avatarHtml(m, 'xs')}<span class="act"><b>${esc(dn(m) || j.memberName)}</b>${m?.nick ? ` <span class="muted">${esc(m.name)}</span>` : ''} 님이 ${esc(label)}${j.threadId ? ' <span class="muted">· 스레드</span>' : ''}</span>
        <span class="dots"><i></i><i></i><i></i></span></div>`;
    }).join('');
    const box = $('messages');
    if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight;
  }

  async function renderFiles() {
    const view = $('filesView');
    if (!view) return;
    const r = room();
    view.innerHTML = '<div class="empty-state">불러오는 중…</div>';
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(r.id)}/files`);
      const outputs = data.files.filter((f) => f.kind === 'output').map((f) => ({ ...f, st: fileStage(f, null) }));
      const finals = outputs.filter((f) => f.st.key !== 'work').sort((a, b) => (STAGE_ORDER[a.st.key] - STAGE_ORDER[b.st.key]) || b.createdAt.localeCompare(a.createdAt));
      const process = outputs.filter((f) => f.st.key === 'work');
      const uploads = data.files.filter((f) => f.kind === 'upload');
      const visual = finals.filter((f) => isHtml(f.path) || isImage(f.path));
      const docs = finals.filter((f) => !isHtml(f.path) && !isImage(f.path));
      const row = (f) => `<tr>
          <td>${fileCardHtml(r.id, f, f.st)}</td>
          <td class="who">${esc(f.authorId === 'user' ? '나' : state.byId[f.authorId]?.name || '')}</td>
          <td class="when">${esc(timeText(f.createdAt, true))}</td>
          <td class="size"><a href="${fileUrl(r.id, f.path, true)}">내려받기</a></td></tr>`;
      view.innerHTML = `<div class="folder">이 방의 폴더: ${esc(data.folder)}<br>팀원들은 이 폴더를 함께 씁니다. 탐색기에서 직접 열어도 됩니다.</div>
        <h3>최종 결과물 · ${finals.length}</h3>
        <p class="muted small">채팅에 최종 답으로 올라온 파일입니다. "최종본"이 먼저, 대안은 그다음에 보여요. 누르면 크게 볼 수 있어요.</p>
        ${visual.length ? `<div class="pv-grid files-grid">${visual.map((f) => previewTileHtml(r.id, f, f.st)).join('')}</div>` : ''}
        ${docs.length ? `<table class="file-table">${docs.map(row).join('')}</table>` : ''}
        ${!finals.length ? '<div class="empty-state" style="margin:20px 0">아직 최종 결과물이 없습니다.</div>' : ''}
        ${process.length ? `<details class="qa process"><summary>작업 과정 파일 · ${process.length} <span class="muted">(스레드에서 만든 중간 결과)</span></summary><table class="file-table">${process.map(row).join('')}</table></details>` : ''}
        <h3>내가 보낸 첨부 · ${uploads.length}</h3>
        ${uploads.length ? `<table class="file-table">${uploads.map((f) => row({ ...f, st: { key: 'result', label: '' } })).join('')}</table>` : '<div class="empty-state" style="margin:20px 0">아직 첨부한 파일이 없습니다.</div>'}`;
    } catch (err) {
      view.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }


  // ---------- 프로젝트 (킥오프 → 계획·모델 승인 → 진행 → 최종 검수) ----------
  const dotsMeter = (n) => `<span class="meter5" title="${n}/5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`;
  const memberOf = (id) => state.byId[id] || { id, name: id, role: '', color: '#64748B' };

  function renderProjectSlot() {
    const slot = $('projectSlot');
    if (!slot) return;
    const r = room();
    const p = proj();
    if (!r || r.kind !== 'group' || !projectActive(p)) { slot.innerHTML = ''; slot.dataset.key = ''; return; }
    const key = `${p.roomId}:${p.status}:${p.updatedAt}`;
    if (slot.dataset.key === key && p.status === 'answering') return; // 입력 중인 답을 지우지 않는다
    slot.dataset.key = key;
    if (p.status === 'asking' || p.status === 'planning') {
      slot.innerHTML = `<div class="pcard thinking">${avatarHtml(memberOf('leader'), 'sm')}<b>팀장</b><span class="dots"><i></i><i></i><i></i></span>
        <span>${p.status === 'asking' ? '각 파트가 물어볼 킥오프 질문을 모으는 중' : '브리프, 작업 보드, 팀원별 모델 배정을 짜는 중'}</span></div>`;
    } else if (p.status === 'answering') slot.innerHTML = kickoffFormHtml(p);
    else if (p.status === 'approval') slot.innerHTML = planCardHtml(p);
    else { slot.innerHTML = ''; renderBand(); } // 진행 중인 프로젝트는 위쪽 진행 띠에 보인다
  }

  function kickoffFormHtml(p) {
    const draft = state.kickDraft[p.roomId] || {};
    const groups = [];
    for (const q of p.questions || []) {
      let g = groups.find((x) => x.memberId === q.memberId);
      if (!g) groups.push((g = { memberId: q.memberId, items: [] }));
      g.items.push(q);
    }
    return `<div class="pcard kickoff">
      <div class="pcard-head"><b>킥오프 질문 · ${(p.questions || []).length}개</b><span class="muted">${esc(p.title)}</span></div>
      <p class="muted small">모르는 항목은 비워 두면 기본값으로 진행합니다. 답이 구체적일수록 초안 품질이 올라갑니다.</p>
      <div class="kq-list">${groups.map((g) => {
        const m = memberOf(g.memberId);
        return `<div class="kq-group"><div class="kq-who">${avatarHtml(m, 'sm')}${whoLabel(m)}<span class="muted">${esc(m.role)}</span></div>
          ${g.items.map((q) => `<div class="kq">
            <div class="kq-q">${esc(q.q)}</div>${q.why ? `<div class="kq-why">${esc(q.why)}</div>` : ''}
            ${q.options?.length ? `<div class="chips">${q.options.map((o) => `<button type="button" class="chip ${draft[q.id] === o ? 'on' : ''}" data-kq-opt="${esc(q.id)}" data-val="${esc(o)}">${esc(o)}</button>`).join('')}</div>` : ''}
            <textarea rows="1" data-kq="${esc(q.id)}" placeholder="${esc(q.default ? `비워 두면: ${q.default}` : '답변')}">${esc(draft[q.id] || '')}</textarea>
          </div>`).join('')}</div>`;
      }).join('')}</div>
      <div class="pcard-foot"><button class="btn primary" data-kq-submit type="button">답변 보내고 계획 받기</button></div>
    </div>`;
  }

  function planCardHtml(p) {
    const models = state.status?.models || [{ key: 'sonnet', label: 'Sonnet', usage: '보통' }, { key: 'opus', label: 'Opus', usage: '많음' }];
    const draft = state.modelDraft[p.roomId] || {};
    const sub = state.status?.usage?.subscription || {};
    const usageNow = [sub.weekly !== null && sub.weekly !== undefined ? `이번 주 ${sub.weekly}%` : '', sub.fiveHour !== null && sub.fiveHour !== undefined ? `현재 세션 ${sub.fiveHour}%` : ''].filter(Boolean).join(' · ');
    const hasFable = models.some((m) => m.key === 'fable');
    return `<div class="pcard plan">
      <div class="pcard-head"><b>계획 승인</b><span class="muted">${esc(p.title)}</span></div>
      <details class="brief"><summary>프로젝트 브리프 보기</summary><div class="md">${md(p.brief || '')}</div></details>
      <div class="sec-title">작업 보드 · ${(p.tasks || []).length}개</div>
      <ol class="task-list">${(p.tasks || []).map((t) => `<li><span class="tid">${esc(t.id)}</span><div><b>${esc(t.title)}</b>
        <div class="muted">${esc(memberOf(t.owner).name)} · ${esc(t.deliverable || '')}${t.dependsOn?.length ? ` · 선행 ${esc(t.dependsOn.join(', '))}` : ''}</div></div></li>`).join('')}</ol>
      <div class="sec-title">팀원별 모델 <span class="muted">팀장이 난이도와 중요도를 보고 골랐습니다. 바꿀 수 있어요. 회의 코멘트와 상호 피드백은 사용량을 아끼려고 Sonnet으로 짧게 합니다.</span></div>
      <div class="model-rows">${(p.models || []).map((m) => {
        const who = memberOf(m.memberId);
        const cur = draft[m.memberId] || m.model;
        return `<div class="model-row">
          <div class="mr-who">${avatarHtml(who, 'sm')}${whoLabel(who)}</div>
          <div class="mr-score"><span>난이도</span>${dotsMeter(m.difficulty)}<span>중요도</span>${dotsMeter(m.importance)}</div>
          <select data-model-for="${esc(m.memberId)}" aria-label="${esc(who.name)} 모델">${models.map((o) => `<option value="${esc(o.key)}" ${o.key === cur ? 'selected' : ''}>${esc(o.label)} · 사용량 ${esc(o.usage)}</option>`).join('')}</select>
          ${cur !== m.suggested ? '<span class="changed">직접 변경</span>' : ''}
          <div class="mr-reason">${esc(m.reason)}</div>
        </div>`;
      }).join('')}</div>
      <p class="muted small">${usageNow ? `지금 사용량: ${esc(usageNow)} · ` : ''}Opus${hasFable ? '와 Fable' : ''}이 많을수록 사용량이 커집니다.${hasFable ? '' : ' Fable은 설정의 plan을 "max"로 바꾸면 고를 수 있습니다.'}</p>
      <div class="replan hidden" id="replanBox"><textarea id="replanText" rows="2" placeholder="어떻게 고칠지 적어 주세요. 예: 디자인 시안은 2개만, 법률 검토는 빼 주세요"></textarea>
        <button class="btn" data-replan-send type="button">이대로 다시 짜기</button></div>
      <div class="pcard-foot"><button class="btn" data-replan-toggle type="button">계획 수정 요청</button><button class="btn primary" data-approve-plan type="button">승인하고 팀에 맡기기</button></div>
    </div>`;
  }

  function progressBarHtml(p) {
    const tasks = p.tasks || [];
    const done = tasks.filter((t) => t.status === 'done').length;
    const stageIdx = p.stage === 'done' ? STAGES.length : Math.max(0, STAGES.findIndex(([k]) => k === p.stage));
    const finished = ['reviewing', 'reviewed', 'done'].includes(p.status);
    const within = p.stage === 'work' && tasks.length ? done / tasks.length : 0;
    const pct = finished ? 100 : Math.min(99, Math.round(((stageIdx + within) / STAGES.length) * 100));
    const steps = STAGES.map(([k, label], i) => {
      const cls = finished || i < stageIdx ? 'ok' : i === stageIdx ? (p.status === 'paused' ? 'paused' : 'run') : '';
      const extra = k === 'work' && tasks.length ? ` ${done}/${tasks.length}` : '';
      return `<div class="${cls}">${esc(label)}${extra}</div>`;
    }).join('');
    const working = activeJobsIn(p.roomId).length;
    const line = p.status === 'paused' ? `멈춤${p.pausedReason ? ` · ${esc(p.pausedReason)}` : ''}`
      : p.status === 'reviewing' ? '팀장이 추가 검수 중'
      : p.status === 'reviewed' ? '보고서가 완성됐어요'
      : working ? `지금 ${working}명이 일하고 있어요` : esc(PROJECT_STATUS[p.status] || '');
    const report = p.finalReport;
    return `<div class="band proj">
      <div class="band-big">${pct}<small>%</small></div>
      <div class="band-t">${esc(p.title)}<span>${line}</span></div>
      <div class="band-steps">${steps}</div>
      <div class="band-acts">
        <button class="btn small" data-tab="project" type="button">보드</button>
        ${p.status === 'paused' ? '<button class="btn small primary" data-resume type="button">이어서 진행</button>' : ''}
        ${report ? `<a class="btn small" href="${fileUrl(p.roomId, report.html)}" target="_blank" rel="noopener">보고서 열기</a>` : ''}
        ${p.status === 'reviewed' ? '<button class="btn small" data-review type="button" title="팀장이 최종 보고서를 한 번 더 검수합니다">추가 검수</button><button class="btn small primary" data-finish type="button">프로젝트 마치기</button>' : ''}
      </div>
    </div>`;
  }

  function renderProjectView() {
    const view = $('projectView');
    if (!view) return;
    const p = proj();
    if (!p) {
      view.innerHTML = `<div class="empty-state"><div class="big">아직 프로젝트가 없습니다</div>킥오프를 열면 각 파트가 먼저 질문하고, 팀장이 브리프·작업 보드·팀원별 모델을 짠 뒤<br>사장님 승인을 받고 일을 시작합니다.<br><br><button class="btn primary" data-kickoff type="button">킥오프 시작</button></div>`;
      return;
    }
    const tasks = p.tasks || [];
    const col = (status) => `<div class="board-col"><div class="board-title">${TASK_STATUS[status]} · ${tasks.filter((t) => t.status === status).length}</div>
      ${tasks.filter((t) => t.status === status).map((t) => {
        const m = memberOf(t.owner);
        return `<div class="board-card"><div class="bc-top"><span class="tid">${esc(t.id)}</span><b>${esc(t.title)}</b></div>
          <div class="bc-who">${avatarHtml(m, 'sm')}${esc(dn(m))}</div>
          ${t.deliverable ? `<div class="muted small">결과물: ${esc(t.deliverable)}</div>` : ''}
          ${t.done ? `<div class="muted small">완료 기준: ${esc(t.done)}</div>` : ''}
          <button class="btn small" data-task-cycle="${esc(t.id)}" type="button">${status === 'done' ? '할 일로 되돌리기' : status === 'doing' ? '완료로' : '진행 중으로'}</button></div>`;
      }).join('')}</div>`;
    const approved = ['running', 'reviewing', 'reviewed', 'done'].includes(p.status);
    view.innerHTML = `<div class="pv-head"><h3>${esc(p.title)}</h3><span class="status-chip ${esc(p.status)}">${esc(PROJECT_STATUS[p.status] || p.status)}</span>
        <span class="spacer"></span>${!projectActive(p) ? '<button class="btn primary small" data-kickoff type="button">새 킥오프</button>' : ''}</div>
      <div class="muted small">목표: ${esc(p.goal)}</div>
      ${tasks.length ? `<h4>작업 보드</h4><div class="board">${col('todo')}${col('doing')}${col('done')}</div>
        <p class="muted small">팀원이 작업을 끝내면 답변에 [완료: T번호]를 적어 자동으로 옮겨집니다. 직접 옮겨도 됩니다.</p>` : ''}
      ${p.models?.length ? `<h4>팀원별 모델${approved ? '' : ' (승인 전)'}</h4><div class="model-chips">${p.models.map((m) => `<span class="mchip">${avatarHtml(memberOf(m.memberId), 'sm')}${esc(dn(memberOf(m.memberId)))} <span class="tag ${esc(m.model)}">${esc(MODEL_LABEL[m.model] || m.model)}</span><span class="muted">난이도 ${m.difficulty} · 중요도 ${m.importance}</span></span>`).join('')}</div>` : ''}
      ${p.brief ? `<h4>프로젝트 브리프</h4><div class="md brief-box">${md(p.brief)}</div>` : ''}
      ${p.questions?.length ? `<details class="qa"><summary>킥오프 질문과 답변 · ${p.questions.length}개</summary>${p.questions.map((q) => `<div class="qa-row"><b>${esc(memberOf(q.memberId).name)}</b> ${esc(q.q)}<div class="muted">→ ${esc(p.answers?.[q.id] || (p.answers ? `(기본값) ${q.default || '팀장 판단'}` : '아직 답변 전'))}</div></div>`).join('')}</details>` : ''}
      ${p.history?.length ? `<details class="qa"><summary>지난 프로젝트 · ${p.history.length}개</summary>${p.history.slice().reverse().map((h) => `<div class="qa-row"><b>${esc(h.title)}</b> <span class="muted">${esc(PROJECT_STATUS[h.status] || h.status)}</span></div>`).join('')}</details>` : ''}`;
  }

  function openKickoffModal() {
    const r = room();
    const root = $('modalRoot');
    // 입력창에 이미 올려 둔 첨부가 있으면 킥오프로 가져온다.
    const files = (state.attach[r.id] || []).filter((a) => !a.uploading).map((a) => ({ ...a }));
    root.innerHTML = `<div class="modal-bg" data-close-modal>
      <div class="modal kick-modal" role="dialog" aria-modal="true">
        <h3>킥오프 회의 열기</h3>
        <label class="field" for="kickGoal">이번 프로젝트에서 이루고 싶은 것</label>
        <textarea id="kickGoal" rows="4" placeholder="예: 재즈 즉흥연주 연습 앱의 앱스토어 출시 준비. 랜딩 페이지 시안, 가격 정책, 출시 홍보 계획까지"></textarea>
        <label class="field">참고 파일 <span class="muted" style="font-weight:400">기획서, 캡처, 참고 디자인 등. 팀장이 먼저 읽고 질문합니다.</span></label>
        <div class="kick-drop" id="kickDrop">
          <div class="att-row" id="kickFiles"></div>
          <input type="file" id="kickFileInput" multiple hidden>
          <button class="btn small" id="kickAttachBtn" type="button">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:4px"><path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"/></svg>파일 첨부</button>
          <span class="muted small">여기로 끌어다 놓거나 Ctrl+V로 붙여 넣어도 됩니다 · 최대 10개, 각 25MB (영상 200MB)</span>
        </div>
        <label class="pref big"><input type="checkbox" id="kickSkipQ" checked> 질문 없이 팀장 판단으로 진행 <span class="muted">(끄면 각 파트가 먼저 질문합니다)</span></label>
        <label class="pref big"><input type="checkbox" id="kickAuto"> 계획도 자동 승인 <span class="muted">(팀장이 고른 모델 그대로 바로 시작)</span></label>
        <p class="note">승인 후에는 팀이 알아서 진행합니다: 팀 회의 → 각자 섹션 작성 → 상호 피드백 1회 → 팀장이 보고서 1개로 정리. 사장님께는 최종 보고만 보이고, 과정은 "팀 회의 기록"으로 접혀 있습니다.</p>
        <p class="note">참여 팀원: ${esc(roomMembers(r).map((m) => m.name).join(', '))}</p>
        <div class="actions"><button class="btn" data-close-modal type="button">취소</button><button class="btn primary" data-kick-start type="button">킥오프 시작</button></div>
      </div></div>`;
    const renderKickFiles = () => {
      $('kickFiles').innerHTML = files.map((a, i) => `<span class="att-chip">${esc(a.name)} ${a.uploading ? '(올리는 중…)' : `(${sizeText(a.size)})`}
        <button type="button" data-kick-remove="${i}" aria-label="첨부 빼기">×</button></span>`).join('');
    };
    const upload = async (list) => {
      for (const file of list) {
        if (files.length >= 10) { toast('킥오프 첨부는 10개까지입니다.'); break; }
        if (file.size > maxUpload(file)) { toast(`${file.name}: 25MB(영상·소리는 200MB) 이하 파일만 첨부할 수 있습니다.`); continue; }
        const item = { name: file.name || '붙여넣은 이미지.png', size: file.size, uploading: true };
        files.push(item);
        renderKickFiles();
        try {
          const data = await api(`/api/rooms/${encodeURIComponent(r.id)}/upload`, {
            method: 'POST',
            headers: { ...HDR, 'X-Filename': encodeURIComponent(item.name) },
            body: file,
          });
          Object.assign(item, { path: data.path, size: data.size, uploading: false });
        } catch (err) {
          files.splice(files.indexOf(item), 1);
          toast(`${item.name}: ${err.message}`);
        }
        if ($('kickFiles')) renderKickFiles();
      }
    };
    renderKickFiles();
    $('kickAttachBtn').onclick = () => $('kickFileInput').click();
    $('kickFileInput').onchange = (e) => { upload([...e.target.files]); e.target.value = ''; };
    const drop = root.querySelector('.kick-modal');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); $('kickDrop').classList.add('over'); });
    drop.addEventListener('dragleave', (e) => { if (!drop.contains(e.relatedTarget)) $('kickDrop').classList.remove('over'); });
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      $('kickDrop').classList.remove('over');
      if (e.dataTransfer?.files?.length) upload([...e.dataTransfer.files]);
    });
    drop.addEventListener('paste', (e) => {
      const pasted = [...(e.clipboardData?.files || [])];
      if (pasted.length) { e.preventDefault(); upload(pasted); }
    });
    root.onclick = async (e) => {
      if (e.target.matches('[data-close-modal]')) { root.innerHTML = ''; root.onclick = null; return; }
      const rm = e.target.closest('[data-kick-remove]');
      if (rm) { files.splice(Number(rm.dataset.kickRemove), 1); renderKickFiles(); return; }
      if (e.target.closest('[data-kick-start]')) {
        const goal = $('kickGoal').value.trim();
        if (!goal) { toast('프로젝트 목표를 적어 주세요.'); return; }
        if (files.some((a) => a.uploading)) { toast('파일을 올리는 중입니다. 잠시 후 눌러 주세요.'); return; }
        const btn = e.target.closest('[data-kick-start]');
        btn.disabled = true;
        try {
          const data = await post(`/api/rooms/${encodeURIComponent(r.id)}/project/kickoff`, {
            goal,
            attachments: files.map((a) => ({ name: a.name, path: a.path })),
            skipQuestions: $('kickSkipQ').checked,
            autoApprove: $('kickAuto').checked,
          });
          state.projects[r.id] = data.project;
          state.attach[r.id] = []; // 입력창에서 가져온 첨부는 킥오프로 보냈다
          root.innerHTML = '';
          root.onclick = null;
          state.tab = 'chat';
          renderMain('bottom');
        } catch (err) { toast(err.message); btn.disabled = false; }
      }
    };
    setTimeout(() => $('kickGoal')?.focus(), 30);
  }

  // ---------- 스레드 창 ----------
  async function openThread(rootId) {
    const r = room();
    if (state.thread?.rootId === rootId) { closeThread(); return; }
    state.thread = { roomId: r.id, rootId, loading: true };
    renderThread('bottom');
    renderStage();
    renderMessages('keep');
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(r.id)}/threads/${rootId}`);
      if (state.thread?.rootId !== rootId) return;
      Object.assign(state.thread, { root: data.root, replies: data.replies, loading: false });
      renderThread('bottom');
    } catch (err) {
      toast(err.message);
      closeThread();
    }
  }
  function closeThread() {
    state.thread = null;
    renderThread();
    renderStage();
    renderMessages('keep');
  }
  function renderThread(scroll) {
    const panel = $('threadPanel');
    const main = $('main');
    if (!panel) return;
    const t = state.thread;
    main?.classList.toggle('thread-open', Boolean(t) && state.tab === 'chat');
    if (!t || state.tab !== 'chat') { panel.classList.add('hidden'); panel.innerHTML = ''; return; }
    panel.classList.remove('hidden');
    const head = $('roomHead');
    if (head && window.innerWidth > 860) panel.style.top = `${head.offsetHeight}px`;
    const keepInput = $('tpInput')?.value || '';
    const body = t.loading
      ? '<div class="empty-state">불러오는 중…</div>'
      : `${messageHtml(t.root, null)}
         <div class="tp-divider rail-label"><span>팀 안에서 오간 의견 ${t.replies.length}</span></div>
         <div class="tp-replies">${t.replies.map((m, i) => messageHtml(m, t.replies[i - 1] || { authorKind: '-', createdAt: m.createdAt })).join('')}</div>
         <div class="working" id="tpWorking"></div>`;
    const prevBody = $('tpBody');
    const near = prevBody ? prevBody.scrollHeight - prevBody.scrollTop - prevBody.clientHeight < 140 : true;
    panel.innerHTML = `<div class="tp-head"><div><b>스레드</b><div class="muted small"># ${esc(room()?.name || '')}</div></div>
        <button class="icon-btn" data-close-thread type="button" aria-label="스레드 닫기">✕</button></div>
      <div class="tp-body" id="tpBody">${body}</div>
      <div class="tp-composer"><textarea id="tpInput" rows="1" placeholder="답장… (@로 팀원 호출)">${esc(keepInput)}</textarea>
        <button class="btn primary small" id="tpSend" type="button">보내기</button></div>`;
    renderThreadWorking();
    const box = $('tpBody');
    if (box && (scroll === 'bottom' || (scroll === 'stick' && near))) box.scrollTop = box.scrollHeight;
    else if (box && prevBody) box.scrollTop = prevBody.scrollTop;
    const input = $('tpInput');
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendThread(); }
    };
    $('tpSend').onclick = sendThread;
  }
  function renderThreadWorking() {
    const box = $('tpWorking');
    if (!box || !state.thread) return;
    const jobs = Object.values(state.jobs).filter((j) => j.threadId === state.thread.rootId && ['queued', 'running'].includes(j.status));
    box.innerHTML = jobs.map((j) => {
      const m = state.byId[j.memberId];
      const last = j.activity[j.activity.length - 1]?.text;
      const label = j.status === 'queued' ? '차례를 기다리는 중' : j.waitingApproval ? '승인을 기다리는 중' : last || '생각하는 중';
      return `<div class="work-row">${avatarHtml(m, 'xs')}<span><b>${esc(dn(m) || j.memberName)}</b> 님이 ${esc(label)}</span><span class="dots"><i></i><i></i><i></i></span></div>`;
    }).join('');
  }
  async function sendThread() {
    const input = $('tpInput');
    const text = input?.value.trim();
    if (!text || !state.thread) return;
    input.value = '';
    try {
      await post(`/api/rooms/${encodeURIComponent(state.thread.roomId)}/messages`, { text, threadId: state.thread.rootId });
    } catch (err) { toast(err.message); input.value = text; }
  }

  // ---------- 팀원 만들기·편집 ----------
  const PERSONA_COLORS = ['#2563EB', '#0891B2', '#059669', '#65A30D', '#D97706', '#DC2626', '#DB2777', '#7C3AED', '#475569', '#0F766E'];
  const PERSP_EXAMPLE = {
    designer: '예: 정보 위계와 가독성 우선, 미니멀하고 절제된 디자인 / 또는 브랜드 감성과 과감한 그래픽 우선',
    marketing: '예: 데이터·퍼포먼스 마케팅 중심 / 또는 브랜드 스토리텔링 중심',
    strategist: '예: 보수적으로 리스크부터 본다 / 또는 빠른 실행과 실험 우선',
    developer: '예: 안정성·테스트 우선 / 또는 빠른 프로토타입 우선',
  };
  function openPersonaModal(id) {
    const cur = id ? (state.allMembers || []).find((m) => m.id === id) : null;
    const root = $('modalRoot');
    const tpls = state.templates || [];
    const models = [['sonnet', 'Sonnet (기본)'], ['opus', 'Opus (높은 품질, 사용량 많음)'], ['haiku', 'Haiku (가벼운 일)'], ...((state.status?.models || []).some((m) => m.key === 'fable') ? [['fable', 'Fable (Max 요금제)']] : [])];
    const caps = [['web', '웹 검색·읽기'], ['files', '파일 만들기'], ['shot', '화면 캡처 (디자인 확인)'], ['video', '영상 분석·편집 (릴스·자막)'], ['code', '명령 실행 (개발·PC 작업)']];
    let base = cur ? cur.base : 'designer';
    const v = cur || {};
    let av = v.avatar || (window.TeamAvatar ? window.TeamAvatar.random() : '');
    let nick = v.nick || '';
    const keep = () => {
      // 다시 그리기 전에 입력한 값을 보존
      const g = (id) => $(id)?.value;
      if ($('pNick')) { nick = g('pNick').trim(); v.bio = g('pBio'); v.style = g('pStyle'); }
    };
    const render = () => {
      const tpl = tpls.find((t) => t.id === base);
      const pick = (k, d) => (cur ? cur[k] : tpl ? tpl[k] : d);
      const capsNow = cur ? cur.capabilities : tpl ? tpl.capabilities : ['web', 'files'];
      const color = cur ? cur.color : PERSONA_COLORS[(state.members.length + 1) % PERSONA_COLORS.length];
      root.innerHTML = `<div class="modal-bg" data-close-modal><div class="modal persona-modal" role="dialog" aria-modal="true">
        <h3>${cur ? `${esc(dn(cur))} 프로필 편집` : '팀원 추가'}</h3>
        ${cur ? '' : `<label class="field" for="pBase">역할 틀</label>
          <select id="pBase">${tpls.map((t) => `<option value="${esc(t.id)}" ${t.id === base ? 'selected' : ''}>${esc(t.name)} — ${esc(t.role)}</option>`).join('')}
            <option value="custom" ${base === 'custom' ? 'selected' : ''}>기타 — 원하는 역할을 직접 만들기</option></select>
          <p class="note">역할 틀을 고르면 그 역할의 일하는 방식(정확성 규칙 포함)을 물려받고, 이름과 관점만 다르게 만들 수 있어요.</p>`}
        <div class="pf-person">
          <div class="pf-face">${avatarHtml({ id: v.id || 'new', avatar: av, color: cur ? cur.color : PERSONA_COLORS[(state.members.length + 1) % PERSONA_COLORS.length] }, 'xxl')}
            <button class="btn small soft" data-reroll-face type="button">얼굴 다시 뽑기</button></div>
          <div class="pf-person-fields">
            <label class="field" for="pNick">이름 <span class="muted">(동료로 부르는 이름)</span></label>
            <div class="pf-inline"><input id="pNick" maxlength="16" value="${esc(nick)}" placeholder="예: 윤슬, Mia, 야근요정"><button class="btn small soft" data-reroll-nick type="button">랜덤</button></div>
            <label class="field" for="pBio">경력과 배경</label>
            <textarea id="pBio" rows="2" maxlength="300" placeholder="예: SaaS 제품 디자이너로 7년, 협업 툴 화면을 설계했다.">${esc(v.bio || '')}</textarea>
            <label class="field" for="pStyle">일하는 방식</label>
            <textarea id="pStyle" rows="2" maxlength="300" placeholder="예: 문제부터 찾고, 구조를 잡은 뒤 비주얼을 입힌다.">${esc(v.style || '')}</textarea>
          </div>
        </div>
        ${window.TeamAvatar?.CHARS ? `<label class="field">캐릭터 고르기 <span class="muted">(얼굴 다시 뽑기를 누르면 일러스트 얼굴로 바뀌어요)</span></label>
        <div class="pf-chars" role="group" aria-label="캐릭터">${window.TeamAvatar.CHARS.map(([k, n]) => `<button type="button" class="pf-char ${window.TeamAvatar.charKey({ id: v.id || 'new', avatar: av }) === k ? 'on' : ''}" data-pick-char="${k}" title="${esc(n)}" aria-label="${esc(n)}">${window.TeamAvatar.svg({ avatar: `char=${k}` }, { tight: true })}</button>`).join('')}</div>` : ''}
        <div class="pf-row">
          <div><label class="field" for="pName">역할 이름 <span class="muted">(@멘션에도 쓰여요)</span></label><input id="pName" maxlength="20" value="${esc(v.name || '')}" placeholder="${base === 'designer' ? '예: 미니멀 디자이너' : '예: 그로스 마케터'}"></div>
          <div><label class="field" for="pModel">모델</label><select id="pModel">${models.map(([k, l]) => `<option value="${k}" ${modelKey(pick('model', 'sonnet')) === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        </div>
        <label class="field" for="pRole">역할 한 줄</label><input id="pRole" maxlength="80" value="${esc(pick('role', ''))}" placeholder="예: 앱 화면 UX 리서치와 사용성 평가">
        <label class="field" for="pPersp">관점·성향 <span class="muted">(같은 역할의 다른 팀원과 다르게 생각하는 점)</span></label>
        <textarea id="pPersp" rows="2" maxlength="400" placeholder="${esc(PERSP_EXAMPLE[base] || '예: 숫자와 근거로만 판단한다 / 사용자 입장에서 먼저 본다')}">${esc(v.perspective || '')}</textarea>
        <label class="field" for="pTone">말투</label><input id="pTone" maxlength="80" list="toneList" value="${esc(pick('tone', '업무용 존댓말'))}">
        <datalist id="toneList"><option value="업무용 존댓말"><option value="간결한 존댓말, 결론만"><option value="친근한 반말"><option value="차분하고 따뜻한 존댓말"><option value="도깨비 김고은 스타일"><option value="미스터 션샤인 변요한 스타일"></datalist>
        <label class="field">할 수 있는 일</label>
        <div class="pf-caps">${caps.map(([k, l]) => `<label class="pref big"><input type="checkbox" data-cap="${k}" ${capsNow.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
        <label class="field">색</label>
        <div class="pf-colors">${PERSONA_COLORS.map((c) => `<label class="swatch" style="background:${c}"><input type="radio" name="pColor" value="${c}" ${c === color ? 'checked' : ''} aria-label="${c}"></label>`).join('')}</div>
        <label class="field" for="pExtra">${base === 'custom' ? '이 팀원이 하는 일과 일하는 방식' : '추가로 지킬 것 (선택)'}</label>
        <textarea id="pExtra" rows="4" maxlength="3000" placeholder="${base === 'custom' ? '예: 앱스토어 리뷰를 모아 불만 유형을 분류하고, 개선 우선순위를 표로 정리한다. 리뷰 원문 링크를 남긴다.' : '예: 시안은 항상 다크 모드 버전도 함께 만든다'}">${esc(v.extra || '')}</textarea>
        <div class="actions">
          ${cur && cur.id !== 'leader' ? `<button class="btn danger left" data-persona-remove type="button">${cur.custom ? '삭제' : '숨기기'}</button>` : ''}
          ${cur && !cur.custom && cur.changed ? '<button class="btn left" data-persona-reset type="button">기본값으로</button>' : ''}
          <button class="btn" data-close-modal type="button">취소</button><button class="btn primary" data-persona-save type="button">${cur ? '저장' : '팀원 만들기'}</button>
        </div></div></div>`;
      const sel = $('pBase');
      if (sel) sel.onchange = () => { keep(); base = sel.value; render(); };
    };
    render();
    root.onclick = async (e) => {
      if (e.target.matches('[data-close-modal]')) { root.innerHTML = ''; root.onclick = null; return; }
      const done = async (fn) => {
        try { await fn(); root.innerHTML = ''; root.onclick = null; await bootstrap(); state.view = 'team'; renderAll(); } catch (err) { toast(err.message); }
      };
      if (e.target.closest('[data-persona-remove]')) {
        if (!confirm(cur.custom ? `"${cur.name}" 팀원을 삭제할까요? 1:1 대화방도 함께 지워집니다.` : `"${cur.name}" 팀원을 숨길까요? 언제든 다시 보이게 할 수 있어요.`)) return;
        return done(() => post(`/api/personas/${encodeURIComponent(cur.id)}/delete`));
      }
      if (e.target.closest('[data-persona-reset]')) return done(() => post(`/api/personas/${encodeURIComponent(cur.id)}/reset`));
      const pc = e.target.closest('[data-pick-char]');
      if (pc || e.target.closest('[data-reroll-face]')) {
        av = pc ? `char=${pc.dataset.pickChar}` : window.TeamAvatar.random();
        root.querySelectorAll('.pf-char').forEach((b) => b.classList.toggle('on', b === pc));
        const face = root.querySelector('.pf-face .avatar');
        if (face) face.outerHTML = avatarHtml({ id: v.id || 'new', avatar: av, color: root.querySelector('input[name="pColor"]:checked')?.value || v.color }, 'xxl');
        return;
      }
      if (e.target.closest('[data-reroll-nick]')) {
        try { const r = await api('/api/random-profile'); $('pNick').value = r.nick || ''; } catch (err) { toast(err.message); }
        return;
      }
      if (e.target.closest('[data-persona-save]')) {
        const body = {
          name: $('pName').value.trim(),
          role: $('pRole').value.trim(),
          perspective: $('pPersp').value.trim(),
          tone: $('pTone').value.trim(),
          model: $('pModel').value,
          extra: $('pExtra').value.trim(),
          color: root.querySelector('input[name="pColor"]:checked')?.value,
          capabilities: [...root.querySelectorAll('[data-cap]')].filter((c) => c.checked).map((c) => c.dataset.cap),
          nick: $('pNick').value.trim(),
          bio: $('pBio').value.trim(),
          style: $('pStyle').value.trim(),
          avatar: av,
        };
        if (!body.name) { toast('이름을 적어 주세요.'); return; }
        if (!cur) body.base = base;
        return done(() => (cur ? post(`/api/personas/${encodeURIComponent(cur.id)}/update`, body) : post('/api/personas', body)));
      }
    };
    setTimeout(() => $('pName')?.focus(), 30);
  }

  async function openMdViewer(roomId, rel) {
    const root = $('modalRoot');
    root.innerHTML = `<div class="modal-bg" data-close-modal><div class="modal md-viewer" role="dialog" aria-modal="true">
      <div class="mdv-head"><b>${esc(baseName(rel))}</b><span class="spacer"></span>
        <a class="btn small" href="${fileUrl(roomId, rel, true)}">내려받기</a><button class="btn small" data-close-modal type="button">닫기</button></div>
      <div class="mdv-body md" id="mdvBody">불러오는 중…</div></div></div>`;
    root.onclick = (ev) => { if (ev.target.matches('[data-close-modal]')) { root.innerHTML = ''; root.onclick = null; } };
    try {
      const res = await fetch(fileUrl(roomId, rel));
      if (!res.ok) throw new Error('파일을 열 수 없습니다.');
      $('mdvBody').innerHTML = md(await res.text());
    } catch (err) {
      $('mdvBody').textContent = err.message;
    }
  }

  async function projectPost(step, body) {
    const r = room();
    const data = await post(`/api/rooms/${encodeURIComponent(r.id)}/project/${step}`, body);
    state.projects[r.id] = data.project;
    renderHeader();
    renderProjectSlot();
    if (state.tab === 'project') renderProjectView();
    return data.project;
  }

  // 킥오프 답변 입력은 다시 그려도 지워지지 않게 저장해 둔다.
  document.addEventListener('input', (e) => {
    const ta = e.target.closest?.('[data-kq]');
    if (ta) {
      const id = state.currentRoomId;
      (state.kickDraft[id] = state.kickDraft[id] || {})[ta.dataset.kq] = ta.value;
      ta.closest('.kq')?.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.val === ta.value));
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
    }
  });
  document.addEventListener('change', async (e) => {
    const planSel = e.target.closest?.('[data-plan]');
    if (planSel) {
      try {
        const r = await post('/api/plan', { plan: planSel.value });
        if (state.status) state.status.plan = r.plan;
        toast(`${r.plan.label}로 기록했습니다. 지금부터 사용량 %를 ${r.plan.label} 기준으로 환산합니다.`);
      } catch (err) { toast(err.message); }
      return;
    }
    const auto = e.target.closest?.('[data-autostart]');
    if (auto) {
      try {
        const r = await post('/api/autostart', { on: auto.checked });
        if (state.status) state.status.autostart = r.autostart;
        toast(r.autostart.on ? 'PC가 켜지면 Team AG가 창 없이 켜집니다.' : '자동 시작을 껐습니다.');
      } catch (err) { auto.checked = !auto.checked; toast(err.message); }
      return;
    }
    const pref = e.target.closest?.('[data-pref]');
    if (pref) {
      const key = pref.dataset.pref;
      const value = pref.type === 'checkbox' ? pref.checked : pref.dataset.prefKind === 'text' ? pref.value : Number(pref.value);
      try {
        await post('/api/prefs', { [key]: value });
        if (key === 'autoApprove') toast(value ? '명령 실행을 자동 승인합니다. 위험한 명령은 계속 막습니다.' : '명령 실행 전에 승인을 받습니다.');
        if (key.startsWith('design')) toast('다음 디자인 잼부터 적용됩니다.');
        if (['leaderModel', 'leaderEffort', 'topicShare', 'crossComments', 'qualityGate', 'customerPanel', 'canva', 'figma', 'penpot'].includes(key)) toast('다음 요청부터 적용됩니다.');
      } catch (err) { toast(err.message); }
      return;
    }
    const sel = e.target.closest?.('[data-model-for]');
    if (sel) {
      const id = state.currentRoomId;
      (state.modelDraft[id] = state.modelDraft[id] || {})[sel.dataset.modelFor] = sel.value;
      const slot = $('projectSlot');
      if (slot) { slot.dataset.key = ''; renderProjectSlot(); }
    }
  });

  function renderAttachments() {
    const row = $('attRow');
    if (!row) return;
    const list = state.attach[state.currentRoomId] || [];
    row.innerHTML = list.map((a, i) => `<span class="att-chip">${esc(a.name)} ${a.uploading ? '(올리는 중…)' : `(${sizeText(a.size)})`}
      <button type="button" data-remove-att="${i}" aria-label="첨부 빼기">×</button></span>`).join('');
  }

  // ---------- 입력창 ----------
  let mentionState = null; // { start, query, items, index }

  function bindComposer() {
    const input = $('input');
    if (!input) return;
    input.value = state.drafts[state.currentRoomId] || '';
    autosize();
    input.addEventListener('input', () => {
      state.drafts[state.currentRoomId] = input.value;
      autosize();
      updateMentionPop();
    });
    input.addEventListener('keydown', onComposerKey);
    input.addEventListener('click', updateMentionPop);
    input.addEventListener('blur', () => setTimeout(closeMentionPop, 150));
    input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) { e.preventDefault(); addFiles(files); }
    });
    $('sendBtn').addEventListener('click', send);
    $('attachBtn').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
    $('atBtn')?.addEventListener('click', () => {
      const pos = input.selectionStart;
      const before = input.value.slice(0, pos);
      const pad = before && !/\s$/.test(before) ? ' ' : '';
      input.value = `${before}${pad}@${input.value.slice(pos)}`;
      input.focus();
      input.selectionStart = input.selectionEnd = pos + pad.length + 1;
      updateMentionPop();
    });
    setTimeout(() => input.focus(), 50);
  }

  function autosize() {
    const el = $('input');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  function updateMentionPop() {
    const input = $('input');
    const r = room();
    if (!input || !r || r.kind !== 'group') return closeMentionPop();
    const before = input.value.slice(0, input.selectionStart);
    const m = before.match(/(^|\s)@([^\s@]{0,20})$/);
    if (!m) return closeMentionPop();
    const q = m[2].toLowerCase();
    const items = roomMembers(r).filter((x) => !q || x.name.toLowerCase().includes(q) || x.name.replace(/[\s·]/g, '').toLowerCase().includes(q) || x.id.includes(q));
    if (!items.length) return closeMentionPop();
    mentionState = { start: before.length - m[2].length - 1, items, index: Math.min(mentionState?.index || 0, items.length - 1) };
    const pop = $('mentionPop');
    pop.innerHTML = items.map((x, i) => `<div class="mention-item ${i === mentionState.index ? 'active' : ''}" data-pick="${i}">
      ${avatarHtml(x, 'sm')}<div style="min-width:0"><b>${esc(dn(x))}</b><div class="r">${esc(x.nick ? `${x.name} · ${x.role}` : x.role)}</div></div></div>`).join('');
    pop.classList.remove('hidden');
  }

  function closeMentionPop() {
    mentionState = null;
    $('mentionPop')?.classList.add('hidden');
  }

  function pickMention(i) {
    const input = $('input');
    if (!mentionState || !input) return;
    const m = mentionState.items[i];
    const end = input.selectionStart;
    input.value = `${input.value.slice(0, mentionState.start)}@${m.name} ${input.value.slice(end)}`;
    const pos = mentionState.start + m.name.length + 2;
    input.selectionStart = input.selectionEnd = pos;
    state.drafts[state.currentRoomId] = input.value;
    closeMentionPop();
    input.focus();
  }

  function onComposerKey(e) {
    if (mentionState) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = mentionState.items.length;
        mentionState.index = (mentionState.index + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        updateMentionPop();
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.isComposing) {
        e.preventDefault();
        pickMention(mentionState.index);
        return;
      }
      if (e.key === 'Escape') { closeMentionPop(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  }

  async function addFiles(files) {
    const roomId = state.currentRoomId;
    const list = (state.attach[roomId] = state.attach[roomId] || []);
    for (const file of files) {
      if (file.size > maxUpload(file)) { toast(`${file.name}: 25MB(영상·소리는 200MB) 이하 파일만 첨부할 수 있습니다.`); continue; }
      const item = { name: file.name || '붙여넣은 이미지.png', size: file.size, uploading: true };
      list.push(item);
      renderAttachments();
      try {
        const data = await api(`/api/rooms/${encodeURIComponent(roomId)}/upload`, {
          method: 'POST',
          headers: { ...HDR, 'X-Filename': encodeURIComponent(item.name) },
          body: file,
        });
        Object.assign(item, { path: data.path, size: data.size, uploading: false });
      } catch (err) {
        list.splice(list.indexOf(item), 1);
        toast(`${item.name}: ${err.message}`);
      }
      if (state.currentRoomId === roomId) renderAttachments();
    }
  }

  async function send() {
    const r = room();
    const input = $('input');
    if (!r || !input) return;
    const text = input.value.trim();
    const atts = state.attach[r.id] || [];
    if (atts.some((a) => a.uploading)) { toast('첨부 파일을 올리는 중입니다. 잠시 후 보내 주세요.'); return; }
    if (!text && !atts.length) return;
    $('sendBtn').disabled = true;
    try {
      await post(`/api/rooms/${encodeURIComponent(r.id)}/messages`, { text, attachments: atts.map((a) => ({ name: a.name, path: a.path })) });
      input.value = '';
      state.drafts[r.id] = '';
      state.attach[r.id] = [];
      renderAttachments();
      autosize();
    } catch (err) {
      toast(err.message);
    } finally {
      const btn = $('sendBtn');
      if (btn) btn.disabled = false;
    }
  }

  // ---------- 모달 ----------
  function openRoomModal(existing) {
    const selected = new Set(existing ? existing.memberIds : ['leader']);
    const root = $('modalRoot');
    const render = () => {
      root.innerHTML = `<div class="modal-bg" data-close-modal>
        <div class="modal" role="dialog" aria-modal="true">
          <h3>${existing ? '방 설정' : '새 단체방'}</h3>
          <label class="field" for="roomName">방 이름</label>
          <input type="text" id="roomName" maxlength="60" placeholder="예: EzImprovJazz 프로젝트" value="${esc(existing?.name || '')}">
          <label class="field">참여 팀원 · ${selected.size}명 <a href="#" data-all style="margin-left:8px">전체</a> <a href="#" data-none style="margin-left:6px">팀장만</a></label>
          <div class="pick-grid">${state.members.map((m) => `<label class="pick ${selected.has(m.id) ? 'on' : ''}">
              <input type="checkbox" data-pick-member="${esc(m.id)}" ${selected.has(m.id) ? 'checked' : ''}>
              ${avatarHtml(m, 'sm')}<span><b>${esc(dn(m))}</b><div class="r">${esc(m.nick ? `${m.name} · ` : '')}${esc(MODEL_LABEL[modelKey(m.model)])}</div></span></label>`).join('')}</div>
          <p class="note">팀장이 있으면 멘션 없이 보낸 메시지를 팀장이 받아 필요한 팀원에게 나눠 맡깁니다. 팀원이 많을수록 사용량이 늘 수 있습니다.</p>
          <div class="actions">
            ${existing && existing.id !== 'team-all' ? '<button class="btn danger left" data-delete-room type="button">방 삭제</button>' : ''}
            <button class="btn" data-close-modal type="button">취소</button>
            <button class="btn primary" data-save-room type="button">${existing ? '저장' : '만들기'}</button>
          </div>
        </div></div>`;
    };
    render();
    root.onclick = async (e) => {
      if (e.target.matches('[data-close-modal]')) { root.innerHTML = ''; root.onclick = null; return; }
      const nameNow = () => $('roomName')?.value || '';
      if (e.target.closest('[data-all]')) { e.preventDefault(); const n = nameNow(); state.members.forEach((m) => selected.add(m.id)); render(); $('roomName').value = n; return; }
      if (e.target.closest('[data-none]')) { e.preventDefault(); const n = nameNow(); selected.clear(); selected.add('leader'); render(); $('roomName').value = n; return; }
      const cb = e.target.closest('[data-pick-member]');
      if (cb) {
        const n = nameNow();
        if (cb.checked) selected.add(cb.dataset.pickMember); else selected.delete(cb.dataset.pickMember);
        render();
        $('roomName').value = n;
        return;
      }
      if (e.target.closest('[data-delete-room]')) {
        if (!confirm(`"${existing.name}" 방을 삭제할까요?\n대화 기록이 지워집니다. 방 폴더의 파일은 그대로 남습니다.`)) return;
        try {
          await post(`/api/rooms/${encodeURIComponent(existing.id)}/delete`);
          root.innerHTML = '';
          state.currentRoomId = 'team-all';
          await bootstrap();
        } catch (err) { toast(err.message); }
        return;
      }
      if (e.target.closest('[data-save-room]')) {
        const name = nameNow().trim();
        if (!name) { toast('방 이름을 입력하세요.'); return; }
        if (!selected.size) { toast('팀원을 한 명 이상 고르세요.'); return; }
        try {
          if (existing) {
            await post(`/api/rooms/${encodeURIComponent(existing.id)}/update`, { name, memberIds: [...selected] });
          } else {
            const data = await post('/api/rooms', { name, memberIds: [...selected] });
            if (!state.rooms.some((x) => x.id === data.room.id)) state.rooms.push(data.room);
            openRoom(data.room.id);
          }
          root.innerHTML = '';
          root.onclick = null;
        } catch (err) { toast(err.message); }
      }
    };
    setTimeout(() => $('roomName')?.focus(), 30);
  }

  // ---------- 방 열기와 이벤트 ----------
  async function openRoom(id) {
    state.view = 'chat';
    state.tab = 'chat';
    state.currentRoomId = id;
    localStorageSet('teamag.lastRoom', id);
    $('app').classList.add('in-room');
    renderRoomList();
    renderMain('bottom');
    if (!state.messages[id]) await loadMessages(id, true).catch((err) => toast(err.message));
    else markRead();
  }

  document.addEventListener('click', async (e) => {
    const t = e.target;
    const roomBtn = t.closest('[data-room]');
    if (roomBtn) return openRoom(roomBtn.dataset.room);
    if (t.closest('[data-tab]')) {
      state.tab = t.closest('[data-tab]').dataset.tab;
      return renderMain('bottom');
    }
    if (t.closest('[data-back]')) { $('app').classList.remove('in-room'); return; }
    if (t.closest('[data-more]')) return loadMessages(state.currentRoomId, false);
    if (t.closest('[data-manage]')) return openRoomModal(room());
    if (t.closest('[data-goto]')) return openRoom(t.closest('[data-goto]').dataset.goto);
    if (t.closest('[data-open-dm]')) return openRoom(`dm-${t.closest('[data-open-dm]').dataset.openDm}`);
    if (t.closest('[data-stage-toggle]')) {
      const r = room();
      const now = stageShown(r.id) && !state.thread;
      state.stagePref[r.id] = !now;
      if (!now && state.thread) { state.thread = null; renderThread(); renderMessages('keep'); }
      return renderStage();
    }
    if (t.closest('[data-stage-close]')) { state.stagePref[room().id] = false; return renderStage(); }
    const fix = t.closest('[data-stage-fix]');
    if (fix) {
      const m = state.byId[fix.dataset.stageFix];
      const input = $('input');
      if (!input) return;
      input.value = `${m ? `@${dn(m)} ` : ''}${fix.dataset.stageName} 수정 요청: `;
      state.drafts[state.currentRoomId] = input.value;
      if (!stageWide()) { state.stagePref[room().id] = false; renderStage(); }
      input.focus();
      input.selectionStart = input.selectionEnd = input.value.length;
      return;
    }
    const sug = t.closest('[data-suggest]');
    if (sug) {
      const input = $('input');
      if (!input) return;
      input.value = sug.dataset.suggest;
      state.drafts[state.currentRoomId] = input.value;
      input.dispatchEvent(new Event('input'));
      input.focus();
      input.selectionStart = input.selectionEnd = input.value.length;
      return;
    }
    const prof = t.closest('[data-profile]');
    if (prof) { state.profileId = prof.dataset.profile; return renderMain(); }
    const asg = t.closest('[data-assign]');
    if (asg) {
      const m = state.byId[asg.dataset.assign];
      const rid = asg.dataset.assignRoom;
      if (m && rid) {
        const tag = `@${dn(m)} `;
        const cur = state.drafts[rid] || '';
        if (!cur.includes(tag.trim())) state.drafts[rid] = `${tag}${cur}`;
      }
      await openRoom(rid);
      const input = $('input');
      if (input) { input.focus(); input.selectionStart = input.selectionEnd = input.value.length; }
      return;
    }
    const crew = t.closest('[data-crew]');
    if (crew) {
      const m = state.byId[crew.dataset.crew];
      const input = $('input');
      if (!m || !input) return;
      const tag = `@${dn(m)} `;
      if (!input.value.includes(tag.trim())) input.value = `${input.value && !/\s$/.test(input.value) ? `${input.value} ` : input.value}${tag}`;
      state.drafts[state.currentRoomId] = input.value;
      input.focus();
      input.selectionStart = input.selectionEnd = input.value.length;
      return;
    }
    const pick = t.closest('[data-pick]');
    if (pick) { e.preventDefault(); return pickMention(Number(pick.dataset.pick)); }
    const rm = t.closest('[data-remove-att]');
    if (rm) {
      (state.attach[state.currentRoomId] || []).splice(Number(rm.dataset.removeAtt), 1);
      return renderAttachments();
    }
    const appr = t.closest('[data-approve]');
    if (appr) {
      appr.disabled = true;
      try { await post(`/api/approvals/${appr.dataset.approve}`, { allow: appr.dataset.allow === '1' }); } catch (err) { toast(err.message); }
      return;
    }
    if (t.closest('[data-company]')) return openCompany();
    if (t.closest('[data-ai-open]')) return openAi();
    if (t.closest('[data-install-app]')) {
      if (!installPrompt) return;
      installPrompt.prompt();
      installPrompt.userChoice.finally(() => { installPrompt = null; renderUsage(); });
      return;
    }
    const choose = t.closest('[data-choose]');
    if (choose) {
      const card = choose.closest('[data-gate]');
      card.querySelectorAll('[data-choose]').forEach((b) => { b.disabled = true; });
      try {
        await post('/api/design/choose', { stamp: card.dataset.gate, choice: Number(choose.dataset.choose), note: card.querySelector('.gate-note')?.value || '' });
        choose.classList.add('chosen');
      } catch (err) {
        toast(err.message);
        card.querySelectorAll('[data-choose]').forEach((b) => { b.disabled = false; });
      }
      return;
    }
    if (t.closest('[data-kickoff]')) return openKickoffModal();
    const pv = t.closest('[data-preview]');
    if (pv) { e.preventDefault(); return openPreview(pv.dataset.previewRoom, pv.dataset.preview); }
    if (t.closest('[data-persona-new]')) return openPersonaModal(null);
    const pe = t.closest('[data-persona-edit]');
    if (pe) return openPersonaModal(pe.dataset.personaEdit);
    const ps = t.closest('[data-persona-show]');
    if (ps) {
      try { await post(`/api/personas/${encodeURIComponent(ps.dataset.personaShow)}/show`); await bootstrap(); state.view = 'team'; renderAll(); } catch (err) { toast(err.message); }
      return;
    }
    const thr = t.closest('[data-thread]');
    if (thr) return openThread(Number(thr.dataset.thread));
    if (t.closest('[data-close-thread]')) return closeThread();
    const mdLink = t.closest('[data-md-view]');
    if (mdLink && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      return openMdViewer(mdLink.dataset.mdRoom, mdLink.dataset.mdView);
    }
    const logBtn = t.closest('[data-log]');
    if (logBtn) {
      const k = logBtn.dataset.log;
      if (state.openLogs.has(k)) state.openLogs.delete(k); else state.openLogs.add(k);
      return renderMessages('keep');
    }
    const delRoom = t.closest('[data-del-room]');
    if (delRoom) {
      const target = room(delRoom.dataset.delRoom);
      if (!target || !confirm(`"${target.name}" 방을 삭제할까요?\n대화 기록이 지워집니다. 방 폴더의 파일은 그대로 남습니다.`)) return;
      try {
        await post(`/api/rooms/${encodeURIComponent(target.id)}/delete`);
        if (state.currentRoomId === target.id) state.currentRoomId = 'team-all';
        await bootstrap();
      } catch (err) { toast(err.message); }
      return;
    }
    if (t.closest('[data-resume]')) {
      try { await projectPost('resume'); } catch (err) { toast(err.message); }
      return;
    }
    const opt = t.closest('[data-kq-opt]');
    if (opt) {
      const ta = document.querySelector(`[data-kq="${CSS.escape(opt.dataset.kqOpt)}"]`);
      if (ta) {
        ta.value = ta.value === opt.dataset.val ? '' : opt.dataset.val;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    if (t.closest('[data-kq-submit]')) {
      const btn = t.closest('[data-kq-submit]');
      btn.disabled = true;
      try {
        await projectPost('answers', { answers: state.kickDraft[state.currentRoomId] || {} });
        delete state.kickDraft[state.currentRoomId];
      } catch (err) { toast(err.message); btn.disabled = false; }
      return;
    }
    if (t.closest('[data-replan-toggle]')) {
      $('replanBox')?.classList.toggle('hidden');
      $('replanText')?.focus();
      return;
    }
    if (t.closest('[data-replan-send]')) {
      const text = $('replanText')?.value.trim();
      if (!text) { toast('어떻게 고칠지 적어 주세요.'); return; }
      try { await projectPost('replan', { feedback: text }); delete state.modelDraft[state.currentRoomId]; } catch (err) { toast(err.message); }
      return;
    }
    if (t.closest('[data-approve-plan]')) {
      const btn = t.closest('[data-approve-plan]');
      btn.disabled = true;
      try {
        await projectPost('approve', { models: state.modelDraft[state.currentRoomId] || {} });
        delete state.modelDraft[state.currentRoomId];
      } catch (err) { toast(err.message); btn.disabled = false; }
      return;
    }
    if (t.closest('[data-review]')) {
      try { await projectPost('review'); } catch (err) { toast(err.message); }
      return;
    }
    if (t.closest('[data-finish]')) {
      if (!confirm('프로젝트를 마칠까요? 이후 대화는 팀원별 기본 모델로 진행됩니다.')) return;
      try { await projectPost('finish'); } catch (err) { toast(err.message); }
      return;
    }
    const cyc = t.closest('[data-task-cycle]');
    if (cyc) {
      const task = (proj()?.tasks || []).find((x) => x.id === cyc.dataset.taskCycle);
      if (!task) return;
      const next = task.status === 'todo' ? 'doing' : task.status === 'doing' ? 'done' : 'todo';
      try { await projectPost('task', { id: task.id, status: next }); } catch (err) { toast(err.message); }
      return;
    }
    const fb = t.closest('[data-fb]');
    if (fb) {
      const msg = [...(state.messages[state.currentRoomId] || []), ...(state.thread?.replies || [])].find((m) => String(m.id) === fb.dataset.fb);
      const val = Number(fb.dataset.val);
      const cur = msg?.meta?.feedback?.value || 0;
      let note = '';
      if (val === -1 && cur !== -1) {
        const answer = prompt('아쉬운 점을 적어 주시면 이 팀원의 다음 작업에 반영합니다. (비워도 됩니다)', '');
        if (answer === null) return;
        note = answer;
      }
      try { await post(`/api/messages/${fb.dataset.fb}/feedback`, { value: cur === val ? 0 : val, note }); } catch (err) { toast(err.message); }
      return;
    }
    if (t.closest('[data-stop]')) {
      try { await post(`/api/rooms/${encodeURIComponent(state.currentRoomId)}/stop`); } catch (err) { toast(err.message); }
      return;
    }
    if (t.closest('[data-reset]')) {
      const r = room();
      if (!confirm(`${r.name}이(가) 지금까지의 대화 맥락을 잊고 새로 시작합니다. 화면의 기록은 남습니다. 계속할까요?`)) return;
      try {
        await post(`/api/rooms/${encodeURIComponent(r.id)}/reset-member`, { memberId: r.memberIds[0] });
        toast('새 대화로 시작합니다.');
      } catch (err) { toast(err.message); }
    }
  });

  $('newRoomBtn').addEventListener('click', () => openRoomModal(null));
  $('search').addEventListener('input', (e) => { state.search = e.target.value; renderRoomList(); });
  $('navChat').addEventListener('click', () => { state.view = 'chat'; renderRoomList(); renderMain('bottom'); });
  $('navTeam').addEventListener('click', () => { state.view = 'team'; $('app').classList.add('in-room'); renderRoomList(); renderMain(); });
  $('navFolder').addEventListener('click', () => toast(`작업 폴더: ${state.status?.workspace || ''} (방마다 하위 폴더가 있습니다)`));
  $('navPower').addEventListener('click', async () => {
    if (!confirm('Team AG를 끌까요? 진행 중인 작업도 멈춥니다.')) return;
    try { await post('/api/shutdown'); } catch { /* 이미 꺼짐 */ }
    document.body.innerHTML = '<div class="empty-state" style="margin-top:20vh"><div class="big">Team AG를 껐습니다</div>창을 닫으셔도 됩니다. 다시 쓰려면 바탕화면의 Team AG를 실행하세요.</div>';
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) markRead(); });

  // 끌어다 놓기로 첨부
  const app = $('app');
  let dragDepth = 0;
  app.addEventListener('dragenter', (e) => { if (state.view === 'chat' && state.tab === 'chat' && e.dataTransfer?.types?.includes('Files')) { dragDepth += 1; $('main').classList.add('dropzone'); } });
  app.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('main').classList.remove('dropzone'); });
  app.addEventListener('dragover', (e) => e.preventDefault());
  app.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('main').classList.remove('dropzone');
    if (state.view === 'chat' && state.tab === 'chat' && e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]);
  });

  bootstrap()
    .then(connect)
    .catch((err) => {
      $('main').innerHTML = `<div class="empty-state"><div class="big">Team AG에 연결할 수 없습니다</div>${esc(err.message)}</div>`;
    });
})();
