import os
import sys
import shutil
import PyInstaller.__main__

def build():
    # 현재 스크립트 실행 디렉터리를 기준점으로 강제 설정
    base_dir = os.path.dirname(os.path.abspath(__file__))
    os.chdir(base_dir)

    print(f"기준 폴더: {base_dir}")
    print("패키징 대상 파일 검증 중...")

    # 필수 웹 에셋 파일 리스트
    assets = ['index.html', 'style.css', 'app.js', 'db.js', 'search.worker.js', 'toc-engine.js', 'novel-info.js']
    
    # 윈도우 OS의 경우 세미콜론(;)을 구분자로 사용하여 add-data 매핑 리스트 구성
    add_data_args = []
    for asset in assets:
        asset_path = os.path.join(base_dir, asset)
        if not os.path.exists(asset_path):
            print(f"오류: 필수 파일이 없습니다. {asset}")
            sys.exit(1)
        # 포맷: "파일명;대상폴더" (윈도우 기준 세미콜론)
        add_data_args.append(f"--add-data={asset};.")

    # 빌드 아티팩트 청소 (이전 빌드 캐시 삭제)
    for folder in ['build', 'dist']:
        folder_path = os.path.join(base_dir, folder)
        if os.path.exists(folder_path):
            print(f"기존 {folder} 폴더 제거 중...")
            shutil.rmtree(folder_path)
            
    spec_path = os.path.join(base_dir, 'Viewer.spec')
    if os.path.exists(spec_path):
        os.remove(spec_path)

    # PyInstaller 빌드 인수 설정
    # --onefile: 단일 실행 파일 생성
    # --noconsole: 실행 시 백그라운드 콘솔 창(CMD) 비활성화
    pyinstaller_args = [
        'main.py',
        '--name=Viewer',
        '--onefile',
        '--noconsole',
    ] + add_data_args

    print(f"PyInstaller 빌드 인수: {pyinstaller_args}")
    print("컴파일 시작 (시간이 다소 소요될 수 있습니다)...")
    
    try:
        PyInstaller.__main__.run(pyinstaller_args)
        
        # 빌드 결과 위치 출력
        exe_path = os.path.join(base_dir, 'dist', 'Viewer.exe')
        if os.path.exists(exe_path):
            print("\n" + "="*50)
            print("성공: 네이티브 .exe 파일 생성이 완료되었습니다!")
            print(f"실행 파일 경로: {exe_path}")
            print("="*50)
        else:
            print("\n빌드는 종료되었으나 .exe 파일 검출에 실패했습니다. 로그를 확인하세요.")
            
    except Exception as e:
        print(f"\n빌드 진행 중 오류 발생: {e}")

if __name__ == '__main__':
    build()
