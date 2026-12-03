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
    const take = (n) => { const r = h % n; h = Math.floor(h / n) ^ hash(String(h)); return r; };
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

  function svg(member, opts = {}) {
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
    return `skin=${r(SKIN.length)};hair=${o('hair')};hc=${r(HAIR.length)};eyes=${o('eyes')};brow=${o('brow')};mouth=${o('mouth')};glasses=${o('glasses')};acc=${o('acc')};bg=${r(BG.length)}`;
  }

  window.TeamAvatar = { svg, random };
})();
