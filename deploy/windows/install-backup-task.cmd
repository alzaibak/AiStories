@echo off
rem Enregistre la copie quotidienne sous le compte SYSTEM, puis la lance une fois.
rem À exécuter dans un terminal administrateur (clic droit → Exécuter en tant
rem qu’administrateur). Aucun mot de passe n’est demandé : SYSTEM est un compte
rem de service, la tâche tourne donc même sans session ouverte.
setlocal
set "TASK=AI stories - copie des bases"
for %%i in ("%~dp0..\..") do set "ROOT=%%~fi"

echo Creation de la tache "%TASK%"...
schtasks /Create /TN "%TASK%" /TR "\"%ROOT%\deploy\windows\backup-task.cmd\"" /SC DAILY /ST 03:00 /RU SYSTEM /RL HIGHEST /F
if errorlevel 1 (
  echo ECHEC de la creation.
  exit /b 1
)

echo.
echo Configuration enregistree :
schtasks /Query /TN "%TASK%" /XML | findstr /C:"<UserId>" /C:"<LogonType>" /C:"<Command>" /C:"<StartBoundary>"

echo.
echo Lancement immediat pour verifier...
schtasks /Run /TN "%TASK%"
if errorlevel 1 echo ECHEC du lancement.

exit /b 0
