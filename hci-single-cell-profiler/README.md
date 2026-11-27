# HCI Single-Cell Profiler

Local desktop application for high-content imaging (HCI) single-cell profiling and oncology dose-response pharmacology on large (**>1 GB**) single-cell CSV exports from **Molecular Devices ImageXpress IN Carta** and **Revvity/PerkinElmer Operetta Harmony** paired with separate plate-map CSVs.

All processing runs **100% locally** on a configurable local SSD workspace using **DuckDB**, **PyArrow/Parquet**, **SciPy/scikit-learn/UMAP**, and **PySide6**, with zero telemetry or cloud uploads. Source CSVs are opened strictly **read-only**.

---

## 1. Installation & Launch

```bash
cd hci-single-cell-profiler
python -m venv .venv
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
# Linux/macOS:        source .venv/bin/activate
pip install -e .
```

Optional extras:
- Native PHATE support: `pip install -e ".[phate]"` (without `phate`, an explicit diffusion-potential fallback is available and labeled as `diffusion_potential_fallback`).
- Development & tests: `pip install -e ".[dev]"`

Launch the desktop application:

```bash
hci-single-cell-profiler
# or open a specific local SSD workspace directly:
hci-single-cell-profiler --workspace /path/to/ssd_workspace
```

---

## 2. First Analysis (Built-in Synthetic 384-Well Example)

Generate the synthetic 384-well oncology example project (3 biological runs, vehicle/positive/blank/T0 controls, mixed `nM`/`uM` dose units, and endpoints with known potencies):

```bash
hci-single-cell-profiler --generate-example ./example_384_project --seed 42
hci-single-cell-profiler --workspace ./example_384_project/workspace
```

Or inside the app: **Project → Generate & Load Synthetic 384-Well Example...**

Follow the 7 ordered screens in the left sidebar:
1. **Import** — Browse or drag-and-drop measurement CSVs and plate-map CSVs, preview with pagination/search/filter, confirm what each exported row represents (treated as `Detected Object` until confirmed), select or save a column-mapping preset, and click **Stream Import to Parquet Cache**.
2. **Plate Map** — Map long-format or row-by-column grid plate maps, click **Parse Plate Map & Validate Join** (automatically blocks analysis if duplicate keys would silently multiply rows), inspect the interactive 96/384-well plate grid, click wells to edit a working copy or paginate underlying objects, and export a corrected CSV.
3. **QC** — Inspect pre- and post-filter counts by plate/well/field/population, spatial edge/gradient flags, feature missingness/low-variance/high-correlation flags, per-plate vehicle CV / Z-prime / robust Z-prime, explicit well/feature exclusions with reasons, plate-matched vehicle control normalization, and optional explicit batch correction with before-and-after QC.
4. **Single-Cell Explorer** — Run disk-backed batched `IncrementalPCA` (explained variance & loadings), reproducible stratified sampling (with per-group coverage), UMAP (and optional PHATE), clustering in PCA or feature space with full-data projection onto all eligible objects, drag a box on the plot to trace selected cells back to exact source CSV rows (`__source_file`, `__source_row_number`, plate, well, field, object ID), configure biology gates (EdU+, Ki67+, pH3+, γH2AX, 53BP1), and choose 3D organoid weighting (`equal_organoid` vs `cell_weighted`).
5. **Well Profiles** — Build well-level robust summaries, feature heatmaps, cosine/Pearson similarity to vehicle & positive reference controls, replicate concordance, multivariate distance from vehicle (in fixed documented normalized feature space — **never** UMAP coordinates), and optional design-aware multi-feature Benjamini-Hochberg FDR comparisons.
6. **Dose Response** — Fit bounded 4-parameter logistic (4PL) curves with wells as the default fitting unit, positive doses on a log scale and zero-dose vehicle shown separately, experimental-unit-aware bootstrapping, common-range cross-compound AUC comparison, conditional GI50/GR50 (enabled only when T0 + vehicle controls exist), and curve diagnostic flags.
7. **Export** — Export single-cell Parquet (and optional streamed CSV), plate-map join report, well summaries, per-well curve inputs, curve parameters & diagnostics, QC metrics, exclusions, gate thresholds, cluster annotations, publication-ready PNG/SVG plots, run manifest JSON (software versions, seeds, settings, output lineage), and a multi-sheet Excel summary workbook (`hci_pharmacology_summary.xlsx`, keeping full single-cell tables out of Excel by default with filename links on the Manifest sheet).

---

## 3. File Mapping & Provisional Vendor Presets

| Preset | Status | Typical Delimiter | Key Mapped Columns |
| --- | --- | --- | --- |
| `ImageXpress IN Carta (Provisional)` | **Provisional** (synthetic fixtures only) | `,` | `Plate Name`, `Well Name`, `FOV`, `Object ID`, `Time Point`, `Population`, `Parent Organoid ID` |
| `Operetta Harmony (Provisional)` | **Provisional** (synthetic fixtures only) | `\t` | `PlateName`, `Row` + `Column` (or `WellName`), `Field`, `Object No`, `Timepoint`, `Population` |
| `Generic / Custom` | Editable | Auto-sniffed | Any user-mapped identifier & numeric columns; save/load reusable `.json` presets |

- Well names (`A1`, `a01`, `A-1`, `R01C02`) are normalized to canonical 3-character format (`A01`..`P24`).
- If a measurement CSV has no `plate_id` column, explicit per-file plate assignment is required before import.
- Join keys default to `(plate_id, well)` with optional extra keys. Duplicate plate-map keys, ambiguous/missing plate IDs, or invalid concentrations **block downstream analysis**.

---

## 4. Formulas, Denominators & Sign Conventions

