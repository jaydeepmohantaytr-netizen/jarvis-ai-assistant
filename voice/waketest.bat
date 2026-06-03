@echo off
REM Double-click this to test the wake word. Say "HEY JARVIS" a few times.
cd /d "%~dp0"
echo Running wake-word test... when it says "Say HEY JARVIS", say it 3-4 times.
echo.
".venv\Scripts\python.exe" "_waketest.py" 25
echo.
echo ==== test finished. Copy the SUMMARY/VERDICT lines above and send them back. ====
pause
