/**
 * 대용량 파일 백그라운드 검색을 위한 Web Worker
 */

// CP949/EUC-KR 인코딩에서의 문자열 바이트 길이 계산기
function getCP949ByteLength(str) {
  let length = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    // ASCII 범위 내 문자는 1바이트, 나머지는 CP949에서 한글 등 2바이트로 처리
    if (code <= 0x7f) {
      length += 1;
    } else {
      length += 2;
    }
  }
  return length;
}

// UTF-8 인코딩에서의 문자열 바이트 길이 계산기 (TextEncoder 사용)
const utf8Encoder = new TextEncoder();
function getUTF8ByteLength(str) {
  return utf8Encoder.encode(str).length;
}

// UTF-16 (LE/BE) 인코딩에서의 문자열 바이트 길이 계산기
function getUTF16ByteLength(str) {
  return str.length * 2;
}

self.onmessage = async function (e) {
  const { file, query, caseSensitive, encoding, chunkSize = 1024 * 1024 } = e.data;

  if (!file || !query) {
    self.postMessage({ type: 'error', message: '유효하지 않은 검색 매개변수입니다.' });
    return;
  }

  const fileSize = file.size;
  const queryLower = caseSensitive ? query : query.toLowerCase();
  const queryLen = query.length;
  const encLower = (encoding || 'utf-8').toLowerCase();
  const isUtf16 = encLower.includes('utf-16');

  // 매칭 검색 시 청크 경계에 있는 단어를 놓치지 않기 위해 중첩(overlap) 영역 설정
  // 검색어의 문자 길이보다 충분히 긴 바이트 크기(예: 검색어 길이 * 4)로 오버랩 적용 (UTF-16을 위해 항상 짝수로 유지)
  let overlapSize = Math.max(128, queryLen * 4);
  if (overlapSize % 2 !== 0) overlapSize += 1;

  let offset = 0;
  let matches = [];
  const decoder = new TextDecoder(encoding || 'utf-8', { fatal: false });

  // 바이트 길이 계산 함수 결정
  const getByteLength = isUtf16
    ? getUTF16ByteLength
    : (encLower.includes('kr') ? getCP949ByteLength : getUTF8ByteLength);

  try {
    while (offset < fileSize) {
      // 청크 조각 슬라이싱 (오버랩 포함, UTF-16 정렬을 위해 짝수 크기 보장)
      let currentChunkSize = Math.min(chunkSize - (chunkSize % 2), fileSize - offset);
      let readSize = Math.min(currentChunkSize + overlapSize, fileSize - offset);
      if (isUtf16 && readSize % 2 !== 0 && readSize > 1) {
        readSize -= 1;
      }
      
      const slice = file.slice(offset, offset + readSize);
      const arrayBuffer = await slice.arrayBuffer();
      const uint8 = new Uint8Array(arrayBuffer);
      let bomLen = 0;
      if (offset === 0 && isUtf16 && uint8.length >= 2) {
        if ((uint8[0] === 0xFF && uint8[1] === 0xFE) || (uint8[0] === 0xFE && uint8[1] === 0xFF)) {
          bomLen = 2;
        }
      }
      
      // 디코딩 수행
      let text = decoder.decode(arrayBuffer);
      let textToSearch = caseSensitive ? text : text.toLowerCase();
      
      let index = textToSearch.indexOf(queryLower);
      
      while (index !== -1) {
        // 중첩 범위로 인해 다음 청크에서 중복 검색되는 것을 방지하기 위한 필터링
        // 매칭된 문자의 시작 위치가 현재 청크 범위 내(currentChunkSize에 따른 바이트 위치 이전)에 있어야 함
        const textBeforeMatch = text.substring(0, index);
        const matchByteOffsetInChunk = getByteLength(textBeforeMatch) + bomLen;
        
        // 검색된 인덱스의 바이트 오프셋이 이번 실제 청크 크기를 초과하면 다음 청크로 검색을 양보함
        if (matchByteOffsetInChunk >= currentChunkSize && offset + currentChunkSize < fileSize) {
          break;
        }

        const absoluteByteOffset = offset + matchByteOffsetInChunk;

        // 화면에 표기할 앞뒤 요약 텍스트 추출 (매칭 위치 기준 앞 30자, 뒤 30자)
        const contextStart = Math.max(0, index - 30);
        const contextEnd = Math.min(text.length, index + queryLen + 40);
        let snippet = text.substring(contextStart, contextEnd).replace(/\r?\n/g, ' ');
        
        // 검색어 하이라이팅을 위한 매치 정보 구성
        matches.push({
          offset: absoluteByteOffset,
          snippet: snippet,
          matchIndex: index - contextStart,
          matchLength: queryLen
        });

        // 100개마다 혹은 주기적으로 메인 스레드에 실시간 전송하여 뷰 업데이트
        if (matches.length >= 50) {
          self.postMessage({ type: 'results', matches });
          matches = [];
        }

        // 동일 청크 내 다음 검색
        index = textToSearch.indexOf(queryLower, index + 1);
      }

      offset += currentChunkSize;

      // 진행 상황 보고
      const percent = Math.min(100, Math.round((offset / fileSize) * 100));
      self.postMessage({ type: 'progress', progress: percent });

      // 메인 스레드가 멈추지 않도록 약간의 양보(yield)
      await new Promise(r => setTimeout(r, 0));
    }

    // 남은 결과 전송 및 완료 알림
    if (matches.length > 0) {
      self.postMessage({ type: 'results', matches });
    }
    self.postMessage({ type: 'done', totalMatches: matches.length });

  } catch (error) {
    self.postMessage({ type: 'error', message: `검색 중 오류 발생: ${error.message}` });
  }
};
