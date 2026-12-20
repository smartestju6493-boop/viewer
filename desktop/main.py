import os
import sys
import webview
import json
import base64
import threading
import zipfile
import re
import html
import hashlib
import urllib.parse
import socket
import secrets
import time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import xml.etree.ElementTree as ET

class API:
    def __init__(self):
        # 로컬 설정 파일명 결정
        # 사용자의 홈 디렉터리에 저장하여 실행 위치 권한 제한 회피
        self.config_path = os.path.join(os.path.expanduser('~'), '.large_text_viewer_config.json')
        # 전체 텍스트(서재) 스캔 결과 캐시
        self.library_path = os.path.join(os.path.expanduser('~'), '.large_text_viewer_library.json')
        self._scan_lock = threading.Lock()
        self._scan_running = False
        self._scan_cancel = False
        # 검색 세대 번호: 새 검색/취소 시 증가시켜 이전 검색 스레드를 중단
        self._search_gen = 0
        # 같은 와이파이에서 폰이 이 PC 서재를 여는 서버
        self.lan_path = os.path.join(os.path.expanduser('~'), '.large_text_viewer_lan.json')
        self._lan_http = None
        self._lan_udp_stop = None
        self._lan_lock = threading.Lock()

    @staticmethod
    def _py_encoding(encoding):
        """JS 쪽 인코딩 이름을 파이썬 코덱으로 변환합니다.
        euc-kr 은 확장 한글(똠, 햏 등)을 포함하는 cp949 로 읽어야 글자 깨짐과 오프셋 오차가 없습니다."""
        enc = (encoding or 'utf-8').lower()
        if 'kr' in enc or '949' in enc:
            return 'cp949'
        if enc in ('utf-16', 'utf-16le'):
            return 'utf-16-le'
        if enc == 'utf-16be':
            return 'utf-16-be'
        return enc

    def detect_encoding(self, file_path):
        """파일 앞부분 64KB 로 인코딩을 추정합니다: utf-8 / euc-kr / utf-16le / utf-16be"""
        try:
            with open(file_path, 'rb') as f:
                buf = f.read(64 * 1024)
        except Exception:
            return 'utf-8'
        n = len(buf)
        if n == 0:
            return 'utf-8'
        if buf.startswith(b'\xef\xbb\xbf'):
            return 'utf-8'
        if buf.startswith(b'\xff\xfe'):
            return 'utf-16le'
        if buf.startswith(b'\xfe\xff'):
            return 'utf-16be'

        # BOM 없는 UTF-16 추정 (짝/홀수 위치의 0x00 비율)
        sample = buf[:8192]
        zero_even = sum(1 for i in range(0, len(sample), 2) if sample[i] == 0)
        zero_odd = sum(1 for i in range(1, len(sample), 2) if sample[i] == 0)
        if zero_odd > len(sample) // 8 and zero_odd > zero_even * 4:
            return 'utf-16le'
        if zero_even > len(sample) // 8 and zero_even > zero_odd * 4:
            return 'utf-16be'

        # 버퍼 끝에서 잘린 UTF-8 멀티바이트 시퀀스는 검사에서 제외
        end = n
        k = end - 1
        back = 0
        while k >= 0 and back < 4 and (buf[k] & 0xC0) == 0x80:
            k -= 1
            back += 1
        if k >= 0 and (buf[k] & 0x80):
            lead = buf[k]
            need = 4 if lead >= 0xF0 else 3 if lead >= 0xE0 else 2 if lead >= 0xC0 else 1
            if end - k < need:
                end = k
        try:
            buf[:end].decode('utf-8')
            return 'utf-8'
        except UnicodeDecodeError:
            return 'euc-kr'

    def extract_epub_to_txt(self, epub_path, txt_path):
        """
        EPUB zip 파일 내부의 spine 순서대로 XHTML 파일들의 텍스트 본문을 추출하여
        단일 txt 파일로 병합 및 저장합니다.
        """
        try:
            with zipfile.ZipFile(epub_path, 'r') as epub:
                # 1. container.xml 을 읽어 content.opf 경로 획득
                try:
                    container_data = epub.read('META-INF/container.xml')
                    root = ET.fromstring(container_data)
                    ns = {'ns': 'urn:oasis:names:tc:opendocument:xmlns:container'}
                    rootfile = root.find('.//ns:rootfile', ns)
                    if rootfile is None:
                        rootfile = root.find('.//rootfile')
                    opf_path = rootfile.attrib['full-path']
                except Exception:
                    opf_path = None
                    for name in epub.namelist():
                        if name.endswith('.opf'):
                            opf_path = name
                            break
                    if not opf_path:
                        raise Exception("OPF 파일을 컨테이너에서 찾을 수 없습니다.")

                opf_dir = os.path.dirname(opf_path)

                # 2. content.opf 파싱하여 manifest 및 spine 정보 추출
                opf_data = epub.read(opf_path)
                opf_root = ET.fromstring(opf_data)
                
                namespaces = {
                    'opf': 'http://www.idpf.org/2007/opf',
                    'dc': 'http://purl.org/dc/elements/1.1/'
                }
                
                manifest_items = {}
                manifest_tag = opf_root.find('.//opf:manifest', namespaces)
                if manifest_tag is None:
                    manifest_tag = opf_root.find('.//manifest')
                
                if manifest_tag is not None:
                    for item in manifest_tag.findall('.//opf:item', namespaces) or manifest_tag.findall('.//item'):
                        item_id = item.attrib.get('id')
                        href = item.attrib.get('href')
                        if item_id and href:
                            if opf_dir:
                                full_href = os.path.normpath(os.path.join(opf_dir, href)).replace('\\', '/')
                            else:
                                full_href = href
                            manifest_items[item_id] = full_href

                spine_tag = opf_root.find('.//opf:spine', namespaces)
                if spine_tag is None:
                    spine_tag = opf_root.find('.//spine')
                    
                spine_itemrefs = []
                if spine_tag is not None:
                    for itemref in spine_tag.findall('.//opf:itemref', namespaces) or spine_tag.findall('.//itemref'):
                        idref = itemref.attrib.get('idref')
                        if idref in manifest_items:
                            spine_itemrefs.append(manifest_items[idref])

                if not spine_itemrefs:
                    for item_id, href in manifest_items.items():
                        if href.endswith(('.html', '.xhtml', '.htm')):
                            spine_itemrefs.append(href)

                # 3. XHTML 본문 순회하며 텍스트 파싱 및 결합
                txt_content = []
                for html_rel_path in spine_itemrefs:
                    html_rel_path = urllib.parse.unquote(html_rel_path)
                    
                    if html_rel_path not in epub.namelist():
                        found_name = None
                        for name in epub.namelist():
                            if name.endswith(os.path.basename(html_rel_path)):
                                found_name = name
                                break
                        if found_name:
                            html_rel_path = found_name
                        else:
                            continue

                    try:
                        html_bytes = epub.read(html_rel_path)
                        html_text = None
                        for enc in ['utf-8', 'euc-kr', 'cp949', 'utf-16']:
                            try:
                                html_text = html_bytes.decode(enc)
                                break
                            except Exception:
                                continue
                        if not html_text:
                            html_text = html_bytes.decode('utf-8', errors='replace')

                        html_text = re.sub(r'<(style|script)[^>]*?>([\s\S]*?)</\1>', '', html_text, flags=re.IGNORECASE)
                        html_text = re.sub(r'<br\s*/?>', '\n', html_text, flags=re.IGNORECASE)
                        html_text = re.sub(r'</?(p|div|h[1-6]|li|tr|blockquote)[^>]*?>', '\n', html_text, flags=re.IGNORECASE)
                        
                        plain_text = re.sub(r'<[^>]+?>', '', html_text)
                        plain_text = html.unescape(plain_text)
                        
                        lines = [line.strip() for line in plain_text.splitlines()]
                        cleaned_lines = []
                        prev_empty = False
                        for line in lines:
                            if line:
                                cleaned_lines.append(line)
                                prev_empty = False
                            else:
                                if not prev_empty:
                                    cleaned_lines.append('')
                                    prev_empty = True
                        
                        txt_content.append('\n'.join(cleaned_lines))
                    except Exception as e:
                        print(f"XHTML 파싱 오류 ({html_rel_path}): {e}")
                        continue

                final_txt = '\n\n'.join(txt_content)
                os.makedirs(os.path.dirname(txt_path), exist_ok=True)
                with open(txt_path, 'w', encoding='utf-8') as f:
                    f.write(final_txt)
                return True
        except Exception as e:
            print(f"EPUB 추출 오류: {e}")
            return False

    def _get_epub_cache_path(self, epub_path):
        """
        EPUB 파일의 수정 시간과 경로 해시값을 대조하여
        임시 캐시 경로를 구하고 필요 시 텍스트 추출을 수행합니다.
        """
        if not epub_path.lower().endswith('.epub'):
            return epub_path
            
        try:
            mtime = int(os.path.getmtime(epub_path))
            path_hash = hashlib.md5(epub_path.encode('utf-8')).hexdigest()
            
            cache_dir = os.path.join(os.path.expanduser('~'), '.large_text_viewer_cache')
            base_name = os.path.basename(epub_path)
            cache_file = os.path.join(cache_dir, f"{path_hash}_{mtime}_{base_name}.txt")
            
            if not os.path.exists(cache_file):
                if os.path.exists(cache_dir):
                    for f in os.listdir(cache_dir):
                        if f.startswith(path_hash):
                            try:
                                os.remove(os.path.join(cache_dir, f))
                            except Exception:
                                pass
                
                success = self.extract_epub_to_txt(epub_path, cache_file)
                if not success:
                    return epub_path
            
            return cache_file
        except Exception as e:
            print(f"EPUB 캐시 매핑 실패: {e}")
            return epub_path

    def get_system_drives(self):
        """윈도우 디바이스 드라이브 목록을 획득합니다."""
        import string
        from ctypes import windll
        
        drives = []
        bitmask = windll.kernel32.GetLogicalDrives()
        for letter in string.ascii_uppercase:
            if bitmask & 1:
                drives.append(f"{letter}:\\")
            bitmask >>= 1
        return drives

    def list_directory(self, dir_path=None):
        """지정한 디렉터리의 폴더 및 지원 파일 목록을 반환합니다."""
        if not dir_path:
            # 기본값으로 사용자 홈 디렉터리 지정
            dir_path = os.path.expanduser('~')
            
        dir_path = os.path.abspath(dir_path)
        if not os.path.exists(dir_path) or not os.path.isdir(dir_path):
            return {'error': '존재하지 않는 디렉터리입니다.'}
            
        try:
            items = []
            parent_path = os.path.dirname(dir_path)
            if parent_path == dir_path:
                parent_path = None
                
            supported_exts = ('.txt', '.epub', '.zip')
            
            for entry in os.scandir(dir_path):
                try:
                    if entry.name.startswith('.'):
                        continue
                        
                    is_dir = entry.is_dir()
                    if not is_dir:
                        if not entry.name.lower().endswith(supported_exts):
                            continue
                            
                    stat = entry.stat()
                    items.append({
                        'name': entry.name,
                        'is_dir': is_dir,
                        'size': 0 if is_dir else stat.st_size,
                        'mtime': int(stat.st_mtime * 1000)
                    })
                except Exception:
                    continue
            
            items.sort(key=lambda x: (not x['is_dir'], x['name'].lower()))
            
            return {
                'current_path': dir_path,
                'parent_path': parent_path,
                'items': items,
                'home_path': os.path.expanduser('~'),
                'quick_links': self._quick_links()
            }
        except Exception as e:
            return {'error': str(e)}

    def _quick_links(self):
        """탐색기 상단 빠른 이동 버튼 (존재하는 폴더만)"""
        home = os.path.expanduser('~')
        candidates = [
            ('홈', home),
            ('바탕 화면', os.path.join(home, 'Desktop')),
            ('다운로드', os.path.join(home, 'Downloads')),
            ('문서', os.path.join(home, 'Documents')),
            ('카카오톡 받은 파일', os.path.join(home, 'Documents', '카카오톡 받은 파일')),
            ('카카오톡 받은 파일', os.path.join(home, 'OneDrive', '문서', '카카오톡 받은 파일')),
            ('OneDrive 바탕 화면', os.path.join(home, 'OneDrive', 'Desktop')),
            ('OneDrive 바탕 화면', os.path.join(home, 'OneDrive', '바탕 화면')),
            ('OneDrive 문서', os.path.join(home, 'OneDrive', '문서')),
            ('OneDrive 문서', os.path.join(home, 'OneDrive', 'Documents')),
        ]
        links = []
        seen_names = set()
        for name, path in candidates:
            if name in seen_names:
                continue
            if os.path.isdir(path):
                links.append({'name': name, 'path': path})
                seen_names.add(name)
        try:
            for d in self.get_system_drives():
                links.append({'name': d.rstrip('\\'), 'path': d})
        except Exception:
            pass
        return links

    def _resolve_local_file_path(self, file_name, file_size, extra_dirs=None):
        """파일 이름과 크기로 로컬 디렉터리에서 실제 경로를 탐색합니다."""
        user_profile = os.path.expanduser('~')
        search_dirs = []
        if extra_dirs:
            for d in extra_dirs:
                if d and os.path.exists(d) and d not in search_dirs:
                    search_dirs.append(d)
        standard_subdirs = [
            'Downloads', 'Documents', 'Desktop',
            r'OneDrive\문서\카카오톡 받은 파일', r'Documents\카카오톡 받은 파일',
            r'OneDrive\Desktop', r'OneDrive\Downloads', r'OneDrive\Documents', r'OneDrive\문서'
        ]
        for sub in standard_subdirs:
            p = os.path.join(user_profile, sub)
            if os.path.exists(p) and p not in search_dirs:
                search_dirs.append(p)
        if os.path.exists(user_profile) and user_profile not in search_dirs:
            search_dirs.append(user_profile)

        for d in search_dirs:
            try:
                target_path = os.path.join(d, file_name)
                if os.path.exists(target_path) and os.path.isfile(target_path):
                    actual_size = os.path.getsize(target_path)
                    if actual_size == file_size or file_name.lower().endswith('.epub'):
                        return target_path
            except Exception:
                continue
        return ''

    def load_config(self):
        """로컬 JSON 설정 파일을 로드하여 JS에 반환합니다. (누락된 progress_* 기록 자동 복구 포함)"""
        if os.path.exists(self.config_path):
            try:
                with open(self.config_path, 'r', encoding='utf-8') as f:
                    config = json.load(f)
                
                recent_list = config.get('recent_files', [])
                recent_map = {item['key']: item for item in recent_list if isinstance(item, dict) and 'key' in item}
                extra_dirs = []
                for item in recent_list:
                    np = item.get('nativePath')
                    if np:
                        parent = os.path.dirname(np)
                        if parent and parent not in extra_dirs:
                            extra_dirs.append(parent)
                
                modified = False
                for k, v in list(config.items()):
                    if k.startswith('progress_') and isinstance(v, dict):
                        file_key = k[len('progress_'):]
                        offset = v.get('offset', 0)
                        encoding = v.get('encoding', 'utf-8')
                        saved_at = v.get('savedAt', 0)
                        
                        if file_key in recent_map:
                            existing = recent_map[file_key]
                            if saved_at > existing.get('date', 0) or offset != existing.get('offset', 0):
                                existing['offset'] = offset
                                existing['encoding'] = encoding
                                if saved_at > existing.get('date', 0):
                                    existing['date'] = saved_at
                                modified = True
                            if not existing.get('nativePath'):
                                resolved = self._resolve_local_file_path(existing.get('name', ''), existing.get('size', 0), extra_dirs)
                                if resolved:
                                    existing['nativePath'] = resolved
                                    modified = True
                        else:
                            parts = file_key.rsplit('_', 2)
                            if len(parts) == 3:
                                fname, fsize_str, _ = parts
                                try:
                                    fsize = int(fsize_str)
                                except Exception:
                                    fsize = 0
                                if fsize > 0 and fname.lower().endswith(('.txt', '.epub')):
                                    resolved = self._resolve_local_file_path(fname, fsize, extra_dirs)
                                    recent_map[file_key] = {
                                        'key': file_key,
                                        'name': fname,
                                        'size': fsize,
                                        'offset': offset,
                                        'encoding': encoding,
                                        'date': saved_at,
                                        'nativePath': resolved
                                    }
                                    modified = True

                if modified:
                    merged_recents = sorted(recent_map.values(), key=lambda x: x.get('date', 0), reverse=True)
                    config['recent_files'] = merged_recents
                    self.save_config(config)
                
                return config
            except Exception as e:
                print(f"설정 로드 실패: {e}")
        return {}

    def save_config(self, config_data):
        """JS로부터 받은 설정(설정, 최근파일, 북마크 등)을 로컬 JSON 파일로 보존합니다."""
        try:
            with open(self.config_path, 'w', encoding='utf-8') as f:
                json.dump(config_data, f, ensure_ascii=False, indent=2)
            return True
        except Exception as e:
            print(f"설정 저장 실패: {e}")
            return False

    def open_file_dialog(self):
        """네이티브 파일 선택 창을 띄우고 선택된 파일 정보를 반환합니다."""
        active_window = webview.active_window()
        if not active_window:
            return None

        # 파일 유형 필터 (TXT, EPUB, ZIP 지원)
        file_types = ('Supported Files (*.txt;*.epub;*.zip)', 'Text Files (*.txt)', 'EPUB Books (*.epub)', 'ZIP Archives (*.zip)')
        result = active_window.create_file_dialog(webview.OPEN_DIALOG, allow_multiple=False, file_types=file_types)
        
        if result and len(result) > 0:
            file_path = result[0]
            if file_path.lower().endswith('.zip'):
                return self.extract_zip(file_path)
            try:
                actual_path = self._get_epub_cache_path(file_path)
                file_size = os.path.getsize(actual_path)
                file_name = os.path.basename(file_path)
                last_modified = int(os.path.getmtime(file_path) * 1000)
                
                # 파일 인코딩 분석을 위해 초기 10KB 바이너리 데이터 획득
                with open(actual_path, 'rb') as f:
                    head_bytes = f.read(10240)
                
                # 바이너리 데이터를 안전하게 전달하기 위해 Base64 인코딩
                head_b64 = base64.b64encode(head_bytes).decode('utf-8')

                return {
                    'path': file_path,
                    'name': file_name,
                    'size': file_size,
                    'lastModified': last_modified,
                    'head_b64': head_b64
                }
            except Exception as e:
                print(f"파일 다이얼로그 처리 실패: {e}")
                return {'error': str(e)}
        return None

    def find_dropped_file(self, file_name, file_size):
        """드롭된 파일의 이름과 크기를 바탕으로 시스템 내 주요 디렉토리에서 실제 절대 경로를 찾아냅니다."""
        search_dirs = [
            os.path.expanduser('~'),
            os.path.join(os.path.expanduser('~'), 'Downloads'),
            os.path.join(os.path.expanduser('~'), 'Documents'),
            os.path.join(os.path.expanduser('~'), 'Desktop')
        ]
        
        try:
            config = self.load_config()
            if config and 'recent_files' in config:
                for item in config['recent_files']:
                    if 'nativePath' in item and item['nativePath']:
                        parent = os.path.dirname(item['nativePath'])
                        if parent and os.path.exists(parent) and parent not in search_dirs:
                            search_dirs.append(parent)
        except Exception:
            pass

        try:
            if config and 'settings' in config and 'lastExplorerPath' in config['settings']:
                last_path = config['settings']['lastExplorerPath']
                if last_path and os.path.exists(last_path) and last_path not in search_dirs:
                    search_dirs.append(last_path)
        except Exception:
            pass

        for d in search_dirs:
            if not d or not os.path.exists(d) or not os.path.isdir(d):
                continue
            
            target_path = os.path.join(d, file_name)
            if os.path.exists(target_path) and os.path.isfile(target_path):
                try:
                    actual_size = os.path.getsize(target_path)
                    if actual_size == file_size:
                        return {'path': target_path}
                except Exception:
                    continue
        
        for d in [os.path.join(os.path.expanduser('~'), 'Downloads'), os.path.join(os.path.expanduser('~'), 'Documents')]:
            if not os.path.exists(d) or not os.path.isdir(d):
                continue
            try:
                for entry in os.scandir(d):
                    if entry.is_dir() and not entry.name.startswith('.'):
                        sub_path = os.path.join(entry.path, file_name)
                        if os.path.exists(sub_path) and os.path.isfile(sub_path):
                            if os.path.getsize(sub_path) == file_size:
                                return {'path': sub_path}
            except Exception:
                continue

        return {'error': '파일의 실제 경로를 찾을 수 없습니다.'}

    def extract_zip(self, zip_path):
        """ZIP 압축 파일을 해제하고 해제된 폴더 경로와 추출된 파일 목록을 반환합니다. (한글 CP949/UTF-8 파일명 자동 복원)"""
        if not os.path.exists(zip_path):
            return {'error': '압축 파일이 존재하지 않습니다.'}
        try:
            parent_dir = os.path.dirname(os.path.abspath(zip_path))
            base_name = os.path.splitext(os.path.basename(zip_path))[0].strip() or 'extracted_zip'
            dest_root = os.path.join(parent_dir, base_name)
            os.makedirs(dest_root, exist_ok=True)

            extracted_files = []
            supported_exts = ('.txt', '.epub', '.zip')

            with zipfile.ZipFile(zip_path, 'r') as zf:
                for info in zf.infolist():
                    raw_name = info.filename
                    if not (info.flag_bits & 0x800):
                        try:
                            raw_bytes = raw_name.encode('cp437')
                            try:
                                decoded_name = raw_bytes.decode('utf-8')
                            except UnicodeDecodeError:
                                decoded_name = raw_bytes.decode('cp949', errors='replace')
                        except Exception:
                            decoded_name = raw_name
                    else:
                        decoded_name = raw_name

                    clean_name = decoded_name.replace('\\', '/').strip()
                    while clean_name.startswith('/') or clean_name.startswith('./') or clean_name.startswith('../'):
                        if clean_name.startswith('/'):
                            clean_name = clean_name[1:]
                        elif clean_name.startswith('./'):
                            clean_name = clean_name[2:]
                        elif clean_name.startswith('../'):
                            clean_name = clean_name[3:]

                    if not clean_name or '__MACOSX' in clean_name:
                        continue

                    out_path = os.path.abspath(os.path.join(dest_root, clean_name))
                    if not out_path.startswith(os.path.abspath(dest_root)):
                        continue

                    if info.is_dir() or decoded_name.endswith('/'):
                        os.makedirs(out_path, exist_ok=True)
                    else:
                        if out_path.lower().endswith(supported_exts):
                            os.makedirs(os.path.dirname(out_path), exist_ok=True)
                            with zf.open(info) as src, open(out_path, 'wb') as dst:
                                while True:
                                    buf = src.read(65536)
                                    if not buf:
                                        break
                                    dst.write(buf)
                            extracted_files.append(out_path)

            final_dir = dest_root
            while True:
                try:
                    entries = [os.path.join(final_dir, e) for e in os.listdir(final_dir) if not e.startswith('.')]
                    if len(entries) == 1 and os.path.isdir(entries[0]):
                        final_dir = entries[0]
                    else:
                        break
                except Exception:
                    break

            extracted_files.sort(key=lambda p: os.path.basename(p).lower())
            file_items = []
            for p in extracted_files:
                try:
                    sz = os.path.getsize(p)
                except Exception:
                    sz = 0
                file_items.append({
                    'name': os.path.basename(p),
                    'path': p,
                    'size': sz
                })

            return {
                'success': True,
                'is_zip': True,
                'zip_name': os.path.basename(zip_path),
                'extracted_path': final_dir,
                'count': len(extracted_files),
                'files': extracted_files,
                'file_items': file_items
            }
        except Exception as e:
            print(f"ZIP 압축 해제 실패: {e}")
            return {'error': f"압축 해제 실패: {str(e)}"}

    def get_file_info(self, file_path):
        """다이얼로그 없이 특정 파일의 메타데이터 정보를 즉시 반환합니다."""
        if not os.path.exists(file_path):
            return {'error': '파일이 존재하지 않습니다.'}
        try:
            actual_path = self._get_epub_cache_path(file_path)
            file_size = os.path.getsize(actual_path)
            file_name = os.path.basename(file_path)
            last_modified = int(os.path.getmtime(file_path) * 1000)
            
            with open(actual_path, 'rb') as f:
                head_bytes = f.read(10240)
            
            head_b64 = base64.b64encode(head_bytes).decode('utf-8')
            detected = 'utf-8' if file_path.lower().endswith('.epub') else self.detect_encoding(actual_path)
            return {
                'path': file_path,
                'name': file_name,
                'size': file_size,
                'lastModified': last_modified,
                'head_b64': head_b64,
                'detected_encoding': detected
            }
        except Exception as e:
            print(f"파일 정보 획득 실패: {e}")
            return {'error': str(e)}

    def find_dropped_file(self, name, size):
        """JS에서 드롭된 파일의 이름과 크기를 바탕으로 로컬 디렉토리에서 매칭되는 절대 경로를 찾아 반환합니다."""
        import os
        search_dirs = []
        
        # 1. 최근 파일들의 디렉토리 추가
        config = self.load_config()
        recent = config.get('recent_files', [])
        for r in recent:
            path = r.get('nativePath')
            if path:
                dir_name = os.path.dirname(path)
                if os.path.exists(dir_name) and dir_name not in search_dirs:
                    search_dirs.append(dir_name)
                    
        # 2. 사용자 기본 디렉토리들 추가
        user_profile = os.path.expanduser('~')
        standard_subdirs = [
            'Desktop', 'Downloads', 'Documents',
            r'OneDrive\Desktop', r'OneDrive\Downloads', r'OneDrive\Documents'
        ]
        for sub in standard_subdirs:
            p = os.path.join(user_profile, sub)
            if os.path.exists(p) and p not in search_dirs:
                search_dirs.append(p)
                
        # 3. 검색 디렉토리들 내부에서 즉시 매칭되는 파일 찾기 (직속 파일만 빠르게 조회)
        for d in search_dirs:
            try:
                target_path = os.path.join(d, name)
                if os.path.exists(target_path):
                    stat = os.stat(target_path)
                    if stat.st_size == size:
                        return {'path': target_path}
            except Exception:
                continue
                
        return {'error': '파일 경로를 찾을 수 없습니다.'}


    def read_chunk(self, file_path, offset, size_kb, encoding):
        """
        요청한 바이트 오프셋에서 라인 단위로 맞추어 텍스트 청크를 잘라 읽어옵니다.
        (UTF-8, EUC-KR, UTF-16LE, UTF-16BE 멀티바이트 및 2바이트 개행 경계 정렬 완벽 지원)
        """
        if not os.path.exists(file_path):
            return {'error': '파일이 존재하지 않습니다.'}

        try:
            actual_path = self._get_epub_cache_path(file_path)
            if file_path.lower().endswith('.epub'):
                encoding = 'utf-8'

            enc_lower = encoding.lower()
            encoding = self._py_encoding(encoding)
            is_utf16_le = 'utf-16le' in enc_lower or enc_lower == 'utf-16'
            is_utf16_be = 'utf-16be' in enc_lower
            is_utf16 = is_utf16_le or is_utf16_be

            file_size = os.path.getsize(actual_path)
            target_size = size_kb * 1024

            if is_utf16:
                offset = max(0, offset - (offset % 2))
                slice_start = max(0, (offset - 2048) & ~1)
                slice_end = min(file_size, (offset + target_size + 4096) & ~1)
            else:
                offset = max(0, offset)
                slice_start = max(0, offset - 2048)
                slice_end = min(file_size, offset + target_size + 4096)

            read_len = max(0, slice_end - slice_start)

            with open(actual_path, 'rb') as f:
                f.seek(slice_start)
                bytes_data = f.read(read_len)

            actual_start = offset
            actual_end = min(file_size, offset + target_size)
            if is_utf16:
                actual_end -= (actual_end % 2)

            # 1) 시작 오프셋 보정
            if offset > 0 and len(bytes_data) > 0:
                relative_req_start = min(len(bytes_data), offset - slice_start)
                if is_utf16_le:
                    already_line_start = (relative_req_start >= 2 and bytes_data[relative_req_start - 2] == 10 and bytes_data[relative_req_start - 1] == 0)
                    if not already_line_start:
                        newline_pos = -1
                        search_limit = min(len(bytes_data) - 1, relative_req_start + 4096)
                        start_idx = relative_req_start - (relative_req_start % 2)
                        for idx in range(start_idx, search_limit, 2):
                            if bytes_data[idx] == 10 and bytes_data[idx + 1] == 0:
                                newline_pos = idx
                                break
                        if newline_pos != -1:
                            actual_start = slice_start + newline_pos + 2
                        else:
                            aligned_idx = start_idx
                            if aligned_idx + 1 < len(bytes_data) and (bytes_data[aligned_idx + 1] & 0xFC) == 0xDC:
                                aligned_idx += 2  # Low Surrogate 건너뛰기
                            actual_start = slice_start + aligned_idx
                elif is_utf16_be:
                    already_line_start = (relative_req_start >= 2 and bytes_data[relative_req_start - 2] == 0 and bytes_data[relative_req_start - 1] == 10)
                    if not already_line_start:
                        newline_pos = -1
                        search_limit = min(len(bytes_data) - 1, relative_req_start + 4096)
                        start_idx = relative_req_start - (relative_req_start % 2)
                        for idx in range(start_idx, search_limit, 2):
                            if bytes_data[idx] == 0 and bytes_data[idx + 1] == 10:
                                newline_pos = idx
                                break
                        if newline_pos != -1:
                            actual_start = slice_start + newline_pos + 2
                        else:
                            aligned_idx = start_idx
                            if aligned_idx + 1 < len(bytes_data) and (bytes_data[aligned_idx] & 0xFC) == 0xDC:
                                aligned_idx += 2  # Low Surrogate 건너뛰기
                            actual_start = slice_start + aligned_idx
                else:
                    already_line_start = (relative_req_start >= 1 and bytes_data[relative_req_start - 1] == 10)
                    if not already_line_start:
                        newline_pos = -1
                        search_limit = min(len(bytes_data), relative_req_start + 4096)
                        for idx in range(relative_req_start, search_limit):
                            if bytes_data[idx] == 10:
                                newline_pos = idx
                                break
                        if newline_pos != -1:
                            actual_start = slice_start + newline_pos + 1
                        else:
                            skip = 0
                            if enc_lower == 'utf-8':
                                while relative_req_start + skip < len(bytes_data) and (bytes_data[relative_req_start + skip] & 0xC0) == 0x80:
                                    skip += 1
                            elif 'kr' in enc_lower or '949' in enc_lower:
                                kr_count = 0
                                for j in range(relative_req_start):
                                    if bytes_data[j] > 127:
                                        kr_count += 1
                                    else:
                                        kr_count = 0
                                if kr_count % 2 != 0:
                                    skip = 1
                            actual_start = offset + skip

            # 2) 종료 오프셋 보정
            relative_act_start = max(0, min(len(bytes_data), actual_start - slice_start))
            target_end_idx = relative_act_start + target_size

            if slice_end < file_size and len(bytes_data) > target_end_idx:
                if is_utf16_le:
                    end_newline_pos = -1
                    start_idx = target_end_idx - (target_end_idx % 2)
                    for idx in range(start_idx, len(bytes_data) - 1, 2):
                        if bytes_data[idx] == 10 and bytes_data[idx + 1] == 0:
                            end_newline_pos = idx
                            break
                    if end_newline_pos != -1:
                        actual_end = slice_start + end_newline_pos + 2
                    else:
                        rel_end = start_idx
                        if rel_end >= 2 and (bytes_data[rel_end - 1] & 0xFC) == 0xD8:
                            rel_end = rel_end + 2 if rel_end + 2 <= len(bytes_data) else rel_end - 2
                        actual_end = slice_start + rel_end
                elif is_utf16_be:
                    end_newline_pos = -1
                    start_idx = target_end_idx - (target_end_idx % 2)
                    for idx in range(start_idx, len(bytes_data) - 1, 2):
                        if bytes_data[idx] == 0 and bytes_data[idx + 1] == 10:
                            end_newline_pos = idx
                            break
                    if end_newline_pos != -1:
                        actual_end = slice_start + end_newline_pos + 2
                    else:
                        rel_end = start_idx
                        if rel_end >= 2 and (bytes_data[rel_end - 2] & 0xFC) == 0xD8:
                            rel_end = rel_end + 2 if rel_end + 2 <= len(bytes_data) else rel_end - 2
                        actual_end = slice_start + rel_end
                else:
                    end_newline_pos = -1
                    for idx in range(min(target_end_idx, len(bytes_data) - 1), len(bytes_data)):
                        if bytes_data[idx] == 10:
                            end_newline_pos = idx
                            break
                    if end_newline_pos != -1:
                        actual_end = slice_start + end_newline_pos + 1
            else:
                actual_end = slice_start + (len(bytes_data) - (len(bytes_data) % 2) if is_utf16 else len(bytes_data))

            # 3) 보정된 범위로 최종 데이터 디코딩
            final_start = max(0, actual_start - slice_start)
            final_end = max(final_start, actual_end - slice_start)
            final_bytes = bytes_data[final_start:final_end]

            text = final_bytes.decode(encoding, errors='replace')
            lines = re.split(r'\r?\n', text)

            paragraphs = []
            running_offset = actual_start

            for i, line in enumerate(lines):
                display_line = line[1:] if (i == 0 and running_offset == 0 and line.startswith('\ufeff')) else line
                paragraphs.append({
                    'text': display_line,
                    'offset': running_offset
                })
                
                # 각 문단의 바이트 크기 계산 (BOM이 포함된 첫 줄은 원본 line 기준으로 바이트 길이 산출)
                line_byte_len = len(line.encode(encoding, errors='replace'))
                
                # 다음 문단으로 넘어가기 전의 개행 문자 바이트 수 산정
                newline_byte_len = 2 if is_utf16 else 1
                if i < len(lines) - 1:
                    rel_idx = running_offset - slice_start + line_byte_len
                    if is_utf16_le:
                        if 0 <= rel_idx and rel_idx + 3 < len(bytes_data) and bytes_data[rel_idx] == 13 and bytes_data[rel_idx + 1] == 0 and bytes_data[rel_idx + 2] == 10 and bytes_data[rel_idx + 3] == 0:
                            newline_byte_len = 4  # UTF-16LE \r\n
                    elif is_utf16_be:
                        if 0 <= rel_idx and rel_idx + 3 < len(bytes_data) and bytes_data[rel_idx] == 0 and bytes_data[rel_idx + 1] == 13 and bytes_data[rel_idx + 2] == 0 and bytes_data[rel_idx + 3] == 10:
                            newline_byte_len = 4  # UTF-16BE \r\n
                    else:
                        if 0 <= rel_idx < len(bytes_data) and bytes_data[rel_idx] == 13:
                            newline_byte_len = 2  # \r\n
                
                running_offset += line_byte_len + (0 if i == len(lines) - 1 else newline_byte_len)

            return {
                'text': text,
                'start': actual_start,
                'end': actual_end,
                'paragraphs': paragraphs
            }
        except Exception as e:
            print(f"청크 읽기 실패: {e}")
            return {'error': str(e)}

    def search_file(self, file_path, query, case_sensitive, encoding):
        """백그라운드 스레드에서 파일 텍스트 검색을 시작합니다. (빈 경로/검색어 = 진행 중인 검색 취소)"""
        self._search_gen += 1
        gen = self._search_gen
        if not file_path or not query or not os.path.exists(file_path):
            return False

        # 검색 작업을 스레드로 구동하여 GUI 프리징 차단
        threading.Thread(
            target=self._search_thread_proc,
            args=(file_path, query, case_sensitive, encoding, gen),
            daemon=True
        ).start()
        return True

    def _search_thread_proc(self, file_path, query, case_sensitive, encoding, gen):
        """검색 전용 백그라운드 스레드 함수 (결과는 화면으로 바로 보냄)"""
        active_window = webview.active_window()
        if not active_window:
            return

        def js(cmd):
            if gen == self._search_gen:
                active_window.evaluate_js(cmd)

        try:
            limit_reached = self._search_core(
                file_path, query, case_sensitive, encoding,
                alive=lambda: gen == self._search_gen,
                emit_results=lambda items: js(f"window.onPythonSearchResults({json.dumps(items)});"),
                emit_progress=lambda pct: js(f"window.onPythonSearchProgress({pct});"),
            )
            if gen != self._search_gen:
                return
            if limit_reached:
                js(f"window.onPythonSearchLimit && window.onPythonSearchLimit({3000});")
            js("window.onPythonSearchDone();")
        except Exception as e:
            js(f"window.onPythonSearchError({json.dumps(str(e))});")

    def _search_core(self, file_path, query, case_sensitive, encoding, alive, emit_results, emit_progress=None):
        """파일 전체에서 검색어를 찾습니다. 화면 검색과 폰(같은 와이파이) 요청이 함께 씁니다.
        줄 단위로 끊어 디코딩하므로 1MB 경계에 걸친 단어도 놓치지 않고,
        바이트 오프셋은 직전 매치부터 누적 계산해 정확하고 빠릅니다. 반환: 상한(3000개) 도달 여부"""
        actual_path = self._get_epub_cache_path(file_path)
        if file_path.lower().endswith('.epub'):
            encoding = 'utf-8'
        enc_lower = (encoding or 'utf-8').lower()
        is_utf16_le = 'utf-16le' in enc_lower or enc_lower == 'utf-16'
        is_utf16_be = 'utf-16be' in enc_lower
        is_utf16 = is_utf16_le or is_utf16_be
        codec = self._py_encoding(encoding)

        file_size = os.path.getsize(actual_path)
        if file_size <= 0:
            raise ValueError('파일을 읽을 수 없습니다.')

        max_results = 3000
        chunk_size = 1024 * 1024
        query_len = len(query)
        query_cmp = query if case_sensitive else query.lower()
        pending = []
        state = {'total': 0}

        def flush():
            nonlocal pending
            if pending:
                emit_results(pending)
                pending = []

        def search_segment(data, abs_start, report_limit=None):
            """완전한 줄 단위 바이트 구간을 검색. False 반환 시 중단(취소/상한)."""
            text = data.decode(codec, errors='replace')
            hay = text if case_sensitive else text.lower()
            # lower() 로 길이가 바뀌는 드문 문자(İ 등)가 있으면 인덱스가 어긋나므로 원문 그대로 검색
            if len(hay) != len(text):
                hay = text
            idx = hay.find(query_cmp)
            prev_idx = 0
            prev_byte = 0
            while idx != -1:
                if not alive():
                    return False
                prev_byte += len(text[prev_idx:idx].encode(codec, errors='replace'))
                prev_idx = idx
                if report_limit is not None and prev_byte >= report_limit:
                    break
                ctx_start = max(0, idx - 30)
                ctx_end = min(len(text), idx + query_len + 40)
                pending.append({
                    'offset': abs_start + prev_byte,
                    'snippet': text[ctx_start:ctx_end].replace('\r', '').replace('\n', ' '),
                    'matchIndex': idx - ctx_start,
                    'matchLength': query_len
                })
                state['total'] += 1
                if len(pending) >= 50:
                    flush()
                if state['total'] >= max_results:
                    return False
                idx = hay.find(query_cmp, idx + max(1, query_len))
            return True

        def last_line_boundary(buf):
            if is_utf16:
                i = len(buf) - 2
                i -= i % 2
                nl = b'\n\x00' if is_utf16_le else b'\x00\n'
                while i >= 0:
                    if buf[i:i + 2] == nl:
                        return i + 2
                    i -= 2
                return -1
            pos = buf.rfind(b'\n')
            return pos + 1 if pos != -1 else -1

        limit_reached = False
        work = bytearray()
        work_abs = 0
        read_total = 0
        with open(actual_path, 'rb') as f:
            while True:
                if not alive():
                    return False
                block = f.read(chunk_size)
                if not block:
                    break
                work += block
                read_total += len(block)

                cut = last_line_boundary(work)
                search_len = cut
                report_limit = None
                if cut <= 0 and len(work) >= chunk_size * 4:
                    # 줄바꿈 없는 거대한 줄: 검색어 길이만큼 겹치게 남기고 자름
                    keep = len(work) - (len(query.encode(codec, errors='replace')) * 2 + 4)
                    if is_utf16:
                        keep -= keep % 2
                    else:
                        while keep > 0 and (work[keep] & 0x80):
                            keep -= 1
                    if keep > 0:
                        cut = keep
                        search_len = len(work)
                        report_limit = keep
                if cut > 0:
                    if not search_segment(bytes(work[:search_len]), work_abs, report_limit):
                        limit_reached = state['total'] >= max_results
                        break
                    del work[:cut]
                    work_abs += cut

                if emit_progress:
                    emit_progress(min(100, int(read_total * 100 / file_size)))

            if not limit_reached and work and alive():
                search_segment(bytes(work), work_abs)
                limit_reached = state['total'] >= max_results

        if alive():
            flush()
        return limit_reached

    # ------------------------------------------------------------------
    # 목차(화/장) 자동 생성
    # ------------------------------------------------------------------
    def scan_toc(self, file_path, encoding, pattern):
        """백그라운드로 목차를 만듭니다. 결과: window.onTocResult(list, truncated)"""
        self._toc_gen = getattr(self, '_toc_gen', 0) + 1
        gen = self._toc_gen
        if not file_path or not pattern or not os.path.exists(file_path):
            return False
        threading.Thread(target=self._toc_proc, args=(file_path, encoding, pattern, gen), daemon=True).start()
        return True

    def _toc_proc(self, file_path, encoding, pattern, gen):
        active_window = webview.active_window()

        def js(cmd):
            if active_window and gen == self._toc_gen:
                active_window.evaluate_js(cmd)

        try:
            entries, truncated = self._toc_core(
                file_path, encoding, pattern,
                alive=lambda: gen == self._toc_gen,
                emit_progress=lambda pct: js(f"window.onTocProgress && window.onTocProgress({pct});"),
            )
        except re.error as e:
            js(f"window.onTocError && window.onTocError({json.dumps('목차 패턴이 올바르지 않습니다: ' + str(e))});")
            return
        except Exception as e:
            js(f"window.onTocError && window.onTocError({json.dumps(str(e))});")
            return
        if gen != self._toc_gen:
            return
        js(f"window.onTocResult && window.onTocResult({json.dumps(entries, ensure_ascii=False)}, {'true' if truncated else 'false'});")

    def _toc_core(self, file_path, encoding, pattern, alive, emit_progress=None):
        """목차 후보 줄을 찾습니다. 화면과 폰(같은 와이파이) 요청이 함께 씁니다. 반환: (항목, 잘림 여부)"""
        import time
        regex = re.compile(pattern, re.M | re.I)

        actual_path = self._get_epub_cache_path(file_path)
        if file_path.lower().endswith('.epub'):
            encoding = 'utf-8'
        enc_lower = (encoding or 'utf-8').lower()
        is_utf16_le = 'utf-16le' in enc_lower or enc_lower == 'utf-16'
        is_utf16_be = 'utf-16be' in enc_lower
        is_utf16 = is_utf16_le or is_utf16_be
        codec = self._py_encoding(encoding)
        file_size = os.path.getsize(actual_path) or 1

        max_entries = 40000
        max_title_len = 60
        entries = []

        def scan_segment(data, abs_start):
            text = data.decode(codec, errors='replace')
            prev_idx = 0
            prev_byte = 0
            for m in regex.finditer(text):
                if not alive():
                    return False
                idx = m.start()
                line_end = text.find('\n', idx)
                if line_end < 0:
                    line_end = len(text)
                title = text[idx:line_end].replace('\r', '').strip()
                if not title or len(title) > max_title_len:
                    continue
                prev_byte += len(text[prev_idx:idx].encode(codec, errors='replace'))
                prev_idx = idx
                entries.append({'title': title, 'offset': abs_start + prev_byte})
                if len(entries) >= max_entries:
                    return False
            return True

        def last_line_boundary(buf):
            if is_utf16:
                i = len(buf) - 2
                i -= i % 2
                nl = b'\n\x00' if is_utf16_le else b'\x00\n'
                while i >= 0:
                    if buf[i:i + 2] == nl:
                        return i + 2
                    i -= 2
                return -1
            pos = buf.rfind(b'\n')
            return pos + 1 if pos != -1 else -1

        truncated = False
        chunk_size = 1024 * 1024
        work = bytearray()
        work_abs = 0
        read_total = 0
        last_progress = 0.0
        with open(actual_path, 'rb') as f:
            while True:
                if not alive():
                    return entries, truncated
                block = f.read(chunk_size)
                if not block:
                    break
                work += block
                read_total += len(block)
                cut = last_line_boundary(work)
                if cut <= 0 and len(work) >= chunk_size * 4:
                    cut = len(work) - (len(work) % 2)
                if cut > 0:
                    if not scan_segment(bytes(work[:cut]), work_abs):
                        truncated = len(entries) >= max_entries
                        break
                    del work[:cut]
                    work_abs += cut
                now = time.time()
                if emit_progress and now - last_progress > 0.2:
                    last_progress = now
                    emit_progress(min(100, int(read_total * 100 / file_size)))
            if not truncated and work and alive():
                scan_segment(bytes(work), work_abs)
                truncated = len(entries) >= max_entries
        return entries, truncated

    # ------------------------------------------------------------------
    # 사용자 글꼴
    # ------------------------------------------------------------------
    def _fonts_dir(self):
        d = os.path.join(os.path.expanduser('~'), '.large_text_viewer_fonts')
        os.makedirs(d, exist_ok=True)
        return d

    def list_fonts(self):
        try:
            names = [n for n in os.listdir(self._fonts_dir()) if n.lower().endswith(('.ttf', '.otf', '.woff', '.woff2'))]
            return [{'name': n} for n in sorted(names, key=str.lower)]
        except Exception:
            return []

    def import_font(self):
        """글꼴 파일을 골라 사용자 글꼴 폴더에 복사합니다."""
        import shutil
        active_window = webview.active_window()
        if not active_window:
            return {'error': '창을 찾을 수 없습니다.'}
        file_types = ('글꼴 파일 (*.ttf;*.otf;*.woff;*.woff2)', '모든 파일 (*.*)')
        try:
            dialog_type = webview.FileDialog.OPEN if hasattr(webview, 'FileDialog') else webview.OPEN_DIALOG
        except Exception:
            dialog_type = 10
        result = active_window.create_file_dialog(dialog_type, allow_multiple=False, file_types=file_types)
        if not result:
            return None
        src = result[0] if isinstance(result, (list, tuple)) else result
        name = os.path.basename(src)
        if not name.lower().endswith(('.ttf', '.otf', '.woff', '.woff2')):
            return {'error': 'TTF, OTF, WOFF 글꼴 파일만 추가할 수 있습니다.'}
        safe = re.sub(r'[\\/:*?"<>|]', '_', name)
        try:
            shutil.copyfile(src, os.path.join(self._fonts_dir(), safe))
        except Exception as e:
            return {'error': str(e)}
        return {'name': safe}

    def load_font(self, name):
        """글꼴 파일을 base64 로 반환 (FontFace 로 등록용)"""
        try:
            path = os.path.join(self._fonts_dir(), os.path.basename(name))
            with open(path, 'rb') as f:
                return {'name': name, 'b64': base64.b64encode(f.read()).decode('ascii')}
        except Exception as e:
            return {'error': str(e)}

    def delete_font(self, name):
        try:
            os.remove(os.path.join(self._fonts_dir(), os.path.basename(name)))
            return True
        except Exception:
            return False

    # ------------------------------------------------------------------
    # 전체 텍스트(서재) 스캔
    # ------------------------------------------------------------------
    _SKIP_DIR_NAMES = {
        'appdata', 'node_modules', '__pycache__', 'venv', 'site-packages', 'windows',
        'program files', 'program files (x86)', 'programdata', '$recycle.bin',
        'system volume information', 'recovery', 'perflogs', 'msocache', 'config.msi',
        '$windows.~bt', '$windows.~ws', '$sysreset', 'windowsapps'
    }

    def _scan_roots(self):
        """스캔 대상: 사용자 홈 + 시스템 드라이브가 아닌 고정/이동식 드라이브"""
        roots = [os.path.expanduser('~')]
        try:
            from ctypes import windll
            system_drive = (os.environ.get('SystemDrive', 'C:') + '\\').upper()
            for d in self.get_system_drives():
                if d.upper() == system_drive:
                    continue
                drive_type = windll.kernel32.GetDriveTypeW(d)
                if drive_type in (2, 3):  # 이동식, 고정 디스크
                    roots.append(d)
        except Exception:
            pass
        return roots

    def get_library_index(self):
        """마지막 스캔 결과를 반환합니다."""
        try:
            if os.path.exists(self.library_path):
                with open(self.library_path, 'r', encoding='utf-8') as f:
                    return json.load(f)
        except Exception as e:
            print(f"서재 캐시 로드 실패: {e}")
        return {}

    def cancel_library_scan(self):
        self._scan_cancel = True
        return True

    def start_library_scan(self):
        """백그라운드에서 TXT/EPUB/ZIP 파일을 수집합니다.
        진행: window.onLibraryScanProgress(found, dirs) / 완료: window.onLibraryScanDone(ok)"""
        with self._scan_lock:
            if self._scan_running:
                return False
            self._scan_running = True
            self._scan_cancel = False
        threading.Thread(target=self._library_scan_proc, daemon=True).start()
        return True

    def _library_scan_proc(self):
        import time
        active_window = webview.active_window()

        def js(cmd):
            try:
                if active_window:
                    active_window.evaluate_js(cmd)
            except Exception:
                pass

        supported_exts = ('.txt', '.epub', '.zip')
        files = []
        dirs = 0
        last_progress = 0.0
        try:
            stack = [(r, 0) for r in self._scan_roots() if os.path.isdir(r)]
            visited = set()
            while stack and not self._scan_cancel:
                cur, depth = stack.pop()
                key = os.path.normcase(cur)
                if key in visited:
                    continue
                visited.add(key)
                dirs += 1
                try:
                    with os.scandir(cur) as it:
                        for entry in it:
                            name = entry.name
                            if name.startswith('.') or name.startswith('$'):
                                continue
                            try:
                                # 정션/심볼릭 링크는 따라가지 않음 (무한 루프 방지)
                                if entry.is_dir(follow_symlinks=False):
                                    if depth < 12 and name.lower() not in self._SKIP_DIR_NAMES:
                                        stack.append((entry.path, depth + 1))
                                elif name.lower().endswith(supported_exts):
                                    st = entry.stat()
                                    files.append({
                                        'name': name,
                                        'path': entry.path,
                                        'dir': cur,
                                        'size': st.st_size,
                                        'mtime': int(st.st_mtime * 1000)
                                    })
                            except Exception:
                                continue
                except Exception:
                    continue

                now = time.time()
                if now - last_progress > 0.3:
                    last_progress = now
                    js(f"window.onLibraryScanProgress && window.onLibraryScanProgress({len(files)}, {dirs});")

            if self._scan_cancel:
                js("window.onLibraryScanDone && window.onLibraryScanDone(false);")
                return
            result = {'files': files, 'scannedAt': int(time.time() * 1000), 'dirs': dirs}
            with open(self.library_path, 'w', encoding='utf-8') as f:
                json.dump(result, f, ensure_ascii=False)
            js("window.onLibraryScanDone && window.onLibraryScanDone(true);")
        except Exception as e:
            print(f"서재 스캔 실패: {e}")
            js("window.onLibraryScanDone && window.onLibraryScanDone(false);")
        finally:
            with self._scan_lock:
                self._scan_running = False

    # ------------------------------------------------------------------
    # 다른 기기 책: 원본 바이트 읽기 / 받은 책 저장
    # ------------------------------------------------------------------
    def read_bytes_b64(self, file_path, offset, length):
        """보내기용: 파일의 원본 바이트 일부를 base64 로 (최대 4MB)"""
        try:
            length = max(0, min(int(length), 4 * 1024 * 1024))
            with open(file_path, 'rb') as f:
                f.seek(max(0, int(offset)))
                data = f.read(length)
            return base64.b64encode(data).decode('ascii')
        except Exception as e:
            print(f"바이트 읽기 실패: {e}")
            return ''

    def _received_dir(self):
        d = os.path.join(os.path.expanduser('~'), 'Downloads', 'TextViewer')
        os.makedirs(d, exist_ok=True)
        return d

    @staticmethod
    def _safe_file_name(name):
        cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', str(name or '')).strip().strip('.')
        return (cleaned or 'book.txt')[:180]

    def prepare_received_file(self, name, size):
        """받은 책 저장 경로. 같은 이름·크기 파일이 이미 있으면 exists=True"""
        try:
            d = self._received_dir()
            safe = self._safe_file_name(name)
            stem, ext = os.path.splitext(safe)
            path = os.path.join(d, safe)
            n = 2
            while os.path.exists(path):
                if os.path.getsize(path) == int(size):
                    return {'path': path, 'exists': True, 'dir': d}
                path = os.path.join(d, f"{stem} ({n}){ext}")
                n += 1
            return {'path': path, 'exists': False, 'dir': d}
        except Exception as e:
            return {'error': str(e)}

    def _inside_received(self, path):
        try:
            d = os.path.normcase(os.path.realpath(self._received_dir()))
            p = os.path.normcase(os.path.realpath(path))
            return p.startswith(d + os.sep)
        except Exception:
            return False

    def write_file_b64(self, path, b64, append):
        """받은 책 조각 쓰기 (받은 책 폴더 안에만)"""
        if not self._inside_received(path):
            return False
        try:
            with open(path, 'ab' if append else 'wb') as f:
                f.write(base64.b64decode(b64 or ''))
            return True
        except Exception as e:
            print(f"받은 책 저장 실패: {e}")
            return False

    def delete_received_file(self, path):
        if not self._inside_received(path):
            return False
        try:
            os.remove(path)
            return True
        except Exception:
            return False

    # ------------------------------------------------------------------
    # 같은 와이파이: 폰에서 이 PC 서재 열기
    # ------------------------------------------------------------------
    LAN_HTTP_PORT = 47900
    LAN_UDP_PORT = 47901

    def _lan_conf(self):
        conf = {}
        try:
            if os.path.exists(self.lan_path):
                with open(self.lan_path, 'r', encoding='utf-8') as f:
                    conf = json.load(f) or {}
        except Exception:
            conf = {}
        if not conf.get('code'):
            conf['code'] = f"{secrets.randbelow(1000000):06d}"
            self._lan_save(conf)
        return conf

    def _lan_save(self, conf):
        try:
            with open(self.lan_path, 'w', encoding='utf-8') as f:
                json.dump(conf, f)
        except Exception as e:
            print(f"연결 설정 저장 실패: {e}")

    @staticmethod
    def _lan_ips():
        ips = []
        try:
            s2 = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s2.connect(('10.255.255.255', 1))
            ips.append(s2.getsockname()[0])
            s2.close()
        except Exception:
            pass
        try:
            for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
                if ip not in ips:
                    ips.append(ip)
        except Exception:
            pass
        private = [ip for ip in ips if ip.startswith(('192.168.', '10.')) or re.match(r'^172\.(1[6-9]|2\d|3[01])\.', ip)]
        return private or [ip for ip in ips if not ip.startswith('127.')]

    def lan_status(self):
        conf = self._lan_conf()
        return {
            'running': self._lan_http is not None,
            'port': self.LAN_HTTP_PORT,
            'ips': self._lan_ips(),
            'code': conf.get('code', ''),
            'name': socket.gethostname(),
            'error': getattr(self, '_lan_error', ''),
        }

    def lan_new_code(self):
        conf = self._lan_conf()
        conf['code'] = f"{secrets.randbelow(1000000):06d}"
        self._lan_save(conf)
        return self.lan_status()

    def lan_set_enabled(self, enabled):
        with self._lan_lock:
            if enabled and self._lan_http is None:
                self._lan_error = ''
                try:
                    handler = self._lan_handler_class()
                    httpd = ThreadingHTTPServer(('0.0.0.0', self.LAN_HTTP_PORT), handler)
                    httpd.daemon_threads = True
                    threading.Thread(target=httpd.serve_forever, daemon=True).start()
                    self._lan_http = httpd
                except Exception as e:
                    self._lan_error = f'서버를 열 수 없습니다: {e}'
                    print(self._lan_error)
                    return self.lan_status()
                stop = threading.Event()
                self._lan_udp_stop = stop
                threading.Thread(target=self._lan_udp_proc, args=(stop,), daemon=True).start()
            elif not enabled and self._lan_http is not None:
                try:
                    self._lan_http.shutdown()
                    self._lan_http.server_close()
                except Exception:
                    pass
                self._lan_http = None
                if self._lan_udp_stop:
                    self._lan_udp_stop.set()
                    self._lan_udp_stop = None
        return self.lan_status()

    def _lan_udp_proc(self, stop):
        """'PC 찾기': 폰이 보낸 LTV? 에 이 PC 정보를 답함"""
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(('', self.LAN_UDP_PORT))
            sock.settimeout(1.0)
        except Exception as e:
            print(f"PC 찾기 응답 소켓 실패: {e}")
            return
        reply = json.dumps({'app': 'ltv', 'v': 1, 'name': socket.gethostname(), 'port': self.LAN_HTTP_PORT}).encode('utf-8')
        while not stop.is_set():
            try:
                data, addr = sock.recvfrom(256)
                if data.strip() == b'LTV?':
                    sock.sendto(reply, addr)
            except socket.timeout:
                continue
            except Exception:
                time.sleep(0.5)
        try:
            sock.close()
        except Exception:
            pass

    def _lan_allowed_paths(self):
        """폰에 보여 줄 수 있는 파일: 전체 텍스트 목록 + 최근 읽은 파일 (TXT·EPUB). 5초 동안 기억"""
        cache = getattr(self, '_lan_allowed_cache', None)
        if cache and time.time() - cache[0] < 5:
            return cache[1]
        allowed = self._lan_allowed_build()
        self._lan_allowed_cache = (time.time(), allowed)
        return allowed

    def _lan_allowed_build(self):
        allowed = {}
        try:
            for f in (self.get_library_index() or {}).get('files', []) or []:
                p = f.get('path')
                if p and p.lower().endswith(('.txt', '.epub')):
                    allowed[os.path.normcase(p)] = f
        except Exception:
            pass
        try:
            with open(self.config_path, 'r', encoding='utf-8') as fh:
                cfg = json.load(fh)
            for r in cfg.get('recent_files', []) or []:
                p = (r or {}).get('nativePath')
                if p and p.lower().endswith(('.txt', '.epub')) and os.path.normcase(p) not in allowed and os.path.exists(p):
                    allowed[os.path.normcase(p)] = {
                        'path': p, 'name': os.path.basename(p), 'size': os.path.getsize(p),
                        'mtime': int(os.path.getmtime(p) * 1000), 'dir': os.path.dirname(p)
                    }
        except Exception:
            pass
        return allowed

    def _lan_handler_class(self):
        api = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, *args):
                pass

            def _send(self, status, obj=None, raw=None, ctype='application/json; charset=utf-8'):
                body = raw if raw is not None else json.dumps(obj, ensure_ascii=False).encode('utf-8')
                self.send_response(status)
                self.send_header('Content-Type', ctype)
                self.send_header('Content-Length', str(len(body)))
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(body)

            def do_OPTIONS(self):
                self.send_response(204)
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Access-Control-Allow-Methods', 'GET')
                self.send_header('Access-Control-Allow-Private-Network', 'true')
                self.send_header('Content-Length', '0')
                self.end_headers()

            def do_GET(self):
                try:
                    self._route()
                except BrokenPipeError:
                    pass
                except Exception as e:
                    try:
                        self._send(500, {'error': str(e)})
                    except Exception:
                        pass

            def _route(self):
                u = urllib.parse.urlparse(self.path)
                q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
                route = u.path.rstrip('/')
                if route == '/ltv/hello':
                    self._send(200, {'app': 'ltv', 'v': 1, 'name': socket.gethostname()})
                    return
                if not secrets.compare_digest(str(q.get('k', '')), str(api._lan_conf().get('code', ''))):
                    self._send(403, {'error': '연결 코드가 맞지 않습니다.'})
                    return
                if route == '/ltv/library':
                    idx = api.get_library_index() or {}
                    files = list(api._lan_allowed_paths().values())
                    self._send(200, {'files': files, 'scannedAt': idx.get('scannedAt', 0), 'name': socket.gethostname()})
                    return

                path = q.get('path', '')
                if not path or os.path.normcase(path) not in api._lan_allowed_paths() or not os.path.exists(path):
                    self._send(404, {'error': 'PC에서 이 파일을 찾을 수 없습니다. PC에서 전체 텍스트를 다시 스캔해 보세요.'})
                    return
                enc = q.get('enc', 'utf-8')
                if route == '/ltv/info':
                    self._send(200, api.get_file_info(path))
                elif route == '/ltv/chunk':
                    res = api.read_chunk(path, int(q.get('offset', 0)), int(q.get('kb', 512)), enc)
                    if isinstance(res, dict):
                        res.pop('text', None)
                    self._send(200, res)
                elif route == '/ltv/toc':
                    entries, truncated = api._toc_core(path, enc, q.get('pattern', ''), alive=lambda: True)
                    self._send(200, {'entries': entries, 'truncated': truncated})
                elif route == '/ltv/search':
                    found = []
                    limit = api._search_core(path, q.get('q', ''), q.get('cs') == '1', enc,
                                             alive=lambda: True, emit_results=lambda items: found.extend(items))
                    self._send(200, {'results': found, 'limit': limit})
                elif route == '/ltv/raw':
                    size = os.path.getsize(path)
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/octet-stream')
                    self.send_header('Content-Length', str(size))
                    self.send_header('Access-Control-Allow-Origin', '*')
                    self.end_headers()
                    with open(path, 'rb') as fh:
                        while True:
                            block = fh.read(256 * 1024)
                            if not block:
                                break
                            self.wfile.write(block)
                else:
                    self._send(404, {'error': 'unknown'})

        return Handler


if __name__ == '__main__':
    # PyInstaller 빌드 시 압축 해제 임시 경로(sys._MEIPASS) 확인
    if getattr(sys, 'frozen', False):
        assets_dir = sys._MEIPASS
    else:
        assets_dir = os.path.dirname(os.path.abspath(__file__))

    html_path = os.path.join(assets_dir, 'index.html')
    
    if not os.path.exists(html_path):
        print(f"오류: HTML 파일을 찾을 수 없습니다. 경로: {html_path}")
        sys.exit(1)

    api = API()
    
    # 윈도우 생성 (제목, 파일 경로, API 브릿지 등록, 크기 설정)
    window = webview.create_window(
        title='Viewer',
        url=html_path,
        js_api=api,
        width=1000,
        height=750,
        min_size=(350, 450)
    )
    
    # 디버그 개발자 도구 활성화 (frozen 상태가 아닐 때만 디버깅 가능)
    debug_mode = not getattr(sys, 'frozen', False)
    webview.start(debug=debug_mode)
