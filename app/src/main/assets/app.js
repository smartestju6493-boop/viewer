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
    lastExplorerPath: null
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

  chunkData.paragraphs.forEach((p) => {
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

// 서버로 현재 오프셋 업로드
async function syncUploadProgress() {
  if (!state.settings.syncEnable || !state.settings.syncServerUrl || !state.fileKey) return;
  
  const payload = {
    fileKey: state.fileKey,
    fileName: state.isAndroid ? state.androidFileName : (state.isNative ? state.nativeFileName : (state.file ? state.file.name : '')),
    fileSize: state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0)),
    offset: state.currentOffset,
    timestamp: Date.now()
  };
  
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (state.settings.syncApiKey) {
      headers['Authorization'] = `Bearer ${state.settings.syncApiKey}`;
    }
    
    await fetch(state.settings.syncServerUrl, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(payload)
    });
  } catch (e) {
    console.warn('Failed to upload sync progress', e);
  }
}

const debouncedSyncUpload = debounce(syncUploadProgress, 3000);

// 서버에서 진행 오프셋 가져와 비교 후 복구 제안
async function checkSyncProgress() {
  if (!state.settings.syncEnable || !state.settings.syncServerUrl || !state.fileKey) return;
  
  try {
    const headers = {};
    if (state.settings.syncApiKey) {
      headers['Authorization'] = `Bearer ${state.settings.syncApiKey}`;
    }
    
    const url = new URL(state.settings.syncServerUrl);
    url.searchParams.append('fileKey', state.fileKey);
    
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: headers
    });
    
    if (response.ok) {
      const data = await response.json();
      if (data && data.offset !== undefined) {
        const serverOffset = parseInt(data.offset, 10);
        const serverTime = data.timestamp || 0;
        
        let localTime = 0;
        const currentSavedData = localStorage.getItem(`progress_${state.fileKey}`);
        if (currentSavedData) {
          try { localTime = JSON.parse(currentSavedData).savedAt || 0; } catch (e) {}
        }
        
        if (Math.abs(serverOffset - state.currentOffset) > 200 && serverTime > localTime) {
          const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
          const serverPercent = ((serverOffset / fileSize) * 100).toFixed(1);
          
          const confirmJump = confirm(`다른 기기에서 마지막으로 읽은 기록이 존재합니다.\n\n이동할 위치: ${serverPercent}% (${formatBytes(serverOffset)})\n\n이 위치로 이동하시겠습니까?`);
          if (confirmJump) {
            await jumpToOffset(serverOffset);
            showToast('동기화된 위치로 이동했습니다.');
          }
        }
      }
    }
  } catch (e) {
    console.warn('Failed to query sync progress', e);
  }
}

