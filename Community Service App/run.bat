@echo off
cd /d "%~dp0"
echo Installing requirements (first time only)...
py -m pip install -r requirements.txt || python -m pip install -r requirements.txt
echo.
echo Starting server... then open http://127.0.0.1:5000
py app.py || python app.py
pause
