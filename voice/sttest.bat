@echo off
REM Double-click to test what Jarvis actually hears. Close the JARVIS app first.
cd /d "%~dp0"
echo Speak a few commands when prompted. (Make sure the JARVIS app is CLOSED.)
echo.
".venv\Scripts\python.exe" "sttest.py"
echo.
echo ==== Copy the "you said" vs "it heard" lines above and send them back. ====
pause
