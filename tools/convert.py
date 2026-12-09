# 문서를 Markdown으로 바꾼다 (Microsoft MarkItDown). TEAMAG 서버가 첨부를 받을 때 부른다.
#   python tools/convert.py <원본> <저장할 .md>
# 필요한 것: pip install "markitdown[pdf,docx,xlsx,pptx]"  (16_문서도구_설치.bat이 설치)
import sys

def main():
    if len(sys.argv) < 3:
        print("사용법: convert.py <원본> <저장할 .md>", file=sys.stderr)
        return 2
    try:
        from markitdown import MarkItDown
    except ImportError:
        print("MarkItDown이 없습니다. 16_문서도구_설치.bat을 실행하세요.", file=sys.stderr)
        return 3
    result = MarkItDown(enable_plugins=False).convert(sys.argv[1])
    text = (result.text_content or "").strip()
    if not text:
        print("글자를 찾지 못했습니다 (스캔한 문서일 수 있습니다).", file=sys.stderr)
        return 4
    with open(sys.argv[2], "w", encoding="utf-8") as f:
        f.write(text + "\n")
    print(len(text))
    return 0

if __name__ == "__main__":
    sys.exit(main())
