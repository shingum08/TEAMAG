# 음성을 받아 적어 자막(.srt)과 대본(.json)을 만든다. tools/video.mjs가 부른다.
# 필요한 것: pip install faster-whisper   (처음 실행할 때 음성 인식 모델을 한 번 내려받는다)
#
# 사용법: python tools/transcribe.py <16kHz 모노 wav> <저장할 .srt> [모델=small] [언어=ko]
#   - 자막은 화면에서 읽기 좋게 한 줄 10자 안팎(띄어쓰기 제외), 3초 이하로 끊는다.
#   - 같은 이름의 .json에 문장 단위 대본(시작·끝 초, 문장)도 저장한다.
import json
import os
import sys
import wave

import numpy as np


def load_wav(path):
    with wave.open(path) as w:
        if w.getsampwidth() != 2 or w.getnchannels() != 1:
            raise SystemExit('16비트 모노 wav만 받습니다 (video.mjs가 만들어 줍니다).')
        data = w.readframes(w.getnframes())
    return np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0


def ts(sec):
    ms = int(round(max(sec, 0) * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f'{h:02d}:{m:02d}:{s:02d},{ms:03d}'


def cues_from_words(words, max_chars=10, max_dur=3.0, gap=0.6):
    cues, cur = [], []

    def flush():
        if cur:
            text = ' '.join(w['w'] for w in cur).strip()
            if text:
                cues.append({'start': cur[0]['s'], 'end': max(cur[-1]['e'], cur[0]['s'] + 0.6), 'text': text})
        cur.clear()

    for w in words:
        if cur:
            length = len(''.join(x['w'] for x in cur) + w['w'])
            if length > max_chars or w['e'] - cur[0]['s'] > max_dur or w['s'] - cur[-1]['e'] > gap:
                flush()
        cur.append(w)
        if w['w'].endswith(('.', '?', '!', '…')):
            flush()
    flush()
    # 다음 자막과 겹치지 않게
    for a, b in zip(cues, cues[1:]):
        if a['end'] > b['start']:
            a['end'] = b['start']
    return cues


def main():
    if len(sys.argv) < 3:
        raise SystemExit('사용법: python tools/transcribe.py <wav> <저장할 .srt> [모델] [언어]')
    wav, out = sys.argv[1], sys.argv[2]
    model_name = sys.argv[3] if len(sys.argv) > 3 else os.environ.get('TEAMAG_WHISPER_MODEL', 'small')
    lang = sys.argv[4] if len(sys.argv) > 4 else 'ko'
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        raise SystemExit('faster-whisper가 없습니다. 15_영상도구_설치.bat을 실행하세요.')

    model = WhisperModel(model_name, device='cpu', compute_type='int8')
    segments, info = model.transcribe(load_wav(wav), language=lang, vad_filter=True, beam_size=5, word_timestamps=True)
    sentences, words = [], []
    for s in segments:
        sentences.append({'start': round(s.start, 2), 'end': round(s.end, 2), 'text': s.text.strip()})
        for w in s.words or []:
            t = w.word.strip()
            if t:
                words.append({'s': w.start, 'e': w.end, 'w': t})

    cues = cues_from_words(words)
    with open(out, 'w', encoding='utf-8') as f:
        for i, c in enumerate(cues, 1):
            f.write(f"{i}\n{ts(c['start'])} --> {ts(c['end'])}\n{c['text']}\n\n")
    with open(os.path.splitext(out)[0] + '.json', 'w', encoding='utf-8') as f:
        json.dump({'language': info.language, 'duration': round(info.duration, 2), 'sentences': sentences}, f, ensure_ascii=False, indent=1)
    print(json.dumps({'cues': len(cues), 'sentences': len(sentences), 'duration': round(info.duration, 1)}))


if __name__ == '__main__':
    main()
