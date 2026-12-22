# PhenoPilot HCI

**Autonomous 6-agent high-content imaging analysis workbench** — zero-install, 100% client-side in your browser. Point it at any high-content microscopy dataset location and ask a scientific question.

**Live browser app:** https://kmpq949.github.io/Collaborative-apps-depot/phenopilot-hci/  
**Lab Apps Hub:** https://kmpq949.github.io/Collaborative-apps-depot/

All microscopy images are decoded and analyzed locally inside browser memory and are **never uploaded** to external servers. *Research Use Only.*

---

## Why Leaders & Scientists Adopt PhenoPilot HCI

1. **Universal Dataset Intake** — Accepts local folders / mapped network drives (**Choose Folder**, drag & drop), CORS-enabled `https://` directories or direct image URLs, public `s3://bucket/prefix` buckets, and (via optional read-only `bridge.py`) typed local/UNC/NFS paths and private S3 buckets.
2. **Native Multi-Vendor TIFF / OME-TIFF Engine** — Pure-JS decoder for 8/16/32-bit unsigned/signed/float TIFF, BigTIFF, striped & tiled, uncompressed/LZW/Deflate/PackBits with horizontal & float predictors, plus **OME-XML** & **Harmony `Index.xml`** metadata parsing.
3. **Six Auditable, Closed-Loop Agents**
   - **Scout**: Discovers files, parses vendor naming (**Operetta/Opera Phenix**, **ImageXpress**, **CellInsight**, **EVOS M7000**, **Yokogawa CellVoyager**, **IN Cell**, generic well patterns), validates completeness & bit depth.
   - **Optics**: Measures SNR, MAD noise floor, saturation %, focus sharpness (Tenengrad + Laplacian), and corner-to-center **illumination vignetting** (with optional retrospective flat-field correction).
   - **Planner**: Maps your natural-language goal to an editable **Assay Blueprint** and runs a **12-config Self-Tuning Segmentation Tournament** scored on 6 morphological criteria. Supports a **Human-in-the-Loop checkpoint** before full plate execution.
   - **Vision**: Parallel Web Worker segmentation & multi-compartment feature extraction (28+ features: morphology, intensity, N/C ratio, DoG foci/spots, Pearson/Manders M1-M2/Li ICQ colocalization, DNA content, nearest-neighbor distance) with **adaptive self-healing rescue retries** for difficult fields.
   - **Critic**: Auto-excludes out-of-focus fields, flags positional **edge effects**, separates **selective active hits** from **cytotoxic confounders**, computes `Z′`, `SSMD`, `S/B`, and **Benjamini-Hochberg FDR q-values**.
   - **Analyst**: Fits multi-start **4PL EC50/IC50 curves** with residual bootstrap **95% CIs** (honestly refusing flat/underpowered/extrapolated curves), performs **PCA + K-Means MoA clustering** with biological loadings, and powers a **grounded Q&A console**.
4. **Leadership-Ready Offline Exports**
   - **Executive HTML Report** (printable to PDF with embedded SVGs)
   - **6-Sheet Excel `.xlsx`** (zero-dependency pure-JS OOXML generator)
   - **Wells CSV** & streaming **Single-Cell CSV** (formula-injection safe)
   - **Locked Recipe `.json`** for reproducible Plate 2..N analysis

---

## Instant Built-In Benchmark Demos

Launch any of three realistic synthetic **16-bit TIFF** plates with one click (zero downloads):
- **γH2AX DNA Damage Screen (60 wells)** — Selective active compound (planted EC50 = 0.25 µM), cytotoxic confounder (`Stauro-X`), inactive control, deliberate out-of-focus well (`F06`), and optical vignetting.
- **NF-κB p65 Translocation (24 wells)** — Dose-dependent cytoplasm-to-nucleus shuttling (`Nuc:Cyto` ratio).
- **ADC Trafficking & Colocalization (16 wells)** — Puncta internalization + cross-channel LAMP1 overlap.

---

## Usage Modes

### 1. Live Browser (GitHub Pages) or Offline Lab Workstation (`file://`)
Open the live URL above, or download this folder and double-click `index.html` directly — **zero external CDN dependencies**, works air-gapped.

### 2. Optional Local / Private S3 Companion Bridge (`bridge.py`)
```bash
# Allow read-only browsing of local or mapped network plate folders:
python3 bridge.py --root /data/plates

# Optional private S3 via your own AWS credentials (requires boto3):
pip install boto3
python3 bridge.py --s3 my-bucket/hci-plates
```
Binds to `127.0.0.1` by default, enforces realpath allowlists, rejects cross-origin requests, and exposes **no write/delete endpoints**. Optional LLM planning/interpretation (`ANTHROPIC_API_KEY`, configurable via `PHENOPILOT_MODEL` and `PHENOPILOT_LLM_URL`) transmits **only metadata and summary numbers — never raw images or file paths**.

### 3. Domino Data Lab
Publish this repository using the root `app.sh` (shared Hub) or set `APP_SUBDIR=phenopilot-hci` for a standalone App. Optionally set `PHENOPILOT_ROOTS` (colon-separated paths) or `PHENOPILOT_S3` (comma-separated prefixes) to enable server-side read-only browsing.

---

## Development & Automated Tests

```bash
npm test                                  # Zero-dependency Node unit + 3-assay end-to-end tests
python3 -m unittest discover -s tests     # Security & access-control tests for bridge.py
```

See [`VALIDATION.md`](./VALIDATION.md) for current validation scope and limitations.
