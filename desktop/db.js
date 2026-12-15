// DB 이름 및 버전 설정
const DB_NAME = 'LargeTextViewerDB';
const DB_VERSION = 1;
const STORE_NAME = 'file_handles';

/**
 * IndexedDB 데이터베이스 초기화 및 인스턴스 반환
 * @returns {Promise<IDBDatabase>}
 */
function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = (event) => {
      resolve(event.target.result);
    };

    request.onerror = (event) => {
      reject(`Database error: ${event.target.errorCode}`);
    };
  });
}

/**
 * 파일 핸들(FileSystemFileHandle)을 IndexedDB에 저장합니다.
 * @param {string} key 파일 식별키 (파일명 + 파일크기 등)
 * @param {FileSystemFileHandle} handle
 * @returns {Promise<void>}
 */
async function saveFileHandle(key, handle) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.put(handle, key);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/**
 * IndexedDB에서 파일 핸들을 조회합니다.
 * @param {string} key 파일 식별키
 * @returns {Promise<FileSystemFileHandle|null>}
 */
async function getFileHandle(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(key);

    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

/**
 * IndexedDB에 저장된 특정 파일 핸들을 삭제합니다.
 * @param {string} key 파일 식별키
 * @returns {Promise<void>}
 */
async function deleteFileHandle(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.delete(key);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/**
 * 저장된 모든 파일 핸들의 키 목록을 반환합니다.
 * @returns {Promise<string[]>}
 */
async function listFileHandles() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.getAllKeys();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

// 모듈로 사용할 수 있도록 전역 객체에 등록하거나 export 처리
window.FileDB = {
  saveFileHandle,
  getFileHandle,
  deleteFileHandle,
  listFileHandles
};
