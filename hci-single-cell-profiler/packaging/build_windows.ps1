# Build script for Windows desktop bundle using PyInstaller (run on Windows x64)
# Note: Provided as a reproducible build recipe; not verified on a Windows host in Linux CI.

$ErrorActionPreference = "Stop"

python -m venv .venv_win
.\.venv_win\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -e ".[packaging]"
pyinstaller --noconfirm --clean packaging\hci_profiler.spec

Write-Host "Build output directory: dist\HCI-Single-Cell-Profiler\HCI-Single-Cell-Profiler.exe"
