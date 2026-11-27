"""Built-in synthetic 384-well oncology HCI example generator with known ground-truth potencies.

NOTE: All generated files are clearly labeled synthetic fixtures. Vendor import mappings remain
provisional until validated with real ImageXpress IN Carta or Operetta Harmony exports.
"""

from __future__ import annotations

import csv
import math
from pathlib import Path
from typing import Any

import numpy as np

from hci_profiler.core.models import CsvSettings, MeasurementFileEntry
from hci_profiler.core.presets import detect_best_preset, suggest_mapping_for_headers
from hci_profiler.core.units import row_index_to_letter
from hci_profiler.core.workspace import ProjectWorkspace

GROUND_TRUTH_POTENCIES: dict[str, dict[str, float]] = {
    "Palbociclib_Sim": {
        "cell_count_ic50_uM": 0.10,
        "edu_ic50_uM": 0.10,
        "ki67_ic50_uM": 0.12,
        "hill": 1.3,
    },
    "Olaparib_Sim": {
        "cell_count_ic50_uM": 1.00,
        "yh2ax_ec50_uM": 0.50,
        "53bp1_ec50_uM": 0.50,
        "hill": 1.2,
    },
    "Paclitaxel_Sim": {
        "cell_count_ic50_uM": 0.015,
        "ph3_ec50_uM": 0.015,
        "hill": 1.5,
    },
    "WeakCtrl_Sim": {
        "cell_count_ic50_uM": 80.0,  # Intentionally > max tested dose (10 uM)
        "hill": 1.0,
    },
}


def _hill_frac(dose_uM: float, ec50_uM: float, hill: float) -> float:
    if dose_uM <= 0:
        return 0.0
    return 1.0 / (1.0 + (ec50_uM / dose_uM) ** hill)


