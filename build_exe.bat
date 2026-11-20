@echo off
title Compilation LORMAFER Simulateur Révision Pièces Frein
chcp 65001 > nul
cls
echo ========================================================
echo  Compilation de l'executable autonome simulateur_frein.exe
echo ========================================================
python -m PyInstaller simulateur_frein.spec --noconfirm
echo ========================================================
echo  Compilation terminee ! Livrable dans dist/simulateur_frein.exe
echo ========================================================
pause
