// 설치하기.bat에서 AI 연결을 정한다.
//   node scripts/set-ai.mjs gemini <키>   → 무료 체험판 (키 확인 후 저장, 무료 모델 자동 선택)
//   node scripts/set-ai.mjs claude         → Claude (이 PC의 Claude Code 로그인 또는 Claude API 키)
import { connectGemini } from '../server/gemini.mjs';
import { setPrefs } from '../server/prefs.mjs';

const [mode, key] = process.argv.slice(2);
try {
  if (mode === 'gemini') {
    console.log('  키를 확인하는 중입니다…');
    const m = await connectGemini(key);
    setPrefs({ aiProvider: 'gemini' });
    console.log(`  연결했습니다. 무료 모델: ${m.main}${m.light && m.light !== m.main ? `, 가벼운 일: ${m.light}` : ''}`);
    console.log('  무료 잠금: Gemini 무료 모델만 쓰고, Claude·유료 모델은 부르지 않습니다.');
  } else if (mode === 'claude') {
    setPrefs({ aiProvider: 'claude' });
    console.log('  Claude로 연결했습니다.');
  } else {
    console.log('사용법: node scripts/set-ai.mjs gemini <키> | claude');
    process.exit(2);
  }
} catch (err) {
  console.log(`  ${err.message}`);
  process.exit(1);
}
