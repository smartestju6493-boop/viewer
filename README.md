# 대용량 텍스트 뷰어 (Android)

수백 MB~GB 단위의 TXT·EPUB 소설 파일을 끊김 없이 읽기 위한 안드로이드 뷰어입니다.
네이티브 셸(Kotlin, WebView) 위에 HTML/JS 리더 화면을 올린 하이브리드 구조입니다.

**현재 버전: 안드로이드 1.3 / PC 2.3.1** · 버전별 변경 내용은 [CHANGELOG.md](CHANGELOG.md)에 정리돼 있습니다.

## 주요 기능

- **청크 단위 로딩**: 파일 전체를 메모리에 올리지 않고 현재 위치 주변만 읽어 대용량 파일도 즉시 열림
- **내장 파일 탐색기**
  - 폴더 보기: 내장 저장소 / SD 카드 / Download / 즐겨찾기 폴더 바로가기, 경로 이동, 이름·날짜·크기 정렬
  - "텍스트 있는 폴더만" 필터로 TXT·EPUB·ZIP이 없는 폴더 숨김
  - 전체 텍스트: 기기 전체의 TXT·EPUB·ZIP을 한 목록으로 (백그라운드 스캔 + 캐시)
  - 파일별 읽기 진행률(📖 37%, 완독) 표시
- **인코딩 자동 감지**: UTF-8 / EUC-KR(CP949) / UTF-16
- **ZIP 압축 해제**, **EPUB → 텍스트 변환**
- **📑 목차 자동 구분**: 화 번호가 1, 2, 3… 으로 이어지는 제목 형식을 파일마다 자동으로 골라 목차를 만듦
  - "120화 제목" + "120화. 제목"처럼 반복되는 제목, "N화 끝" 표시, 본문 속 장면 번호는 빼고 화마다 붙은 작가의 말은 숨김 (켜서 볼 수 있음)
  - "▶12화◀", "작품명 12화", "소제목(3)" 같은 형식도 인식, 형식이 두 가지 이상이면 버튼으로 고를 수 있고 작품별로 기억
  - 화 번호로 찾기·이동, 상단에 현재 화 표시. 그래도 안 맞으면 정규식으로 작품별 규칙 직접 지정
- **⏬ 자동 스크롤**: 속도 1~20단계, 탭하면 일시정지, 볼륨키로 속도 조절, 스크롤 중 화면 꺼짐 방지
- **🧹 텍스트 정리 (표시 전용)**: 빈 줄 정리, 문단 들여쓰기, 중간에 끊긴 줄 이어 붙이기
- **🔤 사용자 글꼴**: TTF·OTF·WOFF 파일 추가/삭제
- **🏷 서재 분류**: 길게 눌러 나중에 읽기 / 완독 표시, 읽는 중·나중에·안 읽음·완독 필터, 완독 숨기기
- **🔄 폰↔PC 진행도 동기화 (GitHub Gist)**: gist 권한 토큰만 있으면 서버 없이 동기화. 같은 파일(이름+크기)을 다른 기기에서 열거나 앱으로 돌아오면 더 최근 위치로 이동할지 배너로 알려줌
- **🔎 연재처 정보**: 파일 이름으로 네이버 시리즈·카카오페이지·리디·문피아·노벨피아·조아라 작품 페이지를 찾아 평점·댓글·조회수·화수·완결 여부 표시, 평점순·조회수순 정렬, 새 화·완결 알림 (검색은 Ollama / Groq / Claude 중 선택)
- 본문 검색, 북마크, 이어 읽기, 테마·글꼴·줄 간격 설정
- 터치/볼륨키 페이지 넘김, 읽는 동안 화면 꺼짐 방지
- 하드웨어 뒤로가기: 탐색기·사이드바를 먼저 닫고, 두 번 눌러 종료

## 구성