// 통합 진행도/설정 보존 함수
async function saveProgressToStorage() {
  if (!state.fileKey || state.isCurrentFileDeleted) return;
  
  const fileSize = state.isAndroid ? state.androidFileSize : (state.isNative ? state.nativeFileSize : (state.file ? state.file.size : 0));
  const fileName = state.isAndroid ? state.androidFileName : (state.isNative ? state.nativeFileName : (state.file ? state.file.name : ''));

  // 최근 읽은 파일 목록 데이터 구성 (개수 제한 없이 모든 기록 보존)
  const recents = getRecentFilesList();
  const filtered = recents.filter(item => item.key !== state.fileKey);
  filtered.unshift({
    key: state.fileKey,
    name: fileName,
    size: fileSize,
    offset: state.currentOffset,
    encoding: state.encoding,
    date: Date.now(),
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
    const badge = (isLocalNative || isBrowserHandle || isAndroidUri) 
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
    try {
      await openNativePath(recentItem.nativePath, recentItem.offset, recentItem.encoding);
      return;
    } catch (err) {
      console.warn('Native path load failed', err);
    }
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
      
      // 동기화 오프셋 체크
      checkSyncProgress();
    }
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
    if (state.isAndroid) {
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

  if (state.isAndroid && state.androidUri) {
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
}

// B. 네이티브 데스크톱 전용 로드
async function openNativePath(filePath, targetOffset = 0, customEncoding = '') {
  if (!filePath) return;
  const lowerPath = filePath.toLowerCase();
  if (lowerPath.endsWith('.zip')) {
    await handleZipExtraction(filePath, true);
    return;
  }
  if (!lowerPath.endsWith('.txt') && !lowerPath.endsWith('.epub')) {
    showToast('TXT, EPUB, ZIP 파일만 지원합니다.');
    return;
  }

  let file_name = '';
  let file_size = 0;
  let head_b64 = '';
  let last_modified = Date.now();

  try {
    // 다이얼로그 없이 파이썬에서 파일 정보 직접 가져오기
    const fileInfo = await window.pywebview.api.get_file_info(filePath);
    if (fileInfo && !fileInfo.error) {
      file_name = fileInfo.name;
      file_size = fileInfo.size;
      head_b64 = fileInfo.head_b64;
      last_modified = fileInfo.lastModified;
    } else {
      showToast('이전 파일을 열 수 없습니다.');
      return;
    }
  } catch (err) {
    console.error('Failed to get file info from Python API', err);
    showToast('파일 정보를 가져올 수 없습니다.');
    return;
  }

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
  } else if (head_b64) {
    const binaryString = atob(head_b64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    const bomEnc = detectBomEncoding(bytes);
    if (bomEnc && bomEnc.includes('utf-16')) {
      state.encoding = bomEnc;
    } else if (state.settings.defaultEncoding) {
      state.encoding = state.settings.defaultEncoding;
    } else {
      state.encoding = detectEncoding(bytes);
    }
  } else if (state.settings.defaultEncoding) {
    state.encoding = state.settings.defaultEncoding;
  } else {
    state.encoding = 'utf-8';
  }

  DOM.encodingSelect.value = state.encoding;
  await loadBookmarksFromStorage();
  
  // 파이썬 검색 스레드 가동을 위한 워커 리셋
  if (state.searchWorker) {
    state.searchWorker.terminate();
    state.searchWorker = null;
  }

  await jumpToOffset(targetOffset);

  DOM.welcomeScreen.style.display = 'none';
  DOM.readerViewport.style.display = 'flex';
  DOM.bookmarkFloatBtn.style.display = 'flex';

  saveProgressToStorage();
}

/**
 * 네이티브 다이얼로그 팝업을 이용한 신규 파일 로드
 */
async function triggerNativeFilePicker() {
  if (!state.isNative) return;
  
  try {
    const fileInfo = await window.pywebview.api.open_file_dialog();
    if (fileInfo && !fileInfo.error) {
      if (fileInfo.is_zip) {
        if (fileInfo.extracted_path) {
          await renderInAppExplorer(fileInfo.extracted_path);
        }
        const files = fileInfo.files || [];
        showToast(`📦 압축 해제 완료 (${files.length}개 파일)`);
        showZipExtractedModal(fileInfo);
        return;
      }
      state.finishPromptShown = false;
      state.isCurrentFileDeleted = false;

      state.nativePath = fileInfo.path;
      state.nativeFileName = fileInfo.name;
      state.nativeFileSize = fileInfo.size;
      state.fileKey = generateFileKey(fileInfo.name, fileInfo.size, fileInfo.lastModified);
      
      DOM.fileTitleDisplay.textContent = fileInfo.name;
      DOM.fileTitleDisplay.setAttribute('title', fileInfo.path);

      let offset = state.pendingOffset || 0;
      let customEnc = state.pendingEncoding || '';
      state.pendingOffset = 0;
      state.pendingEncoding = '';

      if (offset === 0 && !customEnc) {
        const recents = getRecentFilesList();
        const match = recents.find(r => r.key === state.fileKey || r.nativePath === fileInfo.path || (r.name === fileInfo.name && r.size === fileInfo.size));
        if (match) {
          offset = match.offset || 0;
          customEnc = match.encoding || '';
        }
      }

      if (customEnc) {
        state.encoding = customEnc;
      } else if (fileInfo.head_b64) {
        const binaryString = atob(fileInfo.head_b64);
        const len = binaryString.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        const bomEnc = detectBomEncoding(bytes);
        if (bomEnc && bomEnc.includes('utf-16')) {
          state.encoding = bomEnc;
        } else if (state.settings.defaultEncoding) {
          state.encoding = state.settings.defaultEncoding;
        } else {
          state.encoding = detectEncoding(bytes);
        }
      } else if (state.settings.defaultEncoding) {
        state.encoding = state.settings.defaultEncoding;
      } else {
        state.encoding = 'utf-8';
      }
      DOM.encodingSelect.value = state.encoding;

      await loadBookmarksFromStorage();

      await jumpToOffset(offset);

      DOM.welcomeScreen.style.display = 'none';
      DOM.readerViewport.style.display = 'flex';
      DOM.bookmarkFloatBtn.style.display = 'flex';

      saveProgressToStorage();
    }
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
  
  DOM.readerContainer.style.fontFamily = fontStack;
  DOM.readerContainer.style.fontSize = `${s.fontSize}px`;
  DOM.readerContainer.style.lineHeight = `${s.lineHeight}`;
  DOM.readerContainer.style.setProperty('--reader-para-spacing', `${s.paraSpacing}em`);
  
  DOM.fontSizeVal.textContent = `${s.fontSize}px`;
  DOM.fontFamilySelect.value = s.fontFamily;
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

// 키보드 단축키
window.addEventListener('keydown', (e) => {
  const hasFile = state.isAndroid ? !!state.androidUri : (state.isNative ? !!state.nativePath : !!state.file);
  if (!hasFile) return;

  if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'SELECT' || document.activeElement.type === 'password' || document.activeElement.type === 'url') {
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

  // 숫자패드 방향키 2, 3 (아래), 8, 9 (위) 대응 (e.code와 e.key 모두 체크)
  const isUp = e.key === 'ArrowUp' || e.code === 'ArrowUp' || e.key === 'PageUp' || e.code === 'PageUp' || e.key === '8' || e.code === 'Numpad8' || e.key === '9' || e.code === 'Numpad9';
  const isDown = e.key === 'ArrowDown' || e.code === 'ArrowDown' || e.key === 'PageDown' || e.code === 'PageDown' || e.key === ' ' || e.code === 'Space' || e.key === '2' || e.code === 'Numpad2' || e.key === '3' || e.code === 'Numpad3';

  const scrollAmount = DOM.readerViewport.clientHeight * 0.8;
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
          showToast('이전 파일을 자동으로 불러옵니다...');
          await openNativePath(lastFile.nativePath, lastFile.offset, lastFile.encoding);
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
      window.AndroidBridge.setKeepScreenOn(reading && !!state.settings.keepScreenOn);
    }
  } catch (e) {}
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
  const p = fxTrim(path);
  let best = null;
  explorerState.roots.forEach((r) => {
    const rp = fxTrim(r.path);
    const sep = fxSep(rp);
    if (p === rp || p.startsWith(rp.endsWith(sep) ? rp : rp + sep)) {
      if (!best || rp.length > fxTrim(best.path).length) best = r;
    }
  });
  return best;
}

function fxIsRoot(path) {
  if (!path) return false;
  const p = fxTrim(path);
  return explorerState.roots.some(r => fxTrim(r.path) === p);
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

  if (!libraryState.loaded) loadLibraryIndex();
  updatePermissionBanner();
  switchExplorerTab(tab || state.settings.explorerTab || 'folder');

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
  if (tab === 'library' && !state.isAndroid) tab = 'folder';
  explorerState.tab = tab;
  FX.tabs.forEach(b => b.classList.toggle('active', b.getAttribute('data-fx-tab') === tab));
  FX.folderView.classList.toggle('active', tab === 'folder');
  FX.libraryView.classList.toggle('active', tab === 'library');
  FX.pinBtn.style.visibility = tab === 'folder' ? 'visible' : 'hidden';
  if (state.settings.explorerTab !== tab) {
    state.settings.explorerTab = tab;
    persistSettingsQuiet();
  }
  if (tab === 'library') {
    if (!libraryState.loaded) loadLibraryIndex();
    renderLibraryList();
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
  } else if (state.isNative && explorerState.roots.length === 0) {
    try {
      const drives = await window.pywebview.api.get_system_drives();
      explorerState.roots = (drives || []).map(d => ({ name: d, path: d }));
    } catch (e) {}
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
    const key = fxTrim(path);
    if (seen.has(key)) return;
    seen.add(key);
    chips.push({ name, path, pin });
  };

  if (state.isAndroid) {
    explorerState.quickLinks.forEach(l => push(l.name, l.path, false));
  } else {
    explorerState.roots.forEach(r => push(r.name, r.path, false));
  }
  (state.settings.pinnedFolders || []).forEach(p => push(`⭐ ${p.name}`, p.path, true));

  const cur = fxTrim(explorerState.currentPath || '');
  FX.chips.innerHTML = chips.map((c, i) =>
    `<button class="fx-chip ${c.pin ? 'pin' : ''} ${fxTrim(c.path) === cur ? 'active' : ''}" data-path="${escapeHTML(c.path)}">${escapeHTML(c.name)}</button>`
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
  const cur = fxTrim(explorerState.currentPath || '');
  const pinned = (state.settings.pinnedFolders || []).some(p => fxTrim(p.path) === cur);
  FX.pinBtn.textContent = pinned ? '★' : '☆';
  FX.pinBtn.classList.toggle('pinned', pinned);
}

function togglePinCurrentFolder() {
  const cur = explorerState.currentPath;
  if (!cur) return;
  const list = state.settings.pinnedFolders || [];
  const idx = list.findIndex(p => fxTrim(p.path) === fxTrim(cur));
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
      const cnt = hasIndex ? (libraryState.dirCounts.get(full) || 0) : -1;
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
    if (!hasIndex && state.isAndroid) FX.folderHint.textContent = '전체 스캔 후 사용 가능';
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
      : progressBadgeHtml(lookup(f.full, f.name, f.size));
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
      m.set(d, (m.get(d) || 0) + 1);
      if (fxIsRoot(d)) break;
      const parent = fxDirname(d);
      if (!parent || parent === d) break;
      d = parent;
    }
  });
  return m;
}

function ensureRootsLoaded() {
  if (explorerState.roots.length > 0 || !state.isAndroid) return;
  try {
    explorerState.roots = JSON.parse(window.AndroidBridge.getStorageRoots ? window.AndroidBridge.getStorageRoots() : '[]');
  } catch (e) {}
}

function loadLibraryIndex() {
  libraryState.loaded = true;
  if (!state.isAndroid || !window.AndroidBridge || !window.AndroidBridge.getLibraryIndex) return;
  ensureRootsLoaded();
  try {
    const data = JSON.parse(window.AndroidBridge.getLibraryIndex() || '{}');
    libraryState.files = Array.isArray(data.files) ? data.files : [];
    libraryState.scannedAt = data.scannedAt || 0;
  } catch (e) {
    libraryState.files = [];
    libraryState.scannedAt = 0;
  }
  libraryState.dirCounts = buildDirCounts(libraryState.files);
}

function startLibraryScan(silent = false) {
  if (!state.isAndroid || !window.AndroidBridge || !window.AndroidBridge.startLibraryScan) return;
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
    FX.libList.innerHTML = '<li class="fx-empty">기기 안의 TXT · EPUB · ZIP 파일을 찾는 중입니다...</li>';
  }
  window.AndroidBridge.startLibraryScan();
}

function maybeAutoScanLibrary() {
  if (!state.isAndroid) return;
  if (libraryState.scanning) return;
  const stale = !libraryState.scannedAt || (Date.now() - libraryState.scannedAt > LIBRARY_AUTO_RESCAN_MS);
  if (stale) startLibraryScan(true);
}

window.onLibraryScanProgress = function (found, dirs) {
  libraryState.found = found;
  updateLibraryStatus(dirs);
};

window.onLibraryScanDone = function (ok) {
  libraryState.scanning = false;
  if (ok) loadLibraryIndex();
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
      FX.libList.innerHTML = '<li class="fx-empty">기기 안의 TXT · EPUB · ZIP 파일을 찾는 중입니다...</li>';
    } else if (explorerState.needPermission) {
      FX.libList.innerHTML = '<li class="fx-empty">전체 텍스트 모아보기를 쓰려면<br>위의 <b>권한 허용</b>을 먼저 눌러 주세요.</li>';
    } else {
      FX.libList.innerHTML = '<li class="fx-empty">기기 전체에서 텍스트 파일을 찾아<br>한 목록으로 보여 드립니다.<br><button id="fx-first-scan-btn">지금 스캔하기</button></li>';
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
    if (type === 'reading' || type === 'unread') {
      if (ext === 'zip') return false;
      const pct = recentPercent(lookup(f.path, f.name, f.size));
      return type === 'reading' ? (pct >= 0 && pct < 99) : pct < 0;
    }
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
      : progressBadgeHtml(lookup(f.path, f.name, f.size));
    html += fxRowHtml(i, fxIcon(f.name), f.name, meta, right, 'file');
  }
  if (end < rows.length) {
    html += `<li class="fx-more">${rows.length - end}개 더 있음 · 아래로 스크롤</li>`;
  }
  FX.libList.insertAdjacentHTML('beforeend', html);
  libraryState.rendered = end;
}

