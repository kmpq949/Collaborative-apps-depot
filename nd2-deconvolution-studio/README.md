# ND2 Deconvolution Studio (`nd2studio`) — Zero-Install Browser Workstation

**ND2 Deconvolution Studio** is a 100% client-side browser application (and companion Python/PyTorch desktop package) for batch image deconvolution and AI-based restoration of Nikon `.nd2` and OME-TIFF microscopy datasets.

- **Live Browser App (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/nd2-deconvolution-studio/
- **Shared Lab Apps Hub**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Offline Workstation Use**: Double-click [`index.html`](./index.html) directly on any Windows, macOS, or Linux microscope workstation (zero internet or installation required).
- **Domino Data Lab**: Launch via root `app.sh` (shared Hub) or set `APP_SUBDIR=nd2-deconvolution-studio` in Domino Environment Variables to serve this tool directly on port `8888`.

## Features (F1–F12)

1. **F1 — ND2 & TIFF Browser + Non-Destructive Optics Editor**: Load `.nd2`, 8/16-bit `.tif`, or `.csv` plate-maps; inspect dimensions `(P, T, C, Z, Y, X)`, objectives, NA, immersion RI, and wavelengths; override metadata non-destructively; validate against Nyquist sampling limits.
2. **F2 — Classical Deconvolution**: Theoretical PSFs (Born & Wolf, Gibson–Lanni, Spinning-Disk Confocal, SoRa), measured bead PSF extraction, and in-situ puncta calibration; Richardson–Lucy, RL-TV, Landweber, and Automatic SNR-driven mode with `< 1%` total flux conservation.
3. **F3 — Out-of-Focus Blur Removal (`Clarify`)**: Zero-setting widefield defocus removal with linear in-focus relative intensity preservation.
4. **F4 — Shot-Noise Denoising (`Denoise`)**: Empirical camera gain/offset fit, Generalized Anscombe variance-stabilizing transform, and local flux conservation (`< 2%` ROI mean intensity drift).
5. **F5 — Low-Exposure Restoration (`Enhance`)**: CARE U-Net low-exposure restoration.
6. **F6 — Cross-Channel Prediction (`Convert`)**: Transmitted-light (DIC/phase) to synthetic fluorescence prediction.
7. **F7 — AI Segmentation & CSV Measurements (`Segment`)**: Interactive brush/threshold annotation bootstrapping, semantic probability + connected-components watershed instance splitting, and per-object morphometric/intensity CSV export.
8. **F8 — Unified Trainer, `.nd2recipe` Registry & Ground-Truth Validator**: Live training/validation loss curves, confidence scoring, and PSNR / SSIM / NRMSE / FRC / Dice / IoU / Object-F1 evaluation.
9. **F9 — GA3-Style Visual DAG Pipeline Builder**: Interactive multi-stage recipe builder (`input → preprocess → deconv → denoise → segment → measure`).
10. **F10 — Batch Queue & Self-Contained HTML Reports**: Batch execution with naming templates and downloadable HTML reports.
11. **F11 — Acquisition-Feedback Hooks (`JOBS` Equivalent)**: Generates target-cell stage coordinates in `µm` and `px` to drive closed-loop smart microscopy.
12. **F12 — Scientific Dark Workstation UX**: Synchronized Before/After swipe comparison viewer with pseudocolor LUTs (`Fire`, `Green`, `Cyan`, `Magenta`, `Grayscale`).
