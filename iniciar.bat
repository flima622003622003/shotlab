@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Criando ambiente Python, aguarde alguns minutos...
  py -3.11 -m venv .venv
  if errorlevel 1 python -m venv .venv
  ".venv\Scripts\python.exe" -m pip install --upgrade pip
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
)
echo Iniciando o ShotLab... o navegador abre sozinho quando estiver pronto.
echo Deixe esta janela aberta enquanto usa o app.
".venv\Scripts\python.exe" servidor.py
pause