/* ---------- 초기화 & 이벤트 ---------- */

async function initInAppExplorer() {
  FX.overlay = document.getElementById('fx-overlay');
  if (!FX.overlay) return;
  FX.backBtn = document.getElementById('fx-back-btn');
  FX.closeBtn = document.getElementById('fx-close-btn');
  FX.pinBtn = document.getElementById('fx-pin-btn');
  FX.tabs = document.querySelectorAll('.fx-tab');
  FX.permBanner = document.getElementById('fx-perm-banner');
  FX.permBtn = document.getElementById('fx-perm-btn');
  FX.folderView = document.getElementById('fx-folder-view');
  FX.libraryView = document.getElementById('fx-library-view');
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

  // 서재 탭은 안드로이드 전용
  if (!state.isAndroid) {
    const libTab = document.querySelector('.fx-tab[data-fx-tab="library"]');
    if (libTab) libTab.style.display = 'none';
    const homeLib = document.getElementById('home-library-btn');
    if (homeLib) homeLib.style.display = 'none';
    const sideLib = document.getElementById('open-library-btn');
    if (sideLib) sideLib.style.display = 'none';
  }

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
  // 길게 누르면 해당 파일이 있는 폴더로 이동
  FX.libList.addEventListener('contextmenu', (e) => {
    const li = e.target.closest('.fx-row');
    if (!li) return;
    e.preventDefault();
    const f = libraryState.rows[parseInt(li.getAttribute('data-i'), 10)];
    if (!f) return;
    switchExplorerTab('folder');
    navigateExplorer(f.dir || fxDirname(f.path));
    showToast('파일이 있는 폴더로 이동했습니다.');
  });
  FX.libList.addEventListener('scroll', () => {
    const el = FX.libList;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 300) appendLibraryBatch();
  });

  // 앱 시작 시 캐시된 서재 목록을 미리 읽어 둠 (폴더 필터용)
  if (state.isAndroid) loadLibraryIndex();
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