| 폴더 | 내용 |
|---|---|
| `app/` | 안드로이드 앱 (Kotlin + WebView) |
| `desktop/` | Windows PC 버전 (Python + pywebview, `Viewer.exe`로 빌드) — 자세한 내용은 [desktop/README.md](desktop/README.md) |

두 버전은 같은 리더 화면(`app.js`, `index.html`, `style.css`)을 쓰며, 파일 읽기·검색·목차 스캔 같은 네이티브 기능만 각각 Kotlin / Python으로 구현돼 있습니다.
같은 GitHub 토큰을 넣으면 폰과 PC 사이에 읽은 위치가 동기화됩니다.

## 구조

```
app/src/main/
├── java/com/example/largetextviewer/MainActivity.kt  # WebView 호스트 + AndroidBridge (파일 I/O, 검색, 스캔)
└── assets/
    ├── index.html   # 화면 구조
    ├── app.js       # 리더 / 탐색기 / 설정 로직
    ├── toc-engine.js     # 목차 자동 구분 (화 형식 고르기, 중복·작가의 말 정리)
    ├── style.css    # 테마 및 레이아웃
    ├── novel-info.js # 연재처 정보 (검색·숫자 읽기·목록 표시)
    ├── db.js        # (웹 모드) IndexedDB 파일 핸들 저장
    └── search.worker.js  # (웹 모드) 검색 워커
```

## 빌드

요구 사항: Android SDK (compileSdk 36), JDK 17

```bash
./gradlew assembleDebug
```

Windows에서는 `build_apk.bat`를 실행하면 빌드되고 로그가 `build_log.txt`에 저장됩니다.
(스크립트는 `C:\Program Files\Eclipse Adoptium\jdk-17...` 경로의 JDK를 우선 사용하니, 다른 경로라면 수정하세요.)

결과물: `app/build/outputs/apk/debug/app-debug.apk`

## 진행도 동기화 설정

1. GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic) → **gist** 권한만 체크해 토큰 생성
2. 폰과 PC 앱의 설정 → 기기 간 진행도 동기화 → 같은 토큰 입력
3. 읽은 위치는 계정의 비공개 Gist(`large-text-viewer-progress.json`) 하나에 저장됩니다

## 연재처 정보 설정

1. 설정 → **연재처 정보 찾기**에서 찾는 데 쓸 서비스를 고릅니다.
   - **Ollama 웹 검색**: [ollama.com/settings/keys](https://ollama.com/settings/keys)에서 무료 계정으로 API 키를 만들어 넣습니다. 숫자 정리를 AI에게 맡기려면 PC에서 돌고 있는 Ollama 모델 이름(예: `qwen3:8b`)도 넣습니다. 폰에서 PC의 Ollama를 쓰려면 주소에 PC IP를 넣고 PC에서 `OLLAMA_HOST=0.0.0.0`으로 실행합니다.
   - **Groq**: Groq API 키 (`gsk_…`). 검색은 `groq/compound-mini`, 숫자 정리는 `openai/gpt-oss-20b`
   - **Claude**: Anthropic API 키 (`sk-ant-…`). 모델 기본값 `claude-haiku-5-5`
2. **연결 확인**을 누릅니다.
3. 전체 텍스트 목록에서 **🔎 연재처 찾기**를 누르거나, 파일을 길게 눌러 **🔎 연재처 정보**를 엽니다.

검색은 작품마다 한 번만 하고, 그 뒤로는 연결한 페이지만 정한 주기(기본 7일)로 다시 엽니다. 개인 서재 정리 용도로만 쓰세요.

## 권한

- 인터넷: 진행도 동기화(GitHub API), 연재처 정보 검색·페이지 읽기에 사용
- 앱 안에서 저장소를 탐색하려면 Android 11 이상에서 **모든 파일 접근(MANAGE_EXTERNAL_STORAGE)** 권한이 필요합니다.
탐색기 상단의 "권한 허용" 버튼으로 설정 화면을 열 수 있습니다.
