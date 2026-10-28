@echo off
title Compilation LORMAFER Simulateur AtEs
chcp 65001 > nul
cls
echo ========================================================
echo  Compilation de l'executable autonome simulateur_ates.exe
echo ========================================================
python -m PyInstaller simulateur_ates.spec --noconfirm
echo ========================================================
echo  Compilation terminee ! Livrable dans dist/simulateur_ates.exe
echo ========================================================
pause
