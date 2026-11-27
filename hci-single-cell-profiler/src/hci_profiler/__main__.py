"""Entry point for launching the HCI Single-Cell Profiler desktop application or generating example data."""

from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import sys


def main(argv: list[str] | None = None) -> int:
    # Required for PyInstaller / Windows multiprocessing safety
    mp.freeze_support()

    parser = argparse.ArgumentParser(
        prog="hci-single-cell-profiler",
        description="Local High-Content Imaging Single-Cell Profiler (IN Carta / Operetta Harmony).",
    )
    parser.add_argument("--workspace", help="Path to local SSD project workspace folder to open")
    parser.add_argument("--generate-example", metavar="DIR", help="Generate synthetic 384-well example project and exit")
    parser.add_argument("--seed", type=int, default=42, help="Random seed for synthetic example generation")
    parser.add_argument("--version", action="store_true", help="Print version and exit")
    args = parser.parse_args(argv)

    if args.version:
        from hci_profiler import APP_NAME, __version__

        print(f"{APP_NAME} {__version__}")
        return 0

    if args.generate_example:
        from hci_profiler.core.example_data import generate_synthetic_384_project

        info = generate_synthetic_384_project(args.generate_example, seed=args.seed)
        print(json.dumps(info, indent=2))
        return 0

    from PySide6.QtWidgets import QApplication

    from hci_profiler.ui.main_window import MainWindow

    app = QApplication(sys.argv)
    win = MainWindow(workspace_dir=args.workspace)
    win.show()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
