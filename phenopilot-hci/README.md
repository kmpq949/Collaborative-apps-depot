# PhenoPilot HCI v3.0

**Autonomous 6-agent high-content imaging workbench** — zero-install browser tool + matching workstation command-line engine (`phenopilot`). Point it at a plate and ask a single- or two-part question in plain English.

**Live app:** https://kmpq949.github.io/Collaborative-apps-depot/phenopilot-hci/  
**Lab Apps Hub:** https://kmpq949.github.io/Collaborative-apps-depot/

Images stay strictly on your computer in both the browser and workstation versions. *Research Use Only.*

---

## Key Capabilities

- **Cells & Single-Cell Analysis**: Counts, auto-scaled foci/puncta (adapts across 10×–63×), marker intensity, **4-phase cell cycle** (DNA + EdU + pH3), **single-cell responder gating** (resistant subsets), and **Cell Painting MoA matching**.
- **Closed-Loop Dim Membranes**: Multi-scale 2D Hessian ridge enhancement + noise-calibrated priority-queue watershed (inspired by `MembraneColoc Studio`) for dim CellBrite stains, with membrane completeness QC.
- **3D Spheroids & Brightfield Organoids**: Reads `z-step` from OME-XML / Harmony `Index.xml` or prompts you before running; computes 3D volume, optical depth attenuation, and half-penetration depth ($z_{1/2}$). Label-free brightfield organoid segmentation & longitudinal growth tracking.
- **Inside the Cell**: Mitochondrial network skeletonization & fragmentation (works with or without a cell-body stain), membrane potential inside network, **mitophagy enrichment**, and **ADC internalization + exponential uptake kinetics ($t_{1/2}$)**.
- **Time-Lapse & Combinations**: Live-cell division and death fate tracking with per-frame rates; **Bliss Independence & HSA drug synergy** for 2-drug combination grids.
- **Two-Part Question Headlines**: Compound questions produce a unified multi-part executive headline plus clause-by-clause breakdowns for every biological question asked.
- **Human-in-the-Loop Control & Active Learning**:
  - Pause before measuring the full plate; inspect a ranked **Review Queue of Doubtful Fields** and record Approve / Exclude verdicts.
  - **Learn From Your Corrections**: Mark missed cells (`+`) or false positives (`−`) directly on any microscopy field and let PhenoPilot re-optimize segmentation parameters against your marks.
- **Optional 2D RL Deconvolution**: Off by default (best suited for hazy/dim organelle networks; opt-in for spots).

---

## Workstation Command-Line Engine (`bin/phenopilot.mjs`)

Runs the exact same engine offline on your workstation — natively reading **TIFF, OME-TIFF, PNG, and JPEG** and loading **saved Recipe JSON** files:

```bash
node bin/phenopilot.mjs ./Plate07/Images \
  --ask "Which compounds raise γH2AX foci AND preserve viability?" \
  --map platemap.csv \
  --out ./plate07-report --cells

# Reuse saved settings identically on Plate 2..N:
node bin/phenopilot.mjs ./Plate08/Images --recipe ./plate07-report/phenopilot-recipe.json --out ./plate08-report
```

Exports from `.czi`, `.nd2`, and `.lif` should be converted to TIFF/OME-TIFF first.

---

## Optional Local / Private S3 Bridge (`bridge.py`) & Domino Data Lab

```bash
python3 bridge.py --root /data/plates                # local/network shares (127.0.0.1 read-only)
pip install boto3 && python3 bridge.py --s3 bucket/prefix
```

On **Domino Data Lab**, publish the root `app.sh` (shared Lab Apps Hub) or set `APP_SUBDIR=phenopilot-hci` for a standalone App (with optional `PHENOPILOT_ROOTS` and `PHENOPILOT_S3`).

## Automated Tests

```bash
npm test                                  # Unit, reliability, 10-assay & CLI tests
python3 -m unittest discover -s tests     # Companion bridge security tests
```

See [`VALIDATION.md`](./VALIDATION.md) for measured results and honest limitations.
