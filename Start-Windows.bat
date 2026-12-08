@echo off
setlocal
title Biochem II Review
cd /d "%~dp0"
echo.
echo  ==========================================
echo    Biochem II Review - starting up...
echo  ==========================================
echo.

set "PYEXE="
set "PYARGS="

rem --- 1. Look for Python that is already installed ---
call :find_python
if defined PYEXE goto run

rem --- 2. Not found: install it automatically with winget ---
where winget >nul 2>nul
if errorlevel 1 goto no_python
echo  Python is not installed yet. Installing it now.
echo  This only happens the first time and can take a few minutes.
echo  If Windows asks for permission, click Yes.
echo.
winget install -e --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements
call :find_python
if defined PYEXE goto run

:no_python
echo.
echo  Could not set up Python automatically.
echo.
echo  The site will now open in SIMPLE MODE. Everything works, and your
echo  progress is saved in your web browser.
echo.
echo  For FULL MODE, where progress is also saved in this folder:
echo    1. Install Python from https://www.python.org/downloads/
echo       and tick "Add python.exe to PATH" during setup.
echo    2. Double-click Start-Windows.bat again.
echo.
start "" "%~dp0docs\index.html"
pause
exit /b 0

:run
echo  Using Python: %PYEXE% %PYARGS%
echo.
"%PYEXE%" %PYARGS% "%~dp0server.py"
if errorlevel 1 (
  echo.
  echo  The server stopped with an error. Opening simple mode instead.
  start "" "%~dp0docs\index.html"
  pause
)
exit /b 0

rem ---------------------------------------------------------------
:find_python
rem Python launcher installed by python.org / winget
if exist "%LOCALAPPDATA%\Programs\Python\Launcher\py.exe" (
  set "PYEXE=%LOCALAPPDATA%\Programs\Python\Launcher\py.exe"
  set "PYARGS=-3"
  goto :eof
)
if exist "%WINDIR%\py.exe" (
  set "PYEXE=%WINDIR%\py.exe"
  set "PYARGS=-3"
  goto :eof
)
for %%V in (313 312 311 310 39 38) do (
  if exist "%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe" (
    set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe"
    goto :eof
  )
)
rem python on PATH (skip the Microsoft Store placeholder, which fails this test)
for /f "delims=" %%P in ('where python 2^>nul') do (
  "%%P" -c "import sys; sys.exit(0 if sys.version_info >= (3, 7) else 1)" >nul 2>nul
  if not errorlevel 1 (
    set "PYEXE=%%P"
    goto :eof
  )
)
goto :eof
