@echo off
chcp 65001 >nul
title Camara Lenta FF
cd /d "%~dp0"

echo.
echo   ==========================================
echo        CAMARA LENTA FF - MODO PC LOCAL
echo   ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [!] Falta Node.js.
  echo     Descargalo gratis desde: https://nodejs.org
  echo     Luego vuelve a abrir este archivo.
  echo.
  pause
  exit /b 1
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [!] Falta FFmpeg.
  echo     Puedes instalarlo en PowerShell escribiendo:
  echo       winget install Gyan.FFmpeg
  echo     Despues cierra y vuelve a abrir este archivo.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [*] Instalando dependencias por primera vez...
  call npm install
  if errorlevel 1 (
    echo [!] Error instalando dependencias.
    pause
    exit /b 1
  )
)

if not exist "dist" (
  echo [*] Preparando la aplicacion...
  call npm run build
  if errorlevel 1 (
    echo [!] Error compilando la aplicacion.
    pause
    exit /b 1
  )
)

echo.
echo [*] Iniciando en http://localhost:3000 ...
echo     (No cierres esta ventana mientras uses el editor)
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3000"
set NODE_ENV=production
call npx tsx server.ts
pause
