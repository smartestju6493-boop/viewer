/**
 * 대용량 텍스트 파일 뷰어 V2 - 하이브리드(웹 & 데스크톱) 애플리케이션 스크립트
 */

// 애플리케이션 상태 전역 관리
const state = {
  file: null,              // 브라우저용 File 객체 (드래그앤드롭용)
  fileHandle: null,        // 브라우저용 FileSystemFileHandle
  fileKey: '',             // 파일 고유 식별키
  encoding: 'utf-8',       // 인코딩
  currentOffset: 0,        // 현재 화면 최상단 바이트 오프셋
  chunkSize: 100 * 1024,   // 청크 크기 (기본 100KB)
  loadedChunks: [],        // 로드된 청크 영역 [{start, end}]
  bookmarks: [],           // 북마크 [{offset, percentage, snippet, date}]
  
  // 네이티브 데스크톱 전용 상태
  isNative: false,         // PyWebView 하이브리드 모드 활성화 플래그
  nativePath: '',          // 선택된 로컬 파일 절대 경로
  nativeFileName: '',      // 선택된 로컬 파일명
  nativeFileSize: 0,       // 선택된 로컬 파일 크기
  
  // 안드로이드 네이티브 모드 전용 상태
  isAndroid: false,
  androidUri: '',
  androidFileName: '',
  androidFileSize: 0,
  
  // UI 설정값
  settings: {
    theme: 'cream',
    fontFamily: 'serif',
    fontSize: 18,
    lineHeight: 1.75,
    paraSpacing: 1.5,
    chunkSizeKB: 100,
    syncEnable: false,
    syncServerUrl: '',
    syncApiKey: '',
    touchPageEnable: true,
    touchLayout: 'left-right',
    volumePageEnable: true,
    defaultEncoding: 'utf-8',
    keepScreenOn: false,
    pinnedFolders: [],
    explorerSort: 'name',
    librarySort: 'date',
    explorerTextOnly: true,
    explorerTab: 'folder',
    lastExplorerPath: null,
    // v4
    tocPattern: '',
    tocPrefs: { files: {}, series: {} },
    autoScrollSpeed: 5,
    blankLines: 'keep',
    mergeLines: false,
    indent: 0,
    fileStatus: {},
    hideDone: false,
    syncProvider: 'gist',
    syncGistToken: '',
    syncGistId: ''
  },
  
  // 검색 상태
  searchWorker: null,
  isSearching: false,
  
  // 완독 감지 및 점프 제어 상태
  finishPromptShown: false,
  isCurrentFileDeleted: false,
  isJumping: false
};

// 상수 정의
const AUTO_SAVE_DELAY = 2000;
const OVERLAP_SIZE = 1000;

// DOM 요소 캐싱
const DOM = {
  body: document.body,
  appContainer: document.getElementById('app-container'),
  sidebar: document.getElementById('sidebar'),
  sidebarTabs: document.querySelectorAll('.tab-btn'),
  tabPanels: document.querySelectorAll('.tab-panel'),
  toggleSidebarBtn: document.getElementById('toggle-sidebar-btn'),
  closeSidebarBtn: document.getElementById('close-sidebar-btn'),
  
  // 파일 관련
  fileInput: document.getElementById('file-input'),
  fileSelectBtn: document.getElementById('file-select-btn'),
  fileTitleDisplay: document.getElementById('file-title-display'),
  welcomeScreen: document.getElementById('welcome-screen'),
  welcomeDropZone: document.getElementById('welcome-drop-zone'),
  dropOverlay: document.getElementById('drop-overlay'),
  
  // 리더 뷰포트
  viewerArea: document.getElementById('viewer-area'),
  readerViewport: document.getElementById('reader-viewport'),
  readerContainer: document.getElementById('reader-container'),
  viewerHeader: document.getElementById('viewer-header'),
  viewerFooter: document.getElementById('viewer-footer'),
  
  // 제어 바
  progressSlider: document.getElementById('progress-slider'),
  progressPercent: document.getElementById('progress-percent'),
  offsetDisplay: document.getElementById('offset-display'),
  prevChunkBtn: document.getElementById('prev-chunk-btn'),
  nextChunkBtn: document.getElementById('next-chunk-btn'),
  bookmarkFloatBtn: document.getElementById('bookmark-float-btn'),
  
  // 최근 파일 / 북마크 리스트
  recentList: document.getElementById('recent-list'),
  bookmarkList: document.getElementById('bookmark-list'),
  
  // 설정 컨트롤
  themeBtns: document.querySelectorAll('.theme-opt-btn'),
  fontFamilySelect: document.getElementById('font-family-select'),
  fontSizeDec: document.getElementById('font-size-dec'),
  fontSizeInc: document.getElementById('font-size-inc'),
  fontSizeVal: document.getElementById('font-size-val'),
  lineHeightSelect: document.getElementById('line-height-select'),
  paraSpacingSlider: document.getElementById('para-spacing-slider'),
  paraSpacingVal: document.getElementById('para-spacing-val'),
  chunkSizeSelect: document.getElementById('chunk-size-select'),
  encodingSelect: document.getElementById('encoding-select'),
  
  // 터치 및 볼륨 설정 컨트롤
  touchPageEnable: document.getElementById('touch-page-enable'),
  touchLayoutGroup: document.getElementById('touch-layout-group'),
  touchLayoutSelect: document.getElementById('touch-layout-select'),
  volumePageEnable: document.getElementById('volume-page-enable'),
  keepScreenEnable: document.getElementById('keep-screen-enable'),
  
  // 동기화 컨트롤
  syncEnable: document.getElementById('sync-enable'),
  syncFormContainer: document.getElementById('sync-form-container'),
  syncServerUrl: document.getElementById('sync-server-url'),
  syncApiKey: document.getElementById('sync-api-key'),
  
  // 검색 컨트롤
  searchInput: document.getElementById('search-input'),
  searchBtn: document.getElementById('search-btn'),
  searchCaseCheck: document.getElementById('search-case'),
  searchProgress: document.getElementById('search-progress'),
  searchProgressFill: document.getElementById('search-progress-fill'),
  searchResultsList: document.getElementById('search-results-list'),
  
  toast: document.getElementById('toast')
};

// 디바운스 함수 (취소 지원)
function debounce(func, delay) {
  let timeoutId;
  const debounced = function (...args) {
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = setTimeout(() => func.apply(this, args), delay);
  };
  debounced.cancel = function () {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  };
  return debounced;
}

// 토스트 안내 메시지
function showToast(message) {
  DOM.toast.textContent = message;
  DOM.toast.classList.add('show');
  setTimeout(() => {
    DOM.toast.classList.remove('show');
  }, 2500);
}

/* ==========================================================================
   1. 인코딩 판별 및 문자열 바이트 길이 계산기 (웹 환경 백업용)
   ========================================================================== */

function getCP949ByteLength(str) {
  let length = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) length += 1;
    else length += 2;
  }
  return length;
}

const utf8Encoder = new TextEncoder();
function getUTF8ByteLength(str) {
  return utf8Encoder.encode(str).length;
}

function getUTF16ByteLength(str) {
  return str.length * 2;
}

function getByteLengthCalculator() {
  const enc = (state.encoding || '').toLowerCase();
  if (enc.includes('utf-16')) return getUTF16ByteLength;
  if (enc.includes('kr') || enc.includes('949')) return getCP949ByteLength;
  return getUTF8ByteLength;
}

function detectBomEncoding(uint8Array) {
  if (!uint8Array || uint8Array.length < 2) return '';
  if (uint8Array[0] === 0xFF && uint8Array[1] === 0xFE) return 'utf-16le';
  if (uint8Array[0] === 0xFE && uint8Array[1] === 0xFF) return 'utf-16be';
  if (uint8Array.length >= 3 && uint8Array[0] === 0xEF && uint8Array[1] === 0xBB && uint8Array[2] === 0xBF) return 'utf-8';
  return '';
}

function detectEncoding(uint8Array) {
  if (uint8Array.length >= 3 && uint8Array[0] === 0xEF && uint8Array[1] === 0xBB && uint8Array[2] === 0xBF) {
    return 'utf-8';
  }
  if (uint8Array.length >= 2 && uint8Array[0] === 0xFF && uint8Array[1] === 0xFE) return 'utf-16le';
  if (uint8Array.length >= 2 && uint8Array[0] === 0xFE && uint8Array[1] === 0xFF) return 'utf-16be';

  let isUTF8 = true;
  let i = 0;
  let len = Math.min(uint8Array.length, 5000);
  
  // 단절 경계 방어: 마지막 바이트들이 멀티바이트 중간 시퀀스 패턴이면 검사 범위에서 안전하게 축소 배제
  while (len > 0 && uint8Array[len - 1] > 0x7F) {
    len--;
  }

  while (i < len) {
    const b = uint8Array[i];
    if (b <= 0x7F) i++;
    else if ((b & 0xE0) === 0xC0) {
      if (i + 1 >= len || (uint8Array[i + 1] & 0xC0) !== 0x80) { isUTF8 = false; break; }
      i += 2;
    } else if ((b & 0xF0) === 0xE0) {
      if (i + 2 >= len || (uint8Array[i + 1] & 0xC0) !== 0x80 || (uint8Array[i + 2] & 0xC0) !== 0x80) { isUTF8 = false; break; }
      i += 3;
    } else if ((b & 0xF8) === 0xF0) {
      if (i + 3 >= len || (uint8Array[i + 1] & 0xC0) !== 0x80 || (uint8Array[i + 2] & 0xC0) !== 0x80 || (uint8Array[i + 3] & 0xC0) !== 0x80) { isUTF8 = false; break; }
      i += 4;
    } else {
      isUTF8 = false;
      break;
    }
  }
  return isUTF8 ? 'utf-8' : 'euc-kr';
}

/* ==========================================================================
   2. 파일 청크 로더 (웹 & 네이티브 하이브리드 지원)
   ========================================================================== */

// Base64 디코더 헬퍼 함수
function base64ToBytes(base64) {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

/**
 * 특정 파일 오프셋에서 라인 단위로 조율된 텍스트 청크를 가져옵니다.
 */
async function loadTextChunk(startOffset, sizeKB) {
  // PC 서재(같은 와이파이)에서 연 파일: PC 가 줄 단위로 맞춰 디코딩한 문단을 받아 옴
  if (isRemotePath(currentReaderPath())) {
    try {
      const res = await lanGet('chunk', { path: remotePcPath(currentReaderPath()), offset: Math.max(0, startOffset), kb: sizeKB, enc: state.encoding || 'utf-8' });
      if (res.error) throw new Error(res.error);
      return res;
    } catch (err) {
      console.error('PC chunk failed', err);
      showToast(err.message || 'PC에서 내용을 가져오지 못했습니다.');
      return null;
    }
  }

  const encLowerInit = (state.encoding || 'utf-8').toLowerCase();
  if (encLowerInit.includes('utf-16')) {
    startOffset = Math.max(0, startOffset - (startOffset % 2));
  }

  // A-2. 안드로이드 모바일 모드 실행 시
  if (state.isAndroid && state.androidUri) {
    try {
      const responseStr = await window.AndroidBridge.readChunk(
        state.androidUri,
        startOffset,
        sizeKB * 1024,
        state.encoding
      );
      const result = JSON.parse(responseStr);
      if (result.error) {
        throw new Error(result.error);
      }
      
      if (result.totalSize && result.totalSize > 0) {
        state.androidFileSize = result.totalSize;
      }
      
      const bytes = base64ToBytes(result.base64);
      if (result.start === 0) {
        const bomEnc = detectBomEncoding(bytes);
        if (bomEnc && bomEnc.includes('utf-16') && state.encoding !== bomEnc) {
          state.encoding = bomEnc;
          if (DOM.encodingSelect) DOM.encodingSelect.value = bomEnc;
          return await loadTextChunk(startOffset, sizeKB);
        }
      }

      const encLower = (state.encoding || 'utf-8').toLowerCase();
      const isUtf16Le = encLower.includes('utf-16le') || encLower === 'utf-16';
      const isUtf16Be = encLower.includes('utf-16be');
      const isUtf16 = isUtf16Le || isUtf16Be;

      let bomLen = 0;
      if (result.start === 0) {
        if (isUtf16Le && bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) bomLen = 2;
        else if (isUtf16Be && bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) bomLen = 2;
        else if (encLower === 'utf-8' && bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) bomLen = 3;
      }

      const decoder = new TextDecoder(state.encoding, { fatal: false });
      const decodedText = decoder.decode(bytes);
      
      const lines = decodedText.split(/\r?\n/);
      const paragraphs = [];
      let runningOffset = result.start;
      const calcByteLength = getByteLengthCalculator();
      
      for (let i = 0; i < lines.length; i++) {
        const text = lines[i];
        paragraphs.push({ text: text, offset: runningOffset });
        
        const lineBytes = calcByteLength(text) + (i === 0 ? bomLen : 0);
        let newlineByteLen = isUtf16 ? 2 : 1;
        if (i < lines.length - 1) {
          const relIdx = runningOffset + lineBytes - result.start;
          if (isUtf16Le) {
            if (relIdx >= 0 && relIdx + 3 < bytes.length && bytes[relIdx] === 13 && bytes[relIdx + 1] === 0 && bytes[relIdx + 2] === 10 && bytes[relIdx + 3] === 0) {
              newlineByteLen = 4; // UTF-16LE \r\n
            }
          } else if (isUtf16Be) {
            if (relIdx >= 0 && relIdx + 3 < bytes.length && bytes[relIdx] === 0 && bytes[relIdx + 1] === 13 && bytes[relIdx + 2] === 0 && bytes[relIdx + 3] === 10) {
              newlineByteLen = 4; // UTF-16BE \r\n
            }
          } else {
            if (relIdx >= 0 && relIdx < bytes.length && bytes[relIdx] === 13) {
              newlineByteLen = 2; // \r\n
            }
          }
        }
        runningOffset += lineBytes + (i === lines.length - 1 ? 0 : newlineByteLen);
      }
      
      return {
        text: decodedText,
        start: result.start,
        end: result.end,
        paragraphs
      };
    } catch (err) {
      console.error('Android readChunk failed', err);
      showToast('안드로이드 파일 로딩 실패');
      return null;
    }
  }

  // A. 네이티브 데스크톱 모드 실행 시
  if (state.isNative && state.nativePath) {
    try {
      const result = await window.pywebview.api.read_chunk(
        state.nativePath,
        startOffset,
        sizeKB,
        state.encoding
      );
      if (result.error) {
        throw new Error(result.error);
      }
      return result;
    } catch (err) {
      console.error('Python read_chunk failed', err);
      showToast('네이티브 파일 로딩 실패');
      return null;
    }
  }

  // B. 일반 웹 브라우저 모드 실행 시
  if (!state.file) return null;

  const encLower = (state.encoding || 'utf-8').toLowerCase();
  const isUtf16Le = encLower.includes('utf-16le') || encLower === 'utf-16';
  const isUtf16Be = encLower.includes('utf-16be');
  const isUtf16 = isUtf16Le || isUtf16Be;

  const targetSize = sizeKB * 1024;
  const fileSize = state.file.size;

  const rawSliceStart = Math.max(0, startOffset - 2048);
  const rawSliceEnd = Math.min(fileSize, startOffset + targetSize + 4096);
  const sliceStart = isUtf16 ? (rawSliceStart - (rawSliceStart % 2)) : rawSliceStart;
  const sliceEnd = isUtf16 ? (rawSliceEnd - (rawSliceEnd % 2)) : rawSliceEnd;
  
  const tempSlice = state.file.slice(sliceStart, sliceEnd);
  const buffer = await tempSlice.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  let actualStart = startOffset;
  let actualEnd = Math.min(fileSize, startOffset + targetSize);
  if (isUtf16) actualEnd -= (actualEnd % 2);

  // 1) 시작 지점 정렬
  if (startOffset > 0 && bytes.length > 0) {
    const relativeRequestStart = Math.min(bytes.length, startOffset - sliceStart);
    if (isUtf16Le) {
      const alreadyLineStart = relativeRequestStart >= 2 && bytes[relativeRequestStart - 2] === 10 && bytes[relativeRequestStart - 1] === 0;
      if (!alreadyLineStart) {
        let newlinePos = -1;
        const limit = Math.min(bytes.length - 1, relativeRequestStart + 4096);
        for (let k = relativeRequestStart - (relativeRequestStart % 2); k < limit; k += 2) {
          if (bytes[k] === 10 && bytes[k + 1] === 0) {
            newlinePos = k;
            break;
          }
        }
        if (newlinePos !== -1) {
          actualStart = sliceStart + newlinePos + 2;
        } else {
          let alignedIdx = relativeRequestStart - (relativeRequestStart % 2);
          if (alignedIdx + 1 < bytes.length && (bytes[alignedIdx + 1] & 0xFC) === 0xDC) {
            alignedIdx += 2;
          }
          actualStart = sliceStart + alignedIdx;
        }
      }
    } else if (isUtf16Be) {
      const alreadyLineStart = relativeRequestStart >= 2 && bytes[relativeRequestStart - 2] === 0 && bytes[relativeRequestStart - 1] === 10;
      if (!alreadyLineStart) {
        let newlinePos = -1;
        const limit = Math.min(bytes.length - 1, relativeRequestStart + 4096);
        for (let k = relativeRequestStart - (relativeRequestStart % 2); k < limit; k += 2) {
          if (bytes[k] === 0 && bytes[k + 1] === 10) {
            newlinePos = k;
            break;
          }
        }
        if (newlinePos !== -1) {
          actualStart = sliceStart + newlinePos + 2;
        } else {
          let alignedIdx = relativeRequestStart - (relativeRequestStart % 2);
          if (alignedIdx + 1 < bytes.length && (bytes[alignedIdx] & 0xFC) === 0xDC) {
            alignedIdx += 2;
          }
          actualStart = sliceStart + alignedIdx;
        }
      }
    } else {
      const alreadyLineStart = relativeRequestStart >= 1 && bytes[relativeRequestStart - 1] === 10;
      if (!alreadyLineStart) {
        let newlinePos = -1;
        const limit = Math.min(bytes.length, relativeRequestStart + 4096);
        for (let k = relativeRequestStart; k < limit; k++) {
          if (bytes[k] === 10) {
            newlinePos = k;
            break;
          }
        }
        if (newlinePos !== -1) {
          actualStart = sliceStart + newlinePos + 1;
        } else {
          let skip = 0;
          if (encLower === 'utf-8') {
            while (relativeRequestStart + skip < bytes.length && (bytes[relativeRequestStart + skip] & 0xC0) === 0x80) {
              skip++;
            }
          } else if (encLower.includes('kr') || encLower.includes('949')) {
            let krCount = 0;
            for (let j = 0; j < relativeRequestStart; j++) {
              if (bytes[j] > 0x7F) krCount++;
              else krCount = 0;
            }
            if (krCount % 2 !== 0) skip = 1;
          }
          actualStart = startOffset + skip;
        }
      }
    }
  }

  // 2) 종료 지점 정렬
  const relativeActualStart = actualStart - sliceStart;
  const targetEndIndex = relativeActualStart + targetSize;
  
  if (sliceEnd < fileSize && bytes.length > targetEndIndex) {
    if (isUtf16Le) {
      let endNewlinePos = -1;
      for (let k = targetEndIndex - (targetEndIndex % 2); k < bytes.length - 1; k += 2) {
        if (bytes[k] === 10 && bytes[k + 1] === 0) {
          endNewlinePos = k;
          break;
        }
      }
      if (endNewlinePos !== -1) {
        actualEnd = sliceStart + endNewlinePos + 2;
      } else {
        actualEnd = sliceStart + (targetEndIndex - (targetEndIndex % 2));
      }
    } else if (isUtf16Be) {
      let endNewlinePos = -1;
      for (let k = targetEndIndex - (targetEndIndex % 2); k < bytes.length - 1; k += 2) {
        if (bytes[k] === 0 && bytes[k + 1] === 10) {
          endNewlinePos = k;
          break;
        }
      }
      if (endNewlinePos !== -1) {
        actualEnd = sliceStart + endNewlinePos + 2;
      } else {
        actualEnd = sliceStart + (targetEndIndex - (targetEndIndex % 2));
      }
    } else {
      let endNewlinePos = -1;
      for (let k = Math.min(targetEndIndex, bytes.length - 1); k < bytes.length; k++) {
        if (bytes[k] === 10) {
          endNewlinePos = k;
          break;
        }
      }
      if (endNewlinePos !== -1) {
        actualEnd = sliceStart + endNewlinePos + 1;
      }
    }
  }

  // 3) 디코딩 및 문단 빌드
  const finalSlice = state.file.slice(actualStart, actualEnd);
  const finalBuffer = await finalSlice.arrayBuffer();
  const finalBytes = new Uint8Array(finalBuffer);

  let bomLen = 0;
  if (actualStart === 0) {
    if (isUtf16Le && finalBytes.length >= 2 && finalBytes[0] === 0xFF && finalBytes[1] === 0xFE) bomLen = 2;
    else if (isUtf16Be && finalBytes.length >= 2 && finalBytes[0] === 0xFE && finalBytes[1] === 0xFF) bomLen = 2;
    else if (encLower === 'utf-8' && finalBytes.length >= 3 && finalBytes[0] === 0xEF && finalBytes[1] === 0xBB && finalBytes[2] === 0xBF) bomLen = 3;
  }

  const decoder = new TextDecoder(state.encoding, { fatal: false });
  const decodedText = decoder.decode(finalBuffer);

  const lines = decodedText.split(/\r?\n/);
  const paragraphs = [];
  let runningOffset = actualStart;
  const calcByteLength = getByteLengthCalculator();

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    paragraphs.push({ text: text, offset: runningOffset });
    
    const lineBytes = calcByteLength(text) + (i === 0 ? bomLen : 0);
    let newlineByteLen = isUtf16 ? 2 : 1;
    if (i < lines.length - 1) {
      const relIdx = runningOffset + lineBytes - sliceStart;
      if (isUtf16Le) {
        if (relIdx >= 0 && relIdx + 3 < bytes.length && bytes[relIdx] === 13 && bytes[relIdx + 1] === 0 && bytes[relIdx + 2] === 10 && bytes[relIdx + 3] === 0) {
          newlineByteLen = 4; // UTF-16LE \r\n
        }
      } else if (isUtf16Be) {
        if (relIdx >= 0 && relIdx + 3 < bytes.length && bytes[relIdx] === 0 && bytes[relIdx + 1] === 13 && bytes[relIdx + 2] === 0 && bytes[relIdx + 3] === 10) {
          newlineByteLen = 4; // UTF-16BE \r\n
        }
      } else {
        if (relIdx >= 0 && relIdx < bytes.length && bytes[relIdx] === 13) {
          newlineByteLen = 2; // \r\n
        }
      }
    }
    runningOffset += lineBytes + (i === lines.length - 1 ? 0 : newlineByteLen);
  }

  return {
    text: decodedText,
    start: actualStart,
    end: actualEnd,
    paragraphs
  };
}

/* ==========================================================================
   3. UI 렌더링 및 네비게이션 제어
   ========================================================================== */

function renderChunk(chunkData, append = false, prepend = false) {
  if (!chunkData) return;

  const fragment = document.createDocumentFragment();

  if (!append && !prepend) {
    DOM.readerContainer.innerHTML = '';
    state.loadedChunks = [];
  }

  transformParagraphs(chunkData.paragraphs).forEach((p) => {
    const pEl = document.createElement('p');
    pEl.textContent = p.text || '\u00A0';
    pEl.setAttribute('data-offset', p.offset);
    pEl.className = 'reader-para';
    fragment.appendChild(pEl);
  });

  if (prepend) {
    const oldScrollHeight = DOM.readerViewport.scrollHeight;
    const oldScrollTop = DOM.readerViewport.scrollTop;
    
    const marker = document.createElement('div');
    marker.className = 'reader-chunk-marker';
    marker.textContent = `이전 페이지 (${formatBytes(chunkData.start)})`;
    
    DOM.readerContainer.insertBefore(marker, DOM.readerContainer.firstChild);
    DOM.readerContainer.insertBefore(fragment, DOM.readerContainer.firstChild);
    
    const newScrollHeight = DOM.readerViewport.scrollHeight;
    DOM.readerViewport.scrollTop = oldScrollTop + (newScrollHeight - oldScrollHeight);
    
    state.loadedChunks.unshift({ start: chunkData.start, end: chunkData.end });
  } else if (append) {
    const marker = document.createElement('div');
    marker.className = 'reader-chunk-marker';
    marker.textContent = `다음 페이지 (${formatBytes(chunkData.start)})`;
    
    DOM.readerContainer.appendChild(marker);
    DOM.readerContainer.appendChild(fragment);
    
    state.loadedChunks.push({ start: chunkData.start, end: chunkData.end });
  } else {
    DOM.readerContainer.appendChild(fragment);
    state.loadedChunks = [{ start: chunkData.start, end: chunkData.end }];
    DOM.readerViewport.scrollTop = 0;
  }

  updateNavigationUI();
}

function updateNavigationUI() {
  const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
  if (fileSize === 0) return;

  const percent = Math.min(100, ((state.currentOffset / fileSize) * 100));

  DOM.progressPercent.textContent = `${percent.toFixed(1)}%`;
  DOM.progressSlider.value = percent;
  DOM.offsetDisplay.textContent = `${formatBytes(state.currentOffset)} / ${formatBytes(fileSize)}`;

  const firstChunk = state.loadedChunks[0];
  const lastChunk = state.loadedChunks[state.loadedChunks.length - 1];

  DOM.prevChunkBtn.disabled = !firstChunk || firstChunk.start <= 0;
  DOM.nextChunkBtn.disabled = !lastChunk || lastChunk.end >= fileSize;
  updateCurrentChapter();
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function updateOffsetFromScroll() {
  const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
  if (fileSize === 0 || state.loadedChunks.length === 0) return;

  const paragraphs = DOM.readerContainer.getElementsByClassName('reader-para');
  if (paragraphs.length === 0) return;

  const viewportRect = DOM.readerViewport.getBoundingClientRect();
  const viewportTop = viewportRect.top + 20;

  let activeOffset = state.currentOffset;
  let found = false;

  for (let i = 0; i < paragraphs.length; i++) {
    const rect = paragraphs[i].getBoundingClientRect();
    if (rect.bottom >= viewportTop) {
      const offsetAttr = paragraphs[i].getAttribute('data-offset');
      if (offsetAttr) {
        activeOffset = parseInt(offsetAttr, 10);
        found = true;
        break;
      }
    }
  }

  if (!found && paragraphs.length > 0) {
    const lastPara = paragraphs[paragraphs.length - 1];
    activeOffset = parseInt(lastPara.getAttribute('data-offset'), 10);
  }

  if (activeOffset !== state.currentOffset) {
    state.currentOffset = activeOffset;
    updateNavigationUI();
    debouncedSaveProgress();
  }

  // 무한 스크롤 다운 트리거
  const scrollTop = DOM.readerViewport.scrollTop;
  const scrollHeight = DOM.readerViewport.scrollHeight;
  const clientHeight = DOM.readerViewport.clientHeight;
  
  if (scrollTop + clientHeight >= scrollHeight - 250) {
    triggerNextChunkLoad();
  }

  // 스크롤을 위로 올렸을 때 완독 프롬프트 상태 리셋
  if (scrollTop + clientHeight < scrollHeight - 150) {
    state.finishPromptShown = false;
    if (state.isCurrentFileDeleted) {
      state.isCurrentFileDeleted = false;
    }
  }

  // 파일의 마지막 청크까지 로드된 상태에서 스크롤을 맨 끝까지 내렸을 때 완독 확인 및 목록 삭제 제안
  const lastChunk = state.loadedChunks[state.loadedChunks.length - 1];
  const isAtFileEnd = lastChunk && lastChunk.end >= fileSize && !isChunkLoading;
  const isAtScrollBottom = scrollTop > 0 && (scrollTop + clientHeight >= scrollHeight - 15);

  if (isAtFileEnd && isAtScrollBottom && !state.isJumping && !state.finishPromptShown && !state.isCurrentFileDeleted && state.fileKey) {
    state.finishPromptShown = true;
    DOM.progressPercent.textContent = '100.0%';
    DOM.progressSlider.value = 100;
    const targetKey = state.fileKey;
    setTimeout(async () => {
      const shouldDelete = confirm('마지막 페이지까지 모두 읽으셨습니다.\n최근 읽은 파일 목록에서 이 파일의 기록을 삭제하시겠습니까?');
      if (shouldDelete) {
        state.isCurrentFileDeleted = true;
        if (debouncedSaveProgress.cancel) debouncedSaveProgress.cancel();
        await deleteRecentItem(targetKey);
      }
    }, 100);
  }
}

let isChunkLoading = false;
async function triggerNextChunkLoad() {
  if (isChunkLoading) return;
  const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
  if (fileSize === 0) return;

  const lastChunk = state.loadedChunks[state.loadedChunks.length - 1];
  if (!lastChunk || lastChunk.end >= fileSize) return;

  isChunkLoading = true;
  try {
    const chunk = await loadTextChunk(lastChunk.end, state.settings.chunkSizeKB);
    if (chunk && chunk.paragraphs.length > 0) {
      renderChunk(chunk, true, false);
    }
  } catch (err) {
    console.error('Failed to append chunk', err);
  } finally {
    isChunkLoading = false;
  }
}

async function triggerPrevChunkLoad() {
  if (isChunkLoading) return;
  const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
  if (fileSize === 0) return;

  const firstChunk = state.loadedChunks[0];
  if (!firstChunk || firstChunk.start <= 0) return;

  isChunkLoading = true;
  try {
    const targetOffset = Math.max(0, firstChunk.start - state.settings.chunkSizeKB * 1024);
    const chunk = await loadTextChunk(targetOffset, state.settings.chunkSizeKB);
    if (chunk && chunk.paragraphs.length > 0) {
      renderChunk(chunk, false, true);
    }
  } catch (err) {
    console.error('Failed to prepend chunk', err);
  } finally {
    isChunkLoading = false;
  }
}

/* ==========================================================================
   4. 저장소 상태 복구 및 동기화 (웹 및 네이티브 분기)
   ========================================================================== */

function generateFileKey(name, size, lastModified) {
  return `${name}_${size}_${lastModified}`;
}

const debouncedSyncUpload = debounce(() => syncUploadProgress(false), 1500);

// 통합 진행도/설정 보존 함수
async function saveProgressToStorage() {
  if (!state.fileKey || state.isCurrentFileDeleted) return;
  
  const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
  const fileName = state.isAndroid ? state.androidFileName : (state.isNative ? state.nativeFileName : (state.file ? state.file.name : ''));

  // 최근 읽은 파일 목록 데이터 구성 (개수 제한 없이 모든 기록 보존)
  const recents = getRecentFilesList();
  const prevRec = recents.find(item => item.key === state.fileKey);
  const filtered = recents.filter(item => item.key !== state.fileKey);
  // readAt: 읽는 위치가 실제로 바뀐 시각 (파일을 열기만 한 경우는 갱신하지 않음 → 동기화 비교 기준)
  let readAt;
  if (prevRec && prevRec.offset === state.currentOffset) readAt = prevRec.readAt || 0;
  else if (!prevRec && !state.currentOffset) readAt = 0;
  else readAt = Date.now();
  filtered.unshift({
    key: state.fileKey,
    name: fileName,
    size: fileSize,
    offset: state.currentOffset,
    encoding: state.encoding,
    date: Date.now(),
    readAt,
    nativePath: state.isNative ? state.nativePath : ''
  });

  if (state.isAndroid) {
    // Android 네이티브 저장
    try {
      window.AndroidBridge.saveLastFile(state.fileKey, state.currentOffset, state.encoding);
    } catch (e) {
      console.error('Android saveLastFile failed', e);
    }
    localStorage.setItem('recent_files', JSON.stringify(filtered));
    localStorage.setItem(`progress_${state.fileKey}`, JSON.stringify({
      offset: state.currentOffset,
      encoding: state.encoding,
      savedAt: Date.now()
    }));
    localStorage.setItem(`bookmarks_${state.fileKey}`, JSON.stringify(state.bookmarks));
  } else if (state.isNative) {
    state.nativeRecentFiles = filtered;
    // A. 네이티브 백엔드 파일로 저장
    try {
      const config = await window.pywebview.api.load_config();
      config.recent_files = filtered;
      config[`progress_${state.fileKey}`] = {
        offset: state.currentOffset,
        encoding: state.encoding,
        savedAt: Date.now()
      };
      config[`bookmarks_${state.fileKey}`] = state.bookmarks;
      config.settings = state.settings;
      
      await window.pywebview.api.save_config(config);
    } catch (e) {
      console.error('Native save_config failed', e);
    }
  } else {
    // B. 웹 브라우저 로컬 스토리지 저장
    localStorage.setItem('recent_files', JSON.stringify(filtered));
    localStorage.setItem(`progress_${state.fileKey}`, JSON.stringify({
      offset: state.currentOffset,
      encoding: state.encoding,
      savedAt: Date.now()
    }));
    localStorage.setItem(`bookmarks_${state.fileKey}`, JSON.stringify(state.bookmarks));
  }

  renderRecentFilesUI(filtered);
  
  // 동기화 업로드 트리거
  debouncedSyncUpload();
}

const debouncedSaveProgress = debounce(saveProgressToStorage, AUTO_SAVE_DELAY);

// 로컬/메모리 상 최근 파일 목록 조회 (누락된 progress_* 기록 자동 복구 포함)
function getRecentFilesList() {
  if (state.isNative) {
    return state.nativeRecentFiles || [];
  } else {
    const recentList = JSON.parse(localStorage.getItem('recent_files') || '[]');
    const recentMap = new Map();
    recentList.forEach(item => {
      if (item && item.key) recentMap.set(item.key, item);
    });
    let modified = false;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('progress_')) {
        const fileKey = k.slice('progress_'.length);
        try {
          const prog = JSON.parse(localStorage.getItem(k) || '{}');
          if (recentMap.has(fileKey)) {
            const existing = recentMap.get(fileKey);
            if ((prog.savedAt || 0) > (existing.date || 0)) {
              existing.offset = prog.offset || 0;
              existing.encoding = prog.encoding || existing.encoding || 'utf-8';
              existing.date = prog.savedAt;
              modified = true;
            }
          } else if (state.isAndroid && window.AndroidBridge) {
            const fname = window.AndroidBridge.getFileName(fileKey);
            const fsize = parseInt(window.AndroidBridge.getFileSize(fileKey), 10) || 0;
            if (fsize > 0 && fname && fname !== 'Unknown') {
              recentMap.set(fileKey, {
                key: fileKey,
                name: fname,
                size: fsize,
                offset: prog.offset || 0,
                encoding: prog.encoding || 'utf-8',
                date: prog.savedAt || Date.now(),
                nativePath: ''
              });
              modified = true;
            }
          } else {
            const lastIdx = fileKey.lastIndexOf('_');
            const secondLastIdx = lastIdx > 0 ? fileKey.lastIndexOf('_', lastIdx - 1) : -1;
            if (secondLastIdx > 0) {
              const fname = fileKey.slice(0, secondLastIdx);
              const fsize = parseInt(fileKey.slice(secondLastIdx + 1, lastIdx), 10) || 0;
              if (fsize > 0 && (fname.toLowerCase().endsWith('.txt') || fname.toLowerCase().endsWith('.epub'))) {
                recentMap.set(fileKey, {
                  key: fileKey,
                  name: fname,
                  size: fsize,
                  offset: prog.offset || 0,
                  encoding: prog.encoding || 'utf-8',
                  date: prog.savedAt || Date.now(),
                  nativePath: ''
                });
                modified = true;
              }
            }
          }
        } catch (e) {}
      }
    }
    if (modified) {
      const merged = Array.from(recentMap.values()).sort((a, b) => (b.date || 0) - (a.date || 0));
      localStorage.setItem('recent_files', JSON.stringify(merged));
      return merged;
    }
    return recentList;
  }
}

