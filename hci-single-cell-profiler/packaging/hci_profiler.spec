# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for Windows packaging of HCI Single-Cell Profiler.

NOTE: This spec is provided for building on Windows (Python 3.10-3.12 + PyInstaller >= 6.5).
It has NOT been executed on a Windows host in this Linux build environment.
"""

from PyInstaller.utils.hooks import collect_submodules

hidden_imports = (
    collect_submodules("duckdb")
    + collect_submodules("pyarrow")
    + collect_submodules("sklearn")
    + collect_submodules("umap")
    + ["openpyxl", "matplotlib.backends.backend_qtagg"]
)

a = Analysis(
    ["../src/hci_profiler/__main__.py"],
    pathex=["../src"],
    binaries=[],
    datas=[],
    hiddenimports=hidden_imports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="HCI-Single-Cell-Profiler",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="HCI-Single-Cell-Profiler",
)
