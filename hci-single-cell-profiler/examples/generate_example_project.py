"""CLI wrapper to generate the synthetic 384-well oncology HCI example project."""

from __future__ import annotations

import argparse
import json

from hci_profiler.core.example_data import generate_synthetic_384_project


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate synthetic 384-well HCI example project.")
    parser.add_argument("--out", default="example_384_project", help="Output directory")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--plates", type=int, default=3)
    parser.add_argument("--cells", type=int, default=120, help="Base vehicle cells per well")
    parser.add_argument("--organoids", action="store_true", help="Include 3D parent_organoid_id hierarchy")
    args = parser.parse_args()
    info = generate_synthetic_384_project(
        args.out,
        seed=args.seed,
        n_plates=args.plates,
        base_cells_per_well=args.cells,
        include_organoids=args.organoids,
    )
    print(json.dumps(info, indent=2))


if __name__ == "__main__":
    main()
