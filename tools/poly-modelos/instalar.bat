@echo off
chcp 65001 >nul
rem POLY · instala el complemento «Modelos avanzados» (opcional). Requiere Python 3.10 o más nuevo.
set DEST=%LOCALAPPDATA%\POLY-modelos
where py >nul 2>nul && (set PY=py -3) || (set PY=python)
%PY% --version || (echo Falta Python. Instalalo desde https://www.python.org/downloads/ marcando "Add python.exe to PATH" y vuelve a ejecutar este archivo. & pause & exit /b 1)
if not exist "%DEST%" mkdir "%DEST%"
%PY% -m venv "%DEST%\venv" || (echo No se pudo crear el entorno. & pause & exit /b 1)
call "%DEST%\venv\Scripts\activate.bat"
python -m pip install --upgrade pip
rem PyTorch sólo CPU (más liviano) y la librería oficial de Chronos.
python -m pip install torch --index-url https://download.pytorch.org/whl/cpu || (echo Falló la instalación de PyTorch. & pause & exit /b 1)
python -m pip install "chronos-forecasting>=3.0" || (echo Falló la instalación de chronos-forecasting. & pause & exit /b 1)
copy /Y "%~dp0poly_modelos.py" "%DEST%\" >nul
copy /Y "%~dp0iniciar.bat" "%DEST%\" >nul
echo.
echo Listo. Para usarlo, ejecuta "%DEST%\iniciar.bat" y deja esa ventana abierta mientras usas POLY.
pause