// 최근 파일 UI 렌더링
async function renderRecentFilesUI(customRecents = null) {
  DOM.recentList.innerHTML = '';
  const recents = customRecents || getRecentFilesList();
  try { renderHomeScreen(recents); } catch (e) { console.warn('home render failed', e); }

  if (recents.length === 0) {
    DOM.recentList.innerHTML = '<li class="no-data-msg">최근 읽은 파일이 없습니다.</li>';
    return;
  }

  // 브라우저 IndexedDB 키 목록 획득
  let storedHandles = [];
  if (!state.isNative && !state.isAndroid) {
    try {
      storedHandles = await window.FileDB.listFileHandles();
    } catch (e) {}
  }

  recents.forEach((item) => {
    const isLocalNative = state.isNative && item.nativePath;
    const isBrowserHandle = !state.isNative && !state.isAndroid && storedHandles.includes(item.key);
    const isAndroidUri = state.isAndroid && item.key;
    
    // 자동 재로드 가능 시 표시 추가
    const isRemote = isRemotePath(item.key) || isRemotePath(item.nativePath);
    const badge = isRemote
      ? ' <span style="color:var(--accent-color);font-size:0.7rem;font-weight:600;">📡 PC 서재</span>'
      : (isLocalNative || isBrowserHandle || isAndroidUri)
        ? ' <span style="color:var(--accent-color);font-size:0.7rem;font-weight:600;">● 바로열기</span>'
        : '';
    
    const li = document.createElement('li');
    li.className = 'recent-item';
    li.innerHTML = `
      <div class="recent-item-title" title="${item.name}">${item.name}${badge}</div>
      <div class="recent-item-meta">
        <span>${formatBytes(item.size)} | ${Math.round((item.offset / item.size) * 100)}%</span>
        <span>${new Date(item.date).toLocaleDateString()}</span>
      </div>
      <button class="delete-item-btn" data-key="${item.key}" title="기록 삭제">×</button>
    `;

    li.addEventListener('click', (e) => {
      if (e.target.classList.contains('delete-item-btn')) {
        e.stopPropagation();
        deleteRecentItem(e.target.getAttribute('data-key'));
        return;
      }
      loadRecentFile(item);
    });

    DOM.recentList.appendChild(li);
  });
}

// 최근 파일 삭제
async function deleteRecentItem(key) {
  let recents = getRecentFilesList();
  recents = recents.filter(item => item.key !== key);

  if (state.isAndroid) {
    localStorage.removeItem(`progress_${key}`);
    localStorage.removeItem(`bookmarks_${key}`);
    localStorage.setItem('recent_files', JSON.stringify(recents));
    if (key === state.fileKey) {
      try {
        window.AndroidBridge.saveLastFile('', 0, '');
      } catch (e) {}
    }
  } else if (state.isNative) {
    state.nativeRecentFiles = recents;
    try {
      const config = await window.pywebview.api.load_config();
      config.recent_files = recents;
      delete config[`progress_${key}`];
      delete config[`bookmarks_${key}`];
      await window.pywebview.api.save_config(config);
    } catch (e) {}
  } else {
    localStorage.removeItem(`progress_${key}`);
    localStorage.removeItem(`bookmarks_${key}`);
    localStorage.setItem('recent_files', JSON.stringify(recents));
    await window.FileDB.deleteFileHandle(key);
  }

  renderRecentFilesUI(recents);
  showToast('읽기 기록이 삭제되었습니다.');
}

// 최근 파일 이어 열기 시도
async function loadRecentFile(recentItem) {
  // PC 서재(같은 와이파이)에서 읽던 파일
  const remoteKey = [recentItem.key, recentItem.nativePath].find(isRemotePath);
  if (remoteKey && (state.isAndroid || state.isNative)) {
    const ok = await openRemoteFile(remoteKey, recentItem.offset, recentItem.encoding, false);
    if (!ok) openExplorer('devices');
    return;
  }

  // A-2. 안드로이드 모바일 이어 열기
  if (state.isAndroid && recentItem.key) {
    let ok = false;
    try {
      ok = await openAndroidUri(recentItem.key, recentItem.offset, recentItem.encoding, true);
    } catch (err) {
      console.warn('Android URI load failed', err);
    }
    if (ok) return;
    // 실패: 로컬 경로면 내장 탐색기에서 해당 폴더를, 아니면 시스템 선택기를 띄움
    state.pendingOffset = recentItem.offset;
    state.pendingEncoding = recentItem.encoding;
    if (recentItem.key.startsWith('/')) {
      showToast('파일을 찾을 수 없습니다. 이동·삭제되었는지 확인해 주세요.');
      openExplorer('folder', fxDirname(recentItem.key));
    } else {
      showToast('파일 접근 권한이 만료되었습니다. 같은 파일을 다시 선택해 주세요.');
      window.AndroidBridge.requestFile();
    }
    return;
  }

  // A. 네이티브 이어 열기
  if (state.isNative && recentItem.nativePath) {
    let ok = false;
    try {
      ok = await openNativePath(recentItem.nativePath, recentItem.offset, recentItem.encoding, true);
    } catch (err) {
      console.warn('Native path load failed', err);
    }
    if (ok) return;
    showToast('파일을 찾을 수 없습니다. 이동·삭제되었는지 확인해 주세요.');
    state.pendingOffset = recentItem.offset;
    state.pendingEncoding = recentItem.encoding;
    openExplorer('folder', fxDirname(recentItem.nativePath));
    return;
  }

  // B. 브라우저 이어 열기 (기존 IndexedDB handle 복구)
  if (!state.isNative) {
    try {
      const fileHandle = await window.FileDB.getFileHandle(recentItem.key);
      if (fileHandle) {
        const opts = { mode: 'read' };
        if (await fileHandle.queryPermission(opts) === 'granted' || await fileHandle.requestPermission(opts) === 'granted') {
          const file = await fileHandle.getFile();
          state.fileHandle = fileHandle;
          await openTextFile(file, recentItem.offset, recentItem.encoding);
          showToast('저장된 위치에서 복구했습니다.');
          return;
        }
      }
    } catch (err) {}
  }

  // C. 복구 실패 시 대체 파일 팝업 트리거
  showToast('파일을 다시 로드해야 합니다. 같은 파일을 선택해 주세요.');
  state.pendingOffset = recentItem.offset;
  state.pendingEncoding = recentItem.encoding;
  
  if (state.isAndroid) {
    window.AndroidBridge.requestFile();
  } else if (state.isNative) {
    triggerNativeFilePicker();
  } else {
    DOM.fileInput.click();
  }
}

/* ==========================================================================
   5. 북마크 핸들링 (웹 & 네이티브 분기)
   ========================================================================== */

async function loadBookmarksFromStorage() {
  if (!state.fileKey) {
    state.bookmarks = [];
    return;
  }

  if (state.isNative) {
    try {
      const config = await window.pywebview.api.load_config();
      state.bookmarks = config[`bookmarks_${state.fileKey}`] || [];
    } catch (e) {
      state.bookmarks = [];
    }
  } else {
    const saved = localStorage.getItem(`bookmarks_${state.fileKey}`);
    state.bookmarks = saved ? JSON.parse(saved) : [];
  }
  renderBookmarksUI();
}

function renderBookmarksUI() {
  DOM.bookmarkList.innerHTML = '';

  const addBtn = document.createElement('button');
  addBtn.className = 'bookmark-add-inside';
  addBtn.innerHTML = '<span>+ 현재 위치 북마크 추가</span>';
  addBtn.addEventListener('click', addBookmark);
  DOM.bookmarkList.appendChild(addBtn);

  if (state.bookmarks.length === 0) {
    const noData = document.createElement('li');
    noData.className = 'no-data-msg';
    noData.textContent = '저장된 북마크가 없습니다.';
    DOM.bookmarkList.appendChild(noData);
    return;
  }

  state.bookmarks.sort((a, b) => a.offset - b.offset);

  state.bookmarks.forEach((bm, index) => {
    const li = document.createElement('li');
    li.className = 'bookmark-item';
    li.innerHTML = `
      <div class="bookmark-item-title">${bm.snippet}</div>
      <div class="bookmark-item-meta">
        <span>위치: ${formatBytes(bm.offset)} (${bm.percent}%)</span>
        <span>${new Date(bm.date).toLocaleDateString()}</span>
      </div>
      <button class="delete-item-btn" data-index="${index}">×</button>
    `;

    li.addEventListener('click', (e) => {
      if (e.target.classList.contains('delete-item-btn')) {
        e.stopPropagation();
        const idx = parseInt(e.target.getAttribute('data-index'), 10);
        state.bookmarks.splice(idx, 1);
        saveProgressToStorage();
        showToast('북마크가 삭제되었습니다.');
        return;
      }
      if (isMobileLayout()) setSidebarOpen(false);
      jumpToOffset(bm.offset);
      showToast('북마크 위치로 이동했습니다.');
    });

    DOM.bookmarkList.appendChild(li);
  });
}

function addBookmark() {
  const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
  if (fileSize === 0) {
    showToast('파일이 열려있지 않습니다.');
    return;
  }

  const paragraphs = DOM.readerContainer.getElementsByClassName('reader-para');
  let snippet = '새 북마크';
  if (paragraphs.length > 0) {
    for (let i = 0; i < paragraphs.length; i++) {
      const rect = paragraphs[i].getBoundingClientRect();
      if (rect.bottom >= DOM.readerViewport.getBoundingClientRect().top + 20) {
        snippet = paragraphs[i].textContent.trim().substring(0, 30) || '새 북마크';
        if (paragraphs[i].textContent.length > 30) snippet += '...';
        break;
      }
    }
  }

  const percent = ((state.currentOffset / fileSize) * 100).toFixed(1);

  if (state.bookmarks.some(b => Math.abs(b.offset - state.currentOffset) < 100)) {
    showToast('이미 이 부근에 저장된 북마크가 존재합니다.');
    return;
  }

  state.bookmarks.push({
    offset: state.currentOffset,
    percent: percent,
    snippet: snippet,
    date: Date.now()
  });

  saveProgressToStorage();
  showToast('북마크가 추가되었습니다.');
}

