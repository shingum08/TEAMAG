// 팀원 이름(닉네임)과 얼굴(아바타) 설정을 무작위로 만든다.
// 이름은 한국 이름 · 영문 닉네임 · 게임/동호회 닉네임을 섞는다.

const KOREAN = ['서윤', '도현', '하린', '지후', '윤슬', '태오', '라온', '시아', '은호', '다온', '로하', '이안', '해솔', '가람', '세아', '주원', '나래', '온유', '채이', '바다', '단우', '소율', '예준', '하람'];
const ENGLISH = ['Mia', 'Leo', 'Nova', 'Jay', 'Ellie', 'Finn', 'Ruby', 'Max', 'Iris', 'Theo', 'Luna', 'Ace', 'Juno', 'Kai', 'Skye', 'Remy', 'Ivy', 'Owen', 'Zoe', 'Rio'];
const GAMER = ['새벽코딩', '야근요정', '칼퇴장인', '커피수혈', '픽셀장인', '엑셀마법사', '노트북곰', '퇴근각', '만렙기획', '무한루프', '조용한폭풍', '말랑두부', '아이디어뱅크', '밤샘부엉이', '정리왕', '감자칩', 'Pixel', 'Glitch', 'Echo', 'Byte', 'Comet', 'Mango', 'Lucky7', 'Zero'];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// existing: 이미 쓰는 이름들 (겹치지 않게)
export function randomNick(existing = []) {
  const taken = new Set(existing.map((s) => String(s || '').replace(/\s/g, '').toLowerCase()));
  for (let i = 0; i < 60; i++) {
    const r = Math.random();
    const nick = r < 0.4 ? pick(KOREAN) : r < 0.7 ? pick(ENGLISH) : pick(GAMER);
    if (!taken.has(nick.toLowerCase())) return nick;
  }
  return `팀원${Math.floor(Math.random() * 900 + 100)}`;
}

// 아바타 설정: web/avatar.js 가 그린다. 값은 "키=값;키=값" 문자열로 저장한다.
export const AVATAR_PARTS = {
  skin: 6,
  hair: ['short', 'side', 'bob', 'long', 'bun', 'curly', 'buzz', 'pony', 'wave', 'cap'],
  hc: 7,
  eyes: ['dot', 'smile', 'calm', 'wide'],
  brow: ['soft', 'flat', 'up'],
  mouth: ['smile', 'grin', 'calm', 'open'],
  glasses: ['none', 'none', 'none', 'round', 'square'],
  acc: ['none', 'none', 'none', 'earring', 'headphones', 'pencil'],
  bg: 8,
};

export function randomAvatar() {
  const v = (k) => {
    const p = AVATAR_PARTS[k];
    return Array.isArray(p) ? pick(p) : String(Math.floor(Math.random() * p));
  };
  return Object.keys(AVATAR_PARTS).map((k) => `${k}=${v(k)}`).join(';');
}

export function randomProfile(existing = []) {
  return { nick: randomNick(existing), avatar: randomAvatar() };
}
