// 디자인 작업 종류 판단: 매일 쓰는 제품 화면(ui)인가, 눈길을 끄는 홍보물(promo)인가.
// 팀장이 지시 첫 줄에 [제품 UI] / [홍보물]을 적으면 그대로 따르고, 없으면 글로 추정한다.
const UI_RE = /(앱|어플|UI|UX|화면\s*(설계|개선|디자인)|대시보드|관리자|어드민|설정\s*화면|채팅|메신저|웹앱|SaaS|도구|툴|사용성|정보\s*구조|내비게이션|팀원\s*(목록|화면)|프로그램)/i;
const PROMO_RE = /(포스터|배너|썸네일|카드뉴스|광고|전단|표지|랜딩|홍보|이벤트|프로모션|초대장|상세\s*페이지|SNS|릴스|피드|PPT|발표\s*자료|브랜딩)/i;

export function designKind(text = '') {
  const t = String(text || '');
  if (/\[\s*제품\s*UI\s*\]/i.test(t)) return 'ui';
  if (/\[\s*홍보물\s*\]/.test(t)) return 'promo';
  const ui = (t.match(new RegExp(UI_RE.source, 'gi')) || []).length;
  const promo = (t.match(new RegExp(PROMO_RE.source, 'gi')) || []).length;
  return ui > promo ? 'ui' : 'promo';
}
