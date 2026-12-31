@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

set "ACTION=%~1"
if "%ACTION%"=="" set "ACTION=install"

if /i "%ACTION%"=="install" goto check_zcode
if /i "%ACTION%"=="restore" goto check_zcode
goto find_python

:check_zcode
tasklist /FI "IMAGENAME eq ZCode.exe" 2>nul | find /I "ZCode.exe" >nul
if errorlevel 1 goto find_python
echo ================================================
echo  检测到 ZCode 正在运行！
echo  请先完全退出 ZCode（托盘图标右键退出），
echo  然后按任意键继续...
echo ================================================
pause >nul
tasklist /FI "IMAGENAME eq ZCode.exe" 2>nul | find /I "ZCode.exe" >nul
if errorlevel 1 goto find_python
echo.
echo  ZCode 仍在运行，已取消。
pause
exit /b 1

:find_python
set "PY_EXE="
set "PY_ARGS="
if defined ZMODEL_PY if exist "%ZMODEL_PY%" set "PY_EXE=%ZMODEL_PY%"
for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do if exist "%%~D\python.exe" set "PY_EXE=%%~D\python.exe"
for /d %%D in ("C:\Python3*") do if exist "%%~D\python.exe" set "PY_EXE=%%~D\python.exe"
if not defined PY_EXE (
  for /f "delims=" %%P in ('where python 2^>nul ^| findstr /v /i "WindowsApps"') do if not defined PY_EXE set "PY_EXE=%%P"
)
if not defined PY_EXE (
  where py >nul 2>nul && py -3 --version >nul 2>nul && (
    set "PY_EXE=py"
    set "PY_ARGS=-3"
  )
)
if not defined PY_EXE (
  echo [错误] 未找到 Python 3。
  echo 请安装 Python 3.8+（安装时勾选 "Add python.exe to PATH"），
  echo 或设置环境变量 ZMODEL_PY 指向 python.exe 后重试。
  pause
  exit /b 1
)

if /i "%ACTION%"=="install" (
  if defined PY_ARGS ( %PY_EXE% %PY_ARGS% patch_asar.py install ) else ( "%PY_EXE%" patch_asar.py install )
) else (
  if defined PY_ARGS ( %PY_EXE% %PY_ARGS% patch_asar.py %* ) else ( "%PY_EXE%" patch_asar.py %* )
)
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo 命令结束（退出码 %RC%），请查看上面的提示。
pause
exit /b %RC%
