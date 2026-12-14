@echo off
if not exist data\config\.env (
    echo Prepare the project in WSL first. See README.md.
    exit /b 1
)
echo Starting NotFckBot via Docker Compose...
docker compose up -d --build -V
if errorlevel 1 exit /b 1
echo.
echo Bot and Database are starting. Use logs.bat to see the progress.
pause
