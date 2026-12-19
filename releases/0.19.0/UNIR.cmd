@echo off
rem Une las dos partes del instalador de POLY 0.19.0 y comprueba su SHA-256.
cd /d "%~dp0"
if not exist "POLY-Setup-0.19.0.exe.part1" (echo Falta POLY-Setup-0.19.0.exe.part1 & pause & exit /b 1)
if not exist "POLY-Setup-0.19.0.exe.part2" (echo Falta POLY-Setup-0.19.0.exe.part2 & pause & exit /b 1)
echo Uniendo partes...
copy /b /y "POLY-Setup-0.19.0.exe.part1" + "POLY-Setup-0.19.0.exe.part2" "POLY-Setup-0.19.0.exe" >nul
echo Comprobando SHA-256...
certutil -hashfile "POLY-Setup-0.19.0.exe" SHA256 | findstr /i "54bcf10cf1de10188c2a649f73c1baed92c26abe02ed05210dcff895aa410e47" >nul
if errorlevel 1 (
  echo ERROR: el SHA-256 no coincide. Vuelve a descargar las dos partes.
  del "POLY-Setup-0.19.0.exe" >nul 2>&1
  pause
  exit /b 1
)
echo OK: POLY-Setup-0.19.0.exe listo y verificado. Ya puedes ejecutarlo.
pause