def generate_synthetic_384_project(
    output_dir: str | Path,
    seed: int = 42,
    n_plates: int = 3,
    base_cells_per_well: int = 120,
    include_organoids: bool = False,
) -> dict[str, Any]:
    """Generate a synthetic 384-well oncology profiling dataset + preconfigured workspace."""
    out_root = Path(output_dir).expanduser().resolve()
    raw_dir = out_root / "raw_csvs"
    ws_dir = out_root / "workspace"
    raw_dir.mkdir(parents=True, exist_ok=True)
    ws_dir.mkdir(parents=True, exist_ok=True)

    rng = np.random.default_rng(seed)

    doses_uM = [10.0, 3.0, 1.0, 0.3, 0.1, 0.03, 0.01, 0.003, 0.001]
    compounds = ["Palbociclib_Sim", "Olaparib_Sim", "Paclitaxel_Sim", "WeakCtrl_Sim"]

    headers = [
        "Plate Name",
        "Well Name",
        "FOV",
        "Object ID",
        "Time Point",
        "Population",
        "Parent Organoid ID",
        "Nucleus Area [um^2]",
        "Nucleus Perimeter [um]",
        "Nucleus Roundness [ratio]",
        "Nucleus DAPI Integrated Intensity [RFU]",
        "Nucleus EdU Mean Intensity [RFU]",
        "Nucleus Ki67 Mean Intensity [RFU]",
        "Nucleus pH3 Mean Intensity [RFU]",
        "Nucleus γH2AX Mean Intensity [RFU]",
        "Nucleus 53BP1 Puncta Count [count]",
        "Cell Area [um^2]",
        "Cytoplasm Texture Contrast [AU]",
        "MitoTracker Mean Intensity [RFU]",
        "Constant Artifact [AU]",
    ]

    plate_map_rows: list[dict[str, Any]] = []
    measurement_paths: list[Path] = []
    total_objects = 0

    for p_idx in range(1, n_plates + 1):
        plate_id = f"PLATE_RUN{p_idx}"
        batch_id = f"Batch_{(p_idx - 1) // 2 + 1}"
        rep_id = f"Run_{p_idx}"
        plate_shift = 1.0 + 0.08 * (p_idx - 2)

        meas_path = raw_dir / f"incarta_synthetic_{plate_id.lower()}.csv"
        measurement_paths.append(meas_path)

        with meas_path.open("w", encoding="utf-8", newline="") as fh:
            writer = csv.writer(fh)
            writer.writerow(headers)

            well_specs: list[dict[str, Any]] = []
            for r in range(16):
                row_l = row_index_to_letter(r)
                model = "MCF7_Sim" if r < 8 else "HCT116_Sim"

                for c in (1, 2):
                    well_specs.append(
                        {
                            "plate_id": plate_id,
                            "well": f"{row_l}{c}" if c == 1 else f"{row_l}{c:02d}",
                            "compound": "DMSO",
                            "concentration": "" if c == 1 else 0,
                            "unit": "uM",
                            "control_type": "vehicle",
                            "cell_model": model,
                            "time_point": "48h",
                            "replicate": rep_id,
                            "batch": batch_id,
                        }
                    )

                well_specs.append(
                    {
                        "plate_id": plate_id,
                        "well": f"{row_l}03",
                        "compound": "Staurosporine",
                        "concentration": 1.0,
                        "unit": "uM",
                        "control_type": "positive",
                        "cell_model": model,
                        "time_point": "48h",
                        "replicate": rep_id,
                        "batch": batch_id,
                    }
                )

                if r in {0, 1, 2, 3, 8, 9, 10, 11}:
                    well_specs.append(
                        {
                            "plate_id": plate_id,
                            "well": f"{row_l}04",
                            "compound": "T0_Baseline",
                            "concentration": 0,
                            "unit": "uM",
                            "control_type": "time_zero",
                            "cell_model": model,
                            "time_point": "48h",
                            "replicate": rep_id,
                            "batch": batch_id,
                        }
                    )
                else:
                    well_specs.append(
                        {
                            "plate_id": plate_id,
                            "well": f"{row_l}04",
                            "compound": "",
                            "concentration": "",
                            "unit": "",
                            "control_type": "blank",
                            "cell_model": model,
                            "time_point": "48h",
                            "replicate": rep_id,
                            "batch": batch_id,
                        }
                    )

                comp = compounds[(r % 8) // 2]
                for d_idx, dose_uM in enumerate(doses_uM):
                    col_num = 5 + d_idx
                    if dose_uM < 0.1:
                        disp_dose = round(dose_uM * 1000.0, 4)
                        disp_unit = "nM"
                    else:
                        disp_dose = dose_uM
                        disp_unit = "uM"
                    well_specs.append(
                        {
                            "plate_id": plate_id,
                            "well": f"{row_l}{col_num:02d}",
                            "compound": comp,
                            "concentration": disp_dose,
                            "unit": disp_unit,
                            "control_type": "treatment",
                            "cell_model": model,
                            "time_point": "48h",
                            "replicate": rep_id,
                            "batch": batch_id,
                        }
                    )

            for spec in well_specs:
                plate_map_rows.append(spec)
                ctrl = spec["control_type"]
                if ctrl == "blank":
                    continue

                comp = spec["compound"]
                dose_uM = 0.0
                if spec["concentration"] != "":
                    val = float(spec["concentration"])
                    dose_uM = val / 1000.0 if spec["unit"] == "nM" else val

                model_shift = 1.0 if spec["cell_model"] == "MCF7_Sim" else 1.4

                if ctrl == "vehicle":
                    n_cells = int(max(30, rng.normal(base_cells_per_well, base_cells_per_well * 0.06)))
                    edu_prob, ki67_prob, ph3_prob = 0.42, 0.72, 0.04
                    yh2ax_mean, puncta_lam, nuc_area_mu, mito_mu = 180.0, 1.2, 130.0, 520.0
                elif ctrl == "time_zero":
                    n_cells = int(max(20, rng.normal(base_cells_per_well * 0.35, base_cells_per_well * 0.03)))
                    edu_prob, ki67_prob, ph3_prob = 0.38, 0.70, 0.04
                    yh2ax_mean, puncta_lam, nuc_area_mu, mito_mu = 175.0, 1.1, 128.0, 510.0
                elif ctrl == "positive":
                    n_cells = int(max(8, rng.normal(base_cells_per_well * 0.10, base_cells_per_well * 0.02)))
                    edu_prob, ki67_prob, ph3_prob = 0.02, 0.08, 0.01
                    yh2ax_mean, puncta_lam, nuc_area_mu, mito_mu = 980.0, 12.0, 82.0, 140.0
                else:
                    gt = GROUND_TRUTH_POTENCIES[comp]
                    h = gt["hill"]
                    if comp == "Palbociclib_Sim":
                        f_cc = _hill_frac(dose_uM, gt["cell_count_ic50_uM"] * model_shift, h)
                        f_edu = _hill_frac(dose_uM, gt["edu_ic50_uM"] * model_shift, h)
                        f_ki = _hill_frac(dose_uM, gt["ki67_ic50_uM"] * model_shift, h)
                        mu_n = base_cells_per_well * (1.0 - 0.65 * f_cc)
                        edu_prob = 0.42 * (1.0 - 0.93 * f_edu)
                        ki67_prob = 0.72 * (1.0 - 0.85 * f_ki)
                        ph3_prob = 0.04 * (1.0 - 0.85 * f_edu)
                        yh2ax_mean = 180.0 + 40.0 * f_cc
                        puncta_lam = 1.2 + 0.5 * f_cc
                        nuc_area_mu = 130.0 + 28.0 * f_cc
                        mito_mu = 520.0 + 30.0 * f_cc
                    elif comp == "Olaparib_Sim":
                        f_cc = _hill_frac(dose_uM, gt["cell_count_ic50_uM"] * model_shift, h)
                        f_ddr = _hill_frac(dose_uM, gt["yh2ax_ec50_uM"] * model_shift, h)
                        mu_n = base_cells_per_well * (1.0 - 0.78 * f_cc)
                        edu_prob = 0.42 * (1.0 - 0.55 * f_ddr)
                        ki67_prob = 0.72 * (1.0 - 0.35 * f_cc)
                        ph3_prob = 0.04 * (1.0 - 0.50 * f_ddr)
                        yh2ax_mean = 180.0 + 820.0 * f_ddr
                        puncta_lam = 1.2 + 13.5 * f_ddr
                        nuc_area_mu = 130.0 + 18.0 * f_ddr
                        mito_mu = 520.0 - 160.0 * f_cc
                    elif comp == "Paclitaxel_Sim":
                        f_cc = _hill_frac(dose_uM, gt["cell_count_ic50_uM"] * model_shift, h)
                        f_ph3 = _hill_frac(dose_uM, gt["ph3_ec50_uM"] * model_shift, h)
                        mu_n = base_cells_per_well * (1.0 - 0.85 * f_cc)
                        edu_prob = 0.42 * (1.0 - 0.75 * f_cc)
                        ki67_prob = 0.72 * (1.0 - 0.30 * f_cc)
                        ph3_prob = 0.04 + 0.44 * f_ph3
                        yh2ax_mean = 180.0 + 260.0 * f_cc
                        puncta_lam = 1.2 + 3.8 * f_cc
                        nuc_area_mu = 130.0 - 25.0 * f_cc
                        mito_mu = 520.0 - 280.0 * f_cc
                    else:
                        f_cc = _hill_frac(dose_uM, gt["cell_count_ic50_uM"], h)
                        mu_n = base_cells_per_well * (1.0 - 0.80 * f_cc)
                        edu_prob = 0.42 * (1.0 - 0.30 * f_cc)
                        ki67_prob, ph3_prob = 0.72, 0.04
                        yh2ax_mean, puncta_lam, nuc_area_mu, mito_mu = 180.0 + 30.0 * f_cc, 1.2 + 0.3 * f_cc, 130.0, 520.0

                    n_cells = int(max(6, rng.normal(mu_n, max(2.0, mu_n * 0.07))))

                fields = rng.integers(1, 5, size=n_cells)
                nuc_area = np.clip(rng.normal(nuc_area_mu, 18.0, size=n_cells), 35.0, 420.0)
                nuc_perim = 2.0 * np.sqrt(math.pi * nuc_area) + rng.normal(0.0, 0.25, size=n_cells)
                roundness = np.clip(rng.normal(0.84, 0.06, size=n_cells), 0.35, 1.0)
                dapi = np.clip(rng.normal(25000.0 * plate_shift, 3500.0, size=n_cells), 4000.0, 95000.0)

                edu_pos = rng.random(n_cells) < edu_prob
                edu_int = np.where(
                    edu_pos,
                    rng.normal(1400.0 * plate_shift, 220.0, size=n_cells),
                    rng.normal(160.0 * plate_shift, 35.0, size=n_cells),
                )
                ki67_pos = rng.random(n_cells) < ki67_prob
                ki67_int = np.where(
                    ki67_pos,
                    rng.normal(1100.0 * plate_shift, 190.0, size=n_cells),
                    rng.normal(150.0 * plate_shift, 30.0, size=n_cells),
                )
                ph3_pos = rng.random(n_cells) < ph3_prob
                ph3_int = np.where(
                    ph3_pos,
                    rng.normal(1800.0 * plate_shift, 260.0, size=n_cells),
                    rng.normal(110.0 * plate_shift, 22.0, size=n_cells),
                )
                yh2ax = np.clip(rng.normal(yh2ax_mean * plate_shift, yh2ax_mean * 0.22, size=n_cells), 15.0, 5000.0)
                puncta = rng.poisson(max(0.1, puncta_lam), size=n_cells).astype(float)
                cell_area = nuc_area * rng.uniform(2.1, 3.6, size=n_cells)
                texture = np.clip(rng.normal(42.0 * plate_shift, 7.5, size=n_cells), 5.0, 150.0)
                mito = np.clip(rng.normal(mito_mu * plate_shift, 65.0, size=n_cells), 20.0, 2000.0)

                n_orgs = max(3, n_cells // 18) if include_organoids else 0
                for ci in range(n_cells):
                    org_id = f"{spec['well']}_ORG_{(ci % n_orgs) + 1:02d}" if include_organoids else ""
                    pop = "Mitotic" if ph3_pos[ci] else ("S_Phase" if edu_pos[ci] else "Interphase")
                    writer.writerow(
                        [
                            plate_id,
                            spec["well"],
                            f"FOV_{int(fields[ci])}",
                            ci + 1,
                            spec["time_point"],
                            pop,
                            org_id,
                            round(float(nuc_area[ci]), 3),
                            round(float(nuc_perim[ci]), 3),
                            round(float(roundness[ci]), 4),
                            round(float(dapi[ci]), 2),
                            round(float(max(1.0, edu_int[ci])), 2),
                            round(float(max(1.0, ki67_int[ci])), 2),
                            round(float(max(1.0, ph3_int[ci])), 2),
                            round(float(yh2ax[ci]), 2),
                            int(puncta[ci]),
                            round(float(cell_area[ci]), 2),
                            round(float(texture[ci]), 3),
                            round(float(mito[ci]), 2),
                            1.0,
                        ]
                    )
                    total_objects += 1

    plate_map_path = raw_dir / "plate_map_384_long.csv"
    pm_fields = [
        "plate_id",
        "well",
        "compound",
        "concentration",
        "unit",
        "control_type",
        "cell_model",
        "time_point",
        "replicate",
        "batch",
    ]
    with plate_map_path.open("w", encoding="utf-8", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=pm_fields)
        w.writeheader()
        w.writerows(plate_map_rows)

    harmony_fixture = raw_dir / "harmony_synthetic_fixture.tsv"
    with harmony_fixture.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh, delimiter="\t")
        w.writerow(
            [
                "PlateName",
                "Row",
                "Column",
                "Field",
                "Object No",
                "Timepoint",
                "Nucleus Area [µm²]",
                "Nucleus EdU Mean Intensity [RFU]",
                "Nucleus γH2AX Mean Intensity [RFU]",
            ]
        )
        for obj_i in range(1, 41):
            w.writerow(["HARMONY_P1", 1, 1 if obj_i <= 20 else 2, (obj_i % 4) + 1, obj_i, "48h", 132.5, 450.0, 190.0])

    ws = ProjectWorkspace(ws_dir)
    ws.config.project_name = "Synthetic 384-Well Oncology Profiling Example"
    ws.config.random_seed = seed
    ws.config.measurement_files = [
        MeasurementFileEntry(
            file_id=f"file_{i + 1}",
            path=str(p),
            csv_settings=CsvSettings(delimiter=",", encoding="utf-8", header_row=0),
        )
        for i, p in enumerate(measurement_paths)
    ]
    ws.config.plate_map_files = [str(plate_map_path)]
    ws.config.plate_map_csv_settings = CsvSettings(delimiter=",", encoding="utf-8", header_row=0)
    preset = detect_best_preset(headers)
    mapping = suggest_mapping_for_headers(headers, preset_name=preset, numeric_columns=set(headers[7:]))
    mapping.object_entity_label = "Nuclei / Single Cells (synthetic 384-well fixture)"
    mapping.object_entity_confirmed = True
    ws.config.column_mapping = mapping
    ws.config.plate_map_mapping.plate_id = "plate_id"
    ws.config.plate_map_mapping.well = "well"
    ws.config.plate_map_mapping.compound = "compound"
    ws.config.plate_map_mapping.concentration = "concentration"
    ws.config.plate_map_mapping.unit = "unit"
    ws.config.plate_map_mapping.control_type = "control_type"
    ws.config.plate_map_mapping.cell_model = "cell_model"
    ws.config.plate_map_mapping.time_point = "time_point"
    ws.config.plate_map_mapping.replicate = "replicate"
    ws.config.plate_map_mapping.batch = "batch"
    ws.save_config()

    return {
        "output_dir": str(out_root),
        "workspace_dir": str(ws_dir),
        "measurement_files": [str(p) for p in measurement_paths],
        "plate_map_file": str(plate_map_path),
        "harmony_fixture_file": str(harmony_fixture),
        "total_objects": total_objects,
        "ground_truth": GROUND_TRUTH_POTENCIES,
    }
