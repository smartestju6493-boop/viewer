@echo off
rem Viewer.exe build script (log: build_log.txt)
setlocal EnableDelayedExpansion
cd /d "%~dp0"
set "LOG=%~dp0build_log.txt"
echo [START] %DATE% %TIME% > "%LOG%"
echo --- installed pythons --- >> "%LOG%"
py -0p >> "%LOG%" 2>&1
where python >> "%LOG%" 2>&1

rem 1) find a python that has both PyInstaller and pywebview
set "PY="
for %%C in ("python" "py -3.13" "py -3.12" "py -3.11" "py -3.10" "py -3") do (
  if not defined PY (
    %%~C -c "import PyInstaller, webview" >nul 2>&1 && set "PY=%%~C"
  )
)

rem 2) otherwise install PyInstaller into a python that has pywebview
if not defined PY (
  for %%C in ("python" "py -3") do (
    if not defined PY (
      %%~C -c "import webview" >nul 2>&1 && set "PY=%%~C"
    )
  )
  if defined PY (
    echo [INSTALL] pyinstaller with !PY! >> "%LOG%"
    !PY! -m pip install pyinstaller >> "%LOG%" 2>&1
  )
)

rem 3) otherwise install both into the default python
if not defined PY (
  set "PY=py -3"
  echo [INSTALL] pyinstaller pywebview with py -3 >> "%LOG%"
  py -3 -m pip install pyinstaller pywebview >> "%LOG%" 2>&1
)

echo [PYTHON] !PY! >> "%LOG%"
!PY! --version >> "%LOG%" 2>&1
echo Building Viewer.exe... please wait (log: build_log.txt)
!PY! build.py >> "%LOG%" 2>&1
set "RC=!ERRORLEVEL!"
if exist "dist\Viewer.exe" (
  for %%F in ("dist\Viewer.exe") do echo [EXE] %%~tF %%~zF bytes >> "%LOG%"
)
echo [EXIT] !RC! >> "%LOG%"
echo [END] %DATE% %TIME% >> "%LOG%"
timeout /t 5 >nul
