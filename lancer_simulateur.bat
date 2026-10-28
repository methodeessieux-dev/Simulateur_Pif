@echo off
chcp 65001 >nul
title LORMAFER - Simulateur AtEs
cd /d "%~dp0"
echo ====================================================================
echo  LORMAFER - Simulateur AtEs (Atelier Maintenance Essieux Wagons)
echo ====================================================================
echo Demarrage du serveur et ouverture du navigateur...
python app.py
if %ERRORLEVEL% neq 0 (
    echo.
    echo [ERREUR] Le serveur s'est arrete avec le code %ERRORLEVEL%.
    pause
)
