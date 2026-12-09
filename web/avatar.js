// 팀원 얼굴(일러스트 아바타)을 SVG로 그린다. 네트워크·외부 이미지 없이 동작한다.
// 설정: "skin=1;hair=bob;hc=2;eyes=calm;brow=soft;mouth=smile;glasses=none;acc=earring;bg=3"
// 빠진 값은 팀원 id로 정해진 값(항상 같은 얼굴)으로 채운다.
(function () {
  const SKIN = ['#F7DCC8', '#EFC6A6', '#E2AE87', '#C98F68', '#A8704C', '#7B4F36'];
  const HAIR = ['#2A2733', '#4A3226', '#7A4B2A', '#A4492F', '#D8A65B', '#D46C8E', '#8D95AB'];
  const BG = ['#DCE6FF', '#D9F2E6', '#FFEBCC', '#EEE2FF', '#FFE0DB', '#DAF0FF', '#FFF3C4', '#E7E8EF'];
  const PARTS = {
    hair: ['short', 'side', 'bob', 'long', 'bun', 'curly', 'buzz', 'pony', 'wave', 'cap'],
    eyes: ['dot', 'smile', 'calm', 'wide'],
    brow: ['soft', 'flat', 'up'],
    mouth: ['smile', 'grin', 'calm', 'open'],
    glasses: ['none', 'none', 'none', 'round', 'square'],
    acc: ['none', 'none', 'none', 'earring', 'headphones', 'pencil'],
  };

  function hash(s) {
    let h = 2166136261;
    for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return h >>> 0;
  }
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f))));
    return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  }
  function parse(str, seed) {
    const o = {};
    for (const kv of String(str || '').split(';')) {
      const [k, v] = kv.split('=');
      if (k && v !== undefined) o[k.trim()] = v.trim();
    }
    let h = hash(seed || 'x');
    const take = (n) => { const r = h % n; h = (Math.floor(h / n) ^ hash(String(h))) >>> 0; return r; };
    const num = (k, n) => (o[k] !== undefined && !Number.isNaN(+o[k]) ? Math.abs(+o[k]) % n : take(n));
    const opt = (k) => (PARTS[k].includes(o[k]) ? o[k] : PARTS[k][take(PARTS[k].length)]);
    return { skin: num('skin', SKIN.length), hc: num('hc', HAIR.length), bg: num('bg', BG.length), hair: opt('hair'), eyes: opt('eyes'), brow: opt('brow'), mouth: opt('mouth'), glasses: opt('glasses'), acc: opt('acc') };
  }

  // 뒤 머리 (얼굴 뒤에 그린다)
  const BACK = {
    bob: 'M17.6 30C16 14.5 23.6 9.6 32 9.6S48 14.5 46.4 30l.4 8.6c-2.8 1.4-5.3.4-6.3-1.2H23.5c-1 1.6-3.5 2.6-6.3 1.2z',
    long: 'M17.2 30C15.6 13.5 23.6 9.2 32 9.2s16.4 4.3 14.8 20.8l1.8 21c-3.6 2-7.6 1-9.2-.4H24.6c-1.6 1.4-5.6 2.4-9.2.4z',
    wave: 'M17.6 30C15.4 13.8 23.6 9.6 32 9.6s16.6 4.2 14.4 20.4c1.8 3.4 1.6 8.2-1.6 11 .6-3.4-.8-5.2-2.2-6H22c-1.4.8-2.8 2.6-2.2 6-3.2-2.8-3.4-7.6-1.6-11z',
    pony: 'M42.5 17.5c9.5 1.5 10.5 17 4.5 24.5 1.2-8.5-.6-14.5-4.8-17.2z',
    bun: '',
  };
  // 앞머리
  const FRONT = {
    short: 'M19.6 26.4C18.8 15.6 25 11.6 32 11.6s13.4 4 12.4 14.8c-2.6-5.8-7.4-8-12.4-7.6-5.6.2-9.8 2.6-12.4 7.6z',
    side: 'M19.5 27.2C18.4 15.4 25 11 33 11.4s13.2 5.4 11.6 15.8c-1.6-5.8-4.6-8.6-8.6-9.6-5 2.8-11 3.6-16.5 9.6z',
    bob: 'M19.4 25.2C19.8 15.2 25.2 12 32 12s12.2 3.2 12.6 13.2c-4.2-4.4-8.2-5.4-12.6-3.8-4.4-1.6-8.4-.6-12.6 3.8z',
    long: 'M19.5 27.4C19 15.4 25 11.6 32 11.6s12.8 3.6 12.5 15.8c-2.4-7.8-8.6-10.2-14.4-7.6-4.2 1.6-7.8 3.6-10.6 7.6z',
    bun: 'M19.6 26.4C18.8 15.6 25 11.6 32 11.6s13.4 4 12.4 14.8c-2.6-5.8-7.4-8-12.4-7.6-5.6.2-9.8 2.6-12.4 7.6z',
    pony: 'M19.5 26.8C18.6 15.4 25 11.2 32.6 11.4c7.6.2 12.8 4.8 11.9 15.4-2.8-5.6-6.6-8.4-11.4-8.2-5.6.4-10.4 3-13.6 8.2z',
    wave: 'M19.5 26.2C19 15.2 26 11 33 11.4s12.4 4.6 11.5 14.8c-3-4.2-5-8-9-9.2-2 4.2-10 6.2-16 9.2z',
    buzz: 'M20 22.4c1-7.8 6-10 12-10s11 2.2 12 10c-4-3.6-8-4.6-12-4.6s-8 1-12 4.6z',
  };


  // ── 기본 팀원 13명의 캐릭터 (UI 개선 최종 시안 · 그래픽 디자이너 원작) ──
  // 공통 규칙: 반신 구도 · 좌상단 광원 · 얼굴 3단 명암 · 머리 실루엣 + 소품 · 고유 배경색
  const mix = (a, b, t) => { const p = (h) => { if (h.length === 4) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3]; return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); }; const A = p(a), B = p(b); return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join(''); };
  const CH={
 hangyeol:{n:'한결',role:'팀장',bg:['#CDBBFF','#6B4CE0'],skin:'#F1C7A3',hair:'#2B2142',hf:'side',of:'#2D2656',deco:'blazer',acc:['crown'],mouth:'smile'},
 scout:{n:'Scout',role:'리서처',bg:['#FFD98A','#E39A2D'],skin:'#E8B58D',hair:'#5A3A22',hf:'side',of:'#53703C',deco:'plain',acc:['cap','magnifier'],mouth:'grin'},
 datahunter:{n:'데이터헌터',role:'시장조사 분석가',bg:['#9FE0D6','#1F8F86'],skin:'#D9A57E',hair:'#1B4A52',hb:'hood',of:'#1B4A52',deco:'hoodie',acc:['sq','chartpin'],mouth:'flat'},
 seojin:{n:'서진',role:'기획·전략가',bg:['#F8C3CF','#D8557C'],skin:'#F3CFB1',hair:'#4A2A3A',hb:'bun',hf:'side',of:'#EFE2CC',deco:'plain',acc:['round','pencil'],mouth:'smile'},
 ledger:{n:'Ledger',role:'상품·BM 전문가',bg:['#C9E0B2','#4F8A4B'],skin:'#E2AE86',hair:'#2B2B2B',of:'#2F5A3D',deco:'vest',acc:['bowler','moustache','coin'],mouth:'smile'},
 blaze:{n:'Blaze',role:'마케팅 전략가',bg:['#FFB38A','#E8452C'],skin:'#E6A47C',hair:'#FF7A1A',hf:'spiky',of:'#2B1A1A',deco:'plain',acc:['flame'],mouth:'open'},
 haru:{n:'하루',role:'콘텐츠 크리에이터',bg:['#BFE3FF','#4E8FE0'],skin:'#F4D2B4',hair:'#7A4A2E',hb:'bob',hf:'bob',of:'#F5F0E6',deco:'plain',acc:['beret','sparkle'],mouth:'smile'},
 yunseul:{n:'윤슬',role:'디자이너',bg:['#A8E8F0','#2D93B0'],skin:'#F0C6A6',hair:'#1E2A55',hb:'long',hf:'long',of:'#8A6FF0',deco:'plain',acc:['clip','sparkle'],mouth:'smile'},
 bear:{n:'버그잡는곰',role:'개발 전문가',bg:['#EBCFA6','#9A6A3F'],skin:'#8A5A35',hair:'#6B4326',hb:'bear',of:'#2F6B5E',deco:'hoodie',acc:['muzzle','bug'],mouth:'smile',bear:1},
 dohyeon:{n:'도현',role:'법률 검토자',bg:['#CFD4E4','#4C5880'],skin:'#EBC09C',hair:'#14141F',hf:'slick',of:'#1E2238',deco:'tie',acc:['sq','scale'],mouth:'flat'},
 ctrl:{n:'Ctrl',role:'PC 오퍼레이터',bg:['#5B6378','#171B29'],skin:'#C9D3E6',of:'#E8ECF5',deco:'plain',acc:['headset','antenna'],mouth:'flat',eyes:'square',box:1},
 neon:{n:'Neon',role:'그래픽 디자이너',bg:['#E6D8FF','#3A1E8C'],skin:'#EFC3A0',hair:'#C9A6FF',hf:'mohawk',of:'#14102A',deco:'plain',acc:['visor','neonline'],mouth:'smirk'},
 yeobaek:{n:'여백',role:'미니멀 디자이너',bg:['#F6EFDD','#D8C9A3'],skin:'#F4E4D2',hair:'#1A1722',hb:'bob',hf:'bob',of:'#1F1633',deco:'plain',acc:['halo'],mouth:'tiny',eyes:'min'},
 bluenote:{n:'블루노트',role:'음악 전문가',bg:['#C7D2FE','#3730A3'],skin:'#C98E66',hair:'#1A1A2E',hf:'slick',of:'#1E1B4B',deco:'vest',acc:['round','note'],mouth:'smirk'},
 ellie:{n:'Ellie',role:'영어 통번역가',bg:['#BFDBFE','#2563EB'],skin:'#F6D5BE',hair:'#C9873E',hb:'long',hf:'long',of:'#1E3A8A',deco:'plain',acc:[],tag:'EN',mouth:'smile'},
 yuki:{n:'유키',role:'일본어 통번역가',bg:['#FECACA','#DC2626'],skin:'#F3D3B8',hair:'#111827',hb:'bob',hf:'bob',of:'#F8FAFC',deco:'plain',acc:[],tag:'日',mouth:'tiny'},
 lin:{n:'린',role:'중국어 통번역가',bg:['#FDE68A','#B91C1C'],skin:'#EFCBA8',hair:'#1F1F1F',hb:'bun',hf:'side',of:'#7F1D1D',deco:'plain',acc:['round'],tag:'中',mouth:'smile'},
 kai:{n:'카이',role:'광동어 통번역가',bg:['#99F6E4','#0F766E'],skin:'#E4B48E',hair:'#262626',hf:'spiky',of:'#134E4A',deco:'hoodie',acc:[],tag:'粵',mouth:'grin'},
 sol:{n:'Sol',role:'스페인어 통번역가',bg:['#FED7AA','#EA580C'],skin:'#D29A70',hair:'#3B2314',hb:'long',hf:'long',of:'#FFF7ED',deco:'plain',acc:[],tag:'ES',mouth:'open'},
 shield:{n:'방패',role:'보안 엔지니어',bg:['#94A3B8','#0F172A'],skin:'#D6A27C',hair:'#0B1120',hb:'hood',of:'#0F172A',deco:'hoodie',acc:['sq','shield'],mouth:'flat'},
 jeonghap:{n:'정합',role:'백엔드·결제 엔지니어',bg:['#A7F3D0','#065F46'],skin:'#EBC09C',hair:'#2D2D2D',hf:'side',of:'#064E3B',deco:'tie',acc:['db'],mouth:'smile'},
 pixel:{n:'픽셀',role:'프론트엔드 엔지니어',bg:['#BAE6FD','#1D4ED8'],skin:'#F1C7A3',hair:'#4338CA',hf:'mohawk',of:'#1E293B',deco:'plain',acc:['round','bolt'],mouth:'grin'},
 jaehyeon:{n:'재현',role:'QA 테스터',bg:['#E9D5FF','#7E22CE'],skin:'#E8B58D',hair:'#3F2A1D',hb:'bob',hf:'bob',of:'#581C87',deco:'plain',acc:['check'],mouth:'smile'},
 boram:{n:'보람',role:'개인정보·보안 규정 전문가',bg:['#C7D2FE','#1E40AF'],skin:'#F3CFB1',hair:'#1F2937',hb:'long',hf:'long',of:'#1E3A8A',deco:'blazer',acc:['sq','lock'],mouth:'flat'},
 hayul:{n:'하율',role:'전자상거래·소비자 전문가',bg:['#FED7AA','#9A3412'],skin:'#E2AE86',hair:'#5B3A29',hf:'slick',of:'#431407',deco:'tie',acc:['cart'],mouth:'smile'},
 cut:{n:'컷',role:'영상 편집자',bg:['#FECACA','#DC2626'],skin:'#E8B58D',hair:'#1F1F1F',hf:'side',of:'#111827',deco:'hoodie',acc:['cap','clap'],mouth:'grin'}
};
  const CHAR_BY_ID = { leader: 'hangyeol', researcher: 'scout', market: 'datahunter', strategist: 'seojin', bm: 'ledger', marketing: 'blaze', content: 'haru', designer: 'yunseul', developer: 'bear', legal: 'dohyeon', operator: 'ctrl', designer_graphic: 'neon', designer_minimal: 'yeobaek', musician: 'bluenote', translator_en: 'ellie', translator_ja: 'yuki', translator_zh: 'lin', translator_yue: 'kai', translator_es: 'sol', security: 'shield', backend: 'jeonghap', frontend: 'pixel', qa: 'jaehyeon', privacy: 'boram', commerce: 'hayul', video_editor: 'cut' };
  let UID = 0;
  function character(k, opts = {}) {
 const c=CH[k],id='tc'+(++UID),sk=c.skin,hr=c.hair||'#222',of=c.of;
 const skD=mix(sk,'#2a1020',.28),skL=mix(sk,'#fff',.35);
 const lin=(i,col)=>`<linearGradient id="${id}${i}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${mix(col,'#fff',.28)}"/><stop offset=".55" stop-color="${col}"/><stop offset="1" stop-color="${mix(col,'#000',.38)}"/></linearGradient>`;
 let s=`<svg viewBox="${opts.tight ? '22 12 76 76' : '0 0 120 120'}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs>
 <linearGradient id="${id}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c.bg[0]}"/><stop offset="1" stop-color="${c.bg[1]}"/></linearGradient>
 <radialGradient id="${id}s" cx=".36" cy=".3" r=".85"><stop offset="0" stop-color="${skL}"/><stop offset=".5" stop-color="${sk}"/><stop offset="1" stop-color="${skD}"/></radialGradient>
 ${lin('o',of)}${lin('h',hr)}
 <radialGradient id="${id}v" cx=".5" cy=".42" r=".78"><stop offset=".62" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".3"/></radialGradient></defs>
 <rect width="120" height="120" fill="url(#${id}b)"/><circle cx="60" cy="58" r="46" fill="#fff" opacity=".16"/>
 <path d="M0 120 L120 40 L120 120Z" fill="#000" opacity=".05"/>`;
 const H=`url(#${id}h)`,S=`url(#${id}s)`,O=`url(#${id}o)`;
 const hb=c.hb;
 if(hb==='hood')s+=`<ellipse cx="60" cy="54" rx="32" ry="35" fill="${H}"/>`;
 if(hb==='bun')s+=`<circle cx="60" cy="20" r="11" fill="${H}"/>`;
 if(hb==='bob')s+=`<path d="M32 56 C29 26 46 18 60 18 C76 18 91 26 88 56 L89 76 Q60 84 31 76Z" fill="${H}"/>`;
 if(hb==='long')s+=`<path d="M33 54 C29 26 46 17 60 17 C76 17 92 26 87 54 L94 108 L26 108Z" fill="${H}"/>`;
 if(hb==='bear')s+=`<circle cx="36" cy="30" r="12" fill="${H}"/><circle cx="84" cy="30" r="12" fill="${H}"/><circle cx="36" cy="30" r="6" fill="#E9B98A"/><circle cx="84" cy="30" r="6" fill="#E9B98A"/><ellipse cx="60" cy="54" rx="31" ry="34" fill="${H}"/>`;
 if(c.acc.includes('antenna'))s+=`<line x1="60" y1="30" x2="60" y2="12" stroke="#2A2F42" stroke-width="3"/><circle cx="60" cy="10" r="4.5" fill="#B79CFF"/><circle cx="58.6" cy="8.6" r="1.6" fill="#fff"/>`;
 s+=`<rect x="52" y="72" width="16" height="18" rx="6" fill="${skD}"/>`;
 s+=`<path d="M10 120 C10 94 32 84 60 84 C88 84 110 94 110 120Z" fill="${O}"/><path d="M26 92 C32 88 40 86 48 85 L40 120 L10 120 C10 108 16 98 26 92Z" fill="#fff" opacity=".1"/>`;
 s+=`<path d="M49 83 Q60 99 71 83Z" fill="${skD}"/>`;
 const d=c.deco;
 if(d==='blazer'||d==='tie'||d==='vest')s+=`<path d="M48 84 L60 108 L72 84Z" fill="#FBF8F2"/>`;
 if(d==='blazer')s+=`<path d="M46 84 L58 112 L38 112Z M74 84 L62 112 L82 112Z" fill="${mix(of,'#fff',.14)}"/>`;
 if(d==='tie')s+=`<path d="M57 88 L63 88 L65 114 L60 118 L55 114Z" fill="#7456E8"/><path d="M57 88 L63 88 L62 94 L58 94Z" fill="#5B3FD0"/>`;
 if(d==='vest')s+=`<circle cx="60" cy="100" r="1.8" fill="#E6C066"/><circle cx="60" cy="108" r="1.8" fill="#E6C066"/>`;
 if(d==='hoodie')s+=`<path d="M52 86 L51 106 M68 86 L69 106" stroke="#fff" stroke-opacity=".75" stroke-width="2.4" stroke-linecap="round"/><circle cx="51" cy="107" r="2" fill="#fff" opacity=".8"/><circle cx="69" cy="107" r="2" fill="#fff" opacity=".8"/>`;
 if(!c.box)s+=`<circle cx="35.5" cy="57" r="5" fill="${skD}"/><circle cx="84.5" cy="57" r="5" fill="${skD}"/>`;
 if(c.box)s+=`<rect x="35" y="27" width="50" height="54" rx="13" fill="${S}"/><rect x="31" y="48" width="6" height="14" rx="3" fill="${skD}"/><rect x="83" y="48" width="6" height="14" rx="3" fill="${skD}"/>`;
 else s+=`<ellipse cx="60" cy="54" rx="24" ry="27" fill="${S}"/>`;
 s+=`<path d="M40 38 C44 30 52 27 58 27" stroke="#fff" stroke-opacity=".4" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
 if(c.bear)s+=`<ellipse cx="60" cy="67" rx="12" ry="9" fill="#F3DFC4"/><ellipse cx="60" cy="62" rx="4.6" ry="3.2" fill="#2A1A10"/><ellipse cx="58.8" cy="61" rx="1.4" ry=".9" fill="#fff" opacity=".7"/>`;
 s+=`<ellipse cx="43" cy="65" rx="5" ry="3.2" fill="#FF8A8A" opacity="${c.bear||c.eyes==='square'?0:.22}"/><ellipse cx="77" cy="65" rx="5" ry="3.2" fill="#FF8A8A" opacity="${c.bear||c.eyes==='square'?0:.22}"/>`;
 if(c.eyes==='square')s+=`<rect x="44" y="52" width="9" height="8" rx="2" fill="#B79CFF"/><rect x="67" y="52" width="9" height="8" rx="2" fill="#B79CFF"/><rect x="45.5" y="53" width="3" height="2.4" rx="1" fill="#fff"/><rect x="68.5" y="53" width="3" height="2.4" rx="1" fill="#fff"/>`;
 else if(c.eyes==='min')s+=`<circle cx="51" cy="57" r="1.8" fill="#1F1633"/><circle cx="69" cy="57" r="1.8" fill="#1F1633"/>`;
 else s+=`<ellipse cx="51" cy="57" rx="3" ry="4" fill="#1F1633"/><ellipse cx="69" cy="57" rx="3" ry="4" fill="#1F1633"/><circle cx="52" cy="55.6" r="1.2" fill="#fff"/><circle cx="70" cy="55.6" r="1.2" fill="#fff"/>`;
 if(c.eyes!=='square'&&c.eyes!=='min'&&!c.bear)s+=`<path d="M45 49 Q51 46 56 48.5 M64 48.5 Q69 46 75 49" stroke="${mix(hr,'#000',.2)}" stroke-width="2.2" fill="none" stroke-linecap="round"/>`;
 const my=c.bear?73:68,MM={smile:`M52 ${my} Q60 ${my+7} 68 ${my}`,flat:`M54 ${my+1} L66 ${my+1}`,smirk:`M52 ${my+1} Q60 ${my+4} 69 ${my-3}`,tiny:`M57 ${my+1} L63 ${my+1}`};
 if(c.mouth==='grin')s+=`<path d="M51 67 Q60 80 69 67Z" fill="#7A2D3A"/><path d="M53 68 Q60 71 67 68" stroke="#fff" stroke-width="2" fill="none"/>`;
 else if(c.mouth==='open')s+=`<path d="M52 67 Q60 82 68 67Z" fill="#7A2D3A"/><ellipse cx="60" cy="73" rx="4" ry="2" fill="#FF8A8A"/>`;
 else s+=`<path d="${MM[c.mouth]}" stroke="${c.bear?'#2A1A10':'#7A2D3A'}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
 const hf=c.hf;
 if(hf==='side')s+=`<path d="M35 55 C31 30 48 21 62 21 C81 21 89 36 85 55 C82 44 74 38 62 38 C50 38 40 44 35 55Z" fill="${H}"/><path d="M44 28 Q54 24 64 26" stroke="#fff" stroke-opacity=".3" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
 if(hf==='spiky')s+=`<path d="M34 55 L29 30 L42 38 L45 12 L56 32 L64 5 L72 32 L85 14 L84 38 L91 28 L86 55 C82 44 72 38 60 38 C48 38 40 44 34 55Z" fill="${H}"/><path d="M46 20 L52 34 M64 14 L66 30" stroke="#FFD08A" stroke-width="2" stroke-linecap="round"/>`;
 if(hf==='long')s+=`<path d="M34 56 C30 28 46 20 60 20 C75 20 91 28 86 56 C82 42 72 33 60 32 C48 33 38 42 34 56Z" fill="${H}"/>`;
 if(hf==='bob')s+=`<path d="M33 54 C31 28 47 21 60 21 C75 21 90 28 87 54 C84 43 74 40 60 40 C46 40 36 43 33 54Z" fill="${H}"/><path d="M42 29 Q52 24 62 26" stroke="#fff" stroke-opacity=".28" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
 if(hf==='slick')s+=`<path d="M35 54 C32 30 47 23 62 23 C79 23 88 36 85 54 C82 40 62 32 40 42 Z" fill="${H}"/><path d="M44 28 Q58 24 72 28" stroke="#fff" stroke-opacity=".25" stroke-width="2" fill="none"/>`;
 if(hf==='mohawk')s+=`<path d="M47 36 C46 18 54 8 60 4 C66 8 74 18 73 36 C68 30 52 30 47 36Z" fill="${H}"/><path d="M52 24 C54 16 58 11 60 9" stroke="#fff" stroke-opacity=".6" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M38 40 C40 34 46 31 50 32 C44 36 40 42 38 50Z M82 40 C80 34 74 31 70 32 C76 36 80 42 82 50Z" fill="${H}" opacity=".85"/>`;
 if(hb==='hood')s+=`<path d="M31 58 C27 22 93 22 89 58 C85 36 73 29 60 29 C47 29 35 36 31 58Z" fill="${H}"/><path d="M42 32 Q52 28 62 29" stroke="#fff" stroke-opacity=".25" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
 if(hb==='bear')s+=`<path d="M31 56 C27 22 93 22 89 56 C85 38 74 32 60 32 C46 32 35 38 31 56Z" fill="${H}"/>`;
 const A={
  crown:`<circle cx="84" cy="100" r="7" fill="#F5C242"/><path d="M80 102 l1-5 3 3 3-3 1 5z" fill="#8A5A00"/>`,
  cap:`<path d="M35 42 C35 16 85 16 85 42Z" fill="#C8553D"/><path d="M35 42 C35 16 85 16 85 42Z" fill="url(#${id}v)" opacity=".5"/><path d="M56 40 Q80 35 100 44 Q80 47 56 46Z" fill="#8F3622"/><circle cx="60" cy="22" r="3" fill="#8F3622"/><path d="M46 24 Q58 18 70 22" stroke="#fff" stroke-opacity=".4" stroke-width="2" fill="none" stroke-linecap="round"/>`,
  magnifier:`<circle cx="26" cy="98" r="9" fill="#fff" fill-opacity=".35" stroke="#F5C242" stroke-width="3.2"/><path d="M33 105 L42 114" stroke="#F5C242" stroke-width="4.4" stroke-linecap="round"/>`,
  sq:`<g fill="#fff" fill-opacity=".22" stroke="#1B1B2A" stroke-width="2.4"><rect x="40" y="50" width="17" height="13" rx="3"/><rect x="63" y="50" width="17" height="13" rx="3"/></g><path d="M57 55 H63" stroke="#1B1B2A" stroke-width="2.4"/>`,
  round:`<g fill="#fff" fill-opacity=".22" stroke="#6A3B52" stroke-width="2.2"><circle cx="51" cy="57" r="8.5"/><circle cx="69" cy="57" r="8.5"/></g><path d="M59.5 56 H60.5" stroke="#6A3B52" stroke-width="2.2"/>`,
  chartpin:`<rect x="76" y="92" width="16" height="16" rx="3" fill="#fff"/><rect x="79" y="100" width="3" height="5" fill="#1F8F86"/><rect x="84" y="96" width="3" height="9" fill="#7456E8"/><rect x="89" y="99" width="1.5" height="6" fill="#F5C242"/>`,
  pencil:`<g transform="rotate(24 86 52)"><rect x="84" y="40" width="4.4" height="24" rx="1.4" fill="#F5C242"/><path d="M84 64 L86.2 69 L88.4 64Z" fill="#F2D2A8"/><rect x="84" y="40" width="4.4" height="4" fill="#D8557C"/></g>`,
  bowler:`<path d="M38 36 C38 8 82 8 82 36Z" fill="url(#${id}h)"/><ellipse cx="60" cy="36" rx="30" ry="5.4" fill="#1B1B1B"/><path d="M38 33 H82" stroke="#E6C066" stroke-width="3.4"/><path d="M46 18 Q56 12 66 15" stroke="#fff" stroke-opacity=".35" stroke-width="2.2" fill="none" stroke-linecap="round"/>`,
  moustache:`<path d="M50 66 Q55 61 60 65.5 Q65 61 70 66 Q65 71 60 68 Q55 71 50 66Z" fill="#2B2B2B"/>`,
  coin:`<circle cx="82" cy="100" r="7" fill="#E6C066"/><circle cx="82" cy="100" r="4.4" fill="none" stroke="#9A7424" stroke-width="1.4"/>`,
  flame:`<path d="M84 90 C90 98 92 102 88 108 C85 111 80 111 78 107 C76 103 80 102 80 98 C82 100 83 98 84 90Z" fill="#FF7A1A"/><path d="M84 100 C86 103 86 106 84 108 C82 108 81 106 82 104Z" fill="#FFD08A"/>`,
  beret:`<ellipse cx="62" cy="28" rx="26" ry="10.5" fill="#D8453F"/><ellipse cx="55" cy="25" rx="10" ry="3.6" fill="#fff" opacity=".28"/><circle cx="64" cy="17" r="3.2" fill="#9F2C28"/>`,
  sparkle:`<path d="M98 14 L100.6 22 L108.6 24.6 L100.6 27.2 L98 35 L95.4 27.2 L87.4 24.6 L95.4 22Z" fill="#fff" opacity=".92"/>`,
  clip:`<circle cx="80" cy="34" r="4.6" fill="#F5C242"/><circle cx="79" cy="33" r="1.6" fill="#fff" opacity=".8"/>`,
  muzzle:'',
  bug:`<circle cx="84" cy="100" r="7" fill="#E5473B"/><path d="M84 93 V107" stroke="#1B1B1B" stroke-width="1.6"/><circle cx="81.5" cy="98" r="1.3" fill="#1B1B1B"/><circle cx="86.5" cy="102" r="1.3" fill="#1B1B1B"/>`,
  scale:`<circle cx="84" cy="100" r="7" fill="#DDE2EC"/><path d="M84 95 V105 M79 97 H89 M79 97 L77.4 101 H80.6Z M89 97 L87.4 101 H90.6Z" stroke="#4C5880" stroke-width="1.3" fill="none"/>`,
  headset:`<path d="M36 56 C32 18 88 18 84 56" stroke="#1F2438" stroke-width="4.4" fill="none"/><rect x="29" y="50" width="9" height="17" rx="4.5" fill="#7456E8"/><rect x="82" y="50" width="9" height="17" rx="4.5" fill="#7456E8"/><rect x="30.6" y="52" width="2.6" height="7" rx="1.3" fill="#fff" opacity=".5"/><path d="M86 66 Q88 78 70 77" stroke="#1F2438" stroke-width="2.6" fill="none"/><circle cx="68" cy="77" r="3" fill="#1F2438"/>`,
  antenna:'',
  visor:`<rect x="35" y="48" width="50" height="15" rx="7.5" fill="#7456E8" opacity=".88"/><rect x="35" y="48" width="50" height="15" rx="7.5" fill="none" stroke="#E4DAFF" stroke-width="1.6"/><path d="M42 52.5 H64" stroke="#fff" stroke-opacity=".7" stroke-width="2.4" stroke-linecap="round"/>`,
  neonline:`<path d="M38 112 L60 98 L82 112" stroke="#C9A6FF" stroke-width="2.6" fill="none" stroke-linecap="round"/>`,
  note:`<circle cx="84" cy="100" r="7.5" fill="#fff"/><path d="M86.5 94 V103.5" stroke="#3730A3" stroke-width="1.8"/><ellipse cx="84" cy="104" rx="3" ry="2.2" fill="#3730A3"/><path d="M86.5 94 Q90 95 89.5 98" stroke="#3730A3" stroke-width="1.6" fill="none"/>`,
  shield:`<path d="M84 92 L91 95 V100 C91 104.5 88 107 84 108.5 C80 107 77 104.5 77 100 V95Z" fill="#38BDF8" stroke="#0F172A" stroke-width="1.3"/><path d="M80.8 100 L83.2 102.4 L87.6 97.6" stroke="#0F172A" stroke-width="1.6" fill="none" stroke-linecap="round"/>`,
  db:`<ellipse cx="84" cy="94.5" rx="7" ry="2.6" fill="#D1FAE5" stroke="#065F46" stroke-width="1.2"/><path d="M77 94.5 V105 C77 108.4 91 108.4 91 105 V94.5" fill="#D1FAE5" stroke="#065F46" stroke-width="1.2"/><path d="M77 99.6 C77 103 91 103 91 99.6" stroke="#065F46" stroke-width="1.2" fill="none"/>`,
  bolt:`<circle cx="84" cy="100" r="7.5" fill="#FDE047"/><path d="M85.5 93.5 L80.5 101 H84 L82.5 106.5 L87.8 98.8 H84.3Z" fill="#1D4ED8"/>`,
  check:`<rect x="77" y="93" width="14" height="14" rx="3.5" fill="#fff" stroke="#7E22CE" stroke-width="1.4"/><path d="M80.4 100.2 L83.2 103 L88 97.4" stroke="#16A34A" stroke-width="2" fill="none" stroke-linecap="round"/>`,
  lock:`<path d="M80.5 98 V95.8 C80.5 91.6 87.5 91.6 87.5 95.8 V98" stroke="#1E40AF" stroke-width="1.8" fill="none"/><rect x="78" y="97.5" width="12" height="9.5" rx="2.2" fill="#FBBF24"/><circle cx="84" cy="101.6" r="1.4" fill="#1E40AF"/>`,
  cart:`<circle cx="84" cy="100" r="8" fill="#fff"/><path d="M78.6 95.5 H80.6 L82.4 103 H89 L90.2 97.5 H81.4" stroke="#9A3412" stroke-width="1.5" fill="none" stroke-linejoin="round"/><circle cx="83.2" cy="105.4" r="1.2" fill="#9A3412"/><circle cx="88.2" cy="105.4" r="1.2" fill="#9A3412"/>`,
  clap:`<circle cx="84" cy="99" r="9.5" fill="#fff"/><rect x="77" y="96" width="14" height="10.5" rx="1.6" fill="#111827"/><path d="M76.6 91.6 L90.4 89.4 L91.2 93.6 L77.4 95.8Z" fill="#fff" stroke="#111827" stroke-width="1"/><path d="M79.6 91.2 L81.6 95.2 M83.6 90.6 L85.6 94.6 M87.6 90 L89.6 94" stroke="#111827" stroke-width="1.3"/><path d="M82 99.2 L86.6 101.3 L82 103.4Z" fill="#F87171"/>`,
  halo:`<circle cx="60" cy="56" r="40" fill="none" stroke="#1F1633" stroke-opacity=".35" stroke-width="1.5"/>`
 };
 c.acc.forEach(a=>{s+=A[a]||''});
 if(c.tag)s+=`<rect x="${84-(c.tag.length>1?10:8)}" y="91" width="${c.tag.length>1?20:16}" height="16" rx="5" fill="#fff" stroke="${c.bg[1]}" stroke-width="1.6"/><text x="84" y="103.2" text-anchor="middle" font-size="${c.tag.length>1?9:10.5}" font-weight="800" font-family="system-ui,sans-serif" fill="${c.bg[1]}">${c.tag}</text>`;
 s+=`<rect width="120" height="120" fill="url(#${id}v)"/></svg>`;
 return s;
}
  // 어떤 캐릭터를 쓸지: avatar 에 char=키 가 있으면 그것, 직접 뽑은 얼굴(custom=1)이 아니면 기본 팀원 캐릭터
  function charKey(member) {
    const a = String(member?.avatar || '');
    const m = a.match(/(?:^|;)char=(\w+)/);
    if (m && CH[m[1]]) return m[1];
    if (/(?:^|;)custom=1/.test(a)) return null;
    return CHAR_BY_ID[member?.id] || null;
  }

  function svg(member, opts = {}) {
    const ck = charKey(member);
    if (ck) return character(ck, opts);
    const m = member || {};
    const a = parse(m.avatar, m.id || m.nick || m.name);
    const skin = SKIN[a.skin];
    const skinD = shade(skin, -0.14);
    const hair = HAIR[a.hc];
    const hairD = shade(hair, -0.25);
    const shirt = /^#[0-9a-f]{6}$/i.test(m.color || '') ? m.color : '#64748B';
    const ink = '#2A2730';
    const p = [];
    p.push(`<rect width="64" height="64" fill="${BG[a.bg]}"/>`);
    // 어깨·옷
    p.push(`<path d="M7 64c0-12.5 10.5-19 25-19s25 6.5 25 19z" fill="${shirt}"/>`);
    p.push(`<path d="M26.5 45.4 32 52l5.5-6.6c-1.8-.4-3.6-.6-5.5-.6s-3.7.2-5.5.6z" fill="${shade(shirt, 0.82)}"/>`);
    // 뒤 머리
    if (a.hair === 'bun') p.push(`<circle cx="32" cy="9.2" r="5.6" fill="${hair}"/>`);
    if (BACK[a.hair]) p.push(`<path d="${BACK[a.hair]}" fill="${hairD}"/>`);
    // 목·귀·얼굴
    p.push(`<rect x="27.2" y="36" width="9.6" height="11" rx="4.2" fill="${skinD}"/>`);
    p.push(`<circle cx="19.6" cy="28.6" r="2.7" fill="${skinD}"/><circle cx="44.4" cy="28.6" r="2.7" fill="${skinD}"/>`);
    p.push(`<ellipse cx="32" cy="27.4" rx="12.6" ry="14" fill="${skin}"/>`);
    // 앞머리
    if (a.hair === 'curly') {
      for (const [x, y, r] of [[21.6, 20, 4.6], [25.6, 15.4, 5], [32, 13.6, 5.4], [38.4, 15.4, 5], [42.4, 20, 4.6], [20.4, 24.6, 3.2], [43.6, 24.6, 3.2]]) p.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${hair}"/>`);
    } else if (a.hair === 'cap') {
      p.push(`<path d="M20.4 27c-.6-3 0-5 .8-6h21.6c.8 1 1.4 3 .8 6-1-2-2.4-3-4-3.4H24.4c-1.6.4-3 1.4-4 3.4z" fill="${hair}"/>`);
      p.push(`<path d="M19.4 21.6C19.4 13.4 25 10 32 10s12.6 3.4 12.6 11.6z" fill="#34405A"/>`);
      p.push(`<path d="M19 21.2h26.4c3 0 6.6.8 6.6 2.2s-3.6 1.4-6.6 1.2H19z" fill="#273148"/>`);
      p.push(`<circle cx="32" cy="10.6" r="1.3" fill="#273148"/>`);
    } else if (FRONT[a.hair]) {
      p.push(`<path d="${FRONT[a.hair]}" fill="${hair}"${a.hair === 'buzz' ? ' opacity=".92"' : ''}/>`);
    }
    // 볼
    p.push(`<circle cx="24.6" cy="32.4" r="2.1" fill="#F08F8F" opacity=".32"/><circle cx="39.4" cy="32.4" r="2.1" fill="#F08F8F" opacity=".32"/>`);
    // 눈썹
    const browY = a.glasses === 'none' ? 23.4 : 22.6;
    const brow = { soft: (x) => `M${x - 2.6} ${browY + 0.4}q2.6-1.4 5.2-.2`, flat: (x) => `M${x - 2.6} ${browY}h5.2`, up: (x) => `M${x - 2.6} ${browY + 0.6}q2.4-2.2 5.2-1.2` }[a.brow];
    p.push(`<path d="${brow(27)} ${brow(37)}" stroke="${shade(hair, -0.1)}" stroke-width="1.5" stroke-linecap="round" fill="none"/>`);
    // 눈
    const eye = {
      dot: (x) => `<circle cx="${x}" cy="28.2" r="1.65" fill="${ink}"/>`,
      smile: (x) => `<path d="M${x - 2} 28.8q2-2.4 4 0" stroke="${ink}" stroke-width="1.6" stroke-linecap="round" fill="none"/>`,
      calm: (x) => `<ellipse cx="${x}" cy="28.4" rx="1.7" ry="1.3" fill="${ink}"/><path d="M${x - 2.3} 27.3q2.3-1 4.6 0" stroke="${ink}" stroke-width="1.1" stroke-linecap="round" fill="none"/>`,
      wide: (x) => `<ellipse cx="${x}" cy="28.2" rx="2.3" ry="2.5" fill="#fff"/><circle cx="${x + 0.2}" cy="28.5" r="1.5" fill="${ink}"/><circle cx="${x + 0.7}" cy="27.8" r=".5" fill="#fff"/>`,
    }[a.eyes];
    p.push(eye(27), eye(37));
    // 코
    p.push(`<path d="M32.2 29.6q-1.2 2.4.6 2.6" stroke="${skinD}" stroke-width="1.2" stroke-linecap="round" fill="none"/>`);
    // 입
    p.push({
      smile: `<path d="M28.6 34.4q3.4 3 6.8 0" stroke="#7E3440" stroke-width="1.5" stroke-linecap="round" fill="none"/>`,
      grin: `<path d="M28.2 33.8q3.8 4.8 7.6 0z" fill="#8E3B46"/><path d="M29.2 34.1h5.6q-.4.9-1 1.1h-3.6q-.6-.2-1-1.1z" fill="#fff"/>`,
      calm: `<path d="M30 34.8q2 .9 4 0" stroke="#7E3440" stroke-width="1.4" stroke-linecap="round" fill="none"/>`,
      open: `<ellipse cx="32" cy="35" rx="2.2" ry="1.7" fill="#8E3B46"/><ellipse cx="32" cy="35.8" rx="1.3" ry=".6" fill="#E77D8A"/>`,
    }[a.mouth]);
    // 안경
    if (a.glasses === 'round') p.push(`<g stroke="${ink}" stroke-width="1.1" fill="#fff" fill-opacity=".18"><circle cx="27" cy="28.2" r="3.7"/><circle cx="37" cy="28.2" r="3.7"/></g><path d="M30.7 28h2.6M23.3 27.6l-3-1M40.7 27.6l3-1" stroke="${ink}" stroke-width="1.1" stroke-linecap="round"/>`);
    if (a.glasses === 'square') p.push(`<g stroke="${ink}" stroke-width="1.15" fill="#fff" fill-opacity=".18"><rect x="22.8" y="25.2" width="8.4" height="6" rx="1.8"/><rect x="32.8" y="25.2" width="8.4" height="6" rx="1.8"/></g><path d="M31.2 27.6h1.6M22.8 27.4l-2.6-.8M41.2 27.4l2.6-.8" stroke="${ink}" stroke-width="1.15" stroke-linecap="round"/>`);
    // 액세서리
    if (a.acc === 'earring') p.push(`<circle cx="19.4" cy="32.2" r="1.2" fill="#F2C14E"/><circle cx="44.6" cy="32.2" r="1.2" fill="#F2C14E"/>`);
    if (a.acc === 'headphones') p.push(`<path d="M17.6 28c0-10.6 6.4-16.6 14.4-16.6S46.4 17.4 46.4 28" stroke="#2F3446" stroke-width="2.4" fill="none" stroke-linecap="round"/><rect x="15" y="25" width="5.4" height="8.6" rx="2.6" fill="#2F3446"/><rect x="43.6" y="25" width="5.4" height="8.6" rx="2.6" fill="#2F3446"/><rect x="16.2" y="26.4" width="2" height="5.8" rx="1" fill="${shirt}"/><rect x="45.8" y="26.4" width="2" height="5.8" rx="1" fill="${shirt}"/>`);
    if (a.acc === 'pencil') p.push(`<g transform="rotate(-38 45 22)"><rect x="43.6" y="13" width="2.8" height="15" rx=".6" fill="#F4B740"/><path d="M43.6 28h2.8l-1.4 3z" fill="#F6D9B0"/><rect x="43.6" y="13" width="2.8" height="2.4" fill="#E8848A"/></g>`);
    const title = opts.title ? `<title>${String(opts.title).replace(/[<&]/g, '')}</title>` : '';
    const vb = opts.tight ? '11 5 42 42' : '4 2 56 56';
    return `<svg viewBox="${vb}" xmlns="http://www.w3.org/2000/svg" aria-hidden="${opts.title ? 'false' : 'true'}" role="img">${title}${p.join('')}</svg>`;
  }

  // 무작위 설정 (화면에서 "다시 뽑기")
  function random() {
    const r = (n) => Math.floor(Math.random() * n);
    const o = (k) => PARTS[k][r(PARTS[k].length)];
    return `skin=${r(SKIN.length)};hair=${o('hair')};hc=${r(HAIR.length)};eyes=${o('eyes')};brow=${o('brow')};mouth=${o('mouth')};glasses=${o('glasses')};acc=${o('acc')};bg=${r(BG.length)};custom=1`;
  }

  const hasCharacter = (member) => Boolean(CHAR_BY_ID[member?.id]);
  const CHARS = Object.keys(CH).map((k) => [k, CH[k].n]);
  window.TeamAvatar = { svg, random, charKey, hasCharacter, character, CHAR_BY_ID, CHARS };
})();
