@echo off
rem LargeTextViewer debug APK build script (log: build_log.txt)
cd /d "%~dp0"
set "LOG=%~dp0build_log.txt"
echo [START] %DATE% %TIME% > "%LOG%"

if exist "C:\Program Files\Eclipse Adoptium\jdk-17.0.18.8-hotspot\bin\java.exe" (
  set "JAVA_HOME=C:\Program Files\Eclipse Adoptium\jdk-17.0.18.8-hotspot"
)
if defined JAVA_HOME set "PATH=%JAVA_HOME%\bin;%PATH%"
echo JAVA_HOME=%JAVA_HOME% >> "%LOG%"
java -version >> "%LOG%" 2>&1

echo Building... please wait (log: build_log.txt)
call gradlew.bat assembleDebug --console=plain >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [EXIT] %RC% >> "%LOG%"
echo [END] %DATE% %TIME% >> "%LOG%"
if "%RC%"=="0" (
  echo BUILD SUCCESS
) else (
  echo BUILD FAILED - see build_log.txt
)
timeout /t 5 >nul
