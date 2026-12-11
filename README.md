# 대용량 텍스트 뷰어 (Android)

수백 MB~GB 단위의 TXT·EPUB 소설 파일을 끊김 없이 읽기 위한 안드로이드 뷰어입니다.
네이티브 셸(Kotlin, WebView) 위에 HTML/JS 리더 화면을 올린 하이브리드 구조입니다.

## 주요 기능

- **청크 단위 로딩**: 파일 전체를 메모리에 올리지 않고 현재 위치 주변만 읽어 대용량 파일도 즉시 열림
- **내장 파일 탐색기**
  - 폴더 보기: 내장 저장소 / SD 카드 / Download / 즐겨찾기 폴더 바로가기, 경로 이동, 이름·날짜·크기 정렬
  - "텍스트 있는 폴더만" 필터로 TXT·EPUB·ZIP이 없는 폴더 숨김
  - 전체 텍스트: 기기 전체의 TXT·EPUB·ZIP을 한 목록으로 (백그라운드 스캔 + 캐시)
  - 파일별 읽기 진행률(📖 37%, 완독) 표시
- **인코딩 자동 감지**: UTF-8 / EUC-KR(CP949) / UTF-16
- **ZIP 압축 해제**, **EPUB → 텍스트 변환**
- 본문 검색, 북마크, 이어 읽기, 테마·글꼴·줄 간격 설정
- 터치/볼륨키 페이지 넘김, 읽는 동안 화면 꺼짐 방지
- 하드웨어 뒤로가기: 탐색기·사이드바를 먼저 닫고, 두 번 눌러 종료

## 구조

```
app/src/main/
├── java/com/example/largetextviewer/MainActivity.kt  # WebView 호스트 + AndroidBridge (파일 I/O, 검색, 스캔)
└── assets/
    ├── index.html   # 화면 구조
    ├── app.js       # 리더 / 탐색기 / 설정 로직
    ├── style.css    # 테마 및 레이아웃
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

## 권한

앱 안에서 저장소를 탐색하려면 Android 11 이상에서 **모든 파일 접근(MANAGE_EXTERNAL_STORAGE)** 권한이 필요합니다.
탐색기 상단의 "권한 허용" 버튼으로 설정 화면을 열 수 있습니다.
