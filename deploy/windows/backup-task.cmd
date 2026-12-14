@echo off
rem Copie quotidienne lancée par la tâche planifiée « AI stories - copie des bases ».
rem La tâche tourne sous le compte SYSTEM : elle n'a ni session, ni %USERPROFILE%
rem d'utilisateur, ni le PATH d'un terminal. Tout est donc en chemins absolus.
rem
rem ADAPTER les quatre lignes marquées <-- si le dépôt, le compte ou les outils changent.
setlocal

rem <-- dossier des copies et du journal (hors du projet)
set "AS_SECRETS=C:\Users\aziz\ai-stories-secrets"
rem <-- racine du dépôt
set "AS_ROOT=C:\Users\aziz\Documents\Aziz\Web\AI stories"

rem rclone est installé dans le profil de l'utilisateur.
set "RCLONE_CONFIG=C:\Users\aziz\AppData\Roaming\rclone\rclone.conf"
rem <-- version de MySQL installée
set "PATH=%ProgramFiles%\nodejs;C:\Program Files\MySQL\MySQL Server 8.0\bin;%PATH%"
for /d %%d in ("C:\Users\aziz\AppData\Local\Microsoft\WinGet\Packages\Rclone.Rclone_*") do (
  for /d %%v in ("%%d\rclone-*-windows-amd64") do set "PATH=%%v;%PATH%"
)

rem Le script écrit ses copies et son statut dans ce dossier, pas dans le profil SYSTEM.
set "BACKUP_DIRECTORY=%AS_SECRETS%\aistories-backups"
set "BACKUP_STATUS_FILE=%AS_SECRETS%\backup-status.json"
set "BACKUP_LOG_FILE=%AS_SECRETS%\backup.log"

if not exist "%AS_SECRETS%" mkdir "%AS_SECRETS%"
if not exist "%BACKUP_LOG_FILE%" echo. > "%BACKUP_LOG_FILE%"
"%ProgramFiles%\nodejs\node.exe" "%AS_ROOT%\scripts\backup-all.cjs" >> "%BACKUP_LOG_FILE%" 2>&1
exit /b %ERRORLEVEL%
