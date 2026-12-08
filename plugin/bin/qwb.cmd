@echo off
setlocal enabledelayedexpansion
set "ROOT=%~dp0.."
for /f "usebackq delims=" %%v in (`node -p "require(process.argv[1]).version" "%ROOT%\.qoder-plugin\plugin.json" 2^>nul`) do set "VER=%%v"
where qoder-wechat >nul 2>nul
if %errorlevel%==0 if defined VER (
  for /f "usebackq delims=" %%g in (`qoder-wechat --version 2^>nul`) do set "GVER=%%g"
  if "!GVER!"=="!VER!" (
    qoder-wechat %*
    exit /b
  )
)
if defined VER (
  npx --yes -p "@jcyao/qoder-wechat-bridge@%VER%" qoder-wechat %*
) else (
  npx --yes -p @jcyao/qoder-wechat-bridge qoder-wechat %*
)
