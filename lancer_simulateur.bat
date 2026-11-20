@echo off
chcp 65001 >nul
title LORMAFER - Simulateur Révision Pièces Frein
cd /d "%~dp0"
echo ====================================================================
echo  LORMAFER - Simulateur Révision Pièces Frein
echo ====================================================================
echo Demarrage du serveur et ouverture du navigateur...
python app.py
if %ERRORLEVEL% neq 0 (
    echo.
    echo [ERREUR] Le serveur s'est arrete avec le code %ERRORLEVEL%.
    pause
)
