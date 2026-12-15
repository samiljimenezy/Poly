@echo off
chcp 65001 >nul
rem POLY · inicia el complemento «Modelos avanzados». Deja esta ventana abierta mientras usas POLY.
set DEST=%LOCALAPPDATA%\POLY-modelos
if not exist "%DEST%\venv\Scripts\python.exe" (echo Primero ejecuta instalar.bat. & pause & exit /b 1)
"%DEST%\venv\Scripts\python.exe" "%DEST%\poly_modelos.py" %*
pause