// ZIP 압축 해제 결과 모달 표시 함수
function showZipExtractedModal(res) {
  const overlay = document.getElementById('zip-modal-overlay');
  const titleEl = document.getElementById('zip-modal-title');
  const descEl = document.getElementById('zip-modal-desc');
  const listEl = document.getElementById('zip-modal-list');
  const closeBtn = document.getElementById('zip-modal-close');
  const cancelBtn = document.getElementById('zip-modal-cancel-btn');
  const explorerBtn = document.getElementById('zip-modal-explorer-btn');

  if (!overlay || !listEl) return;

  const files = res.files || [];
  const fileItems = res.file_items || files.map(p => {
    const parts = p.split(/[\\/]/);
    return { name: parts[parts.length - 1], path: p, size: 0 };
  });

  if (titleEl) {
    titleEl.textContent = `📦 압축 해제 완료 (${fileItems.length}개 파일)`;
  }
  if (descEl) {
    descEl.innerHTML = `<div><strong>해제 경로:</strong> ${res.extracted_path || ''}</div><div style="margin-top:4px; color:var(--accent-color);">아래에서 읽을 파일을 터치하면 즉시 열립니다.</div>`;
  }

  listEl.innerHTML = '';
  if (fileItems.length === 0) {
    const emptyLi = document.createElement('li');
    emptyLi.style.padding = '16px';
    emptyLi.style.textAlign = 'center';
    emptyLi.style.color = 'var(--text-muted)';
    emptyLi.textContent = '압축 파일 내부에 지원되는 파일(TXT, EPUB, ZIP)이 없습니다.';
    listEl.appendChild(emptyLi);
  } else {
    fileItems.forEach(item => {
      const li = document.createElement('li');
      li.style.display = 'flex';
      li.style.alignItems = 'center';
      li.style.justifyContent = 'space-between';
      li.style.gap = '8px';
      li.style.padding = '10px 12px';
      li.style.borderRadius = '8px';
      li.style.border = '1px solid var(--panel-border)';
      li.style.background = 'var(--panel-bg)';
      li.style.cursor = 'pointer';

      const isSubZip = item.name.toLowerCase().endsWith('.zip');
      const icon = isSubZip ? '📦' : '📖';
      const sizeText = item.size > 0 ? formatBytes(item.size) : '';
      const actionBadge = isSubZip ? '압축풀기' : '열기';

      li.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px; overflow:hidden; flex:1;">
          <span style="font-size:1.1rem;">${icon}</span>
          <div style="overflow:hidden; flex:1;">
            <div style="font-size:0.85rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${item.name}</div>
            ${sizeText ? `<div style="font-size:0.7rem; color:var(--text-muted);">${sizeText}</div>` : ''}
          </div>
        </div>
        <span style="padding:4px 8px; border-radius:6px; background:var(--accent-color); color:#fff; font-size:0.75rem; font-weight:600; white-space:nowrap;">${actionBadge}</span>
      `;

      li.addEventListener('click', async () => {
        overlay.style.display = 'none';
        if (isSubZip) {
          await handleZipExtraction(item.path, false);
        } else if (state.isAndroid) {
          await openAndroidUri(item.path);
        } else if (state.isNative) {
          await openNativePath(item.path);
        }
      });

      listEl.appendChild(li);
    });
  }

  const closeModal = () => {
    overlay.style.display = 'none';
  };

  if (closeBtn) closeBtn.onclick = closeModal;
  if (cancelBtn) cancelBtn.onclick = closeModal;
  if (explorerBtn) {
    explorerBtn.onclick = () => {
      closeModal();
      openExplorer('folder', res.extracted_path || null);
    };
  }

  overlay.style.display = 'flex';
}

// ZIP 압축 해제 공통 핸들러 (안드로이드 & 데스크톱 공용)
async function handleZipExtraction(pathOrUri, autoOpenSingle = false) {
  try {
    showToast('📦 압축 파일을 해제하는 중입니다...');
    let res = null;
    if (state.isAndroid) {
      const resStr = window.AndroidBridge.extractZipFile(pathOrUri);
      res = JSON.parse(resStr);
    } else if (state.isNative) {
      res = await window.pywebview.api.extract_zip(pathOrUri);
    } else {
      showToast('브라우저 모드에서는 ZIP 압축 해제를 지원하지 않습니다.');
      return;
    }

    if (!res || res.error) {
      showToast(res && res.error ? res.error : '압축 해제에 실패했습니다.');
      return;
    }

    if (res.extracted_path) {
      state.settings.lastExplorerPath = res.extracted_path;
      persistSettingsQuiet();
      if (explorerState.open) {
        switchExplorerTab('folder');
        await navigateExplorer(res.extracted_path);
      }
      if (state.isAndroid) startLibraryScan(true);
    }

    const files = res.files || [];
    showToast(`📦 압축 해제 완료 (${files.length}개 파일)`);
    showZipExtractedModal(res);
  } catch (err) {
    console.error('ZIP extraction failed', err);
    showToast('압축 해제 중 오류가 발생했습니다.');
  }
}

// 안드로이드 네이티브 파일 열기 (성공 시 true 반환)
async function openAndroidUri(uri, offset = 0, encoding = '', silentFail = false) {
  if (isRemotePath(uri)) return openRemoteFile(uri, offset, encoding, silentFail);
  try {
    const name = window.AndroidBridge.getFileName(uri);
    const validName = (name && name !== 'Unknown') ? name : '';
    const lowerName = validName.toLowerCase();
    const lowerUri = (uri || '').toLowerCase();
    if (lowerName.endsWith('.zip') || lowerUri.endsWith('.zip')) {
      await handleZipExtraction(uri, false);
      return true;
    }
    if (!lowerName.endsWith('.txt') && !lowerName.endsWith('.epub') && !lowerUri.endsWith('.txt') && !lowerUri.endsWith('.epub')) {
      showToast('TXT, EPUB, ZIP 파일만 지원합니다.');
      return false;
    }

    // 로컬 경로인데 파일이 없으면 실패 처리 (크기 1바이트 폴백으로 빈 화면이 뜨는 문제 방지)
    if (uri.startsWith('/') && window.AndroidBridge.fileExists && !window.AndroidBridge.fileExists(uri)) {
      throw new Error('File not found');
    }

    const size = parseInt(window.AndroidBridge.getFileSize(uri), 10);
    
    if (!(size > 0)) {
      throw new Error('File not accessible or empty');
    }

    state.finishPromptShown = false;
    state.isCurrentFileDeleted = false;

    if (offset === 0 && !encoding) {
      const recents = getRecentFilesList();
      const match = recents.find(r => r.key === uri || (r.name === name && r.size === size));
      if (match) {
        offset = match.offset || 0;
        encoding = match.encoding || '';
      }
    }

    // 처음 여는 파일: 기본값이 '자동 감지(utf-8)'면 실제 인코딩을 추정 (EUC-KR 소설 깨짐 방지)
    let finalEncoding = encoding;
    if (!finalEncoding) {
      const def = state.settings.defaultEncoding || 'utf-8';
      finalEncoding = def;
      const isEpub = lowerName.endsWith('.epub') || lowerUri.endsWith('.epub');
      if (def === 'utf-8' && !isEpub && window.AndroidBridge.detectEncoding) {
        try {
          const detected = window.AndroidBridge.detectEncoding(uri);
          if (detected) finalEncoding = detected;
          if (detected && detected !== 'utf-8') {
            showToast(`인코딩을 ${detected.toUpperCase()}(으)로 자동 감지했습니다.`);
          }
        } catch (e) {}
      }
    }
    
    state.androidUri = uri;
    state.androidFileName = name;
    state.androidFileSize = size;
    
    state.file = null;
    state.fileHandle = null;
    state.nativePath = '';
    
    state.fileKey = uri;
    state.encoding = finalEncoding;
    state.currentOffset = offset;
    state.isJumping = true;
    
    DOM.encodingSelect.value = finalEncoding;
    DOM.fileTitleDisplay.textContent = name;
    
    DOM.welcomeScreen.style.display = 'none';
    DOM.readerViewport.style.display = 'flex';
    DOM.bookmarkFloatBtn.style.display = 'flex';

    closeExplorer();
    if (isMobileLayout()) setSidebarOpen(false);
    
    const chunk = await loadTextChunk(offset, state.settings.chunkSizeKB);
    if (chunk) {
      renderChunk(chunk);
      DOM.readerViewport.scrollTop = 0; 
      updateNavigationUI();
      
      saveProgressToStorage();
      loadBookmarksFromStorage();
      
    }
    onReaderFileOpened();
    syncNativeReaderFlags();
    setTimeout(() => {
      state.isJumping = false;
    }, 300);
    return true;
  } catch (err) {
    state.isJumping = false;
    console.error('Failed to open Android URI', err);
    if (!silentFail) showToast('파일을 가져올 수 없거나 권한이 만료되었습니다.');
    return false;
  }
}

// 안드로이드 콜백 (시스템 파일 선택기 / 다른 앱에서 '열기')
window.onAndroidFileSelected = async function(uri, name, size) {
  try {
    const validName = (name && name !== 'Unknown') ? name : '';
    const lowerName = validName.toLowerCase();
    const lowerUri = (uri || '').toLowerCase();
    if (lowerName.endsWith('.zip') || lowerUri.endsWith('.zip')) {
      closeExplorer();
      await handleZipExtraction(uri, true);
      return;
    }
    const offset = state.pendingOffset || 0;
    const encoding = state.pendingEncoding || '';
    state.pendingOffset = 0;
    state.pendingEncoding = '';
    await openAndroidUri(uri, offset, encoding);
  } catch (e) {
    state.isJumping = false;
    console.error('onAndroidFileSelected error', e);
    showToast('파일 열기 중 오류가 발생했습니다.');
  }
};

/* ==========================================================================
   6. 검색 프로세스 (웹 워커 vs 파이썬 스레드 하이브리드)
   ========================================================================== */

function initSearchWorker() {
  if (state.searchWorker) {
    state.searchWorker.terminate();
  }
  if (state.isNative) return; // 네이티브 모드는 웹 워커 필요 없음

  state.searchWorker = new Worker('search.worker.js');
  state.searchWorker.onmessage = function (e) {
    const data = e.data;
    if (data.type === 'progress') {
      DOM.searchProgressFill.style.width = `${data.progress}%`;
    } else if (data.type === 'results') {
      appendSearchResults(data.matches);
    } else if (data.type === 'done') {
      state.isSearching = false;
      DOM.searchBtn.textContent = '검색';
      DOM.searchProgress.style.display = 'none';
      if (DOM.searchResultsList.children.length === 0) {
        DOM.searchResultsList.innerHTML = '<li class="no-data-msg">일치하는 결과가 없습니다.</li>';
      }
    } else if (data.type === 'error') {
      state.isSearching = false;
      DOM.searchBtn.textContent = '검색';
      DOM.searchProgress.style.display = 'none';
      showToast(data.message);
    }
  };
}

// 네이티브 파이썬 검색 콜백 전역 매핑
window.onPythonSearchResults = function (matches) {
  appendSearchResults(matches);
};

window.onPythonSearchProgress = function (progress) {
  DOM.searchProgressFill.style.width = `${progress}%`;
};

window.onPythonSearchDone = function () {
  state.isSearching = false;
  DOM.searchBtn.textContent = '검색';
  DOM.searchProgress.style.display = 'none';
  if (DOM.searchResultsList.children.length === 0) {
    DOM.searchResultsList.innerHTML = '<li class="no-data-msg">일치하는 결과가 없습니다.</li>';
  }
};

window.onPythonSearchLimit = function (limit) {
  if (window.onAndroidSearchLimit) window.onAndroidSearchLimit(limit);
};

window.onPythonSearchError = function (errorMsg) {
  state.isSearching = false;
  DOM.searchBtn.textContent = '검색';
  DOM.searchProgress.style.display = 'none';
  showToast(errorMsg);
};

// 안드로이드 네이티브 검색 콜백 전역 매핑
window.onAndroidSearchResults = function (matches) {
  appendSearchResults(matches);
};

window.onAndroidSearchProgress = function (progress) {
  DOM.searchProgressFill.style.width = `${progress}%`;
};

window.onAndroidSearchDone = function () {
  state.isSearching = false;
  DOM.searchBtn.textContent = '검색';
  DOM.searchProgress.style.display = 'none';
  if (DOM.searchResultsList.children.length === 0) {
    DOM.searchResultsList.innerHTML = '<li class="no-data-msg">일치하는 결과가 없습니다.</li>';
  }
};

window.onAndroidSearchLimit = function (limit) {
  showToast(`결과가 너무 많아 처음 ${limit}개까지만 표시합니다. 검색어를 더 구체적으로 입력해 보세요.`);
};

window.onAndroidSearchError = function (errorMsg) {
  state.isSearching = false;
  DOM.searchBtn.textContent = '검색';
  DOM.searchProgress.style.display = 'none';
  showToast(errorMsg);
};

function startSearch() {
  const query = DOM.searchInput.value.trim();
  if (!query) {
    showToast('검색어를 입력하세요.');
    return;
  }

  const hasFile = state.isAndroid ? !!state.androidUri : (state.isNative ? !!state.nativePath : !!state.file);
  if (!hasFile) {
    showToast('검색할 파일이 없습니다.');
    return;
  }

  if (state.isSearching) {
    if (isRemotePath(currentReaderPath())) {
      // PC 검색은 한 번에 끝나므로 결과만 무시
    } else if (state.isAndroid) {
      window.AndroidBridge.searchFile(state.androidUri, '', false, '');
    } else if (state.isNative) {
      // 네이티브는 강제 파이썬 재생성으로 세션 취소 대체
      window.pywebview.api.search_file('', '', false, '');
    } else {
      state.searchWorker.terminate();
      initSearchWorker();
    }
    state.isSearching = false;
    DOM.searchBtn.textContent = '검색';
    DOM.searchProgress.style.display = 'none';
    showToast('검색이 취소되었습니다.');
    return;
  }

  DOM.searchResultsList.innerHTML = '';
  DOM.searchProgress.style.display = 'block';
  DOM.searchProgressFill.style.width = '0%';
  DOM.searchBtn.textContent = '취소';
  state.isSearching = true;

  if (isRemotePath(currentReaderPath())) {
    lanRemoteSearch(query, DOM.searchCaseCheck.checked);
  } else if (state.isAndroid && state.androidUri) {
    window.AndroidBridge.searchFile(
      state.androidUri,
      query,
      DOM.searchCaseCheck.checked,
      state.encoding
    );
  } else if (state.isNative && state.nativePath) {
    // Python 검색 스레드 가동
    window.pywebview.api.search_file(
      state.nativePath,
      query,
      DOM.searchCaseCheck.checked,
      state.encoding
    );
  } else {
    // Web Worker 검색 가동
    if (!state.searchWorker) initSearchWorker();
    state.searchWorker.postMessage({
      file: state.file,
      query: query,
      caseSensitive: DOM.searchCaseCheck.checked,
      encoding: state.encoding
    });
  }
}

function appendSearchResults(matches) {
  const query = DOM.searchInput.value.trim();
  const regex = new RegExp(`(${escapeRegExp(query)})`, DOM.searchCaseCheck.checked ? 'g' : 'gi');

  matches.forEach((match) => {
    const li = document.createElement('li');
    li.className = 'search-result-item';
    const safeSnippet = escapeHTML(match.snippet);
    const highlighted = safeSnippet.replace(regex, '<mark>$1</mark>');

    li.innerHTML = `
      <div>... ${highlighted} ...</div>
      <span class="search-result-offset">위치: ${formatBytes(match.offset)}</span>
    `;

    li.addEventListener('click', () => {
      if (isMobileLayout()) setSidebarOpen(false);
      jumpToOffset(match.offset);
      showToast(`${formatBytes(match.offset)} 위치로 이동했습니다.`);
    });

    DOM.searchResultsList.appendChild(li);
  });
}

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeHTML(str) {
  return str
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

/* ==========================================================================
   7. 파일 파싱 및 로딩 코어 (웹 & 네이티브 분기)
   ========================================================================== */

// A. 브라우저 전용 로드
async function openTextFile(file, targetOffset = 0, customEncoding = '') {
  if (!file) return;
  const lowerName = file.name.toLowerCase();
  if (!lowerName.endsWith('.txt') && !lowerName.endsWith('.epub')) {
    showToast('TXT 또는 EPUB 파일만 열 수 있습니다.');
    return;
  }

  state.finishPromptShown = false;
  state.isCurrentFileDeleted = false;

  state.file = file;
  state.isNative = false;
  state.nativePath = '';
  state.fileKey = generateFileKey(file.name, file.size, file.lastModified);
  DOM.fileTitleDisplay.textContent = file.name;
  DOM.fileTitleDisplay.setAttribute('title', file.name);

  if (targetOffset === 0 && !customEncoding) {
    const recents = getRecentFilesList();
    const match = recents.find(r => r.key === state.fileKey || (r.name === file.name && r.size === file.size));
    if (match) {
      targetOffset = match.offset || 0;
      customEncoding = match.encoding || '';
    }
  }

  if (customEncoding) {
    state.encoding = customEncoding;
  } else {
    const tempSlice = file.slice(0, 10240);
    const buffer = await tempSlice.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const bomEnc = detectBomEncoding(bytes);
    if (bomEnc && bomEnc.includes('utf-16')) {
      state.encoding = bomEnc;
    } else if (state.settings.defaultEncoding) {
      state.encoding = state.settings.defaultEncoding;
    } else {
      state.encoding = detectEncoding(bytes);
    }
  }

  DOM.encodingSelect.value = state.encoding;
  await loadBookmarksFromStorage();
  initSearchWorker();

  await jumpToOffset(targetOffset);

  DOM.welcomeScreen.style.display = 'none';
  DOM.readerViewport.style.display = 'flex';
  DOM.bookmarkFloatBtn.style.display = 'flex';

  saveProgressToStorage();
  onReaderFileOpened();
}

// B. 네이티브 데스크톱 전용 로드
// 파일 앞부분 바이트로 인코딩 결정 (BOM > 사용자 지정 기본값 > 자동 감지)
function chooseEncodingForNewFile(headB64, detected) {
  let bytes = null;
  if (headB64) {
    const bin = atob(headB64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const bomEnc = detectBomEncoding(bytes);
    if (bomEnc) return bomEnc;
  }
  const def = state.settings.defaultEncoding || 'utf-8';
  // 기본값이 '자동 감지(utf-8)'가 아니면 사용자가 고른 인코딩을 그대로 사용
  if (def !== 'utf-8') return def;
  if (detected) return detected;
  if (bytes) return detectEncoding(bytes);
  return 'utf-8';
}

// 데스크톱 로컬 경로 열기 (성공 시 true)
async function openNativePath(filePath, targetOffset = 0, customEncoding = '', silentFail = false) {
  if (!filePath) return false;
  if (isRemotePath(filePath)) return openRemoteFile(filePath, targetOffset, customEncoding, silentFail);
  const lowerPath = filePath.toLowerCase();
  if (lowerPath.endsWith('.zip')) {
    await handleZipExtraction(filePath, true);
    return true;
  }
  if (!lowerPath.endsWith('.txt') && !lowerPath.endsWith('.epub')) {
    showToast('TXT, EPUB, ZIP 파일만 지원합니다.');
    return false;
  }

  let fileInfo = null;
  try {
    // 다이얼로그 없이 파이썬에서 파일 정보 직접 가져오기
    fileInfo = await window.pywebview.api.get_file_info(filePath);
  } catch (err) {
    console.error('Failed to get file info from Python API', err);
  }
  if (!fileInfo || fileInfo.error) {
    if (!silentFail) showToast('파일을 열 수 없습니다. 이동·삭제되었는지 확인해 주세요.');
    return false;
  }

  const file_name = fileInfo.name;
  const file_size = fileInfo.size;
  const last_modified = fileInfo.lastModified || Date.now();

  state.finishPromptShown = false;
  state.isCurrentFileDeleted = false;

  state.isNative = true;
  state.nativePath = filePath;
  state.nativeFileName = file_name;
  state.nativeFileSize = file_size;
  
  state.fileKey = generateFileKey(file_name, file_size, last_modified);
  DOM.fileTitleDisplay.textContent = file_name;
  DOM.fileTitleDisplay.setAttribute('title', filePath);

  if (targetOffset === 0 && !customEncoding) {
    const recents = getRecentFilesList();
    const match = recents.find(r => r.key === state.fileKey || r.nativePath === filePath || (r.name === file_name && r.size === file_size));
    if (match) {
      targetOffset = match.offset || 0;
      customEncoding = match.encoding || '';
    }
  }

  if (customEncoding) {
    state.encoding = customEncoding;
  } else {
    state.encoding = chooseEncodingForNewFile(fileInfo.head_b64, fileInfo.detected_encoding);
    if (state.encoding !== 'utf-8' && !lowerPath.endsWith('.epub')) {
      showToast(`인코딩을 ${state.encoding.toUpperCase()}(으)로 자동 감지했습니다.`);
    }
  }

  DOM.encodingSelect.value = state.encoding;
  await loadBookmarksFromStorage();
  
  // 파이썬 검색 스레드 가동을 위한 워커 리셋
  if (state.searchWorker) {
    state.searchWorker.terminate();
    state.searchWorker = null;
  }

  closeExplorer();
  if (isMobileLayout()) setSidebarOpen(false);

  await jumpToOffset(targetOffset);

  DOM.welcomeScreen.style.display = 'none';
  DOM.readerViewport.style.display = 'flex';
  DOM.bookmarkFloatBtn.style.display = 'flex';

  saveProgressToStorage();
  onReaderFileOpened();
  return true;
}

/**
 * 네이티브 다이얼로그 팝업을 이용한 신규 파일 로드
 */
async function triggerNativeFilePicker() {
  if (!state.isNative) return;
  
  try {
    const fileInfo = await window.pywebview.api.open_file_dialog();
    if (!fileInfo || fileInfo.error) return;
    if (fileInfo.is_zip) {
      if (fileInfo.extracted_path) {
        state.settings.lastExplorerPath = fileInfo.extracted_path;
        persistSettingsQuiet();
        if (explorerState.open) await navigateExplorer(fileInfo.extracted_path);
      }
      const files = fileInfo.files || [];
      showToast(`📦 압축 해제 완료 (${files.length}개 파일)`);
      showZipExtractedModal(fileInfo);
      return;
    }
    const offset = state.pendingOffset || 0;
    const customEnc = state.pendingEncoding || '';
    state.pendingOffset = 0;
    state.pendingEncoding = '';
    await openNativePath(fileInfo.path, offset, customEnc);
  } catch (err) {
    console.error('Failed to run native file picker', err);
    showToast('파일을 열지 못했습니다.');
  }
}

async function jumpToOffset(offset) {
  const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
  if (fileSize === 0) return;

  let validOffset = Math.max(0, Math.min(fileSize - 100, offset));
  if ((state.encoding || '').toLowerCase().includes('utf-16')) {
    validOffset = validOffset - (validOffset % 2);
  }
  state.currentOffset = validOffset;
  state.isJumping = true;

  DOM.readerContainer.innerHTML = '<div class="no-data-msg">텍스트 청크를 불러오는 중입니다...</div>';

  try {
    const chunk = await loadTextChunk(validOffset, state.settings.chunkSizeKB);
    if (chunk) {
      renderChunk(chunk);
      
      const paragraphs = DOM.readerContainer.getElementsByClassName('reader-para');
      for (let i = 0; i < paragraphs.length; i++) {
        const pOffset = parseInt(paragraphs[i].getAttribute('data-offset'), 10);
        if (pOffset >= validOffset) {
          paragraphs[i].scrollIntoView({ block: 'start' });
          break;
        }
      }
    }
  } catch (err) {
    console.error('Failed to load text chunk for offset jump', err);
    showToast('텍스트를 불러오지 못했습니다.');
  } finally {
    setTimeout(() => {
      state.isJumping = false;
      // 목차·검색·동기화로 이동한 위치도 바로 저장 (스크롤하지 않아도 기록되도록)
      if (state.fileKey) saveProgressToStorage();
    }, 300);
  }
}

/* ==========================================================================
   8. 환경 설정 제어 및 네이티브 설정 파일 보존 연동
   ========================================================================= */

async function loadSettingsFromStorage() {
  if (state.isAndroid) {
    // 안드로이드는 웹뷰 LocalStorage 설정을 그대로 로드
    const saved = localStorage.getItem('viewer_settings');
    if (saved) {
      try {
        state.settings = { ...state.settings, ...JSON.parse(saved) };
      } catch (e) {}
    }
  } else if (state.isNative) {
    // A. 파이썬 환경설정 로드
    try {
      const config = await window.pywebview.api.load_config();
      if (config.settings) {
        state.settings = { ...state.settings, ...config.settings };
      }
      if (config.recent_files) {
        state.nativeRecentFiles = config.recent_files;
      }
    } catch (e) {
      console.warn('Native config load failed, using memory default', e);
    }
  } else {
    // B. 웹 브라우저 환경설정 로드
    const saved = localStorage.getItem('viewer_settings');
    if (saved) {
      try {
        state.settings = { ...state.settings, ...JSON.parse(saved) };
      } catch (e) {}
    }
  }

  applySettingsToUI();
  await renderRecentFilesUI();
}

function saveSettingsToStorage() {
  if (state.isAndroid) {
    localStorage.setItem('viewer_settings', JSON.stringify(state.settings));
  } else if (state.isNative) {
    try {
      window.pywebview.api.load_config().then((config) => {
        config = config || {};
        config.settings = state.settings;
        window.pywebview.api.save_config(config);
      }).catch((err) => {
        console.error('Failed to save settings via load_config', err);
      });
    } catch (e) {
      console.error('Native saveSettingsToStorage failed', e);
    }
  } else {
    localStorage.setItem('viewer_settings', JSON.stringify(state.settings));
  }
  applySettingsToUI();
}

function applySettingsToUI() {
  const s = state.settings;

  DOM.body.setAttribute('data-theme', s.theme);
  DOM.themeBtns.forEach((btn) => {
    if (btn.getAttribute('data-theme-val') === s.theme) btn.classList.add('active');
    else btn.classList.remove('active');
  });

  // 동기화 관련 UI 업데이트
  if (DOM.syncEnable) {
    DOM.syncEnable.checked = s.syncEnable || false;
    DOM.syncServerUrl.value = s.syncServerUrl || '';
    DOM.syncApiKey.value = s.syncApiKey || '';
    DOM.syncFormContainer.style.display = s.syncEnable ? 'flex' : 'none';
  }

  let fontStack = 'var(--reader-font)';
  if (s.fontFamily === 'sans-serif') fontStack = "'Inter', 'Outfit', system-ui, sans-serif";
  else if (s.fontFamily === 'serif') fontStack = "'Noto Serif KR', 'Lora', Georgia, serif";
  else if (s.fontFamily === 'monospace') fontStack = "'JetBrains Mono', 'Fira Code', monospace";
  else if ((s.fontFamily || '').startsWith('custom:')) fontStack = "'Noto Serif KR', 'Lora', Georgia, serif";
  
  DOM.readerContainer.style.fontFamily = fontStack;
  DOM.readerContainer.style.fontSize = `${s.fontSize}px`;
  DOM.readerContainer.style.lineHeight = `${s.lineHeight}`;
  DOM.readerContainer.style.setProperty('--reader-para-spacing', `${s.paraSpacing}em`);
  
  DOM.fontSizeVal.textContent = `${s.fontSize}px`;
  DOM.fontFamilySelect.value = s.fontFamily;
  if (DOM.fontFamilySelect.value !== s.fontFamily) DOM.fontFamilySelect.value = 'serif';
  DOM.lineHeightSelect.value = s.lineHeight;
  if (DOM.paraSpacingSlider) {
    DOM.paraSpacingSlider.value = s.paraSpacing;
    DOM.paraSpacingVal.textContent = `${parseFloat(s.paraSpacing).toFixed(1)}em`;
  }
  DOM.chunkSizeSelect.value = s.chunkSizeKB;
  if (hasOpenFile()) {
    DOM.encodingSelect.value = state.encoding || s.defaultEncoding || 'utf-8';
  } else {
    DOM.encodingSelect.value = s.defaultEncoding || 'utf-8';
    state.encoding = s.defaultEncoding || 'utf-8';
  }

  // 터치 및 볼륨 설정 제어 UI 동기화
  if (DOM.touchPageEnable) {
    DOM.touchPageEnable.checked = s.touchPageEnable !== false; // 기본값 true
    DOM.touchLayoutSelect.value = s.touchLayout || 'left-right';
    DOM.touchLayoutGroup.style.display = (s.touchPageEnable !== false) ? 'flex' : 'none';
    DOM.volumePageEnable.checked = s.volumePageEnable !== false; // 기본값 true
  }
  if (DOM.keepScreenEnable) {
    DOM.keepScreenEnable.checked = !!s.keepScreenOn;
  }

  state.chunkSize = s.chunkSizeKB * 1024;
  syncNativeReaderFlags();
  applyV4Settings();
}

/* ==========================================================================
   9. 브라우저 이벤트 및 리스너 등록
   ========================================================================== */

function initEventListeners() {
  DOM.toggleSidebarBtn.addEventListener('click', () => {
    setSidebarOpen(!isSidebarOpen());
  });

  DOM.closeSidebarBtn.addEventListener('click', () => {
    setSidebarOpen(false);
  });

  const backdrop = document.getElementById('sidebar-backdrop');
  if (backdrop) backdrop.addEventListener('click', () => setSidebarOpen(false));

  // 내장 탐색기 진입점 (사이드바 / 헤더 / 홈 화면)
  const bindClick = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  };
  bindClick('open-explorer-btn', () => openExplorer('folder'));
  bindClick('open-library-btn', () => openExplorer('library'));
  bindClick('header-explorer-btn', () => openExplorer());
  bindClick('home-library-btn', () => openExplorer('library'));
  bindClick('home-system-picker', () => {
    if (state.isAndroid) window.AndroidBridge.requestFile();
    else if (state.isNative) triggerNativeFilePicker();
    else DOM.fileInput.click();
  });

  DOM.sidebarTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      DOM.sidebarTabs.forEach(t => t.classList.remove('active'));
      DOM.tabPanels.forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      const targetId = `${btn.id.replace('-tab', '')}-panel`;
      document.getElementById(targetId).classList.add('active');
    });
  });

  // 파일 선택 리스너 분기
  DOM.fileSelectBtn.addEventListener('click', () => {
    if (state.isAndroid) window.AndroidBridge.requestFile();
    else if (state.isNative) triggerNativeFilePicker();
    else DOM.fileInput.click();
  });

  const zipExtractBtn = document.getElementById('zip-extract-btn');
  if (zipExtractBtn) {
    zipExtractBtn.addEventListener('click', () => {
      showToast('압축을 풀 ZIP 파일을 선택해 주세요.');
      if (state.isAndroid) window.AndroidBridge.requestFile();
      else if (state.isNative) triggerNativeFilePicker();
      else DOM.fileInput.click();
    });
  }
  
  DOM.welcomeDropZone.addEventListener('click', () => {
    openExplorer('folder');
  });

  DOM.fileInput.addEventListener('change', async (e) => {
    if (e.target.files.length > 0) {
      const file = e.target.files[0];
      const offset = state.pendingOffset || 0;
      const encoding = state.pendingEncoding || '';
      state.pendingOffset = 0;
      state.pendingEncoding = '';
      await openTextFile(file, offset, encoding);
    }
  });

  // 전역 브라우저 기본 드롭 방어 (이중 보안)
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  }, false);
  window.addEventListener('drop', (e) => {
    e.preventDefault();
  }, false);

  // 드래그앤드롭 (웹 브라우저 및 네이티브 경로 매칭 지원)
  let dragCounter = 0;

  DOM.appContainer.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    DOM.dropOverlay.classList.add('active');
  });

  DOM.appContainer.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) {
      dragCounter = 0;
      DOM.dropOverlay.classList.remove('active');
    }
  });

  DOM.appContainer.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  // drop 수신 대상을 appContainer 최상단으로 상향
  DOM.appContainer.addEventListener('drop', async (e) => {
    e.preventDefault();
    DOM.dropOverlay.classList.remove('active');
    dragCounter = 0;
    
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      const file = files[0];
      const filePath = file.path || file.nativePath || '';
      
      if (state.isNative) {
        if (filePath) {
          await openNativePath(filePath);
        } else {
          try {
            showToast('파일 경로를 확인 중입니다...');
            const result = await window.pywebview.api.find_dropped_file(file.name, file.size);
            if (result && !result.error && result.path) {
              await openNativePath(result.path);
            } else {
              await openTextFile(file);
            }
          } catch (err) {
            console.error('Failed to match dropped file path', err);
            await openTextFile(file);
          }
        }
      } else {
        await openTextFile(file);
      }
    }
  });

  let lastScrollTop = 0;
  DOM.readerViewport.addEventListener('scroll', () => {
    updateOffsetFromScroll();
    const scrollTop = DOM.readerViewport.scrollTop;
    if (scrollTop > lastScrollTop && scrollTop > 150) {
      DOM.viewerHeader.classList.add('hidden');
      DOM.viewerFooter.classList.add('hidden');
    } else {
      DOM.viewerHeader.classList.remove('hidden');
      DOM.viewerFooter.classList.remove('hidden');
    }
    lastScrollTop = scrollTop;
  });

  DOM.readerViewport.addEventListener('mousemove', (e) => {
    const clientY = e.clientY;
    const height = window.innerHeight;
    if (clientY < 80 || clientY > height - 80) {
      DOM.viewerHeader.classList.remove('hidden');
      DOM.viewerFooter.classList.remove('hidden');
    }
  });

  DOM.progressSlider.addEventListener('input', (e) => {
    const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
    if (fileSize === 0) return;
    const targetPercent = parseFloat(e.target.value);
    const targetOffset = Math.round((targetPercent / 100) * fileSize);
    DOM.progressPercent.textContent = `${targetPercent.toFixed(1)}%`;
    DOM.offsetDisplay.textContent = `${formatBytes(targetOffset)} / ${formatBytes(fileSize)}`;
  });

  DOM.progressSlider.addEventListener('change', (e) => {
    const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
    if (fileSize === 0) return;
    const targetPercent = parseFloat(e.target.value);
    const targetOffset = Math.round((targetPercent / 100) * fileSize);
    jumpToOffset(targetOffset);
  });

  DOM.prevChunkBtn.addEventListener('click', triggerPrevChunkLoad);
  DOM.nextChunkBtn.addEventListener('click', triggerNextChunkLoad);
  DOM.bookmarkFloatBtn.addEventListener('click', addBookmark);

  DOM.themeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.theme = btn.getAttribute('data-theme-val');
      saveSettingsToStorage();
    });
  });

  DOM.fontFamilySelect.addEventListener('change', (e) => {
    state.settings.fontFamily = e.target.value;
    saveSettingsToStorage();
  });

  DOM.fontSizeDec.addEventListener('click', () => {
    if (state.settings.fontSize > 12) {
      state.settings.fontSize -= 1;
      saveSettingsToStorage();
    }
  });

  DOM.fontSizeInc.addEventListener('click', () => {
    if (state.settings.fontSize < 40) {
      state.settings.fontSize += 1;
      saveSettingsToStorage();
    }
  });

  DOM.lineHeightSelect.addEventListener('change', (e) => {
    state.settings.lineHeight = parseFloat(e.target.value);
    saveSettingsToStorage();
  });

  if (DOM.paraSpacingSlider) {
    DOM.paraSpacingSlider.addEventListener('input', (e) => {
      state.settings.paraSpacing = parseFloat(e.target.value);
      DOM.paraSpacingVal.textContent = `${state.settings.paraSpacing.toFixed(1)}em`;
      saveSettingsToStorage();
    });
  }

  DOM.chunkSizeSelect.addEventListener('change', (e) => {
    state.settings.chunkSizeKB = parseInt(e.target.value, 10);
    saveSettingsToStorage();
    const hasFile = state.isAndroid ? !!state.androidUri : (state.isNative ? !!state.nativePath : !!state.file);
    if (hasFile) {
      jumpToOffset(state.currentOffset);
    }
  });

  DOM.encodingSelect.addEventListener('change', (e) => {
    state.settings.defaultEncoding = e.target.value;
    saveSettingsToStorage();
    
    const hasFile = state.isAndroid ? !!state.androidUri : (state.isNative ? !!state.nativePath : !!state.file);
    if (hasFile) {
      state.encoding = e.target.value;
      saveProgressToStorage();
      jumpToOffset(state.currentOffset);
    } else {
      showToast(`기본 텍스트 인코딩이 ${e.target.value.toUpperCase()}(으)로 고정되었습니다.`);
    }
  });

  // 동기화 설정 리스너 바인딩
  if (DOM.syncEnable) {
    DOM.syncEnable.addEventListener('change', (e) => {
      state.settings.syncEnable = e.target.checked;
      DOM.syncFormContainer.style.display = e.target.checked ? 'flex' : 'none';
      saveSettingsToStorage();
      if (e.target.checked) {
        checkSyncProgress();
      }
    });
    
    DOM.syncServerUrl.addEventListener('input', (e) => {
      state.settings.syncServerUrl = e.target.value.trim();
      saveSettingsToStorage();
    });
    
    DOM.syncApiKey.addEventListener('input', (e) => {
      state.settings.syncApiKey = e.target.value.trim();
      saveSettingsToStorage();
    });
  }

  // 터치 및 볼륨 설정 변경 리스너 바인딩
  if (DOM.touchPageEnable) {
    DOM.touchPageEnable.addEventListener('change', (e) => {
      state.settings.touchPageEnable = e.target.checked;
      DOM.touchLayoutGroup.style.display = e.target.checked ? 'flex' : 'none';
      saveSettingsToStorage();
    });

    DOM.touchLayoutSelect.addEventListener('change', (e) => {
      state.settings.touchLayout = e.target.value;
      saveSettingsToStorage();
    });

    DOM.volumePageEnable.addEventListener('change', (e) => {
      state.settings.volumePageEnable = e.target.checked;
      saveSettingsToStorage();
    });
  }

  if (DOM.keepScreenEnable) {
    DOM.keepScreenEnable.addEventListener('change', (e) => {
      state.settings.keepScreenOn = e.target.checked;
      saveSettingsToStorage();
    });
  }

  DOM.searchBtn.addEventListener('click', startSearch);
  DOM.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') startSearch();
  });

  // 화면 지정 영역 클릭/터치 시 한 페이지 이동 (모바일/하이브리드 사용 편의)
  DOM.readerViewport.addEventListener('click', (e) => {
    // 터치 페이징 비활성화 시 스킵
    if (state.settings.touchPageEnable === false) {
      return;
    }

    // 버튼, 셀렉트 박스, 링크 등 상호작용 엘리먼트 클릭 시 패스
    const targetTagName = e.target.tagName;
    if (['BUTTON', 'A', 'INPUT', 'SELECT', 'LABEL', 'OPTION'].includes(targetTagName)) {
      return;
    }
    // 텍스트 선택(드래그) 중일 때는 스크롤 안 함
    if (window.getSelection().toString()) {
      return;
    }
    
    const layout = state.settings.touchLayout || 'left-right';
    const scrollAmount = DOM.readerViewport.clientHeight * 0.8;
    
    if (layout === 'left-right') {
      const clickX = e.clientX;
      const width = window.innerWidth;
      const ratio = clickX / width;
      
      if (ratio < 0.3) {
        e.preventDefault();
        DOM.readerViewport.scrollBy({ top: -scrollAmount, behavior: 'smooth' });
      } else if (ratio > 0.7) {
        e.preventDefault();
        DOM.readerViewport.scrollBy({ top: scrollAmount, behavior: 'smooth' });
      }
    } else if (layout === 'top-bottom') {
      const clickY = e.clientY;
      const height = window.innerHeight;
      const ratio = clickY / height;
      
      if (ratio < 0.3) {
        e.preventDefault();
        DOM.readerViewport.scrollBy({ top: -scrollAmount, behavior: 'smooth' });
      } else if (ratio > 0.7) {
        e.preventDefault();
        DOM.readerViewport.scrollBy({ top: scrollAmount, behavior: 'smooth' });
      }
    }
  });
}

// 책을 보는 중에 포커스가 본문 밖(진행 막대·이전/다음 버튼)에 가 있으면
// 넘김 키가 진행 막대를 움직이거나 '다음' 버튼을 눌러 읽던 곳에서 크게 벗어나므로, 본문으로 되돌림
function focusReaderViewport() {
  if (DOM.readerViewport && DOM.readerViewport.style.display !== 'none') {
    try { DOM.readerViewport.focus({ preventScroll: true }); } catch (e) {}
  }
}

// 키보드 단축키
window.addEventListener('keydown', (e) => {
  if (explorerState.open) return;
  const hasFile = state.isAndroid ? !!state.androidUri : (state.isNative ? !!state.nativePath : !!state.file);
  if (!hasFile) return;

  const ae = document.activeElement || document.body;
  // Tab: 사이드바(설정·검색 등) 안이 아니면 포커스가 본문 밖으로 나가지 않게 막음
  if (e.key === 'Tab') {
    const inPanel = ae.closest && ae.closest('#sidebar, .fx-sheet-backdrop, .sync-banner');
    if (!inPanel) {
      e.preventDefault();
      e.stopPropagation();
      focusReaderViewport();
    }
    return;
  }

  // 진행 막대에 포커스가 있어도 넘김 키는 본문이 받음 (아래에서 처리)
  const onSlider = ae.id === 'progress-slider';
  if (!onSlider && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) {
    return;
  }

  // Home, End 및 키패드 1, 7 키 튕김 방지 (e.code와 e.key 모두 체크)
  const isHomeKey = e.key === 'Home' || e.code === 'Home' || e.key === '7' || e.code === 'Numpad7';
  const isEndKey = e.key === 'End' || e.code === 'End' || e.key === '1' || e.code === 'Numpad1';

  if (isHomeKey || isEndKey) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }

  // 자동 스크롤 중 스페이스는 일시정지 (자동 스크롤 쪽 처리로 넘김)
  if (typeof autoScroll !== 'undefined' && autoScroll.active && (e.key === ' ' || e.code === 'Space')) {
    if (ae !== DOM.readerViewport && ae.closest && ae.closest('#viewer-footer, .autoscroll-bar')) focusReaderViewport();
    return;
  }

  // 숫자패드 방향키 2, 3 (아래), 8, 9 (위) 대응 (e.code와 e.key 모두 체크)
  const isUp = e.key === 'ArrowUp' || e.code === 'ArrowUp' || e.key === 'PageUp' || e.code === 'PageUp' || e.key === '8' || e.code === 'Numpad8' || e.key === '9' || e.code === 'Numpad9';
  const isDown = e.key === 'ArrowDown' || e.code === 'ArrowDown' || e.key === 'PageDown' || e.code === 'PageDown' || e.key === ' ' || e.code === 'Space' || e.key === '2' || e.code === 'Numpad2' || e.key === '3' || e.code === 'Numpad3';

  const scrollAmount = DOM.readerViewport.clientHeight * 0.8;
  if ((isUp || isDown) && ae !== DOM.readerViewport && ae.closest && ae.closest('#viewer-footer, .autoscroll-bar')) {
    focusReaderViewport(); // 진행 막대·버튼이 키를 받지 않도록
  }
  if (isUp) {
    e.preventDefault();
    e.stopPropagation();
    DOM.readerViewport.scrollBy({ top: -scrollAmount, behavior: 'smooth' });
  } else if (isDown) {
    e.preventDefault();
    e.stopPropagation();
    DOM.readerViewport.scrollBy({ top: scrollAmount, behavior: 'smooth' });
  } else if (e.key === 'b' || e.key === 'B') {
    addBookmark();
  }
}, true); // useCapture를 true로 설정하여 캡처링 단계에서 먼저 이벤트를 가로챔

document.addEventListener('DOMContentLoaded', () => {
  const back = () => setTimeout(focusReaderViewport, 0);
  ['viewer-footer', 'autoscroll-bar'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', back);
    el.addEventListener('change', back);
    el.addEventListener('pointerup', back);
  });
});

// 볼륨 키 입력을 받아 한 페이지 스크롤 처리 (안드로이드 네이티브 연동)
window.onVolumeKey = function(direction) {
  const hasFile = state.isAndroid ? !!state.androidUri : (state.isNative ? !!state.nativePath : !!state.file);
  if (!hasFile) return;

  // 볼륨 키 페이징 비활성화 시 스킵
  if (state.settings.volumePageEnable === false) {
    return;
  }

  const scrollAmount = DOM.readerViewport.clientHeight * 0.8;
  if (direction === 'up') {
    DOM.readerViewport.scrollBy({ top: -scrollAmount, behavior: 'smooth' });
  } else if (direction === 'down') {
    DOM.readerViewport.scrollBy({ top: scrollAmount, behavior: 'smooth' });
  }
};

// 하이브리드 앱 초기화
async function initApp() {
  if (state.isAndroid) {
    document.body.classList.add('is-android');
  }
  if (isMobileLayout()) {
    setSidebarOpen(false);
  }
  await loadSettingsFromStorage();
  initEventListeners();

  // 내장 파일 탐색기 구동
  try {
    await initInAppExplorer();
  } catch (e) {
    console.error('Explorer init failed', e);
  }

  // 목차 / 자동 스크롤 / 텍스트 정리 / 글꼴 / 분류 / 동기화
  try {
    await initV4Features();
  } catch (e) {
    console.error('v4 init failed', e);
  }

  // 안드로이드는 네이티브 검색을 쓰므로 웹 워커 불필요
  if (!state.isAndroid) {
    try {
      initSearchWorker();
    } catch (e) {
      console.warn('Search worker init failed', e);
    }
  }
  
  // 안드로이드 환경일 경우 최종 저장 파일 자동 로딩 시도
  if (state.isAndroid) {
    try {
      const lastFileJson = window.AndroidBridge.getLastFile();
      const lastFile = JSON.parse(lastFileJson);
      
      const recents = getRecentFilesList();
      await renderRecentFilesUI(recents);
      
      if (lastFile && lastFile.uri) {
        const ok = await openAndroidUri(lastFile.uri, lastFile.offset, lastFile.encoding, true);
        if (!ok) {
          showToast('이전에 읽던 파일을 찾을 수 없습니다.');
        }
      }
    } catch (e) {
      console.error('Android auto restore failed', e);
    }
  }
}

// 1. 네이티브 준비 완료 시점에 가동 (데스크톱)
window.addEventListener('pywebviewready', async () => {
  state.isNative = true;
  state.isAndroid = false;
  await initApp();
  
  try {
    const config = await window.pywebview.api.load_config();
    if (config.recent_files) {
      state.nativeRecentFiles = config.recent_files;
      await renderRecentFilesUI(config.recent_files);
      
      if (config.recent_files.length > 0) {
        const lastFile = config.recent_files[0];
        if (lastFile.nativePath) {
          const ok = await openNativePath(lastFile.nativePath, lastFile.offset, lastFile.encoding, true);
          if (!ok) showToast('이전에 읽던 파일을 찾을 수 없습니다.');
        }
      }
    }
  } catch (e) {}
});

// 2. 일반 웹 브라우저 및 안드로이드 로딩 대안 가동
document.addEventListener('DOMContentLoaded', () => {
  // 안드로이드 브릿지 체크 우선 수행
  if (window.AndroidBridge) {
    state.isAndroid = true;
    state.isNative = false;
    initApp();
  } else {
    // 500ms 대기 후 데스크톱 모드가 활성화되지 않았다면 일반 브라우저 기동
    setTimeout(() => {
      if (!state.isNative && !state.isAndroid) {
        initApp();
      }
    }, 500);
  }
});

/* ==========================================================================
   10. 전체화면 내장 파일 탐색기 & 전체 텍스트 서재 (v3)
   - 폴더 보기: 저장소/SD카드/즐겨찾기 칩, 경로 이동, 정렬, "텍스트 있는 폴더만" 필터
   - 전체 텍스트: 기기 전체 TXT/EPUB/ZIP 을 한 목록으로 (백그라운드 스캔 + 캐시)
   ========================================================================== */

const explorerState = {
  open: false,
  tab: 'folder',
  currentPath: null,
  parentPath: null,
  rawItems: [],
  quickLinks: [],
  roots: [],
  needPermission: false,
  rows: [],
  hiddenDirCount: 0
};
window.explorerState = explorerState;

const libraryState = {
  loaded: false,
  files: [],
  scannedAt: 0,
  dirCounts: new Map(),
  scanning: false,
  found: 0,
  type: 'all',
  rows: [],
  rendered: 0,
  lookup: null
};

const FX = {};
const fxCollator = (typeof Intl !== 'undefined' && Intl.Collator)
  ? new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })
  : { compare: (a, b) => a.localeCompare(b) };
const LIBRARY_AUTO_RESCAN_MS = 10 * 60 * 1000;
const LIBRARY_BATCH = 150;

/* ---------- 공통 헬퍼 ---------- */

function isMobileLayout() {
  return window.matchMedia ? window.matchMedia('(max-width: 768px)').matches : window.innerWidth <= 768;
}

function isSidebarOpen() {
  return !DOM.sidebar.classList.contains('minimized');
}

function setSidebarOpen(open) {
  DOM.sidebar.classList.toggle('minimized', !open);
  DOM.viewerArea.classList.toggle('expanded', !open);
  document.body.classList.toggle('sidebar-open', !!open && isMobileLayout());
}

function hasOpenFile() {
  return state.isAndroid ? !!state.androidUri : (state.isNative ? !!state.nativePath : !!state.file);
}

// 설정을 화면 재적용 없이 조용히 저장 (탐색 경로 기억 등)
function persistSettingsQuiet() {
  if (state.isNative) {
    try {
      window.pywebview.api.load_config().then((config) => {
        config = config || {};
        config.settings = state.settings;
        window.pywebview.api.save_config(config);
      }).catch(() => {});
    } catch (e) {}
  } else {
    localStorage.setItem('viewer_settings', JSON.stringify(state.settings));
  }
}

// 볼륨키 페이지 넘김 / 화면 꺼짐 방지는 "파일을 읽는 중"일 때만 네이티브에 활성화
function syncNativeReaderFlags() {
  if (!state.isAndroid || !window.AndroidBridge) return;
  const reading = !!state.androidUri && !explorerState.open;
  try {
    if (window.AndroidBridge.setVolumeKeyPaging) {
      window.AndroidBridge.setVolumeKeyPaging(reading && state.settings.volumePageEnable !== false);
    }
  } catch (e) {}
  try {
    if (window.AndroidBridge.setKeepScreenOn) {
      window.AndroidBridge.setKeepScreenOn(reading && (!!state.settings.keepScreenOn || autoScroll.active));
    }
  } catch (e) {}
}

function hasLibrarySupport() {
  if (state.isAndroid) return !!(window.AndroidBridge && window.AndroidBridge.getLibraryIndex);
  if (state.isNative) return !!(window.pywebview && window.pywebview.api && window.pywebview.api.start_library_scan);
  return false;
}

// 경로 비교용 키 (윈도우 경로는 대소문자 구분 없음)
function fxKey(p) {
  if (!p) return p;
  const t = fxTrim(p);
  return fxSep(t) === '\\' ? t.toLowerCase() : t;
}

function fxSep(p) {
  return p && p.includes('\\') && !p.includes('/') ? '\\' : '/';
}

function fxTrim(p) {
  if (!p) return p;
  const sep = fxSep(p);
  if (p.length > 1 && p.endsWith(sep) && !/^[A-Za-z]:\\$/.test(p)) return p.slice(0, -1);
  return p;
}

function fxJoin(dir, name) {
  const sep = fxSep(dir);
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

function fxDirname(p) {
  if (!p) return null;
  const sep = fxSep(p);
  const t = fxTrim(p);
  const i = t.lastIndexOf(sep);
  if (i < 0) return null;
  if (i === 0) return sep === '/' && t !== '/' ? '/' : null;
  let d = t.slice(0, i);
  if (/^[A-Za-z]:$/.test(d)) d += sep;
  return d;
}

function fxBasename(p) {
  const t = fxTrim(p || '');
  const i = t.lastIndexOf(fxSep(t));
  return i >= 0 ? t.slice(i + 1) : t;
}

function fxFindRoot(path) {
  if (!path) return null;
  const p = fxKey(path);
  let best = null;
  explorerState.roots.forEach((r) => {
    const rp = fxKey(r.path);
    const sep = fxSep(rp);
    if (p === rp || p.startsWith(rp.endsWith(sep) ? rp : rp + sep)) {
      if (!best || rp.length > fxTrim(best.path).length) best = r;
    }
  });
  return best;
}

function fxIsRoot(path) {
  if (!path) return false;
  const p = fxKey(path);
  return explorerState.roots.some(r => fxKey(r.path) === p);
}

function fxDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}.${mm}.${dd}`;
}

function fxRelTime(ms) {
  if (!ms) return '';
  const diff = Math.max(0, Date.now() - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}시간 전`;
  return `${Math.floor(hr / 24)}일 전`;
}

function fxExt(name) {
  const lower = (name || '').toLowerCase();
  if (lower.endsWith('.txt')) return 'txt';
  if (lower.endsWith('.epub')) return 'epub';
  if (lower.endsWith('.zip')) return 'zip';
  return '';
}

function fxIcon(name) {
  const ext = fxExt(name);
  if (ext === 'zip') return '📦';
  if (ext === 'epub') return '📘';
  return '📄';
}

// 최근 읽은 기록과 파일을 매칭 (경로 일치 우선, 없으면 이름+크기)
function buildRecentLookup() {
  const recents = getRecentFilesList();
  const byKey = new Map();
  const byNameSize = new Map();
  recents.forEach((r) => {
    if (!r) return;
    if (r.key) byKey.set(r.key, r);
    if (r.nativePath) byKey.set(r.nativePath, r);
    if (r.name) byNameSize.set(`${r.name}|${r.size}`, r);
  });
  return (path, name, size) => byKey.get(path) || byNameSize.get(`${name}|${size}`) || null;
}

function recentPercent(rec) {
  if (!rec || !rec.size) return -1;
  return Math.min(100, Math.round(((rec.offset || 0) / rec.size) * 100));
}

function progressBadgeHtml(rec) {
  const pct = recentPercent(rec);
  if (pct < 0) return '';
  if (pct >= 99) return '<span class="fx-badge done">완독</span>';
  return `<span class="fx-badge">📖 ${pct}%</span>`;
}

function fxRowHtml(i, icon, name, meta, right, cls) {
  return `<li class="fx-row ${cls || ''}" data-i="${i}">` +
    `<span class="fx-row-icon">${icon}</span>` +
    `<div class="fx-row-body"><div class="fx-row-name">${escapeHTML(name)}</div>` +
    (meta ? `<div class="fx-row-meta">${escapeHTML(meta)}</div>` : '') +
    `</div>${right || ''}</li>`;
}

/* ---------- 열기 / 닫기 / 탭 ---------- */

function openExplorer(tab = null, path = undefined) {
  if (!state.isAndroid && !state.isNative) {
    DOM.fileInput.click();
    return;
  }
  explorerState.open = true;
  FX.overlay.classList.add('open');
  FX.overlay.setAttribute('aria-hidden', 'false');
  if (isMobileLayout()) setSidebarOpen(false);

  updatePermissionBanner();
  switchExplorerTab(tab || state.settings.explorerTab || 'folder');
  if (!libraryState.loaded) reloadLibraryAndRefresh();

  const target = path !== undefined ? path : (explorerState.currentPath || state.settings.lastExplorerPath || null);
  navigateExplorer(target);
  maybeAutoScanLibrary();
  syncNativeReaderFlags();
}

function closeExplorer() {
  if (!explorerState.open) return;
  explorerState.open = false;
  FX.overlay.classList.remove('open');
  FX.overlay.setAttribute('aria-hidden', 'true');
  if (document.activeElement && FX.overlay.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  syncNativeReaderFlags();
}

function switchExplorerTab(tab) {
  if (tab === 'library' && !hasLibrarySupport()) tab = 'folder';
  if (tab === 'devices' && !FX.devicesView) tab = 'folder';
  explorerState.tab = tab;
  FX.tabs.forEach(b => b.classList.toggle('active', b.getAttribute('data-fx-tab') === tab));
  FX.folderView.classList.toggle('active', tab === 'folder');
  FX.libraryView.classList.toggle('active', tab === 'library');
  if (FX.devicesView) FX.devicesView.classList.toggle('active', tab === 'devices');
  if (tab === 'devices') setDevicesMode(devState.mode || 'shelf');
  FX.pinBtn.style.visibility = tab === 'folder' ? 'visible' : 'hidden';
  if (state.settings.explorerTab !== tab) {
    state.settings.explorerTab = tab;
    persistSettingsQuiet();
  }
  if (tab === 'library') {
    if (!libraryState.loaded) reloadLibraryAndRefresh();
    else renderLibraryList();
  }
}

function updatePermissionBanner() {
  if (!FX.permBanner) return;
  let need = false;
  if (state.isAndroid && window.AndroidBridge && window.AndroidBridge.hasStoragePermission) {
    try { need = !window.AndroidBridge.hasStoragePermission(); } catch (e) {}
  }
  explorerState.needPermission = need;
  FX.permBanner.style.display = need ? 'flex' : 'none';
}

/* ---------- 폴더 보기 ---------- */

async function navigateExplorer(targetPath = null, isRetry = false) {
  if (!FX.list) return;
  FX.list.innerHTML = '<li class="fx-empty">불러오는 중...</li>';

  let data = null;
  try {
    if (state.isAndroid) {
      data = JSON.parse(window.AndroidBridge.listDirectory(targetPath || null));
    } else if (state.isNative) {
      data = await window.pywebview.api.list_directory(targetPath || null);
    } else {
      return;
    }
  } catch (err) {
    data = { error: String(err) };
  }

  if (!data || data.error) {
    if (targetPath && !isRetry) {
      showToast('폴더를 열 수 없어 기본 위치로 이동합니다.');
      return navigateExplorer(null, true);
    }
    FX.list.innerHTML = `<li class="fx-empty">폴더를 불러오지 못했습니다.<br>${escapeHTML((data && data.error) || '')}</li>`;
    return;
  }

  explorerState.currentPath = data.current_path;
  explorerState.rawItems = data.items || [];
  explorerState.quickLinks = data.quick_links || [];

  // 루트 목록 (내장 저장소 / SD 카드 / 압축해제 폴더)
  if (state.isAndroid) {
    let roots = [];
    try { roots = JSON.parse(window.AndroidBridge.getStorageRoots ? window.AndroidBridge.getStorageRoots() : '[]'); } catch (e) {}
    explorerState.quickLinks.forEach((l) => {
      if (l.name === '압축해제 폴더') roots.push({ name: l.name, path: l.path });
    });
    explorerState.roots = roots;
  } else if (state.isNative) {
    await ensureRootsLoaded();
    if (data.home_path) explorerState.homePath = data.home_path;
  }

  // 저장소 루트 위로는 올라가지 않음 (/storage/emulated 등은 열 수 없음)
  if (fxIsRoot(explorerState.currentPath)) {
    explorerState.parentPath = null;
  } else if (fxFindRoot(explorerState.currentPath)) {
    explorerState.parentPath = fxDirname(explorerState.currentPath);
  } else {
    explorerState.parentPath = data.parent_path || fxDirname(explorerState.currentPath);
  }

  state.settings.lastExplorerPath = explorerState.currentPath;
  persistSettingsQuiet();

  if (FX.filter) FX.filter.value = '';
  explorerState.needPermission = !!data.need_permission;
  if (FX.permBanner) FX.permBanner.style.display = (state.isAndroid && explorerState.needPermission) ? 'flex' : 'none';

  renderExplorerChips();
  renderBreadcrumb();
  updatePinButton();
  renderFolderList();
  FX.list.scrollTop = 0;
}

function renderExplorerChips() {
  if (!FX.chips) return;
  const seen = new Set();
  const chips = [];
  const push = (name, path, pin) => {
    if (!path) return;
    const key = fxKey(path);
    if (seen.has(key)) return;
    seen.add(key);
    chips.push({ name, path, pin });
  };

  if (explorerState.quickLinks.length > 0) {
    explorerState.quickLinks.forEach(l => push(l.name, l.path, false));
  } else {
    explorerState.roots.forEach(r => push(r.name, r.path, false));
  }
  (state.settings.pinnedFolders || []).forEach(p => push(`⭐ ${p.name}`, p.path, true));

  const cur = fxKey(explorerState.currentPath || '');
  FX.chips.innerHTML = chips.map((c, i) =>
    `<button class="fx-chip ${c.pin ? 'pin' : ''} ${fxKey(c.path) === cur ? 'active' : ''}" data-path="${escapeHTML(c.path)}">${escapeHTML(c.name)}</button>`
  ).join('');
}

function renderBreadcrumb() {
  if (!FX.breadcrumb) return;
  const p = explorerState.currentPath || '';
  const root = fxFindRoot(p);
  const crumbs = [];
  if (root) {
    crumbs.push({ label: root.name, path: root.path });
    const rest = fxTrim(p).slice(fxTrim(root.path).length).split(/[\\/]/).filter(Boolean);
    let acc = fxTrim(root.path);
    rest.forEach((seg) => {
      acc = fxJoin(acc, seg);
      crumbs.push({ label: seg, path: acc });
    });
  } else {
    const sep = fxSep(p);
    const parts = p.split(sep).filter(Boolean);
    let acc = sep === '/' ? '' : '';
    parts.forEach((seg, idx) => {
      acc = idx === 0 && sep === '\\' ? seg + '\\' : (sep === '/' ? `${acc}/${seg}` : fxJoin(acc, seg));
      crumbs.push({ label: seg, path: acc });
    });
  }
  FX.breadcrumb.innerHTML = crumbs.map((c, i) => {
    const isLast = i === crumbs.length - 1;
    return (i > 0 ? '<span class="fx-crumb-sep">›</span>' : '') +
      `<button class="fx-crumb ${isLast ? 'current' : ''}" data-path="${escapeHTML(c.path)}">${escapeHTML(c.label)}</button>`;
  }).join('');
  FX.breadcrumb.scrollLeft = FX.breadcrumb.scrollWidth;
}

function updatePinButton() {
  if (!FX.pinBtn) return;
  const cur = fxKey(explorerState.currentPath || '');
  const pinned = (state.settings.pinnedFolders || []).some(p => fxKey(p.path) === cur);
  FX.pinBtn.textContent = pinned ? '★' : '☆';
  FX.pinBtn.classList.toggle('pinned', pinned);
}

function togglePinCurrentFolder() {
  const cur = explorerState.currentPath;
  if (!cur) return;
  const list = state.settings.pinnedFolders || [];
  const idx = list.findIndex(p => fxKey(p.path) === fxKey(cur));
  if (idx >= 0) {
    list.splice(idx, 1);
    showToast('즐겨찾기에서 제거했습니다.');
  } else {
    const root = fxFindRoot(cur);
    const name = fxIsRoot(cur) && root ? root.name : (fxBasename(cur) || cur);
    list.push({ name, path: cur });
    showToast(`'${name}' 폴더를 즐겨찾기에 고정했습니다.`);
  }
  state.settings.pinnedFolders = list;
  persistSettingsQuiet();
  updatePinButton();
  renderExplorerChips();
}

function renderFolderList() {
  if (!FX.list) return;
  const q = (FX.filter ? FX.filter.value : '').trim().toLowerCase();
  const sort = state.settings.explorerSort || 'name';
  const hasIndex = libraryState.scannedAt > 0;
  const textOnly = state.settings.explorerTextOnly !== false && hasIndex;
  const lookup = buildRecentLookup();

  const dirs = [];
  const files = [];
  let hidden = 0;
  explorerState.rawItems.forEach((it) => {
    if (q && !it.name.toLowerCase().includes(q)) return;
    const full = fxJoin(explorerState.currentPath, it.name);
    if (it.is_dir) {
      const cnt = hasIndex ? (libraryState.dirCounts.get(fxKey(full)) || 0) : -1;
      if (textOnly && cnt === 0) { hidden++; return; }
      dirs.push({ ...it, full, cnt });
    } else {
      files.push({ ...it, full });
    }
  });

  const byName = (a, b) => fxCollator.compare(a.name, b.name);
  if (sort === 'date') {
    dirs.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    files.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  } else if (sort === 'size') {
    dirs.sort(byName);
    files.sort((a, b) => (b.size || 0) - (a.size || 0));
  } else {
    dirs.sort(byName);
    files.sort(byName);
  }

  explorerState.hiddenDirCount = hidden;
  if (FX.folderHint) {
    if (!hasIndex && hasLibrarySupport()) FX.folderHint.textContent = '전체 스캔 후 사용 가능';
    else if (hidden > 0) FX.folderHint.textContent = `빈 폴더 ${hidden}개 숨김`;
    else FX.folderHint.textContent = '';
  }

  const rows = [];
  let html = '';
  if (!q && explorerState.parentPath) {
    rows.push({ type: 'up', path: explorerState.parentPath });
    html += fxRowHtml(rows.length - 1, '⬆️', '.. 상위 폴더', '', '', 'dir');
  }
  dirs.forEach((d) => {
    rows.push({ type: 'dir', path: d.full });
    const meta = d.cnt > 0 ? `텍스트 ${d.cnt}개` : (d.cnt === 0 ? '텍스트 없음' : '');
    html += fxRowHtml(rows.length - 1, '📁', d.name, meta, '<span class="fx-row-chevron">›</span>', 'dir');
  });
  files.forEach((f) => {
    rows.push({ type: 'file', path: f.full, name: f.name });
    const ext = fxExt(f.name);
    const meta = `${formatBytes(f.size || 0)} · ${fxDate(f.mtime)}`;
    const right = ext === 'zip'
      ? '<span class="fx-badge zip">압축풀기</span>'
      : statusBadgeHtml(f.full, f.name, f.size, lookup);
    html += fxRowHtml(rows.length - 1, fxIcon(f.name), f.name, meta, right, 'file');
  });

  explorerState.rows = rows;
  if (dirs.length === 0 && files.length === 0) {
    let msg = q ? `'${escapeHTML(q)}'와 일치하는 항목이 없습니다.` : '이 폴더에는 TXT · EPUB · ZIP 파일이 없습니다.';
    if (!q && hidden > 0) msg += `<br><small>텍스트가 없는 하위 폴더 ${hidden}개가 숨겨져 있습니다.</small>`;
    if (state.isAndroid && explorerState.needPermission) msg += '<br><small>위의 "권한 허용"을 눌러야 파일이 보입니다.</small>';
    html += `<li class="fx-empty">${msg}</li>`;
  }
  FX.list.innerHTML = html;
}

async function fxOpenFile(path, name) {
  if (fxExt(name) === 'zip') {
    await handleZipExtraction(path, false);
    return;
  }
  closeExplorer();
  if (state.isAndroid) {
    await openAndroidUri(path);
  } else if (state.isNative) {
    await openNativePath(path);
  }
}

/* ---------- 전체 텍스트 (서재) ---------- */

function buildDirCounts(files) {
  const m = new Map();
  files.forEach((f) => {
    let d = f.dir || fxDirname(f.path);
    let guard = 0;
    while (d && guard++ < 40) {
      const k = fxKey(d);
      m.set(k, (m.get(k) || 0) + 1);
      if (fxIsRoot(d)) break;
      const parent = fxDirname(d);
      if (!parent || parent === d) break;
      d = parent;
    }
  });
  return m;
}

async function ensureRootsLoaded() {
  if (explorerState.roots.length > 0) return;
  if (state.isAndroid) {
    try {
      explorerState.roots = JSON.parse(window.AndroidBridge.getStorageRoots ? window.AndroidBridge.getStorageRoots() : '[]');
    } catch (e) {}
  } else if (state.isNative) {
    try {
      const drives = await window.pywebview.api.get_system_drives();
      explorerState.roots = (drives || []).map(d => ({ name: d.replace(/[\\/]+$/, ''), path: d }));
    } catch (e) {}
  }
}

async function loadLibraryIndex() {
  libraryState.loaded = true;
  if (!hasLibrarySupport()) return;
  await ensureRootsLoaded();
  try {
    let data = {};
    if (state.isAndroid) {
      data = JSON.parse(window.AndroidBridge.getLibraryIndex() || '{}');
    } else {
      data = (await window.pywebview.api.get_library_index()) || {};
    }
    libraryState.files = Array.isArray(data.files) ? data.files : [];
    libraryState.scannedAt = data.scannedAt || 0;
  } catch (e) {
    libraryState.files = [];
    libraryState.scannedAt = 0;
  }
  libraryState.dirCounts = buildDirCounts(libraryState.files);
}

// 서재 목록을 읽은 뒤 열려 있는 탐색기 화면을 갱신
function reloadLibraryAndRefresh() {
  return loadLibraryIndex().then(() => {
    if (!explorerState.open) return;
    if (explorerState.tab === 'library') renderLibraryList();
    else renderFolderList();
  });
}

function startLibraryScan(silent = false) {
  if (!hasLibrarySupport()) return;
  updatePermissionBanner();
  if (explorerState.needPermission) {
    if (!silent) showToast('먼저 "권한 허용"으로 모든 파일 접근을 허용해 주세요.');
    return;
  }
  if (libraryState.scanning) return;
  libraryState.scanning = true;
  libraryState.found = 0;
  updateLibraryStatus();
  if (explorerState.open && explorerState.tab === 'library' && libraryState.files.length === 0) {
    FX.libList.innerHTML = `<li class="fx-empty">${state.isNative ? 'PC' : '기기'} 안의 TXT · EPUB · ZIP 파일을 찾는 중입니다...</li>`;
  }
  if (state.isAndroid) {
    window.AndroidBridge.startLibraryScan();
  } else {
    window.pywebview.api.start_library_scan().catch(() => {
      libraryState.scanning = false;
      updateLibraryStatus();
    });
  }
}

function maybeAutoScanLibrary() {
  if (!hasLibrarySupport()) return;
  if (libraryState.scanning) return;
  const stale = !libraryState.scannedAt || (Date.now() - libraryState.scannedAt > LIBRARY_AUTO_RESCAN_MS);
  if (stale) startLibraryScan(true);
}

window.onLibraryScanProgress = function (found, dirs) {
  libraryState.found = found;
  updateLibraryStatus(dirs);
};

window.onLibraryScanDone = async function (ok) {
  libraryState.scanning = false;
  if (ok) await loadLibraryIndex();
  updateLibraryStatus();
  if (!explorerState.open) return;
  if (explorerState.tab === 'library') renderLibraryList();
  else renderFolderList();
};

function updateLibraryStatus(dirs) {
  if (!FX.libStatus) return;
  if (libraryState.scanning) {
    FX.libStatus.textContent = `🔍 스캔 중… ${libraryState.found}개 발견${dirs ? ` (${dirs}개 폴더 확인)` : ''}`;
    FX.rescanBtn.disabled = true;
  } else if (libraryState.scannedAt) {
    FX.libStatus.textContent = `총 ${libraryState.files.length}개 · ${fxRelTime(libraryState.scannedAt)} 스캔`;
    FX.rescanBtn.disabled = false;
  } else {
    FX.libStatus.textContent = '아직 스캔하지 않았습니다';
    FX.rescanBtn.disabled = false;
  }
}

function fxShortDir(dir) {
  if (state.isNative && explorerState.homePath) {
    const home = fxKey(explorerState.homePath);
    const d = fxKey(dir);
    if (d === home) return '홈';
    if (d.startsWith(home + '\\')) return fxTrim(dir).slice(fxTrim(explorerState.homePath).length + 1);
    return dir;
  }
  const root = fxFindRoot(dir);
  if (!root) return dir;
  const rest = fxTrim(dir).slice(fxTrim(root.path).length).replace(/^[\\/]+/, '');
  return rest ? `${root.name === '내장 저장소' ? '' : root.name + '/'}${rest}` : root.name;
}

function renderLibraryList() {
  if (!FX.libList) return;
  updateLibraryStatus();

  if (!libraryState.scannedAt) {
    if (libraryState.scanning) {
      FX.libList.innerHTML = `<li class="fx-empty">${state.isNative ? 'PC' : '기기'} 안의 TXT · EPUB · ZIP 파일을 찾는 중입니다...</li>`;
    } else if (explorerState.needPermission) {
      FX.libList.innerHTML = '<li class="fx-empty">전체 텍스트 모아보기를 쓰려면<br>위의 <b>권한 허용</b>을 먼저 눌러 주세요.</li>';
    } else {
      FX.libList.innerHTML = `<li class="fx-empty">${state.isNative ? '사용자 폴더와 다른 드라이브' : '기기 전체'}에서 텍스트 파일을 찾아<br>한 목록으로 보여 드립니다.<br><button id="fx-first-scan-btn">지금 스캔하기</button></li>`;
      const btn = document.getElementById('fx-first-scan-btn');
      if (btn) btn.addEventListener('click', () => startLibraryScan(false));
    }
    return;
  }

  const q = (FX.libSearch ? FX.libSearch.value : '').trim().toLowerCase();
  const type = libraryState.type || 'all';
  const sort = state.settings.librarySort || 'date';
  const lookup = buildRecentLookup();
  libraryState.lookup = lookup;

  let rows = libraryState.files.filter((f) => {
    if (q && !f.name.toLowerCase().includes(q) && !(f.dir || '').toLowerCase().includes(q)) return false;
    const ext = fxExt(f.name);
    if (type === 'txt' || type === 'epub' || type === 'zip') return ext === type;
    const st = ext === 'zip' ? 'zip' : getFileStatus(f.path, f.name, f.size, lookup);
    if (state.settings.hideDone && st === 'done' && type !== 'done') return false;
    if (type === 'reading' || type === 'unread' || type === 'later' || type === 'done') return st === type;
    return true;
  });

  const byName = (a, b) => fxCollator.compare(a.name, b.name);
  if (sort === 'name') rows.sort(byName);
  else if (sort === 'size') rows.sort((a, b) => (b.size || 0) - (a.size || 0));
  else if (sort === 'folder') rows.sort((a, b) => fxCollator.compare(a.dir || '', b.dir || '') || byName(a, b));
  else rows.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));

  libraryState.rows = rows;
  libraryState.rendered = 0;
  FX.libList.innerHTML = '';
  FX.libList.scrollTop = 0;

  if (rows.length === 0) {
    FX.libList.innerHTML = `<li class="fx-empty">${q ? `'${escapeHTML(q)}'와 일치하는 파일이 없습니다.` : '조건에 맞는 파일이 없습니다.'}</li>`;
    return;
  }
  appendLibraryBatch();
}

function appendLibraryBatch() {
  const rows = libraryState.rows;
  const start = libraryState.rendered;
  if (start >= rows.length) return;
  const end = Math.min(rows.length, start + LIBRARY_BATCH);
  const grouped = (state.settings.librarySort || 'date') === 'folder';
  const lookup = libraryState.lookup || buildRecentLookup();

  const oldMore = FX.libList.querySelector('.fx-more');
  if (oldMore) oldMore.remove();

  let html = '';
  for (let i = start; i < end; i++) {
    const f = rows[i];
    if (grouped && (i === 0 || rows[i - 1].dir !== f.dir)) {
      html += `<li class="fx-group-header">📁 ${escapeHTML(fxShortDir(f.dir || ''))}</li>`;
    }
    const meta = grouped
      ? `${formatBytes(f.size || 0)} · ${fxDate(f.mtime)}`
      : `${formatBytes(f.size || 0)} · ${fxDate(f.mtime)} · ${fxShortDir(f.dir || '')}`;
    const right = fxExt(f.name) === 'zip'
      ? '<span class="fx-badge zip">압축풀기</span>'
      : statusBadgeHtml(f.path, f.name, f.size, lookup);
    html += fxRowHtml(i, fxIcon(f.name), f.name, meta, right, 'file');
  }
  if (end < rows.length) {
    html += `<li class="fx-more">${rows.length - end}개 더 있음 · 아래로 스크롤</li>`;
  }
  FX.libList.insertAdjacentHTML('beforeend', html);
  libraryState.rendered = end;
}

/* ---------- 초기화 & 이벤트 ---------- */

// 실행 환경(안드로이드/데스크톱/브라우저)에 따라 보이는 메뉴 조정 — 여러 번 호출해도 안전
function applyExplorerEnvironmentUI() {
  const lib = hasLibrarySupport();
  // PC: 안내 문구를 마우스·키보드 기준으로
  if (!state.isAndroid) {
    const hint = document.querySelector('#fx-library-view .fx-hint');
    if (hint) hint.textContent = '↑↓·키패드 8/2로 이동, Enter로 열기 · 오른쪽 클릭: 분류 메뉴';
  }
  const libTab = document.querySelector('.fx-tab[data-fx-tab="library"]');
  if (libTab) libTab.style.display = lib ? '' : 'none';
  ['home-library-btn', 'open-library-btn'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = lib ? '' : 'none';
  });

  ['volume-page-enable', 'keep-screen-enable'].forEach((id) => {
    const el = document.getElementById(id);
    const group = el && el.closest('.settings-group');
    if (group) group.style.display = state.isAndroid ? '' : 'none';
  });

  const pickerLabel = state.isNative ? '윈도우 파일 열기 창으로 열기' : '시스템 파일 선택기로 열기';
  ['file-select-btn', 'home-system-picker'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = pickerLabel;
  });
  const homeLibDesc = document.querySelector('#home-library-btn .home-action-desc');
  if (homeLibDesc) homeLibDesc.textContent = state.isNative ? '내 PC의 모든 TXT·EPUB' : '기기 안 모든 TXT·EPUB';
  const sideLibDesc = document.querySelector('#open-library-btn small');
  if (sideLibDesc) sideLibDesc.textContent = state.isNative ? '내 PC의 TXT·EPUB·ZIP' : '기기 안 TXT·EPUB·ZIP';

  const fxPicker = document.getElementById('fx-system-picker-btn');
  if (fxPicker) fxPicker.textContent = state.isNative ? '윈도우 파일 열기 창 사용' : '시스템 파일 선택기 사용';

  if (hasLibrarySupport() && !libraryState.loaded) loadLibraryIndex();
}

async function initInAppExplorer() {
  if (FX.bound) {
    // 이미 초기화됨 (예: 브라우저 모드로 먼저 뜬 뒤 데스크톱 모드 전환)
    applyExplorerEnvironmentUI();
    return;
  }
  FX.overlay = document.getElementById('fx-overlay');
  if (!FX.overlay) return;
  FX.bound = true;
  FX.backBtn = document.getElementById('fx-back-btn');
  FX.closeBtn = document.getElementById('fx-close-btn');
  FX.pinBtn = document.getElementById('fx-pin-btn');
  FX.tabs = document.querySelectorAll('.fx-tab');
  FX.permBanner = document.getElementById('fx-perm-banner');
  FX.permBtn = document.getElementById('fx-perm-btn');
  FX.folderView = document.getElementById('fx-folder-view');
  FX.libraryView = document.getElementById('fx-library-view');
  FX.devicesView = document.getElementById('fx-devices-view');
  FX.devList = document.getElementById('fx-dev-list');
  FX.chips = document.getElementById('fx-chips');
  FX.breadcrumb = document.getElementById('fx-breadcrumb');
  FX.filter = document.getElementById('fx-filter');
  FX.sort = document.getElementById('fx-sort');
  FX.textOnly = document.getElementById('fx-textonly');
  FX.folderHint = document.getElementById('fx-folder-hint');
  FX.list = document.getElementById('fx-list');
  FX.libSearch = document.getElementById('fx-lib-search');
  FX.libSort = document.getElementById('fx-lib-sort');
  FX.typeChips = document.querySelectorAll('.fx-type-chip');
  FX.libStatus = document.getElementById('fx-lib-status-text');
  FX.rescanBtn = document.getElementById('fx-rescan-btn');
  FX.libList = document.getElementById('fx-lib-list');
  FX.systemPickerBtn = document.getElementById('fx-system-picker-btn');


  FX.sort.value = state.settings.explorerSort || 'name';
  FX.libSort.value = state.settings.librarySort || 'date';
  FX.textOnly.checked = state.settings.explorerTextOnly !== false;

  FX.backBtn.addEventListener('click', () => {
    if (explorerState.tab === 'folder' && explorerState.parentPath) {
      navigateExplorer(explorerState.parentPath);
    } else {
      closeExplorer();
    }
  });
  FX.closeBtn.addEventListener('click', closeExplorer);
  FX.pinBtn.addEventListener('click', togglePinCurrentFolder);
  FX.tabs.forEach(b => b.addEventListener('click', () => switchExplorerTab(b.getAttribute('data-fx-tab'))));

  FX.permBtn.addEventListener('click', () => {
    if (window.AndroidBridge && window.AndroidBridge.requestStoragePermission) {
      window.AndroidBridge.requestStoragePermission();
    }
  });

  FX.systemPickerBtn.addEventListener('click', () => {
    closeExplorer();
    if (state.isAndroid) window.AndroidBridge.requestFile();
    else if (state.isNative) triggerNativeFilePicker();
    else DOM.fileInput.click();
  });

  FX.chips.addEventListener('click', (e) => {
    const chip = e.target.closest('.fx-chip');
    if (chip) navigateExplorer(chip.getAttribute('data-path'));
  });

  FX.breadcrumb.addEventListener('click', (e) => {
    const crumb = e.target.closest('.fx-crumb');
    if (crumb && !crumb.classList.contains('current')) navigateExplorer(crumb.getAttribute('data-path'));
  });

  FX.filter.addEventListener('input', debounce(renderFolderList, 120));
  FX.sort.addEventListener('change', () => {
    state.settings.explorerSort = FX.sort.value;
    persistSettingsQuiet();
    renderFolderList();
  });
  FX.textOnly.addEventListener('change', () => {
    state.settings.explorerTextOnly = FX.textOnly.checked;
    persistSettingsQuiet();
    if (FX.textOnly.checked && !libraryState.scannedAt) {
      showToast('텍스트 폴더를 구분하려면 전체 스캔이 필요합니다. 스캔을 시작합니다.');
      startLibraryScan(false);
    }
    renderFolderList();
  });

  FX.list.addEventListener('click', (e) => {
    const li = e.target.closest('.fx-row');
    if (!li) return;
    const row = explorerState.rows[parseInt(li.getAttribute('data-i'), 10)];
    if (!row) return;
    if (row.type === 'up' || row.type === 'dir') navigateExplorer(row.path);
    else fxOpenFile(row.path, row.name);
  });

  FX.libSearch.addEventListener('input', debounce(renderLibraryList, 200));
  FX.libSort.addEventListener('change', () => {
    state.settings.librarySort = FX.libSort.value;
    persistSettingsQuiet();
    renderLibraryList();
  });
  FX.typeChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      libraryState.type = chip.getAttribute('data-type');
      FX.typeChips.forEach(c => c.classList.toggle('active', c === chip));
      renderLibraryList();
    });
  });
  FX.rescanBtn.addEventListener('click', () => startLibraryScan(false));

  FX.libList.addEventListener('click', (e) => {
    const li = e.target.closest('.fx-row');
    if (!li) return;
    const f = libraryState.rows[parseInt(li.getAttribute('data-i'), 10)];
    if (f) fxOpenFile(f.path, f.name);
  });
  // 길게 누르면(오른쪽 클릭) 분류 메뉴
  FX.libList.addEventListener('contextmenu', (e) => {
    const li = e.target.closest('.fx-row');
    if (!li) return;
    e.preventDefault();
    const f = libraryState.rows[parseInt(li.getAttribute('data-i'), 10)];
    if (!f) return;
    if (fxExt(f.name) === 'zip') {
      switchExplorerTab('folder');
      navigateExplorer(f.dir || fxDirname(f.path));
      return;
    }
    openFileSheet(f, true);
  });
  FX.libList.addEventListener('scroll', () => {
    const el = FX.libList;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 300) appendLibraryBatch();
  });

  // 환경별 메뉴 정리 + 캐시된 서재 목록 미리 읽기 (폴더 필터용)
  applyExplorerEnvironmentUI();

  // 데스크톱 단축키: Esc = 닫기, Backspace = 상위 폴더, 방향키·키패드 = 목록 이동, Enter = 열기
  document.addEventListener('keydown', (e) => {
    if (!explorerState.open) return;
    const sheet = document.getElementById('fx-sheet');
    if (sheet && sheet.classList.contains('show')) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFileSheet();
      }
      return;
    }
    const el = document.activeElement;
    const tag = (el && el.tagName) || '';
    const textTypes = ['text', 'search', 'password', 'url', 'number', 'email', ''];
    const typing = tag === 'TEXTAREA' || (tag === 'INPUT' && textTypes.includes((el.type || '').toLowerCase()));
    if (e.key === 'Escape') {
      e.preventDefault();
      closeExplorer();
      return;
    }
    if (e.key === 'Backspace' && !typing && tag !== 'SELECT' && explorerState.tab === 'folder' && explorerState.parentPath) {
      e.preventDefault();
      navigateExplorer(explorerState.parentPath);
      return;
    }
    if (tag === 'SELECT' || e.ctrlKey || e.altKey || e.metaKey) return;
    const action = fxKeyAction(e, typing);
    if (!action) return;
    if (fxKeyboardMove(action)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

}

/* ---------- 탐색기 키보드 이동 (PC) ----------
 * 리더 화면과 같은 키 배치: ↑ / 8 한 줄 위, ↓ / 2 한 줄 아래, PgUp / 9 한 화면 위, PgDn / 3 한 화면 아래,
 * Home / 7 맨 위, End / 1 맨 아래, Enter 열기. 검색칸에 입력 중일 때는 숫자는 그대로 입력되고 방향키·PgUp/PgDn·Enter만 목록에 쓰임 */
function fxKeyAction(e, typing) {
  const k = e.key;
  const c = e.code;
  const digit = (n) => !typing && (c === `Numpad${n}` || k === String(n));
  if (k === 'ArrowUp' || digit(8)) return 'up';
  if (k === 'ArrowDown' || digit(2)) return 'down';
  if (k === 'PageUp' || digit(9)) return 'pageup';
  if (k === 'PageDown' || digit(3)) return 'pagedown';
  if ((!typing && k === 'Home') || digit(7)) return 'home';
  if ((!typing && k === 'End') || digit(1)) return 'end';
  if (k === 'Enter') return 'enter';
  return null;
}

function fxActiveList() {
  if (explorerState.tab === 'devices') return FX.devList;
  return explorerState.tab === 'library' ? FX.libList : FX.list;
}

function fxRowVisible(list, row) {
  const lr = list.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  return rr.bottom > lr.top + 2 && rr.top < lr.bottom - 2;
}

function fxFirstVisibleIndex(list, rows) {
  const top = list.getBoundingClientRect().top;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].getBoundingClientRect().bottom > top + 2) return i;
  }
  return rows.length - 1;
}

function fxKeyboardMove(action) {
  const list = fxActiveList();
  if (!list) return false;
  let rows = Array.from(list.querySelectorAll('.fx-row'));
  if (!rows.length) return false;

  let cur = rows.findIndex(r => r.classList.contains('kbd'));
  // 휠로 멀리 스크롤해서 선택 줄이 화면 밖이면, 지금 보이는 곳에서 다시 시작
  if (cur >= 0 && !fxRowVisible(list, rows[cur])) {
    rows[cur].classList.remove('kbd');
    cur = -1;
  }

  if (action === 'enter') {
    if (cur < 0) return false;
    rows[cur].click();
    return true;
  }

  const rowH = rows[0].offsetHeight || 60;
  const page = Math.max(1, Math.floor(list.clientHeight / rowH) - 1);
  let next;
  if (cur < 0) {
    const first = fxFirstVisibleIndex(list, rows);
    if (action === 'home') next = 0;
    else if (action === 'end') next = rows.length - 1;
    else if (action === 'pagedown') next = first + page;
    else if (action === 'pageup') next = first - page;
    else next = first; // 처음 누르면 화면에 보이는 첫 줄부터 표시
  } else if (action === 'up') next = cur - 1;
  else if (action === 'down') next = cur + 1;
  else if (action === 'pageup') next = cur - page;
  else if (action === 'pagedown') next = cur + page;
  else if (action === 'home') next = 0;
  else next = rows.length - 1;

  // 전체 텍스트 목록은 나눠서 그리므로, 끝 쪽으로 가면 다음 묶음을 미리 붙임
  if (list === FX.libList && (action === 'end' || next >= rows.length - 2)) {
    if (action === 'end') {
      while (libraryState.rendered < libraryState.rows.length) appendLibraryBatch();
    } else {
      appendLibraryBatch();
    }
    rows = Array.from(list.querySelectorAll('.fx-row'));
    if (action === 'end') next = rows.length - 1;
  }

  next = Math.max(0, Math.min(rows.length - 1, next));
  if (cur >= 0) rows[cur].classList.remove('kbd');
  const target = rows[next];
  target.classList.add('kbd');
  if (next === 0) list.scrollTop = 0;
  else target.scrollIntoView({ block: 'nearest' });
  return true;
}

// 이전 버전 호환용 별칭
window.renderInAppExplorer = function (path) {
  if (explorerState.open) return navigateExplorer(path);
  state.settings.lastExplorerPath = path || state.settings.lastExplorerPath;
};
window.openExplorer = openExplorer;

/* ---------- 안드로이드 네이티브 이벤트 ---------- */

// 권한 설정 화면 등에서 돌아왔을 때
window.onAndroidResume = function () {
  try { maybeCheckSyncOnReturn(); } catch (e) {}
  if (!explorerState.open) return;
  const before = explorerState.needPermission;
  updatePermissionBanner();
  navigateExplorer(explorerState.currentPath);
  if (before && !explorerState.needPermission) {
    showToast('권한이 허용되었습니다. 기기의 텍스트 파일을 찾습니다.');
    startLibraryScan(true);
  }
};

// 하드웨어 뒤로가기: 처리했으면 true, 앱 종료 판단은 네이티브에 맡김
window.handleAndroidBack = function () {
  const sheet = document.getElementById('fx-sheet');
  if (sheet && sheet.classList.contains('show')) {
    closeFileSheet();
    return true;
  }
  if (autoScroll.active) {
    stopAutoScroll();
    return true;
  }
  const zipOverlay = document.getElementById('zip-modal-overlay');
  if (zipOverlay && zipOverlay.style.display === 'flex') {
    zipOverlay.style.display = 'none';
    return true;
  }
  if (explorerState.open) {
    if (explorerState.tab === 'folder' && explorerState.parentPath) {
      navigateExplorer(explorerState.parentPath);
    } else {
      closeExplorer();
    }
    return true;
  }
  if (isMobileLayout() && isSidebarOpen()) {
    setSidebarOpen(false);
    return true;
  }
  return false;
};

/* ---------- 홈 화면 ---------- */

function renderHomeScreen(recents = null) {
  const listEl = document.getElementById('home-recent');
  const cont = document.getElementById('home-continue');
  if (!listEl || !cont) return;
  const items = (recents || getRecentFilesList()).filter(r => r && r.key);

  const first = items[0];
  if (first) {
    const pct = Math.max(0, recentPercent(first));
    document.getElementById('home-continue-name').textContent = first.name || '';
    document.getElementById('home-continue-fill').style.width = `${pct}%`;
    document.getElementById('home-continue-meta').textContent = `${pct}% 읽음 · ${formatBytes(first.size || 0)} · ${fxRelTime(first.date)}`;
    cont.style.display = 'block';
    cont.onclick = () => loadRecentFile(first);
  } else {
    cont.style.display = 'none';
  }

  const rest = items.slice(1, 9);
  if (rest.length === 0) {
    listEl.innerHTML = first
      ? ''
      : '<li class="home-empty">아직 읽은 파일이 없어요.<br>위의 <b>파일 찾기</b>로 TXT · EPUB 파일을 열어 보세요.</li>';
    return;
  }
  listEl.innerHTML = rest.map((r, i) => {
    const pct = Math.max(0, recentPercent(r));
    return `<li class="home-recent-item" data-i="${i}">
      <div class="home-recent-body">
        <div class="home-recent-name">${escapeHTML(r.name || '')}</div>
        <div class="home-recent-meta">${pct}% · ${formatBytes(r.size || 0)} · ${fxRelTime(r.date)}</div>
        <div class="home-recent-bar"><div style="width:${pct}%"></div></div>
      </div>
      <button class="home-recent-del" data-del="${i}" title="기록 삭제" aria-label="기록 삭제">×</button>
    </li>`;
  }).join('');
  listEl.onclick = (e) => {
    const del = e.target.closest('.home-recent-del');
    if (del) {
      e.stopPropagation();
      const r = rest[parseInt(del.getAttribute('data-del'), 10)];
      if (r) deleteRecentItem(r.key);
      return;
    }
    const li = e.target.closest('.home-recent-item');
    if (!li) return;
    const r = rest[parseInt(li.getAttribute('data-i'), 10)];
    if (r) loadRecentFile(r);
  };
}

/* ==========================================================================
   11. v4: 목차 / 자동 스크롤 / 텍스트 정리 / 사용자 글꼴 / 서재 분류 / Gist 동기화
   ========================================================================== */

function v4CurrentFile() {
  if (state.isAndroid && state.androidUri) return { name: state.androidFileName, size: state.androidFileSize, path: state.androidUri };
  if (state.isNative && state.nativePath) return { name: state.nativeFileName, size: state.nativeFileSize, path: state.nativePath };
  if (state.file) return { name: state.file.name, size: state.file.size, path: '' };
  return null;
}

function v4FileSize() {
  const f = v4CurrentFile();
  return f ? (f.size || 0) : 0;
}

// 파일이 새로 열릴 때마다 호출 (안드로이드 / 데스크톱 / 브라우저 공통)
function onReaderFileOpened() {
  stopAutoScroll();
  const btn = document.getElementById('autoscroll-btn');
  if (btn) btn.style.display = '';

  // '나중에 읽기'로 분류한 파일을 열면 분류 해제 (읽는 중으로 전환)
  const f = v4CurrentFile();
  if (f && f.path) {
    const k = fxKey(f.path);
    if (state.settings.fileStatus && state.settings.fileStatus[k] === 'later') {
      delete state.settings.fileStatus[k];
      persistSettingsQuiet();
    }
  }

  setTimeout(startTocScan, 300);
  const banner = document.getElementById('sync-banner');
  if (banner) banner.classList.remove('show');
  if (syncActive()) {
    syncState.checkingKey = syncKeyForCurrent();
    setTimeout(() => { checkSyncProgress(); }, 800);
  }
}

/* ---------------- ① 목차 ---------------- */

const DEFAULT_TOC_PATTERN = String.raw`^[\uFEFF \t　]*(?:(?:제[ \t]*)?\d{1,5}[ \t]*(?:화|장|편|권|부|회|챕터)(?=$|[\s.:·\-–—~\]\)>》〉】」』,(\[<《〈【「『])|[\[<〈《【「『(][ \t]*(?:제[ \t]*)?\d{1,5}[ \t]*(?:화|장|회)?[ \t]*[\]>〉》】」』)]|(?:chapter|chap\.?|ch\.|episode|ep\.)[ \t]*\d{1,5}(?!\d)|#[ \t]*\d{1,5}(?!\d)|(?:프롤로그|에필로그|외전|서장|종장|번외|후기|작가의[ \t]*말|prologue|epilogue)(?=$|[\s.:·\-–—~\]\)>》〉】」』,(\[<《〈【「『0-9]))`;

const tocState = {
  entries: [], scanning: false, error: '', truncated: false, currentIdx: -1, progress: 0,
  raw: null, mode: 'auto', analysis: null, chapterTotal: 0, prefSource: ''
};

function tocSupported() {
  if (state.isAndroid) return !!(window.AndroidBridge && window.AndroidBridge.scanToc);
  if (state.isNative) return !!(window.pywebview && window.pywebview.api && window.pywebview.api.scan_toc);
  return false;
}

/* --- 작품별 목차 설정 기억 (파일 단위 + 같은 작품의 다른 파일) --- */
function tocKeys() {
  const f = v4CurrentFile();
  if (!f || !f.name) return { file: '', series: '' };
  let series = '';
  try { series = window.TocEngine ? window.TocEngine.seriesKey(f.name) : ''; } catch (e) {}
  return { file: `${f.name}|${f.size}`, series: series.length >= 2 ? series : '' };
}

function tocPrefsStore() {
  let s = state.settings.tocPrefs;
  if (!s || typeof s !== 'object') s = state.settings.tocPrefs = {};
  if (!s.files || typeof s.files !== 'object') s.files = {};
  if (!s.series || typeof s.series !== 'object') s.series = {};
  return s;
}

function tocGetPrefs() {
  const k = tocKeys();
  const s = tocPrefsStore();
  const fp = k.file ? s.files[k.file] : null;
  const sp = k.series ? s.series[k.series] : null;
  const out = Object.assign({}, sp || {}, fp || {});
  out.source = fp ? 'file' : (sp ? 'series' : '');
  return out;
}

function tocSavePrefs(patch) {
  const k = tocKeys();
  if (!k.file) return;
  const s = tocPrefsStore();
  const apply = (bucket, key) => {
    if (!key) return;
    const cur = Object.assign({}, bucket[key] || {}, patch);
    Object.keys(cur).forEach((x) => {
      if (cur[x] === null || cur[x] === undefined || cur[x] === '' || cur[x] === false) delete cur[x];
    });
    delete cur.at;
    if (Object.keys(cur).length === 0) {
      delete bucket[key];
      return;
    }
    cur.at = Date.now();
    bucket[key] = cur;
    // 오래된 기록 정리 (각 300개까지)
    const keys = Object.keys(bucket);
    if (keys.length > 300) {
      keys.sort((x, y) => (bucket[x].at || 0) - (bucket[y].at || 0))
        .slice(0, keys.length - 300).forEach((x) => { delete bucket[x]; });
    }
  };
  apply(s.files, k.file);
  apply(s.series, k.series);
  persistSettingsQuiet();
}

function startTocScan() {
  const f = v4CurrentFile();
  tocState.entries = [];
  tocState.raw = null;
  tocState.analysis = null;
  tocState.chapterTotal = 0;
  tocState.currentIdx = -1;
  tocState.error = '';
  tocState.truncated = false;
  tocState.progress = 0;
  const prefs = tocGetPrefs();
  const patInput = document.getElementById('toc-pattern-input');
  if (patInput) patInput.value = prefs.pattern || '';
  if (!f) {
    tocState.scanning = false;
    renderTocList();
    updateCurrentChapter(true);
    return;
  }
  if (!tocSupported()) {
    tocState.scanning = false;
    tocState.error = '이 환경에서는 목차를 지원하지 않습니다.';
    renderTocList();
    return;
  }
  const custom = String(prefs.pattern || '').trim();
  tocState.mode = custom ? 'custom' : (window.TocEngine ? 'auto' : 'legacy');
  const pattern = custom || (tocState.mode === 'auto' ? window.TocEngine.CANDIDATE_PATTERN : DEFAULT_TOC_PATTERN);
  tocState.scanning = true;
  renderTocList();
  updateCurrentChapter(true);
  try {
    if (isRemotePath(currentReaderPath())) {
      lanRemoteToc(pattern);
    } else if (state.isAndroid) {
      window.AndroidBridge.scanToc(state.androidUri, state.encoding || 'utf-8', pattern);
    } else {
      window.pywebview.api.scan_toc(state.nativePath, state.encoding || 'utf-8', pattern);
    }
  } catch (e) {
    tocState.scanning = false;
    tocState.error = '목차를 만들지 못했습니다.';
    renderTocList();
  }
}

window.onTocProgress = function (pct) {
  if (!tocState.scanning) return;
  tocState.progress = pct;
  const st = document.getElementById('toc-status');
  if (st) st.textContent = `목차 찾는 중… ${pct}%`;
};

window.onTocResult = function (entries, truncated) {
  tocState.scanning = false;
  tocState.raw = (entries || [])
    .filter(e => e && typeof e.offset === 'number')
    .map(e => ({ title: String(e.title || '').trim(), offset: e.offset }));
  tocState.truncated = !!truncated;
  tocApplyAnalysis();
};

window.onTocError = function (msg) {
  tocState.scanning = false;
  tocState.error = msg || '목차를 만들지 못했습니다.';
  renderTocList();
};

/** 모아 둔 후보 줄로 목차를 만든다 (형식 바꾸기·작가의 말 표시는 다시 스캔하지 않고 여기서 처리) */
function tocApplyAnalysis() {
  const raw = tocState.raw || [];
  let list = null;
  tocState.analysis = null;
  tocState.prefSource = '';
  if (tocState.mode === 'auto' && window.TocEngine) {
    const prefs = tocGetPrefs();
    const base = { fileSize: v4FileSize() || 0, showNotes: !!prefs.showNotes };
    try {
      let res = window.TocEngine.analyze(raw, base);
      if (prefs.family && prefs.family !== res.family) {
        const fam = res.families.find(x => x.id === prefs.family);
        const best = res.families.find(x => x.id === res.family);
        // 같은 작품의 다른 파일에서 고른 형식은, 이 파일에서도 충분히 나올 때만 따른다
        if (fam && (prefs.source === 'file' || !best || fam.count >= best.count * 0.5)) {
          res = window.TocEngine.analyze(raw, Object.assign({ preferFamily: prefs.family }, base));
          tocState.prefSource = prefs.source;
        }
      } else if (prefs.family) {
        tocState.prefSource = prefs.source;
      }
      tocState.analysis = res;
      list = res.entries;
    } catch (e) {
      console.warn('목차 자동 구분 실패', e);
      list = null;
    }
    if (!list) {
      // 엔진이 실패하면 예전 기본 규칙으로 걸러서라도 보여준다
      const legacy = new RegExp(DEFAULT_TOC_PATTERN, 'i');
      list = raw.filter(e => legacy.test(e.title)).map(e => ({ title: e.title, offset: e.offset, level: 1, kind: 'chapter' }));
    }
  } else {
    list = raw.map(e => ({ title: e.title, offset: e.offset, level: 1, kind: 'chapter' }));
  }

  const out = [];
  let last = -Infinity;
  list.forEach((e) => {
    if (typeof e.offset !== 'number' || e.offset - last < 2) return;
    out.push(Object.assign({}, e, { title: String(e.title || '').trim() }));
    last = e.offset;
  });
  let ci = 0;
  out.forEach((e) => {
    if (e.kind === 'chapter') ci++;
    e.ci = ci;
  });
  tocState.chapterTotal = ci;
  tocState.entries = out;
  tocState.currentIdx = -1;
  renderTocList();
  updateCurrentChapter(true);
}

function tocStatsText(stats) {
  if (!stats) return '';
  const parts = [];
  if (stats.duplicates > 0) parts.push(`중복 제목 ${stats.duplicates}개`);
  if (stats.endMarkers > 0) parts.push(`'끝' 표시 ${stats.endMarkers}개`);
  if (stats.notesHidden > 0) parts.push(`작가의 말 ${stats.notesHidden}개`);
  return parts.length ? `${parts.join(', ')} 정리함` : '';
}

function renderTocAuto() {
  const box = document.getElementById('toc-auto');
  if (!box) return;
  if (!v4CurrentFile() || tocState.scanning || tocState.error || !tocState.raw) {
    box.innerHTML = '';
    box.style.display = 'none';
    return;
  }
  let html = '';
  if (tocState.mode === 'custom') {
    html = `<div class="toc-auto-line">직접 지정한 규칙으로 찾는 중 (이 작품만)</div>
      <button class="toc-chip" data-toc-action="reset">자동 구분으로 되돌리기</button>`;
  } else if (tocState.mode === 'auto' && tocState.analysis) {
    const a = tocState.analysis;
    const prefs = tocGetPrefs();
    const cur = a.families.find(x => x.id === a.family);
    const head = cur ? `<b>${escapeHTML(cur.label)}</b> 형식으로 ${tocState.chapterTotal}화 구분` : '이어지는 화 번호를 찾지 못했습니다';
    const cleaned = tocStatsText(a.stats);
    html += `<div class="toc-auto-line">${head}${cleaned ? ` · <span class="toc-auto-muted">${escapeHTML(cleaned)}</span>` : ''}</div>`;
    // 다른 형식은 어느 정도 개수가 나올 때만 고를 수 있게 (본문 속 '1.' 같은 소수 후보는 숨김)
    const mainCount = cur ? cur.count : 0;
    const choices = a.families.filter(f => f.id === a.family || f.count >= Math.max(5, mainCount * 0.15));
    if (choices.length >= 2 || prefs.family) {
      html += '<div class="toc-chips">';
      html += `<button class="toc-chip${!tocState.prefSource ? ' active' : ''}" data-toc-fam="">자동</button>`;
      choices.forEach((f) => {
        const on = tocState.prefSource && f.id === a.family;
        html += `<button class="toc-chip${on ? ' active' : ''}${f.id === a.family ? ' current' : ''}" data-toc-fam="${escapeHTML(f.id)}">${escapeHTML(f.label)} <span>${f.count}</span></button>`;
      });
      html += '</div>';
    }
    if ((a.stats && a.stats.notesHidden > 0) || prefs.showNotes) {
      html += `<label class="toc-auto-check"><input type="checkbox" id="toc-show-notes"${prefs.showNotes ? ' checked' : ''}> 작가의 말·공지도 목차에 표시</label>`;
    }
    if (tocState.prefSource === 'series') {
      html += '<div class="toc-auto-muted">같은 작품의 다른 파일에서 고른 형식을 따랐습니다.</div>';
    }
  }
  box.innerHTML = html;
  box.style.display = html ? '' : 'none';
}

function tocIndexForOffset(offset) {
  const e = tocState.entries;
  let lo = 0;
  let hi = e.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (e[mid].offset <= offset + 1) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function renderTocList() {
  const list = document.getElementById('toc-list');
  const st = document.getElementById('toc-status');
  if (!list || !st) return;
  const rescan = document.getElementById('toc-rescan-btn');
  if (rescan) rescan.disabled = tocState.scanning || !v4CurrentFile();
  renderTocAuto();

  if (!v4CurrentFile()) {
    st.textContent = '파일을 열면 목차를 자동으로 만듭니다.';
    list.innerHTML = '';
    return;
  }
  if (tocState.scanning) {
    st.textContent = `목차 찾는 중… ${tocState.progress || 0}%`;
    list.innerHTML = '<li class="toc-empty">파일 전체에서 화·장 제목을 찾고 있습니다.</li>';
    return;
  }
  if (tocState.error) {
    st.textContent = '목차 없음';
    list.innerHTML = `<li class="toc-empty">${escapeHTML(tocState.error)}</li>`;
    return;
  }
  const n = tocState.entries.length;
  const extra = n - tocState.chapterTotal;
  st.textContent = n
    ? `${tocState.chapterTotal}화${extra > 0 ? ` + ${extra}` : ''}${tocState.truncated ? ' (앞부분만)' : ''}`
    : '목차 없음';
  if (n === 0) {
    list.innerHTML = '<li class="toc-empty">"1화", "제 3장", "[12]" 같은 제목 줄을 찾지 못했습니다.<br>파일에 화 제목이 없을 수도 있습니다. 형식이 따로 있다면 아래 <b>목차 인식 규칙 직접 지정</b>에 입력해 보세요.</li>';
    return;
  }

  const q = ((document.getElementById('toc-filter') || {}).value || '').trim().toLowerCase();
  let numRe = null;
  if (/^\d+$/.test(q)) numRe = new RegExp(`(^|\\D)0*${q}(\\D|$)`);
  const size = v4FileSize() || 1;
  let html = '';
  let shown = 0;
  tocState.entries.forEach((e, i) => {
    if (q) {
      const t = e.title.toLowerCase();
      if (numRe ? !numRe.test(t) : !t.includes(q)) return;
    }
    shown++;
    const pct = Math.min(100, (e.offset / size) * 100);
    const cls = e.level === 0 ? ' toc-group' : (e.level === 2 ? ' toc-note' : (e.kind !== 'chapter' ? ' toc-special' : ''));
    html += `<li class="toc-item${cls}${i === tocState.currentIdx ? ' current' : ''}" data-i="${i}"><span class="toc-item-title">${escapeHTML(e.title)}</span><span class="toc-item-pct">${pct.toFixed(pct < 10 ? 1 : 0)}%</span></li>`;
  });
  list.innerHTML = shown ? html : `<li class="toc-empty">'${escapeHTML(q)}'와 일치하는 항목이 없습니다.</li>`;
}

function scrollTocToCurrent() {
  const list = document.getElementById('toc-list');
  if (!list) return;
  const cur = list.querySelector('.toc-item.current');
  if (cur) cur.scrollIntoView({ block: 'center' });
}

let lastChapterUpdate = 0;
function updateCurrentChapter(force = false) {
  const btn = document.getElementById('current-chapter');
  if (!btn) return;
  if (!v4CurrentFile() || tocState.entries.length === 0) {
    btn.style.display = 'none';
    tocState.currentIdx = -1;
    return;
  }
  const now = Date.now();
  if (!force && now - lastChapterUpdate < 150) return;
  lastChapterUpdate = now;

  const idx = tocIndexForOffset(state.currentOffset || 0);
  if (idx === tocState.currentIdx && !force) return;
  const list = document.getElementById('toc-list');
  if (list) {
    const old = list.querySelector('.toc-item.current');
    if (old) old.classList.remove('current');
    const nu = list.querySelector(`.toc-item[data-i="${idx}"]`);
    if (nu) nu.classList.add('current');
  }
  tocState.currentIdx = idx;
  if (idx < 0) {
    btn.style.display = 'none';
    return;
  }
  const cur = tocState.entries[idx];
  btn.textContent = cur.kind === 'chapter' && tocState.chapterTotal
    ? `${cur.title}  ·  ${cur.ci}/${tocState.chapterTotal}`
    : cur.title;
  btn.style.display = '';
}

function openTocPanel() {
  setSidebarOpen(true);
  const tab = document.getElementById('toc-tab');
  if (tab) tab.click();
}

function initTocUI() {
  const list = document.getElementById('toc-list');
  if (!list) return;
  list.addEventListener('click', (e) => {
    const li = e.target.closest('.toc-item');
    if (!li) return;
    const entry = tocState.entries[parseInt(li.getAttribute('data-i'), 10)];
    if (!entry) return;
    if (isMobileLayout()) setSidebarOpen(false);
    jumpToOffset(entry.offset);
  });
  const filter = document.getElementById('toc-filter');
  if (filter) filter.addEventListener('input', debounce(renderTocList, 150));
  const rescan = document.getElementById('toc-rescan-btn');
  if (rescan) rescan.addEventListener('click', startTocScan);
  const tab = document.getElementById('toc-tab');
  if (tab) tab.addEventListener('click', () => {
    renderTocList();
    setTimeout(scrollTocToCurrent, 50);
  });
  const chap = document.getElementById('current-chapter');
  if (chap) chap.addEventListener('click', openTocPanel);

  // 예전 버전의 '전체 공통 규칙'은 더 이상 쓰지 않음 (자동 구분이 대신함)
  if (state.settings.tocPattern) {
    state.settings.tocPattern = '';
    persistSettingsQuiet();
  }
  const patInput = document.getElementById('toc-pattern-input');
  const patApply = document.getElementById('toc-pattern-apply');
  if (patApply) patApply.addEventListener('click', () => {
    const val = patInput.value.trim();
    if (val) {
      try {
        new RegExp(val, 'mi');
      } catch (err) {
        showToast('정규식 형식이 올바르지 않습니다.');
        return;
      }
    }
    if (!v4CurrentFile()) {
      showToast('파일을 연 뒤에 적용할 수 있습니다.');
      return;
    }
    tocSavePrefs({ pattern: val || null });
    showToast(val ? '이 작품에 직접 지정한 규칙을 적용했습니다.' : '자동 구분으로 되돌렸습니다.');
    startTocScan();
  });

  const auto = document.getElementById('toc-auto');
  if (auto) {
    auto.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-toc-fam]');
      if (chip) {
        const fam = chip.getAttribute('data-toc-fam') || null;
        tocSavePrefs({ family: fam });
        tocApplyAnalysis();
        const label = fam && window.TocEngine ? (window.TocEngine.FAMILY_LABEL[fam] || fam) : '';
        showToast(fam ? `'${label}' 형식으로 나눴습니다. 이 작품은 다음에도 이렇게 나눕니다.` : '자동 구분으로 되돌렸습니다.');
        return;
      }
      const act = e.target.closest('[data-toc-action="reset"]');
      if (act) {
        tocSavePrefs({ pattern: null, family: null });
        showToast('자동 구분으로 되돌렸습니다.');
        startTocScan();
      }
    });
    auto.addEventListener('change', (e) => {
      if (e.target && e.target.id === 'toc-show-notes') {
        tocSavePrefs({ showNotes: !!e.target.checked });
        tocApplyAnalysis();
      }
    });
  }

  // 인코딩을 바꾸면 제목 글자가 달라지므로 다시 찾기
  DOM.encodingSelect.addEventListener('change', () => {
    if (v4CurrentFile()) setTimeout(startTocScan, 400);
  });
}

/* ---------------- ② 자동 스크롤 ---------------- */

const autoScroll = { active: false, paused: false, raf: 0, last: 0, carry: 0 };

function autoScrollPxPerSec() {
  const lv = Math.max(1, Math.min(20, state.settings.autoScrollSpeed || 5));
  return 6 + lv * 7;
}

function updateAutoScrollUI() {
  const bar = document.getElementById('autoscroll-bar');
  const btn = document.getElementById('autoscroll-btn');
  const tog = document.getElementById('as-toggle');
  const val = document.getElementById('as-speed-val');
  if (bar) {
    bar.classList.toggle('show', autoScroll.active);
    bar.setAttribute('aria-hidden', autoScroll.active ? 'false' : 'true');
  }
  if (btn) btn.classList.toggle('active', autoScroll.active);
  document.body.classList.toggle('autoscrolling', autoScroll.active);
  if (tog) {
    tog.textContent = autoScroll.paused ? '▶' : '⏸';
    tog.setAttribute('aria-label', autoScroll.paused ? '재생' : '일시정지');
  }
  if (val) val.textContent = String(state.settings.autoScrollSpeed || 5);
}

function autoScrollTick(ts) {
  if (!autoScroll.active) return;
  if (!autoScroll.last) autoScroll.last = ts;
  const dt = Math.min(0.1, (ts - autoScroll.last) / 1000);
  autoScroll.last = ts;
  if (!autoScroll.paused) {
    autoScroll.carry += autoScrollPxPerSec() * dt;
    const px = Math.floor(autoScroll.carry);
    if (px >= 1) {
      const vp = DOM.readerViewport;
      const before = vp.scrollTop;
      vp.scrollTop = before + px;
      autoScroll.carry -= px;
      // 파일 끝에 도달하면 자동으로 멈춤
      const lastChunk = state.loadedChunks[state.loadedChunks.length - 1];
      const atEnd = lastChunk && lastChunk.end >= v4FileSize();
      if (atEnd && vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2) {
        autoScroll.paused = true;
        updateAutoScrollUI();
        showToast('마지막까지 읽었습니다.');
      }
    }
  }
  autoScroll.raf = requestAnimationFrame(autoScrollTick);
}

function startAutoScroll() {
  if (!v4CurrentFile()) return;
  autoScroll.active = true;
  autoScroll.paused = false;
  autoScroll.last = 0;
  autoScroll.carry = 0;
  cancelAnimationFrame(autoScroll.raf);
  autoScroll.raf = requestAnimationFrame(autoScrollTick);
  if (isMobileLayout()) setSidebarOpen(false);
  updateAutoScrollUI();
  syncNativeReaderFlags();
}

function stopAutoScroll() {
  if (!autoScroll.active) return;
  autoScroll.active = false;
  cancelAnimationFrame(autoScroll.raf);
  updateAutoScrollUI();
  syncNativeReaderFlags();
}

function toggleAutoScrollPause() {
  autoScroll.paused = !autoScroll.paused;
  autoScroll.last = 0;
  updateAutoScrollUI();
}

function changeAutoScrollSpeed(delta) {
  const cur = state.settings.autoScrollSpeed || 5;
  state.settings.autoScrollSpeed = Math.max(1, Math.min(20, cur + delta));
  persistSettingsQuiet();
  updateAutoScrollUI();
}

function initAutoScrollUI() {
  const bind = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
  };
  bind('autoscroll-btn', () => (autoScroll.active ? stopAutoScroll() : startAutoScroll()));
  bind('as-toggle', toggleAutoScrollPause);
  bind('as-slower', () => changeAutoScrollSpeed(-1));
  bind('as-faster', () => changeAutoScrollSpeed(1));
  bind('as-close', stopAutoScroll);

  // 자동 스크롤 중 본문을 탭하면 일시정지/재생 (페이지 넘김 대신)
  DOM.readerViewport.addEventListener('click', (e) => {
    if (!autoScroll.active) return;
    if (window.getSelection && window.getSelection().toString()) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    toggleAutoScrollPause();
  }, true);

  // 볼륨키: 자동 스크롤 중에는 속도 조절
  const origVolume = window.onVolumeKey;
  window.onVolumeKey = function (direction) {
    if (autoScroll.active) {
      changeAutoScrollSpeed(direction === 'up' ? 1 : -1);
      showToast(`자동 스크롤 속도 ${state.settings.autoScrollSpeed}`);
      return;
    }
    if (origVolume) origVolume(direction);
  };

  // 데스크톱: 탐색기/입력 중이 아닐 때 S 키로 켜기/끄기
  document.addEventListener('keydown', (e) => {
    if (explorerState.open || !v4CurrentFile()) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 's' || e.key === 'S') {
      autoScroll.active ? stopAutoScroll() : startAutoScroll();
    } else if (autoScroll.active && e.key === ' ') {
      e.preventDefault();
      toggleAutoScrollPause();
    }
  });
  updateAutoScrollUI();
}

/* ---------------- ⑤ 텍스트 정리 (표시 전용) ---------------- */

const SENTENCE_END_RE = /[.!?。…~♡♥」』"'”’)\]>》〉】:;다요죠까네군음함됨임]\s*$/;
const BLOCK_START_RE = /^\s*(?:["“'‘「『\[(<《〈【\-—*#=]|\d{1,5}\s*(?:화|장)|제\s*\d)/;

function transformParagraphs(paras) {
  const s = state.settings;
  let out = paras || [];

  if (s.mergeLines) {
    const merged = [];
    let cur = null;
    out.forEach((p) => {
      const t = p.text || '';
      if (!t.trim()) {
        if (cur) { merged.push(cur); cur = null; }
        merged.push({ text: '', offset: p.offset });
        return;
      }
      if (cur && !SENTENCE_END_RE.test(cur.text) && !BLOCK_START_RE.test(t) && cur.text.length < 2000) {
        cur = { text: `${cur.text.replace(/\s+$/, '')} ${t.trim()}`, offset: cur.offset };
      } else {
        if (cur) merged.push(cur);
        cur = { text: t, offset: p.offset };
      }
    });
    if (cur) merged.push(cur);
    out = merged;
  }

  const mode = s.blankLines || 'keep';
  if (mode === 'remove') {
    out = out.filter(p => (p.text || '').trim() !== '');
  } else if (mode === 'collapse') {
    const res = [];
    let prevBlank = false;
    out.forEach((p) => {
      const blank = (p.text || '').trim() === '';
      if (blank && prevBlank) return;
      res.push(p);
      prevBlank = blank;
    });
    out = res;
  }
  return out;
}

function rerenderCurrentPosition() {
  if (v4CurrentFile()) jumpToOffset(state.currentOffset || 0);
}

function initTextCleanupUI() {
  const blank = document.getElementById('blank-line-select');
  const indent = document.getElementById('indent-select');
  const merge = document.getElementById('merge-lines-enable');
  if (blank) blank.addEventListener('change', () => {
    state.settings.blankLines = blank.value;
    persistSettingsQuiet();
    rerenderCurrentPosition();
  });
  if (indent) indent.addEventListener('change', () => {
    state.settings.indent = parseInt(indent.value, 10) || 0;
    persistSettingsQuiet();
    applyV4Settings();
  });
  if (merge) merge.addEventListener('change', () => {
    state.settings.mergeLines = merge.checked;
    persistSettingsQuiet();
    rerenderCurrentPosition();
  });
}

/* ---------------- ⑧ 사용자 글꼴 ---------------- */

const fontState = { fonts: [], registered: new Map(), loading: new Map() };

function fontsSupported() {
  if (state.isAndroid) return !!(window.AndroidBridge && window.AndroidBridge.listFonts);
  if (state.isNative) return !!(window.pywebview && window.pywebview.api && window.pywebview.api.list_fonts);
  return false;
}

function customFontFamily(name) {
  return 'UserFont_' + String(name).replace(/[^A-Za-z0-9가-힣_-]/g, '_');
}

function fontDisplayName(name) {
  return String(name).replace(/\.(ttf|otf|woff2?)$/i, '');
}

async function refreshFontList() {
  if (!fontsSupported()) {
    fontState.fonts = [];
  } else {
    try {
      if (state.isAndroid) fontState.fonts = JSON.parse(window.AndroidBridge.listFonts() || '[]');
      else fontState.fonts = (await window.pywebview.api.list_fonts()) || [];
    } catch (e) {
      fontState.fonts = [];
    }
  }
  renderFontUI();
}

function renderFontUI() {
  const sel = DOM.fontFamilySelect;
  const manage = document.getElementById('font-manage');
  if (manage) manage.style.display = fontsSupported() ? '' : 'none';
  if (sel) {
    Array.from(sel.querySelectorAll('option[data-custom]')).forEach(o => o.remove());
    fontState.fonts.forEach((f) => {
      const o = document.createElement('option');
      o.value = `custom:${f.name}`;
      o.textContent = `📁 ${fontDisplayName(f.name)}`;
      o.setAttribute('data-custom', '1');
      sel.appendChild(o);
    });
    const cur = state.settings.fontFamily || 'serif';
    if (cur.startsWith('custom:') && !fontState.fonts.some(f => `custom:${f.name}` === cur)) {
      state.settings.fontFamily = 'serif';
    }
    sel.value = state.settings.fontFamily || 'serif';
  }
  const list = document.getElementById('font-list');
  if (list) {
    list.innerHTML = fontState.fonts.map((f, i) =>
      `<li><span title="${escapeHTML(f.name)}">${escapeHTML(fontDisplayName(f.name))}</span><button data-del="${i}" title="삭제" aria-label="글꼴 삭제">🗑</button></li>`
    ).join('');
  }
}

async function ensureCustomFontLoaded(name) {
  if (fontState.registered.has(name)) return fontState.registered.get(name);
  if (fontState.loading.has(name)) return fontState.loading.get(name);
  const family = customFontFamily(name);
  const p = (async () => {
    let face = null;
    if (state.isAndroid) {
      const f = fontState.fonts.find(x => x.name === name);
      if (!f || !f.url) throw new Error('글꼴을 찾을 수 없습니다.');
      face = new FontFace(family, `url("${f.url}")`);
    } else if (state.isNative) {
      const r = await window.pywebview.api.load_font(name);
      if (!r || r.error) throw new Error((r && r.error) || '글꼴을 읽을 수 없습니다.');
      const bin = atob(r.b64);
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      face = new FontFace(family, buf.buffer);
    } else {
      throw new Error('지원하지 않는 환경입니다.');
    }
    await face.load();
    document.fonts.add(face);
    fontState.registered.set(name, family);
    return family;
  })();
  fontState.loading.set(name, p);
  try {
    return await p;
  } finally {
    fontState.loading.delete(name);
  }
}

// applySettingsToUI 에서 호출: 사용자 글꼴이면 불러와서 적용
function applyCustomFontIfNeeded() {
  const ff = state.settings.fontFamily || '';
  if (!ff.startsWith('custom:')) return;
  const name = ff.slice(7);
  const fallback = "'Noto Serif KR', 'Lora', Georgia, serif";
  const fam = fontState.registered.get(name);
  if (fam) {
    DOM.readerContainer.style.fontFamily = `'${fam}', ${fallback}`;
    return;
  }
  DOM.readerContainer.style.fontFamily = fallback;
  ensureCustomFontLoaded(name).then((family) => {
    if (state.settings.fontFamily === ff) DOM.readerContainer.style.fontFamily = `'${family}', ${fallback}`;
  }).catch((e) => {
    showToast(`글꼴을 불러오지 못했습니다: ${e.message || e}`);
  });
}

async function addFontFile() {
  if (state.isAndroid) {
    window.AndroidBridge.importFont();
    return;
  }
  if (state.isNative) {
    try {
      const r = await window.pywebview.api.import_font();
      if (!r) return;
      if (r.error) { showToast(r.error); return; }
      await onFontAdded(r.name);
    } catch (e) {
      showToast('글꼴을 추가하지 못했습니다.');
    }
  }
}

async function onFontAdded(name) {
  await refreshFontList();
  state.settings.fontFamily = `custom:${name}`;
  saveSettingsToStorage();
  showToast(`'${fontDisplayName(name)}' 글꼴을 추가했습니다.`);
}

window.onFontImported = function (obj) {
  if (obj && obj.name) onFontAdded(obj.name);
};
window.onFontImportError = function (msg) {
  showToast(msg || '글꼴을 추가하지 못했습니다.');
};

function initFontUI() {
  const add = document.getElementById('font-add-btn');
  if (add) add.addEventListener('click', addFontFile);
  const list = document.getElementById('font-list');
  if (list) list.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-del]');
    if (!b) return;
    const f = fontState.fonts[parseInt(b.getAttribute('data-del'), 10)];
    if (!f) return;
    if (!confirm(`'${fontDisplayName(f.name)}' 글꼴을 삭제할까요?`)) return;
    try {
      if (state.isAndroid) window.AndroidBridge.deleteFont(f.name);
      else if (state.isNative) await window.pywebview.api.delete_font(f.name);
    } catch (err) {}
    fontState.registered.delete(f.name);
    if (state.settings.fontFamily === `custom:${f.name}`) {
      state.settings.fontFamily = 'serif';
      saveSettingsToStorage();
    }
    await refreshFontList();
  });
}

/* ---------------- ⑪ 서재 분류 ---------------- */

function getFileStatus(path, name, size, lookup) {
  const manual = path && state.settings.fileStatus ? state.settings.fileStatus[fxKey(path)] : null;
  if (manual) return manual;
  const pct = recentPercent((lookup || buildRecentLookup())(path, name, size));
  if (pct >= 99) return 'done';
  if (pct >= 0) return 'reading';
  return 'unread';
}

function setFileStatus(path, status) {
  if (!path) return;
  if (!state.settings.fileStatus) state.settings.fileStatus = {};
  const k = fxKey(path);
  if (status) state.settings.fileStatus[k] = status;
  else delete state.settings.fileStatus[k];
  persistSettingsQuiet();
}

function statusBadgeHtml(path, name, size, lookup) {
  const st = getFileStatus(path, name, size, lookup);
  if (st === 'done') return '<span class="fx-badge done">완독</span>';
  if (st === 'later') return '<span class="fx-badge later">나중에</span>';
  if (st === 'reading') return progressBadgeHtml(lookup(path, name, size));
  return '';
}

const fxSheet = { target: null, fromLibrary: false };

function openFileSheet(file, fromLibrary) {
  const sheet = document.getElementById('fx-sheet');
  if (!sheet || !file) return;
  fxSheet.target = file;
  fxSheet.fromLibrary = fromLibrary;
  document.getElementById('fx-sheet-title').textContent = file.name;
  const st = getFileStatus(file.path, file.name, file.size, buildRecentLookup());
  sheet.querySelector('[data-act="later"]').style.display = st === 'later' ? 'none' : '';
  sheet.querySelector('[data-act="done"]').style.display = st === 'done' ? 'none' : '';
  sheet.querySelector('[data-act="clear"]').style.display = (state.settings.fileStatus || {})[fxKey(file.path)] ? '' : 'none';
  sheet.querySelector('[data-act="folder"]').style.display = fromLibrary ? '' : 'none';
  sheet.classList.add('show');
  sheet.setAttribute('aria-hidden', 'false');
}

function closeFileSheet() {
  const sheet = document.getElementById('fx-sheet');
  if (sheet) {
    sheet.classList.remove('show');
    sheet.setAttribute('aria-hidden', 'true');
  }
  fxSheet.target = null;
}

function refreshExplorerLists() {
  if (!explorerState.open) return;
  if (explorerState.tab === 'library') renderLibraryList();
  else if (explorerState.tab === 'devices') renderDevicesView();
  else renderFolderList();
}

function initClassificationUI() {
  const sheet = document.getElementById('fx-sheet');
  if (sheet) sheet.addEventListener('click', (e) => {
    if (e.target === sheet) { closeFileSheet(); return; }
    const b = e.target.closest('.fx-sheet-btn');
    if (!b) return;
    const f = fxSheet.target;
    const act = b.getAttribute('data-act');
    closeFileSheet();
    if (!f || act === 'cancel') return;
    if (act === 'open') fxOpenFile(f.path, f.name);
    else if (act === 'later') { setFileStatus(f.path, 'later'); showToast('나중에 읽기로 분류했습니다.'); refreshExplorerLists(); }
    else if (act === 'done') { setFileStatus(f.path, 'done'); showToast('완독으로 표시했습니다.'); refreshExplorerLists(); }
    else if (act === 'clear') { setFileStatus(f.path, null); showToast('분류를 해제했습니다.'); refreshExplorerLists(); }
    else if (act === 'folder') {
      switchExplorerTab('folder');
      navigateExplorer(f.dir || fxDirname(f.path));
    }
    else if (act === 'send') shelfSendWithUI(f);
  });

  // 폴더 보기에서도 파일을 길게 누르면 분류 메뉴
  if (FX.list) FX.list.addEventListener('contextmenu', (e) => {
    const li = e.target.closest('.fx-row.file');
    if (!li) return;
    e.preventDefault();
    const row = explorerState.rows[parseInt(li.getAttribute('data-i'), 10)];
    if (!row || fxExt(row.name) === 'zip') return;
    const item = explorerState.rawItems.find(it => it.name === row.name) || {};
    openFileSheet({ path: row.path, name: row.name, size: item.size || 0 }, false);
  });

  const hideDone = document.getElementById('fx-hide-done');
  if (hideDone) {
    hideDone.checked = !!state.settings.hideDone;
    hideDone.addEventListener('change', () => {
      state.settings.hideDone = hideDone.checked;
      persistSettingsQuiet();
      renderLibraryList();
    });
  }
}

/* ---------------- ⑫ Gist 동기화 ---------------- */

const GIST_FILE = 'large-text-viewer-progress.json';
const GIST_DESC = 'Large Text Viewer 읽기 진행도 (자동 관리)';
const SYNC_MIN_INTERVAL = 5000;        // 읽기를 멈추면 몇 초 안에 올라가도록
const SYNC_MIN_INTERVAL_AUTO = 20000;  // 자동 스크롤 중에는 위치가 계속 바뀌므로 덜 자주
const syncState = { lastUpload: 0, timer: null, busy: false, again: false, lastInfo: '', checkingKey: '', lastCheck: 0, dismissed: {}, uploaded: {} };

function fxTime(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function syncKeyForCurrent() {
  const f = v4CurrentFile();
  if (!f || !f.name) return '';
  return `${f.name}|${f.size}`;
}

function deviceLabel() {
  return state.isAndroid ? '휴대폰' : (state.isNative ? 'PC' : '브라우저');
}

/* --- 파일 이름이 달라도 같은 책 알아보기 ---
 * 본문 지문(fp): 앞쪽·뒤쪽 본문에서 글자·숫자만 남겨 만든 값. 이름·인코딩·띄어쓰기·줄바꿈이 달라도 같은 값
 * 읽던 문장(anchor): 읽는 위치의 본문 40글자. 파일 크기가 다르면(인코딩 차이 등) 이 문장을 찾아 위치를 맞춤 */
function syncNorm(t) {
  return String(t || '').toLowerCase().replace(/[^0-9a-z\u3131-\u318e\uac00-\ud7a3\u4e00-\u9fff]+/g, '');
}

function syncHash(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

async function syncFingerprint() {
  const key = syncKeyForCurrent();
  const f = v4CurrentFile();
  if (!key || !f) return '';
  if (syncState.fp && syncState.fp.key === key) return syncState.fp.value;
  const size = f.size || 0;
  const head = await loadTextChunk(0, 24);
  if (!head || syncKeyForCurrent() !== key) return '';
  let headN = syncNorm(head.paragraphs.map(p => p.text).join(''));
  let tailN = headN;
  if (size > 48 * 1024) {
    const tail = await loadTextChunk(Math.max(0, size - 24 * 1024), 28);
    if (!tail || syncKeyForCurrent() !== key) return '';
    tailN = syncNorm(tail.paragraphs.map(p => p.text).join(''));
  }
  if (headN.length < 200) return ''; // 본문이 너무 짧으면 지문을 만들지 않음
  const value = `c:${syncHash(`${headN.slice(0, 2000)}|${tailN.slice(-2000)}`)}`;
  syncState.fp = { key, value };
  return value;
}

/** 화면에 그려진 문단에서 읽는 위치의 본문 40글자 */
function syncAnchorAt(offset) {
  if (!DOM.readerContainer) return '';
  const paras = DOM.readerContainer.getElementsByClassName('reader-para');
  let i = 0;
  while (i < paras.length && parseInt(paras[i].getAttribute('data-offset'), 10) < offset) i++;
  let out = '';
  for (; i < paras.length && out.length < 40; i++) out += syncNorm(paras[i].textContent);
  return out.length >= 12 ? out.slice(0, 40) : '';
}

function syncEstimate(entry, localSize) {
  if (entry.size) return Math.round((parseInt(entry.offset, 10) || 0) / entry.size * localSize);
  return Math.round(((entry.percent || 0) / 100) * localSize);
}

/** 이 파일에서 읽던 문장을 찾아 바이트 위치를 돌려줌 (못 찾으면 null) */
async function syncLocateAnchor(anchor, estimate, size) {
  if (!anchor || anchor.length < 12 || !size) return null;
  const key = syncKeyForCurrent();
  const span = Math.min(1024 * 1024, Math.max(160 * 1024, Math.round(size * 0.05)));
  const start = Math.max(0, estimate - span);
  const end = Math.min(size, estimate + span);
  const chunk = await loadTextChunk(start, Math.ceil((end - start) / 1024) + 2);
  if (!chunk || syncKeyForCurrent() !== key) return null;
  let norm = '';
  const markPos = [];
  const markOff = [];
  chunk.paragraphs.forEach((p) => {
    const n = syncNorm(p.text);
    if (!n) return;
    markPos.push(norm.length);
    markOff.push(p.offset);
    norm += n;
  });
  let best = null;
  let idx = norm.indexOf(anchor);
  while (idx >= 0) {
    let lo = 0;
    let hi = markPos.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (markPos[mid] <= idx) lo = mid; else hi = mid - 1;
    }
    const off = markOff[lo];
    if (best === null || Math.abs(off - estimate) < Math.abs(best - estimate)) best = off;
    idx = norm.indexOf(anchor, idx + 1);
  }
  return best;
}

/* --- 직접 연결 / 연결 기록 --- */
function syncLinksStore() {
  if (!state.settings.syncLinks || typeof state.settings.syncLinks !== 'object') state.settings.syncLinks = {};
  return state.settings.syncLinks;
}

function syncGetLink(fp, nameKey) {
  const s = syncLinksStore();
  return (fp && s[fp]) || (nameKey && s[nameKey]) || null;
}

function syncSetLink(fp, nameKey, entry, remoteKey) {
  const s = syncLinksStore();
  const keys = [...new Set([remoteKey, entry.name && entry.size ? `${entry.name}|${entry.size}` : '', entry.fp].filter(Boolean))];
  const v = { keys, name: entry.name || '', at: Date.now() };
  if (fp) s[fp] = v;
  if (nameKey) s[nameKey] = v;
  const all = Object.keys(s);
  if (all.length > 400) {
    all.sort((a, b) => (s[a].at || 0) - (s[b].at || 0)).slice(0, all.length - 400).forEach((k) => { delete s[k]; });
  }
  persistSettingsQuiet();
}

function syncClearLink(fp, nameKey) {
  const s = syncLinksStore();
  if (fp) delete s[fp];
  if (nameKey) delete s[nameKey];
  persistSettingsQuiet();
}

function syncEntryId(key, e) {
  return e.fp || (e.name && e.size ? `${e.name}|${e.size}` : key);
}

function syncRefusedList(localId) {
  const s = state.settings.syncLinkNo;
  return (s && typeof s === 'object' && Array.isArray(s[localId])) ? s[localId] : [];
}

function syncAddRefused(localId, id) {
  if (!state.settings.syncLinkNo || typeof state.settings.syncLinkNo !== 'object') state.settings.syncLinkNo = {};
  const list = syncRefusedList(localId).filter(x => x !== id);
  list.push(id);
  state.settings.syncLinkNo[localId] = list.slice(-20);
  persistSettingsQuiet();
}

function syncShortName(name) {
  const n = String(name || '').replace(/\.(txt|epub|zip)$/i, '');
  return n.length > 28 ? `${n.slice(0, 27)}…` : n;
}

function syncNameSimilarity(a, b) {
  const key = (n) => {
    let k = '';
    try { k = window.TocEngine ? window.TocEngine.seriesKey(n) : ''; } catch (e) {}
    return syncNorm(k || String(n || '').replace(/\.[^.]+$/, ''));
  };
  const x = key(a);
  const y = key(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (t) => {
    const m = new Map();
    for (let i = 0; i < t.length - 1; i++) {
      const g = t.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let inter = 0;
  gx.forEach((c, g) => { inter += Math.min(c, gy.get(g) || 0); });
  const total = Math.max(1, x.length - 1 + y.length - 1);
  return (2 * inter) / total;
}

/** 이름에 '1-500', '501~1000' 같은 화 범위가 있고 서로 겹치지 않으면 다른 권으로 봄 */
function syncRangesConflict(a, b) {
  const r = (n) => {
    const m = String(n || '').match(/(\d{1,5})\s*[-~]\s*(\d{1,5})/);
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : null;
  };
  const x = r(a);
  const y = r(b);
  if (!x || !y) return false;
  return x[1] < y[0] || y[1] < x[0];
}

/**
 * Gist 기록에서 이 파일의 기록 찾기
 * 1) 본문 지문 / 이름 / 직접 연결한 기록  2) 이름이 비슷하거나 크기가 같은 기록은 읽던 문장으로 확인해 자동 연결
 * 3) 확인할 수 없으면 '같은 작품인가요?' 제안
 */
async function syncFindRemote(all, fp, nameKey, f) {
  const hits = [];
  const add = (k, how) => {
    const e = all[k];
    if (e && e.offset !== undefined) hits.push({ key: k, entry: e, how });
  };
  if (fp) add(fp, 'same');
  add(nameKey, 'same');
  const link = syncGetLink(fp, nameKey);
  if (link) (link.keys || []).forEach(k => add(k, 'linked'));
  if (fp) Object.keys(all).forEach((k) => { if (all[k] && all[k].fp === fp) add(k, 'same'); });
  if (hits.length) {
    hits.sort((a, b) => (b.entry.timestamp || 0) - (a.entry.timestamp || 0));
    return { hit: hits[0] };
  }

  const localId = fp || nameKey;
  const refused = syncRefusedList(localId);
  const seen = new Set();
  const cands = [];
  Object.keys(all).forEach((k) => {
    const e = all[k];
    if (!e || e.offset === undefined || !e.name) return;
    const id = syncEntryId(k, e);
    if (seen.has(id)) return;
    seen.add(id);
    if (refused.includes(id) || syncRangesConflict(f.name, e.name)) return;
    const sim = syncNameSimilarity(f.name, e.name);
    const sameSize = !!e.size && e.size === f.size && f.size > 100 * 1024;
    if (sameSize || sim >= 0.6) cands.push({ key: k, entry: e, id, score: (sameSize ? 1.5 : 0) + sim });
  });
  cands.sort((a, b) => b.score - a.score || (b.entry.timestamp || 0) - (a.entry.timestamp || 0));

  let suggest = null;
  for (const c of cands.slice(0, 3)) {
    const anchor = c.entry.anchor || '';
    if (anchor.length >= 24) {
      const off = await syncLocateAnchor(anchor, syncEstimate(c.entry, f.size), f.size);
      if (syncKeyForCurrent() !== nameKey) return {};
      if (off !== null) {
        syncSetLink(fp, nameKey, c.entry, c.key);
        return { hit: Object.assign({}, c, { how: 'auto', mapped: off }) };
      }
      continue; // 읽던 문장이 이 파일에 없음 → 다른 책 (예: 다른 권)
    }
    if (!suggest) suggest = c; // 예전 버전 기록이라 확인할 문장이 없으면 물어봄
  }
  return suggest ? { suggest } : {};
}

function setSyncStatus(text) {
  syncState.lastInfo = text;
  const el = document.getElementById('sync-status');
  if (el) el.textContent = text;
}

async function gistApi(method, path, body) {
  const token = (state.settings.syncGistToken || '').trim();
  if (!token) throw new Error('토큰이 없습니다');
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`https://api.github.com${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  if (res.status === 401 || res.status === 403) throw new Error('토큰이 올바르지 않거나 gist 권한이 없습니다');
  if (!res.ok) {
    const err = new Error(`GitHub 오류 ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

async function gistEnsureId() {
  if (state.settings.syncGistId) return state.settings.syncGistId;
  const list = await gistApi('GET', '/gists?per_page=100');
  const found = (list || []).find(g => g.files && g.files[GIST_FILE]);
  let id;
  if (found) {
    id = found.id;
  } else {
    const created = await gistApi('POST', '/gists', { description: GIST_DESC, public: false, files: { [GIST_FILE]: { content: '{}' } } });
    id = created.id;
  }
  state.settings.syncGistId = id;
  persistSettingsQuiet();
  return id;
}

async function gistReadAll(retry = true) {
  const id = await gistEnsureId();
  let g;
  try {
    g = await gistApi('GET', `/gists/${id}`);
  } catch (e) {
    if (e.status === 404 && retry) {
      state.settings.syncGistId = '';
      return gistReadAll(false);
    }
    throw e;
  }
  const f = g.files && g.files[GIST_FILE];
  if (!f) return {};
  let content = f.content;
  if (f.truncated && f.raw_url) content = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
  try {
    return JSON.parse(content || '{}') || {};
  } catch (e) {
    return {};
  }
}

async function gistWriteEntries(keys, entry) {
  const all = await gistReadAll();
  let changed = false;
  keys.forEach((key) => {
    const prev = all[key];
    if (prev && prev.timestamp > entry.timestamp) return;
    all[key] = entry;
    changed = true;
  });
  if (!changed) return all;
  // 최근 600개 기록만 유지 (책 하나에 열쇠가 2~3개)
  const list = Object.keys(all);
  if (list.length > 600) {
    list.sort((a, b) => (all[b].timestamp || 0) - (all[a].timestamp || 0)).slice(600).forEach(k => delete all[k]);
  }
  await gistApi('PATCH', `/gists/${state.settings.syncGistId}`, { files: { [GIST_FILE]: { content: JSON.stringify(all) } } });
  return all;
}

function syncActive() {
  const s = state.settings;
  if (!s.syncEnable) return false;
  if ((s.syncProvider || 'gist') === 'gist') return !!(s.syncGistToken || '').trim();
  return !!s.syncServerUrl;
}

function currentRecentRecord() {
  return getRecentFilesList().find(r => r && r.key === state.fileKey) || null;
}

function currentSyncEntry(fp) {
  const f = v4CurrentFile();
  if (!f) return null;
  const rec = currentRecentRecord();
  const readAt = rec && rec.readAt ? rec.readAt : 0;
  if (!readAt) return null; // 아직 읽은 적 없음 (열기만 함) → 올리지 않음
  const offset = rec && typeof rec.offset === 'number' ? rec.offset : (state.currentOffset || 0);
  const entry = {
    name: f.name,
    size: f.size,
    offset,
    percent: f.size ? Math.round((offset / f.size) * 1000) / 10 : 0,
    encoding: state.encoding || '',
    device: deviceLabel(),
    timestamp: readAt
  };
  if (fp) entry.fp = fp;
  const anchor = syncAnchorAt(offset);
  if (anchor) entry.anchor = anchor;
  return entry;
}

/** 이 파일의 기록을 쓸 열쇠들: 본문 지문, 이름|크기(예전 버전 호환), 직접 연결한 다른 기기 기록 */
function syncWriteKeys(fp) {
  const nameKey = syncKeyForCurrent();
  const keys = new Set([fp, nameKey].filter(Boolean));
  const link = syncGetLink(fp, nameKey);
  if (link) (link.keys || []).forEach(k => keys.add(k));
  return [...keys];
}

// 진행도 업로드 (Gist 는 20초에 한 번으로 제한)
async function syncUploadProgress(force = false) {
  if (!syncActive()) return;
  const key = syncKeyForCurrent();
  if (!key) return;
  const s = state.settings;

  // 파일을 연 직후 다른 기기 위치를 확인하는 동안에는 올리지 않고, 확인이 끝난 뒤 다시 올림
  if (syncState.checkingKey === key) {
    syncState.again = true;
    return;
  }

  if ((s.syncProvider || 'gist') === 'server') {
    const entry = currentSyncEntry();
    if (!entry) return;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (s.syncApiKey) headers.Authorization = `Bearer ${s.syncApiKey}`;
      await fetch(s.syncServerUrl, { method: 'POST', headers, body: JSON.stringify({ fileKey: key, fileName: entry.name, fileSize: entry.size, offset: entry.offset, timestamp: entry.timestamp }) });
    } catch (e) {
      console.warn('Failed to upload sync progress', e);
    }
    return;
  }

  const interval = (typeof autoScroll !== 'undefined' && autoScroll.active) ? SYNC_MIN_INTERVAL_AUTO : SYNC_MIN_INTERVAL;
  const wait = interval - (Date.now() - syncState.lastUpload);
  if (!force && wait > 0) {
    if (!syncState.timer) syncState.timer = setTimeout(() => { syncState.timer = null; syncUploadProgress(true); }, wait);
    return;
  }
  if (syncState.busy) {
    syncState.again = true; // 지금 올리는 중이면 끝난 뒤 최신 위치로 한 번 더
    return;
  }
  syncState.busy = true;
  syncState.lastUpload = Date.now();
  try {
    const curKey = syncKeyForCurrent();
    let fp = '';
    try { fp = await syncFingerprint(); } catch (e) {}
    if (syncKeyForCurrent() !== curKey) return; // 지문 만드는 사이 다른 파일을 연 경우
    const entry = currentSyncEntry(fp);
    if (entry && curKey && entry.timestamp > (syncState.uploaded[curKey] || 0)) {
      const keys = syncWriteKeys(fp);
      const all = await gistWriteEntries(keys, entry);
      syncState.uploaded[curKey] = entry.timestamp;
      const mine = all[keys[0]];
      setSyncStatus(mine && mine.timestamp > entry.timestamp
        ? `다른 기기 기록이 더 최신 · ${fxTime(Date.now())}`
        : `올림 ${entry.percent}% · ${fxTime(Date.now())}`);
      setTimeout(shelfMaybeAutoUpload, 1000);
    }
  } catch (e) {
    setSyncStatus(`동기화 실패: ${e.message}`);
  } finally {
    syncState.busy = false;
    if (syncState.again) {
      syncState.again = false;
      setTimeout(() => syncUploadProgress(true), 200);
    }
  }
}

// 다른 기기에서 더 최근에 읽은 위치가 있으면 이동 제안
/** 결과: 'banner' 이동 제안 / 'suggest' 연결 제안 / 'same' 같은 위치 / 'older' 이 기기가 더 최신 / 'none' 기록 없음 / 'error' */
async function checkSyncProgress() {
  if (!syncActive()) return 'none';
  const key = syncKeyForCurrent();
  if (!key) return 'none';
  const s = state.settings;
  syncState.lastCheck = Date.now();
  syncState.checkingKey = key;
  let remote = null;
  let hit = null;
  let fp = '';
  try {
    if ((s.syncProvider || 'gist') === 'server') {
      const headers = {};
      if (s.syncApiKey) headers.Authorization = `Bearer ${s.syncApiKey}`;
      const url = new URL(s.syncServerUrl);
      url.searchParams.append('fileKey', key);
      const res = await fetch(url.toString(), { headers });
      if (res.ok) remote = await res.json();
    } else {
      const all = await gistReadAll();
      try { fp = await syncFingerprint(); } catch (e) {}
      if (syncKeyForCurrent() !== key) return 'none';
      const f = v4CurrentFile();
      const found = await syncFindRemote(all, fp, key, f);
      setSyncStatus(`확인 ${fxTime(Date.now())} · ${Object.keys(all).length}개 기록`);
      if (found.suggest) {
        if (syncKeyForCurrent() === key) showSyncLinkPrompt(key, fp, found.suggest);
        return 'suggest';
      }
      hit = found.hit || null;
      remote = hit ? hit.entry : null;
    }
  } catch (e) {
    setSyncStatus(`동기화 실패: ${e.message}`);
    return 'error';
  } finally {
    if (syncState.checkingKey === key) syncState.checkingKey = '';
    if (syncState.again && !syncState.busy) {
      syncState.again = false;
      setTimeout(() => syncUploadProgress(true), 200);
    }
  }
  if (!remote || remote.offset === undefined) return 'none';
  if (syncKeyForCurrent() !== key) return 'none'; // 그 사이 다른 파일을 연 경우

  const f = v4CurrentFile();
  const remoteTime = remote.timestamp || 0;
  const rec = currentRecentRecord();
  const localTime = rec && rec.readAt ? rec.readAt : 0;
  if (remoteTime <= localTime) return 'older';

  // 같은 파일(크기까지 같음)이면 위치 그대로, 아니면 읽던 문장을 찾아 위치를 맞춤
  let remoteOffset = parseInt(remote.offset, 10) || 0;
  let approx = false;
  const isGist = (s.syncProvider || 'gist') === 'gist';
  const sameBytes = !isGist || (remote.size === f.size && (!remote.fp || !fp || remote.fp === fp));
  if (hit && hit.mapped !== undefined) {
    remoteOffset = hit.mapped;
  } else if (!sameBytes) {
    const est = syncEstimate(remote, f.size);
    let off = null;
    if (remote.anchor) off = await syncLocateAnchor(remote.anchor, est, f.size);
    if (syncKeyForCurrent() !== key) return 'none';
    if (off === null) approx = true;
    remoteOffset = off === null ? est : off;
  }

  if (Math.abs(remoteOffset - (state.currentOffset || 0)) <= 200) return 'same';
  if (syncState.dismissed[key] === remoteTime) return 'older';

  const otherName = remote.name && remote.name !== f.name ? remote.name : '';
  if (state.settings.syncAutoJump !== false) {
    const before = state.currentOffset || 0;
    await jumpToOffset(remoteOffset);
    if (syncKeyForCurrent() !== key) return 'none';
    showSyncBanner(key, remote, remoteOffset, remoteTime, { otherName, approx, jumpedFrom: before });
    return 'jumped';
  }
  showSyncBanner(key, remote, remoteOffset, remoteTime, { otherName, approx });
  return 'banner';
}

/** 이름이 비슷한 다른 기기 기록이 있지만 같은 책인지 확인할 수 없을 때 */
function showSyncLinkPrompt(key, fp, cand) {
  let banner = document.getElementById('sync-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'sync-banner';
    banner.className = 'sync-banner';
    document.body.appendChild(banner);
  }
  const e = cand.entry;
  const who = e.device && e.device !== deviceLabel() ? e.device : '다른 기기';
  const pct = typeof e.percent === 'number' ? `${e.percent}%` : '';
  banner.innerHTML = `<div class="sync-banner-text">🔗 <b>${escapeHTML(who)}</b>에서 읽은 파일이 지금 파일과 같은 작품인가요?<div class="sync-banner-sub">「${escapeHTML(syncShortName(e.name))}」${pct ? ` · ${pct}` : ''} · ${fxRelTime(e.timestamp || 0)}</div></div>
    <div class="sync-banner-actions"><button class="sync-go">연결</button><button class="sync-no">아니요</button></div>`;
  banner.classList.add('show');
  clearTimeout(banner._t);
  banner._t = setTimeout(() => banner.classList.remove('show'), 20000);
  banner.querySelector('.sync-go').onclick = async () => {
    banner.classList.remove('show');
    if (syncKeyForCurrent() !== key) return;
    syncSetLink(fp, key, e, cand.key);
    syncState.dismissed = {};
    const r = await checkSyncProgress();
    if (r !== 'banner' && r !== 'jumped') showToast(r === 'older' || r === 'same' ? '연결했습니다. 이 기기 위치가 최신이라 그대로 둡니다.' : '연결했습니다.');
    syncUploadProgress(true);
  };
  banner.querySelector('.sync-no').onclick = () => {
    syncAddRefused(fp || key, cand.id);
    banner.classList.remove('show');
  };
}

function showSyncBanner(key, remote, remoteOffset, remoteTime, opts = {}) {
  let banner = document.getElementById('sync-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'sync-banner';
    banner.className = 'sync-banner';
    document.body.appendChild(banner);
  }
  const f = v4CurrentFile();
  const pct = f && f.size ? ((remoteOffset / f.size) * 100).toFixed(1) : '?';
  const sameDevice = !!remote.device && remote.device === deviceLabel();
  const who = sameDevice ? (opts.otherName ? '이 기기의 다른 파일' : '이 기기') : (remote.device || '다른 기기');
  const icon = who === '휴대폰' ? '📱' : (who === 'PC' ? '💻' : '🔄');
  let chap = '';
  if (tocState.entries.length) {
    const i = tocIndexForOffset(remoteOffset);
    if (i >= 0) chap = ` (${tocState.entries[i].title})`;
  }
  const named = opts.otherName ? `<div class="sync-banner-sub">이름이 다른 파일: 「${escapeHTML(syncShortName(opts.otherName))}」</div>` : '';
  const about = opts.approx ? '약 ' : '';
  clearTimeout(banner._t);
  banner.classList.add('show');
  if (typeof opts.jumpedFrom === 'number') {
    // 이미 이동함: 되돌리기만 제공
    const back = opts.jumpedFrom;
    banner.innerHTML = `<div class="sync-banner-text">${icon} <b>${escapeHTML(who)}</b>에서 읽던 <b>${about}${pct}%</b>${escapeHTML(chap)}로 이동했어요 · ${fxRelTime(remoteTime)}${named}</div>
      <div class="sync-banner-actions"><button class="sync-no">되돌리기</button><button class="sync-go">확인</button></div>`;
    banner._t = setTimeout(() => banner.classList.remove('show'), 15000);
    banner.querySelector('.sync-go').onclick = () => banner.classList.remove('show');
    banner.querySelector('.sync-no').onclick = async () => {
      banner.classList.remove('show');
      syncState.dismissed[key] = remoteTime;
      if (syncKeyForCurrent() !== key) return;
      await jumpToOffset(back);
      showToast('이 기기에서 읽던 곳으로 되돌렸습니다.');
    };
    return;
  }
  banner.innerHTML = `<div class="sync-banner-text">${icon} <b>${escapeHTML(who)}</b>에서 <b>${about}${pct}%</b>${escapeHTML(chap)}까지 읽었어요 · ${fxRelTime(remoteTime)}${named}</div>
    <div class="sync-banner-actions"><button class="sync-go">이동</button><button class="sync-no">무시</button></div>`;
  banner._t = setTimeout(() => banner.classList.remove('show'), 20000);
  banner.querySelector('.sync-go').onclick = async () => {
    banner.classList.remove('show');
    if (syncKeyForCurrent() !== key) return;
    await jumpToOffset(remoteOffset);
    showToast('동기화된 위치로 이동했습니다.');
  };
  banner.querySelector('.sync-no').onclick = () => {
    syncState.dismissed[key] = remoteTime;
    banner.classList.remove('show');
  };
}

/** 설정 → '다른 기기 기록과 연결': Gist 에 있는 기록 중 하나를 골라 지금 파일과 연결 */
async function openSyncLinkSheet() {
  const f = v4CurrentFile();
  if (!f) { showToast('먼저 파일을 열어 주세요.'); return; }
  if (!syncActive() || (state.settings.syncProvider || 'gist') !== 'gist') { showToast('Gist 동기화를 켠 뒤 사용할 수 있습니다.'); return; }
  const key = syncKeyForCurrent();
  setSyncStatus('기록 불러오는 중…');
  let all;
  let fp = '';
  try {
    all = await gistReadAll();
    fp = await syncFingerprint();
  } catch (e) {
    setSyncStatus(`동기화 실패: ${e.message}`);
    return;
  }
  if (syncKeyForCurrent() !== key) return;
  setSyncStatus(`확인 ${fxTime(Date.now())} · ${Object.keys(all).length}개 기록`);
  const link = syncGetLink(fp, key);
  const own = new Set([key, fp].filter(Boolean));
  const seen = new Set();
  const items = [];
  Object.keys(all)
    .sort((a, b) => (all[b].timestamp || 0) - (all[a].timestamp || 0))
    .forEach((k) => {
      const e = all[k];
      if (!e || e.offset === undefined || !e.name) return;
      if (own.has(k) || (fp && e.fp === fp)) return; // 지금 파일 자신의 기록
      const id = syncEntryId(k, e);
      if (seen.has(id)) return;
      seen.add(id);
      items.push({ key: k, entry: e, id, linked: !!(link && (link.keys || []).includes(k)) });
    });

  let sheet = document.getElementById('sync-link-sheet');
  if (!sheet) {
    sheet = document.createElement('div');
    sheet.id = 'sync-link-sheet';
    sheet.className = 'fx-sheet-backdrop';
    document.body.appendChild(sheet);
  }
  const rows = items.slice(0, 60).map((it, i) => {
    const e = it.entry;
    const pct = typeof e.percent === 'number' ? `${e.percent}%` : '';
    const meta = [e.device || '', pct, fxRelTime(e.timestamp || 0)].filter(Boolean).join(' · ');
    return `<button class="fx-sheet-btn sync-link-item${it.linked ? ' linked' : ''}" data-i="${i}">
      <span class="sync-link-name">${it.linked ? '✓ ' : ''}${escapeHTML(syncShortName(e.name))}</span>
      <span class="sync-link-meta">${escapeHTML(meta)}</span></button>`;
  }).join('');
  sheet.innerHTML = `<div class="fx-sheet sync-link-sheet">
    <div class="fx-sheet-title">같은 책 고르기 · 지금 파일 「${escapeHTML(syncShortName(f.name))}」
      <div class="sync-link-help">고르면 두 파일의 읽은 위치가 이어집니다. 파일 크기가 다르면 읽던 문장을 찾아 위치를 맞춥니다.</div></div>
    <div class="sync-link-list">${rows || '<div class="sync-link-empty">연결할 다른 기기 기록이 없습니다.<br>다른 기기에서 그 파일을 열어 조금 읽은 뒤 다시 시도해 주세요.</div>'}</div>
    ${link ? '<button class="fx-sheet-btn sync-link-unlink">연결 끊기</button>' : ''}
    <button class="fx-sheet-btn fx-sheet-cancel">닫기</button>
  </div>`;
  sheet.classList.add('show');
  const close = () => sheet.classList.remove('show');
  sheet.onclick = async (ev) => {
    if (ev.target === sheet || ev.target.closest('.fx-sheet-cancel')) { close(); return; }
    if (ev.target.closest('.sync-link-unlink')) {
      syncClearLink(fp, key);
      close();
      showToast('연결을 끊었습니다.');
      return;
    }
    const btn = ev.target.closest('.sync-link-item');
    if (!btn) return;
    const it = items[parseInt(btn.getAttribute('data-i'), 10)];
    close();
    if (!it || syncKeyForCurrent() !== key) return;
    syncSetLink(fp, key, it.entry, it.key);
    syncState.dismissed = {};
    const r = await checkSyncProgress();
    if (r !== 'banner' && r !== 'jumped') showToast(r === 'older' || r === 'same' ? '연결했습니다. 이 기기 위치가 최신이라 그대로 둡니다.' : '연결했습니다.');
    syncUploadProgress(true);
  };
}

// 앱으로 돌아왔을 때(폰 복귀 / PC 창 활성화) 다른 기기 진행도 다시 확인
function maybeCheckSyncOnReturn() {
  if (!syncActive() || !v4CurrentFile()) return;
  if (Date.now() - syncState.lastCheck < 5000) return;
  checkSyncProgress();
}

function applySyncUI() {
  const s = state.settings;
  const provider = document.getElementById('sync-provider');
  const gistFields = document.getElementById('sync-gist-fields');
  const serverFields = document.getElementById('sync-server-fields');
  const token = document.getElementById('sync-gist-token');
  const p = s.syncProvider || 'gist';
  if (provider) provider.value = p;
  if (gistFields) gistFields.style.display = p === 'gist' ? 'flex' : 'none';
  if (serverFields) serverFields.style.display = p === 'server' ? 'flex' : 'none';
  if (token && document.activeElement !== token) token.value = s.syncGistToken || '';
  if (syncState.lastInfo) setSyncStatus(syncState.lastInfo);
}

function initSyncUI() {
  const provider = document.getElementById('sync-provider');
  const token = document.getElementById('sync-gist-token');
  const now = document.getElementById('sync-now-btn');
  const linkBtn = document.getElementById('sync-link-btn');
  const autoJump = document.getElementById('sync-autojump-enable');
  if (autoJump) {
    autoJump.checked = state.settings.syncAutoJump !== false;
    autoJump.addEventListener('change', () => { state.settings.syncAutoJump = autoJump.checked; persistSettingsQuiet(); });
  }
  if (linkBtn) linkBtn.addEventListener('click', () => {
    if (!state.settings.syncEnable) { showToast('먼저 동기화를 켜 주세요.'); return; }
    openSyncLinkSheet();
  });
  if (provider) provider.addEventListener('change', () => {
    state.settings.syncProvider = provider.value;
    persistSettingsQuiet();
    applySyncUI();
  });
  if (token) token.addEventListener('change', () => {
    const v = token.value.trim();
    if (v !== (state.settings.syncGistToken || '')) {
      state.settings.syncGistToken = v;
      state.settings.syncGistId = '';
      persistSettingsQuiet();
      setSyncStatus('');
    }
  });
  if (now) now.addEventListener('click', async () => {
    if (!state.settings.syncEnable) { showToast('먼저 동기화를 켜 주세요.'); return; }
    if (!(state.settings.syncGistToken || '').trim()) { showToast('GitHub 토큰을 입력해 주세요.'); return; }
    setSyncStatus('동기화 중…');
    try {
      if (v4CurrentFile()) {
        syncState.lastUpload = 0;
        syncState.dismissed = {};
        await checkSyncProgress();
        await syncUploadProgress(true);
      } else {
        const all = await gistReadAll();
        setSyncStatus(`연결됨 · ${Object.keys(all).length}개 파일`);
      }
      showToast('동기화했습니다.');
    } catch (e) {
      setSyncStatus(`동기화 실패: ${e.message}`);
    }
  });

  // 앱이 백그라운드로 갈 때 마지막 위치 바로 업로드
  const flush = async () => {
    if (!syncActive() || !v4CurrentFile()) return;
    try { await saveProgressToStorage(); } catch (e) {}
    syncUploadProgress(true);
  };
  window.onAndroidPause = flush;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush();
    else maybeCheckSyncOnReturn();
  });
  window.addEventListener('focus', maybeCheckSyncOnReturn);
  window.addEventListener('blur', flush);
}

/* ---------------- ⑬ 다른 기기 책 (Gist 보내기·받기 / 같은 와이파이 PC 서재) ---------------- */

const SHELF_FILE = 'large-text-viewer-shelf.json';
const SHELF_PART = 900000; // 조각 하나의 base64 글자 수 (Gist API 는 파일마다 1MB 까지만 내용을 돌려줌)
const SHELF_AUTO_MAX = 10; // 자동으로 올려 두는 책은 최근 10권만
const SHELF_MAX_SIZE = 40 * 1024 * 1024;
const REMOTE_PREFIX = 'ltv-remote:';
const LAN_PORT = 47900;

const devState = { mode: 'shelf', books: [], booksLoaded: false, booksAt: 0, busy: '', rows: [] };
const lanState = { files: null, name: '', loading: false, error: '', seq: 0, pending: {}, downloads: {} };

function isRemotePath(p) {
  return typeof p === 'string' && p.startsWith(REMOTE_PREFIX);
}

function remotePathOf(pcPath) {
  return REMOTE_PREFIX + pcPath;
}

function remotePcPath(vpath) {
  return isRemotePath(vpath) ? vpath.slice(REMOTE_PREFIX.length) : vpath;
}

function currentReaderPath() {
  if (state.isAndroid) return state.androidUri || '';
  if (state.isNative) return state.nativePath || '';
  return '';
}

function devBytesToBase64(bytes) {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return btoa(s);
}

/** 내용 확인용 해시 (보안 용도 아님) */
function devBytesHash(bytes) {
  let h1 = 0xdeadbeef ^ bytes.length;
  let h2 = 0x41c6ce57 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    const ch = bytes[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

async function devGzip(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function devGunzip(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('이 기기에서는 압축을 풀 수 없습니다.');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function devFileSize(path) {
  try {
    if (state.isAndroid) return parseInt(window.AndroidBridge.getFileSize(path), 10) || 0;
    const info = await window.pywebview.api.get_file_info(path);
    return info && !info.error ? info.size : 0;
  } catch (e) {
    return 0;
  }
}

/** 보내기용: 파일 원본 바이트 전체 */
async function devReadFileBytes(path, size, onProgress) {
  const out = new Uint8Array(size);
  const step = 2 * 1024 * 1024;
  for (let off = 0; off < size; off += step) {
    const len = Math.min(step, size - off);
    const b64 = state.isAndroid
      ? window.AndroidBridge.readBytesBase64(path, off, len)
      : await window.pywebview.api.read_bytes_b64(path, off, len);
    const bytes = base64ToBytes(b64 || '');
    if (bytes.length !== len) throw new Error('파일을 끝까지 읽지 못했습니다.');
    out.set(bytes, off);
    if (onProgress) onProgress(Math.round(((off + len) / size) * 100));
  }
  return out;
}

async function devPrepareReceived(name, size) {
  const res = state.isAndroid
    ? JSON.parse(window.AndroidBridge.prepareReceivedFile(name, size))
    : await window.pywebview.api.prepare_received_file(name, size);
  if (!res || res.error) throw new Error((res && res.error) || '저장할 위치를 만들 수 없습니다.');
  return res;
}

/** 받은 책을 이 기기의 받은 책 폴더(다운로드/TextViewer)에 저장하고 경로를 돌려줌 */
async function devSaveReceived(name, bytes) {
  const prep = await devPrepareReceived(name, bytes.length);
  if (prep.exists) return prep.path;
  const step = 1024 * 1024;
  for (let off = 0; off < bytes.length || off === 0; off += step) {
    const b64 = devBytesToBase64(bytes.subarray(off, off + step));
    const ok = state.isAndroid
      ? window.AndroidBridge.writeFileBase64(prep.path, b64, off > 0)
      : await window.pywebview.api.write_file_b64(prep.path, b64, off > 0);
    if (!ok) {
      try {
        if (state.isAndroid) window.AndroidBridge.deleteReceivedFile(prep.path);
        else await window.pywebview.api.delete_received_file(prep.path);
      } catch (e) {}
      throw new Error('받은 책을 저장하지 못했습니다.');
    }
    if (bytes.length === 0) break;
  }
  return prep.path;
}

async function devOpenLocal(path) {
  if (state.isAndroid) return openAndroidUri(path);
  return openNativePath(path);
}

function devSetBusy(text) {
  devState.busy = text || '';
  const el = document.getElementById('fx-dev-busy');
  if (el) {
    el.textContent = devState.busy;
    el.style.display = devState.busy ? '' : 'none';
  }
}

/* ---------- Gist 보내기·받기 ---------- */

function shelfReady() {
  return syncActive() && (state.settings.syncProvider || 'gist') === 'gist';
}

async function shelfRead() {
  const id = await gistEnsureId();
  const g = await gistApi('GET', `/gists/${id}`);
  const f = g.files && g.files[SHELF_FILE];
  if (!f) return { books: [] };
  let content = f.content;
  if (f.truncated && f.raw_url) content = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
  try {
    const o = JSON.parse(content || '{}');
    return { books: Array.isArray(o.books) ? o.books : [] };
  } catch (e) {
    return { books: [] };
  }
}

async function shelfWrite(books) {
  await gistApi('PATCH', `/gists/${state.settings.syncGistId}`, { files: { [SHELF_FILE]: { content: JSON.stringify({ books }) } } });
  devState.books = books;
  devState.booksLoaded = true;
  devState.booksAt = Date.now();
}

/**
 * 책 보내기: 원본을 gzip 으로 압축 → base64 → 900KB 조각으로 나눠 책마다 비공개 Gist 하나에 올림
 * 목록(shelf)은 진행도 Gist 의 large-text-viewer-shelf.json 에 기록
 */
async function shelfSend(file, opts = {}) {
  if (!shelfReady()) throw new Error('먼저 설정에서 기기 간 진행도 동기화(GitHub 토큰)를 켜 주세요.');
  if (isRemotePath(file.path)) throw new Error('PC 서재에서 연 파일은 보낼 수 없습니다. 먼저 폰에 저장해 주세요.');
  const progress = opts.onProgress || (() => {});
  const size = file.size || await devFileSize(file.path);
  if (!(size > 0)) throw new Error('파일을 읽을 수 없습니다.');
  if (size > SHELF_MAX_SIZE) throw new Error('40MB가 넘는 파일은 보낼 수 없습니다.');

  const before = await shelfRead();
  if (opts.auto && before.books.some(b => b.name === file.name && b.size === size)) return { already: true };

  progress('읽는 중', 0);
  const bytes = await devReadFileBytes(file.path, size, p => progress('읽는 중', p));
  const hash = devBytesHash(bytes);
  const existing = before.books.find(b => b.hash === hash);
  if (existing) {
    if (!opts.auto && existing.auto) {
      existing.auto = false;
      existing.at = Date.now();
      existing.from = deviceLabel();
      await shelfWrite(before.books);
    }
    return { already: true, book: existing };
  }

  progress('압축하는 중', 0);
  let packed = await devGzip(bytes);
  const gz = !!packed;
  if (!packed) packed = bytes;
  const b64 = devBytesToBase64(packed);
  const parts = [];
  for (let i = 0; i < b64.length; i += SHELF_PART) parts.push(b64.slice(i, i + SHELF_PART));
  const partName = i => `part-${String(i).padStart(3, '0')}.b64`;
  const meta = { app: 'ltv', name: file.name, size, hash, gz, parts: parts.length };

  progress('올리는 중', 0);
  const created = await gistApi('POST', '/gists', {
    description: `Large Text Viewer 책: ${file.name}`,
    public: false,
    files: { 'book.json': { content: JSON.stringify(meta) }, [partName(0)]: { content: parts[0] } }
  });
  try {
    for (let i = 1; i < parts.length; i++) {
      progress('올리는 중', Math.round((i / parts.length) * 100));
      await gistApi('PATCH', `/gists/${created.id}`, { files: { [partName(i)]: { content: parts[i] } } });
    }
  } catch (e) {
    try { await gistApi('DELETE', `/gists/${created.id}`); } catch (e2) {}
    throw e;
  }
  progress('올리는 중', 100);

  const book = { id: created.id, name: file.name, size, hash, gz, parts: parts.length, from: deviceLabel(), at: Date.now(), auto: !!opts.auto };
  const shelf = await shelfRead();
  let books = [book].concat(shelf.books.filter(b => b.hash !== hash));
  const autos = books.filter(b => b.auto);
  if (autos.length > SHELF_AUTO_MAX) {
    const drop = autos.slice(SHELF_AUTO_MAX);
    for (const old of drop) {
      try { await gistApi('DELETE', `/gists/${old.id}`); } catch (e) {}
    }
    const ids = new Set(drop.map(b => b.id));
    books = books.filter(b => !ids.has(b.id));
  }
  await shelfWrite(books);
  return { book };
}

async function shelfDelete(book) {
  try {
    await gistApi('DELETE', `/gists/${book.id}`);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  const shelf = await shelfRead();
  await shelfWrite(shelf.books.filter(b => b.id !== book.id));
}

/** 받기: 조각을 모아 압축을 풀고, 크기·해시를 확인한 뒤 저장. 저장한 경로를 돌려줌 */
async function shelfReceive(book, onProgress) {
  const progress = onProgress || (() => {});
  const prep = await devPrepareReceived(book.name, book.size);
  let path = prep.exists ? prep.path : '';
  if (!path) {
    progress('받는 중', 0);
    const g = await gistApi('GET', `/gists/${book.id}`);
    const names = Object.keys(g.files || {}).filter(n => /^part-\d{3}\.b64$/.test(n)).sort();
    if (names.length !== book.parts) throw new Error('올린 조각이 모자랍니다. 보낸 기기에서 다시 보내 주세요.');
    let b64 = '';
    for (let i = 0; i < names.length; i++) {
      const f = g.files[names[i]];
      let c = f.content || '';
      if (f.truncated && f.raw_url) c = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
      b64 += c;
      progress('받는 중', Math.round(((i + 1) / names.length) * 100));
    }
    let bytes = base64ToBytes(b64);
    if (book.gz) bytes = await devGunzip(bytes);
    if (bytes.length !== book.size || devBytesHash(bytes) !== book.hash) throw new Error('받은 내용이 원본과 다릅니다. 다시 받아 주세요.');
    path = await devSaveReceived(book.name, bytes);
  }
  // 직접 보낸 책은 받은 뒤 Gist 에서 지움 (자동으로 올려 둔 책은 남겨 둠)
  if (state.settings.shelfDeleteAfterReceive !== false && !book.auto && book.from !== deviceLabel()) {
    try { await shelfDelete(book); } catch (e) {}
  }
  return path;
}

async function shelfSendWithUI(file) {
  if (!shelfReady()) { showToast('먼저 설정에서 기기 간 진행도 동기화(GitHub 토큰)를 켜 주세요.'); return; }
  const label = syncShortName(file.name);
  try {
    const r = await shelfSend(file, {
      onProgress: (step, pct) => {
        devSetBusy(`「${label}」 ${step} ${pct}%`);
        showToast(`「${label}」 ${step}… ${pct}%`);
      }
    });
    devSetBusy('');
    showToast(r.already ? '이미 올려 둔 책입니다. 다른 기기의 "다른 기기 → 보낸 책"에서 받을 수 있습니다.' : '보냈습니다. 다른 기기의 "다른 기기 → 보낸 책"에서 받으세요.');
    if (explorerState.open && explorerState.tab === 'devices') renderDevicesView();
  } catch (e) {
    devSetBusy('');
    showToast(`보내지 못했습니다: ${e.message}`);
  }
}

async function shelfOpenWithUI(book) {
  const label = syncShortName(book.name);
  try {
    const path = await shelfReceive(book, (step, pct) => devSetBusy(`「${label}」 ${step} ${pct}%`));
    devSetBusy('');
    await devOpenLocal(path);
    showToast('받은 책을 열었습니다. 다운로드/TextViewer 폴더에 저장돼 있습니다.');
    devState.booksLoaded = false;
  } catch (e) {
    devSetBusy('');
    showToast(`받지 못했습니다: ${e.message}`);
  }
}

// 읽는 중인 책 자동으로 올려 두기 (진행도를 올린 뒤 한 번씩 확인)
async function shelfMaybeAutoUpload() {
  if (!state.settings.shelfAutoUpload || !shelfReady()) return;
  const f = v4CurrentFile();
  if (!f || !f.path || isRemotePath(f.path) || !f.size || f.size > SHELF_MAX_SIZE) return;
  const key = `${f.name}|${f.size}`;
  syncState.shelfTried = syncState.shelfTried || {};
  if (syncState.shelfTried[key]) return;
  syncState.shelfTried[key] = true;
  try {
    const r = await shelfSend(f, { auto: true });
    if (!r.already) setSyncStatus(`책 올려 둠 · ${fxTime(Date.now())}`);
  } catch (e) {
    console.warn('자동 올리기 실패', e);
  }
}

/* ---------- 같은 와이파이: PC 서재 ---------- */

function lanPeer() {
  const p = state.settings.lanPeer;
  return p && p.host ? p : null;
}

function lanUrl(route, params) {
  const p = lanPeer();
  const q = new URLSearchParams(Object.assign({ k: state.settings.lanCode || '' }, params || {}));
  return `http://${p.host}:${p.port || LAN_PORT}/ltv/${route}?${q.toString()}`;
}

function lanRequestRaw(url) {
  if (state.isAndroid && window.AndroidBridge && window.AndroidBridge.lanRequest) {
    return new Promise((resolve) => {
      const id = `r${++lanState.seq}`;
      lanState.pending[id] = resolve;
      window.AndroidBridge.lanRequest(id, url);
    });
  }
  return fetch(url, { cache: 'no-store' })
    .then(async r => ({ status: r.status, body: await r.text() }))
    .catch(e => ({ status: 0, body: e.message }));
}

window.onLanResponse = function (id, status, body) {
  const resolve = lanState.pending[id];
  if (!resolve) return;
  delete lanState.pending[id];
  resolve({ status, body });
};

async function lanGet(route, params) {
  if (!lanPeer()) throw new Error('먼저 "다른 기기 → PC 서재"에서 PC를 연결해 주세요.');
  const r = await lanRequestRaw(lanUrl(route, params));
  if (r.status === 0) throw new Error('PC에 연결할 수 없습니다. 같은 와이파이인지, PC 뷰어 설정에서 "폰에서 이 PC 서재 열기"가 켜져 있는지 확인해 주세요.');
  let data = null;
  try { data = JSON.parse(r.body); } catch (e) {}
  if (r.status === 403) throw new Error('연결 코드가 맞지 않습니다. PC 설정에 보이는 연결 코드를 다시 입력해 주세요.');
  if (r.status !== 200 || !data) throw new Error((data && data.error) || `PC 응답 오류 (${r.status})`);
  return data;
}

function lanDiscover() {
  return new Promise((resolve) => {
    if (!(state.isAndroid && window.AndroidBridge && window.AndroidBridge.lanDiscover)) { resolve([]); return; }
    window.onLanDiscover = (json) => {
      try { resolve(JSON.parse(json) || []); } catch (e) { resolve([]); }
    };
    window.AndroidBridge.lanDiscover();
  });
}

async function lanLoadLibrary() {
  lanState.loading = true;
  lanState.error = '';
  renderDevicesView();
  try {
    const data = await lanGet('library');
    lanState.files = (data.files || []).filter(f => /\.(txt|epub)$/i.test(f.name || ''));
    lanState.name = data.name || (lanPeer() && lanPeer().name) || 'PC';
    if (!data.scannedAt && !lanState.files.length) lanState.error = 'PC에서 "전체 텍스트" 스캔을 한 번 해 주세요.';
  } catch (e) {
    lanState.files = null;
    lanState.error = e.message;
  } finally {
    lanState.loading = false;
    renderDevicesView();
  }
}

/** PC 파일을 이 기기에서 바로 열기 (내려받지 않고 필요한 부분만 읽음) */
async function openRemoteFile(vpath, targetOffset = 0, customEncoding = '', silentFail = false) {
  const pcPath = remotePcPath(vpath);
  let info;
  try {
    info = await lanGet('info', { path: pcPath });
  } catch (e) {
    if (!silentFail) showToast(e.message);
    return false;
  }
  if (!info || info.error || !(info.size > 0)) {
    if (!silentFail) showToast((info && info.error) || 'PC 파일을 열 수 없습니다.');
    return false;
  }
  const name = info.name;
  const size = info.size;
  state.finishPromptShown = false;
  state.isCurrentFileDeleted = false;
  if (state.isAndroid) {
    state.androidUri = vpath;
    state.androidFileName = name;
    state.androidFileSize = size;
    state.file = null;
    state.fileHandle = null;
    state.nativePath = '';
    state.fileKey = vpath;
  } else {
    state.isNative = true;
    state.nativePath = vpath;
    state.nativeFileName = name;
    state.nativeFileSize = size;
    state.fileKey = generateFileKey(name, size, info.lastModified || 0);
  }

  if (targetOffset === 0 && !customEncoding) {
    const match = getRecentFilesList().find(r => r.key === state.fileKey || r.nativePath === vpath);
    if (match) {
      targetOffset = match.offset || 0;
      customEncoding = match.encoding || '';
    }
  }
  state.encoding = customEncoding || chooseEncodingForNewFile(info.head_b64, info.detected_encoding);
  DOM.encodingSelect.value = state.encoding;
  DOM.fileTitleDisplay.textContent = name;
  DOM.fileTitleDisplay.setAttribute('title', `PC: ${pcPath}`);

  await loadBookmarksFromStorage();
  closeExplorer();
  if (isMobileLayout()) setSidebarOpen(false);
  await jumpToOffset(targetOffset);
  DOM.welcomeScreen.style.display = 'none';
  DOM.readerViewport.style.display = 'flex';
  DOM.bookmarkFloatBtn.style.display = 'flex';
  saveProgressToStorage();
  onReaderFileOpened();
  syncNativeReaderFlags();
  return true;
}

function lanRemoteSearch(query, caseSensitive) {
  const done = (results, limit) => {
    if (!state.isSearching) return;
    if (results.length) window.onPythonSearchResults(results);
    if (limit && window.onPythonSearchLimit) window.onPythonSearchLimit(3000);
    window.onPythonSearchDone();
  };
  lanGet('search', { path: remotePcPath(currentReaderPath()), q: query, cs: caseSensitive ? '1' : '0', enc: state.encoding })
    .then(r => done(r.results || [], r.limit))
    .catch(e => window.onPythonSearchError(e.message));
}

function lanRemoteToc(pattern) {
  const vpath = currentReaderPath();
  lanGet('toc', { path: remotePcPath(vpath), enc: state.encoding || 'utf-8', pattern })
    .then((r) => { if (currentReaderPath() === vpath) window.onTocResult(r.entries || [], !!r.truncated); })
    .catch((e) => { if (currentReaderPath() === vpath) window.onTocError(e.message); });
}

/** PC 파일을 이 기기의 받은 책 폴더에 통째로 저장 */
async function lanDownloadToDevice(file) {
  if (state.isAndroid && window.AndroidBridge && window.AndroidBridge.lanDownload) {
    const prep = await devPrepareReceived(file.name, file.size);
    if (prep.exists) return prep.path;
    return new Promise((resolve, reject) => {
      const id = `d${++lanState.seq}`;
      lanState.downloads[id] = { resolve, reject, name: file.name };
      window.AndroidBridge.lanDownload(id, lanUrl('raw', { path: file.path }), prep.path);
    });
  }
  const r = await fetch(lanUrl('raw', { path: file.path }), { cache: 'no-store' });
  if (!r.ok) throw new Error(`PC 응답 오류 (${r.status})`);
  return devSaveReceived(file.name, new Uint8Array(await r.arrayBuffer()));
}

window.onLanDownloadProgress = function (id, pct) {
  const d = lanState.downloads[id];
  if (d) devSetBusy(`「${syncShortName(d.name)}」 받는 중 ${pct}%`);
};

window.onLanDownload = function (id, ok, result) {
  const d = lanState.downloads[id];
  if (!d) return;
  delete lanState.downloads[id];
  if (ok) d.resolve(result); else d.reject(new Error(result));
};

async function lanSaveWithUI(file, openAfter) {
  devSetBusy(`「${syncShortName(file.name)}」 받는 중…`);
  try {
    const path = await lanDownloadToDevice(file);
    devSetBusy('');
    showToast(`${state.isAndroid ? '폰' : '이 PC'}에 저장했습니다 (다운로드/TextViewer).`);
    if (openAfter) await devOpenLocal(path);
  } catch (e) {
    devSetBusy('');
    showToast(`저장하지 못했습니다: ${e.message}`);
  }
}

/* ---------- 탐색기 '다른 기기' 탭 ---------- */

async function shelfRefresh() {
  if (!shelfReady()) {
    devState.books = [];
    devState.booksLoaded = true;
    renderDevicesView();
    return;
  }
  devSetBusy('보낸 책 목록 불러오는 중…');
  try {
    const shelf = await shelfRead();
    devState.books = shelf.books;
    devState.booksLoaded = true;
    devState.booksAt = Date.now();
  } catch (e) {
    showToast(`목록을 불러오지 못했습니다: ${e.message}`);
  } finally {
    devSetBusy('');
    renderDevicesView();
  }
}

function setDevicesMode(mode) {
  devState.mode = mode;
  document.querySelectorAll('.fx-dev-mode').forEach(b => b.classList.toggle('active', b.getAttribute('data-dev') === mode));
  const shelfPanel = document.getElementById('fx-dev-shelf');
  const lanPanel = document.getElementById('fx-dev-lan');
  if (shelfPanel) shelfPanel.style.display = mode === 'shelf' ? '' : 'none';
  if (lanPanel) lanPanel.style.display = mode === 'lan' ? '' : 'none';
  if (state.settings.devicesMode !== mode) {
    state.settings.devicesMode = mode;
    persistSettingsQuiet();
  }
  if (mode === 'shelf' && (!devState.booksLoaded || Date.now() - devState.booksAt > 60000)) shelfRefresh();
  else if (mode === 'lan' && lanPeer() && lanState.files === null && !lanState.loading) lanLoadLibrary();
  else renderDevicesView();
}

function renderDevicesView() {
  const list = document.getElementById('fx-dev-list');
  if (!list) return;
  devSetBusy(devState.busy);
  const shelfStatus = document.getElementById('fx-shelf-status');
  const lanStatus = document.getElementById('fx-lan-status');
  const connect = document.getElementById('fx-lan-connect');
  const lanTools = document.getElementById('fx-lan-tools');
  devState.rows = [];

  if (devState.mode === 'shelf') {
    if (!shelfReady()) {
      if (shelfStatus) shelfStatus.textContent = 'Gist 동기화를 켜면 쓸 수 있습니다';
      list.innerHTML = '<li class="fx-empty">설정 → <b>기기 간 진행도 동기화</b>에 GitHub 토큰을 넣으면<br>책을 다른 기기로 보내고 받을 수 있습니다.</li>';
      return;
    }
    const books = devState.books || [];
    if (shelfStatus) shelfStatus.textContent = devState.booksLoaded ? `${books.length}권 · ${fxTime(devState.booksAt || Date.now())} 확인` : '불러오는 중…';
    if (!books.length) {
      list.innerHTML = '<li class="fx-empty">보낸 책이 없습니다.<br>책이 있는 기기에서 파일을 길게 눌러(PC는 오른쪽 클릭) <b>📤 다른 기기로 보내기</b>를 누르세요.<br>설정에서 "읽는 중인 책 자동으로 올려 두기"를 켜도 됩니다.</li>';
      return;
    }
    devState.rows = books.map(b => ({ kind: 'book', book: b }));
    list.innerHTML = books.map((b, i) => {
      const mine = b.from === deviceLabel();
      const meta = `${b.from || '다른 기기'}${b.auto ? '에서 읽는 중' : '에서 보냄'} · ${formatBytes(b.size || 0)} · ${fxRelTime(b.at || 0)}`;
      const right = `<span class="fx-badge${mine ? '' : ' later'}">${mine ? '보낸 책' : '받기'}</span>`;
      return fxRowHtml(i, mine ? '📤' : '📥', b.name, meta, right, 'file');
    }).join('');
    return;
  }

  // PC 서재
  const peer = lanPeer();
  const showConnect = !peer || devState.lanEditing;
  if (connect) connect.style.display = showConnect ? '' : 'none';
  if (lanTools) lanTools.style.display = showConnect ? 'none' : '';
  const discoverBtn = document.getElementById('fx-lan-discover');
  if (discoverBtn) discoverBtn.style.display = state.isAndroid ? '' : 'none';
  if (showConnect) {
    const host = document.getElementById('fx-lan-host');
    const code = document.getElementById('fx-lan-code');
    if (host && document.activeElement !== host && !host.value) host.value = peer ? peer.host : '';
    if (code && document.activeElement !== code && !code.value) code.value = state.settings.lanCode || '';
    list.innerHTML = `<li class="fx-empty">PC 뷰어의 설정에서 <b>📡 폰에서 이 PC 서재 열기</b>를 켜면<br>PC 주소와 연결 코드가 보입니다. 위에 입력하고 <b>연결</b>을 누르세요.${state.isAndroid ? '<br>같은 와이파이라면 <b>PC 찾기</b>로 주소를 자동으로 채울 수 있습니다.' : ''}</li>`;
    return;
  }
  if (lanState.loading) {
    if (lanStatus) lanStatus.textContent = `${peer.name || peer.host} 연결 중…`;
    list.innerHTML = '<li class="fx-empty">PC 서재를 불러오는 중입니다…</li>';
    return;
  }
  if (lanState.error && !lanState.files) {
    if (lanStatus) lanStatus.textContent = `${peer.name || peer.host} · 연결 안 됨`;
    list.innerHTML = `<li class="fx-empty">${escapeHTML(lanState.error)}<br><button class="fx-rescan-btn" data-lan-act="retry">다시 연결</button></li>`;
    return;
  }
  const files = lanState.files || [];
  const q = ((document.getElementById('fx-lan-search') || {}).value || '').trim().toLowerCase();
  const sort = state.settings.lanSort || 'date';
  let rows = files.filter(f => !q || (f.name || '').toLowerCase().includes(q) || (f.dir || '').toLowerCase().includes(q));
  if (sort === 'name') rows.sort((a, b) => fxCollator.compare(a.name, b.name));
  else if (sort === 'size') rows.sort((a, b) => (b.size || 0) - (a.size || 0));
  else rows.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  if (lanStatus) lanStatus.textContent = `${lanState.name || peer.name || peer.host} · ${files.length}개${lanState.error ? ` · ${lanState.error}` : ''}`;
  if (!rows.length) {
    list.innerHTML = `<li class="fx-empty">${q ? `'${escapeHTML(q)}'와 일치하는 파일이 없습니다.` : 'PC 서재가 비어 있습니다.'}</li>`;
    return;
  }
  const lookup = buildRecentLookup();
  const shown = rows.slice(0, 600);
  devState.rows = shown.map(f => ({ kind: 'lan', file: f }));
  list.innerHTML = shown.map((f, i) => {
    const meta = `${formatBytes(f.size || 0)} · ${fxDate(f.mtime)} · ${fxShortDir(f.dir || '')}`;
    return fxRowHtml(i, fxIcon(f.name), f.name, meta, statusBadgeHtml(remotePathOf(f.path), f.name, f.size, lookup), 'file');
  }).join('') + (rows.length > shown.length ? `<li class="fx-more">${rows.length - shown.length}개 더 있음 · 검색으로 좁혀 주세요</li>` : '');
}

function devActionSheet(title, actions) {
  let sheet = document.getElementById('dev-action-sheet');
  if (!sheet) {
    sheet = document.createElement('div');
    sheet.id = 'dev-action-sheet';
    sheet.className = 'fx-sheet-backdrop';
    document.body.appendChild(sheet);
  }
  sheet.innerHTML = `<div class="fx-sheet"><div class="fx-sheet-title">${escapeHTML(title)}</div>
    ${actions.map((a, i) => `<button class="fx-sheet-btn" data-i="${i}">${escapeHTML(a.label)}</button>`).join('')}
    <button class="fx-sheet-btn fx-sheet-cancel">닫기</button></div>`;
  sheet.classList.add('show');
  sheet.onclick = (e) => {
    if (e.target === sheet || e.target.closest('.fx-sheet-cancel')) { sheet.classList.remove('show'); return; }
    const b = e.target.closest('.fx-sheet-btn[data-i]');
    if (!b) return;
    sheet.classList.remove('show');
    const a = actions[parseInt(b.getAttribute('data-i'), 10)];
    if (a) a.run();
  };
}

function devRowAction(row, menu) {
  if (!row) return;
  if (row.kind === 'book') {
    const b = row.book;
    if (!menu) { shelfOpenWithUI(b); return; }
    devActionSheet(b.name, [
      { label: '📥 받아서 열기', run: () => shelfOpenWithUI(b) },
      { label: '🗑 Gist에서 지우기', run: async () => {
        try { await shelfDelete(b); showToast('Gist에서 지웠습니다.'); } catch (e) { showToast(`지우지 못했습니다: ${e.message}`); }
        renderDevicesView();
      } }
    ]);
    return;
  }
  const f = row.file;
  if (!menu) { openRemoteFile(remotePathOf(f.path)); return; }
  devActionSheet(f.name, [
    { label: '📖 PC에서 바로 읽기', run: () => openRemoteFile(remotePathOf(f.path)) },
    { label: `📥 ${state.isAndroid ? '폰' : '이 기기'}에 저장하고 열기`, run: () => lanSaveWithUI(f, true) },
    { label: `💾 ${state.isAndroid ? '폰' : '이 기기'}에 저장만`, run: () => lanSaveWithUI(f, false) }
  ]);
}

async function lanConnectFromForm() {
  const hostEl = document.getElementById('fx-lan-host');
  const codeEl = document.getElementById('fx-lan-code');
  let host = (hostEl && hostEl.value || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  let port = LAN_PORT;
  const m = host.match(/^(.+):(\d+)$/);
  if (m) { host = m[1]; port = parseInt(m[2], 10); }
  const code = (codeEl && codeEl.value || '').replace(/\D/g, '');
  if (!host) {
    if (state.isAndroid) { await lanDiscoverWithUI(); return; }
    showToast('PC 주소를 입력해 주세요.');
    return;
  }
  if (code.length !== 6) { showToast('PC 설정에 보이는 6자리 연결 코드를 입력해 주세요.'); return; }
  state.settings.lanPeer = { host, port, name: (lanPeer() && lanPeer().host === host) ? lanPeer().name : '' };
  state.settings.lanCode = code;
  persistSettingsQuiet();
  devState.lanEditing = false;
  lanState.files = null;
  await lanLoadLibrary();
  if (lanState.files) showToast('PC 서재에 연결했습니다.');
}

async function lanDiscoverWithUI() {
  devSetBusy('같은 와이파이에서 PC를 찾는 중…');
  const found = await lanDiscover();
  devSetBusy('');
  if (!found.length) {
    showToast('PC를 찾지 못했습니다. PC 뷰어에서 "폰에서 이 PC 서재 열기"를 켰는지 확인하고, 안 되면 PC 주소를 직접 입력해 주세요.');
    return;
  }
  const pick = (pc) => {
    const host = document.getElementById('fx-lan-host');
    if (host) host.value = pc.host;
    state.settings.lanPeer = { host: pc.host, port: pc.port || LAN_PORT, name: pc.name || '' };
    persistSettingsQuiet();
    showToast(`${pc.name || pc.host}을(를) 찾았습니다. 연결 코드를 입력하고 연결을 누르세요.`);
    const code = document.getElementById('fx-lan-code');
    if (code) code.focus();
  };
  if (found.length === 1) pick(found[0]);
  else devActionSheet('연결할 PC를 고르세요', found.map(pc => ({ label: `💻 ${pc.name || 'PC'} (${pc.host})`, run: () => pick(pc) })));
}

function initDevicesUI() {
  const list = document.getElementById('fx-dev-list');
  if (!list || list._bound) return;
  list._bound = true;
  devState.mode = state.settings.devicesMode === 'lan' ? 'lan' : 'shelf';
  document.querySelectorAll('.fx-dev-mode').forEach(b => b.addEventListener('click', () => setDevicesMode(b.getAttribute('data-dev'))));
  list.addEventListener('click', (e) => {
    const act = e.target.closest('[data-lan-act="retry"]');
    if (act) { lanLoadLibrary(); return; }
    const li = e.target.closest('.fx-row');
    if (li) devRowAction(devState.rows[parseInt(li.getAttribute('data-i'), 10)], false);
  });
  list.addEventListener('contextmenu', (e) => {
    const li = e.target.closest('.fx-row');
    if (!li) return;
    e.preventDefault();
    devRowAction(devState.rows[parseInt(li.getAttribute('data-i'), 10)], true);
  });
  const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
  on('fx-shelf-refresh', 'click', shelfRefresh);
  on('fx-shelf-send-current', 'click', () => {
    const f = v4CurrentFile();
    if (!f || !f.path) { showToast('먼저 보낼 책을 열어 주세요.'); return; }
    shelfSendWithUI(f);
  });
  on('fx-lan-connect-btn', 'click', lanConnectFromForm);
  on('fx-lan-discover', 'click', lanDiscoverWithUI);
  on('fx-lan-change', 'click', () => { devState.lanEditing = true; renderDevicesView(); });
  on('fx-lan-refresh', 'click', lanLoadLibrary);
  on('fx-lan-search', 'input', debounce(renderDevicesView, 150));
  on('fx-lan-sort', 'change', (e) => { state.settings.lanSort = e.target.value; persistSettingsQuiet(); renderDevicesView(); });
  const sort = document.getElementById('fx-lan-sort');
  if (sort) sort.value = state.settings.lanSort || 'date';
  ['fx-lan-host', 'fx-lan-code'].forEach(id => on(id, 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lanConnectFromForm(); } }));

  // 설정: 자동 올리기 / 받은 뒤 지우기
  const auto = document.getElementById('shelf-auto-enable');
  if (auto) {
    auto.checked = !!state.settings.shelfAutoUpload;
    auto.addEventListener('change', () => { state.settings.shelfAutoUpload = auto.checked; persistSettingsQuiet(); if (auto.checked) shelfMaybeAutoUpload(); });
  }
  const del = document.getElementById('shelf-delete-enable');
  if (del) {
    del.checked = state.settings.shelfDeleteAfterReceive !== false;
    del.addEventListener('change', () => { state.settings.shelfDeleteAfterReceive = del.checked; persistSettingsQuiet(); });
  }
  initLanServeUI();
}

/* ---------- PC: 폰에서 이 PC 서재 열기 (서버 켜기) ---------- */

async function applyLanServe(enabled) {
  const info = document.getElementById('lan-serve-info');
  if (!state.isNative || state.isAndroid || !window.pywebview || !window.pywebview.api || !window.pywebview.api.lan_set_enabled) return;
  let st = null;
  try { st = await window.pywebview.api.lan_set_enabled(!!enabled); } catch (e) {}
  if (!info) return;
  if (!enabled) { info.innerHTML = ''; return; }
  if (!st || !st.running) {
    info.innerHTML = `<span style="color:#dc2626;">${escapeHTML((st && st.error) || '켜지 못했습니다.')}</span>`;
    return;
  }
  const ips = (st.ips || []).join(', ') || '알 수 없음';
  info.innerHTML = `PC 주소: <b>${escapeHTML(ips)}</b><br>연결 코드: <b style="letter-spacing:2px;">${escapeHTML(st.code)}</b> <button class="toc-small-btn" id="lan-new-code">새 코드</button><br>
    폰에서 파일 찾기 → 🔄 다른 기기 → 📡 PC 서재에서 위 주소와 코드를 넣으세요. 처음 켤 때 Windows 방화벽 창이 뜨면 <b>개인 네트워크</b>에 허용을 눌러 주세요.`;
  const btn = document.getElementById('lan-new-code');
  if (btn) btn.onclick = async () => {
    try { await window.pywebview.api.lan_new_code(); } catch (e) {}
    applyLanServe(true);
    showToast('새 연결 코드를 만들었습니다. 폰에서 새 코드로 다시 연결해 주세요.');
  };
}

// 브라우저 모드로 먼저 뜬 뒤 데스크톱 모드로 바뀌어도 다시 불려서 켜지도록 (여러 번 불려도 안전)
function initLanServeUI() {
  const group = document.getElementById('lan-serve-group');
  const isDesktop = state.isNative && !state.isAndroid;
  if (group) group.style.display = isDesktop ? '' : 'none';
  const toggle = document.getElementById('lan-serve-enable');
  if (!toggle || !isDesktop || toggle._bound) return;
  toggle._bound = true;
  toggle.checked = !!state.settings.lanServe;
  toggle.addEventListener('change', () => {
    state.settings.lanServe = toggle.checked;
    persistSettingsQuiet();
    applyLanServe(toggle.checked);
  });
  if (state.settings.lanServe) applyLanServe(true);
}

/* ---------------- 설정 적용 / 초기화 ---------------- */

function applyV4Settings() {
  const s = state.settings;
  if (DOM.readerContainer) DOM.readerContainer.style.setProperty('--reader-indent', `${s.indent || 0}em`);
  const blank = document.getElementById('blank-line-select');
  if (blank) blank.value = s.blankLines || 'keep';
  const indent = document.getElementById('indent-select');
  if (indent) indent.value = String(s.indent || 0);
  const merge = document.getElementById('merge-lines-enable');
  if (merge) merge.checked = !!s.mergeLines;
  const hideDone = document.getElementById('fx-hide-done');
  if (hideDone) hideDone.checked = !!s.hideDone;
  if (DOM.fontFamilySelect && (s.fontFamily || '').startsWith('custom:')) {
    if (Array.from(DOM.fontFamilySelect.options).some(o => o.value === s.fontFamily)) DOM.fontFamilySelect.value = s.fontFamily;
  }
  applyCustomFontIfNeeded();
  applySyncUI();
  updateAutoScrollUI();
}

let v4Bound = false;
async function initV4Features() {
  if (!v4Bound) {
    v4Bound = true;
    initTocUI();
    initAutoScrollUI();
    initTextCleanupUI();
    initFontUI();
    initClassificationUI();
    initSyncUI();
    initDevicesUI();
  }
  initLanServeUI();
  await refreshFontList();
  applyV4Settings();
}