- **Robust Z-Score (plate-matched vehicle control)**:
  $$z_{\text{robust}} = \frac{T(x) - \text{median}_{\text{veh}}(T(x))}{1.4826 \cdot \text{MAD}_{\text{veh}}(T(x))}$$
  where $T(x)$ is the configured transform (`log1p`, `asinh(x/c)`, `log10`, or `none`). Plates with missing controls or zero MAD are explicitly flagged and raw values are always preserved verbatim.
- **Assay Z-Prime & Robust Z-Prime**:
  $$Z' = 1 - \frac{3(\sigma_{\text{pos}} + \sigma_{\text{veh}})}{|\mu_{\text{pos}} - \mu_{\text{veh}}|}, \qquad Z'_{\text{robust}} = 1 - \frac{3(1.4826\,\text{MAD}_{\text{pos}} + 1.4826\,\text{MAD}_{\text{veh}})}{|\text{med}_{\text{pos}} - \text{med}_{\text{veh}}|}$$
- **Bounded 4-Parameter Logistic (4PL) Model**:
  - Decreasing (`IC50`): $y(\log_{10} M) = \text{Bottom} + \dfrac{\text{Top} - \text{Bottom}}{1 + 10^{(\log_{10} M - \log_{10} \text{IC}_{50}) \cdot h}}$ with $h > 0$.
  - Increasing (`EC50`): $y(\log_{10} M) = \text{Bottom} + \dfrac{\text{Top} - \text{Bottom}}{1 + 10^{(\log_{10} \text{EC}_{50} - \log_{10} M) \cdot h}}$ with $h > 0$.
- **Relative vs. Absolute 50% Potency**:
  - **Relative IC50/EC50**: concentration at 50% of the *fitted* response span, $y = (\text{Top} + \text{Bottom})/2$.
  - **Absolute 50% inhibition (`abs_IC50`)**: concentration where the fitted curve crosses 50% of the vehicle control baseline (only reported when the fitted curve actually spans 50%).
- **Molar Potency (`pEC50` / `pIC50`)**: $-\log_{10}(\text{EC}_{50}\text{ in Molar})$. All mixed dose units (`fM`..`M`) are converted to Molar before pooling.
- **Growth-Rate Metrics (`GI50`, `GR50`)** — enabled **only** when `time_zero` ($N_{T_0}$) and vehicle ($N_{\text{veh}} > N_{T_0} > 0$) controls are present:
  - $\%\text{Growth}(c) = 100\frac{N(c)-N_{T_0}}{N_{\text{veh}}-N_{T_0}}$ for $N(c)\ge N_{T_0}$, and $100\frac{N(c)-N_{T_0}}{N_{T_0}}$ for $N(c)<N_{T_0}$; `GI50` is the dose where $\%\text{Growth}=50\%$.
  - $\text{GR}(c) = 2^{\log_2(N(c)/N_{T_0}) / \log_2(N_{\text{veh}}/N_{T_0})} - 1$; `GR50` is the dose where $\text{GR}(c)=0.5$.
- **Uncertainty**: Wells are the default fitting unit (cells within a well are subsamples). Confidence intervals are bootstrapped across independent experimental units (`replicate` / `batch` / `plate_id`) and explicitly marked **not estimable** when fewer than 3 independent units exist.

---

## 5. >1 GB Benchmark

Run the included benchmark script anytime:

```bash
python benchmarks/benchmark_1gb.py --size-gb 1.05 --features 32 --out-json benchmarks/benchmark_1gb_results.json
```

### Recorded Benchmark Results (`benchmarks/benchmark_1gb_results.json`)

| Metric | Recorded Value |
| --- | --- |
| **Hardware** | Intel Xeon 2.30 GHz (2 logical vCPUs), 7.77 GiB RAM, Linux x86_64 |
| **CSV File Size** | **1.0551 GiB** (`1,132,872,386` bytes) |
| **Rows × Numeric Features** | **4,200,000 objects × 32 features** (384-well plate) |
| **Isolated Background Import Time** | **62.66 s** (69 progress events streamed) |
| **Peak Process-Tree RAM (RSS)** | **1,003.7 MiB** (parent + isolated worker) |
| **Published Parquet Cache Size** | **783.77 MiB** (1.38× vs. CSV) |
| **Concurrent CSV Preview Latency (during active import)** | **3.56 – 9.73 ms** (max 9.73 ms; 50-row filtered pages) |
| **DuckDB Well-Pagination Query (4.2M rows)** | **219.27 ms** (well `A01`, 11,021 objects) |
| **DuckDB 384-Well Median Aggregation (4.2M rows)** | **300.44 ms** |
| **Reopen Unchanged Project from Cache** | **9.63 ms** (zero reparse) |
| **Cancellation Safety** | Cancelled cleanly; prior published cache intact; `0` leftover staging files |

---

## 6. Limitations & Verification Status

- **Synthetic vs. Real Vendor Exports**: All built-in IN Carta and Operetta Harmony presets have been verified against **synthetic fixtures only** and remain explicitly labeled **provisional** until tested with real instrument exports.
- **Windows Packaging**: A PyInstaller spec ([`packaging/hci_profiler.spec`](./packaging/hci_profiler.spec)) and PowerShell helper ([`packaging/build_windows.ps1`](./packaging/build_windows.ps1)) are included for building a Windows `.exe` bundle (`dist\HCI-Single-Cell-Profiler\HCI-Single-Cell-Profiler.exe`). Because this repository was built and verified on Linux, the Windows executable has **not yet been built or tested on a Windows host**.
- **Optional PHATE**: Native `phate` is an optional dependency; when absent, a clearly labeled diffusion-potential fallback is used on tractable subsets.
