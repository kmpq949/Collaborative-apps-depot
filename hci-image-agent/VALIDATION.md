# Validation

What has been measured, and what has not.

## Nuclei on real annotated images

The fluorescence subset of the 2018 Data Science Bowl, as distributed by the StarDist project. The agent received each image with **no settings**: it estimated nucleus size, tried its candidate methods, and picked one using only its own score. A nucleus counts as found when it overlaps the annotation with IoU above 0.5.

| Set | Images | Nuclei | Precision | Recall | F1 (pooled) | F1 (mean per image) |
| --- | --- | --- | --- | --- | --- | --- |
| Held-out test | 50 | 2,460 | 0.89 | 0.80 | **0.84** | **0.87** |
| Used for tuning | 112 | 5,019 | 0.90 | 0.81 | 0.85 | 0.86 |

- The self-score was tuned on the second row only. The test set was scored during development but never used to choose anything.
- Always picking the best candidate with the answer in hand would give 0.87 pooled, so choosing without the answer costs about 0.03.
- **Known failure:** 2 of 112 tuning images scored below 0.5. One had small nuclei on a strong hazy glow; the agent chose a size ten times too large and still gave itself a high score. The self-score is a guide, not a guarantee. Look at the outlines.
- Most errors are missed or merged nuclei in dense or dim regions. A trained network such as Cellpose or StarDist should do better there.

Reproduce with `tests/benchmark.mjs`.

## Synthetic plate with known answers

60 wells drawn with planted cell counts, foci, one active compound, one inactive compound and one blurred well, saved as 16-bit TIFFs with Harmony names. The unit test asserts all of this:

| Planted | Recovered |
| --- | --- |
| Cells per well | within 2% in every well |
| Foci per cell | correlation above 0.99 |
| EC50 0.25 µM | 0.28 µM (95% interval 0.22 to 0.37) |
| Inactive compound | no hits, no EC50 reported |
| Blurred well F06 | found and excluded |

Synthetic cells are cleaner than real ones. This shows that the arithmetic is right, not that a real assay will perform like this.

## Dim membranes (synthetic)

Irregular touching cells with 20% of each outline missing, across 6 images not used for tuning (about 250 cells per row). Signal/noise is membrane peak height over pixel noise. Overlap is the median IoU with the true cell.

| Signal/noise | This tool | MembraneColoc Studio solver | Fixed ring around nucleus | Loops accepted |
| --- | --- | --- | --- | --- |
| 12 (no gaps) | 0.95 | 0.91 | 0.73 | 100% |
| 4 | 0.91 | 0.86 | 0.73 | 100% |
| 2 | 0.91 | 0.85 | 0.73 | 98% |
| 1.3 | 0.89 | 0.84 | 0.73 | 83% |
| 1 | 0.87 | 0.79 | 0.73 | 36% |
| 0.6 | 0.75 | 0.67 | 0.73 | 1% |
| No membrane at all | 0.45 | 0.52 | 0.73 | 0% |

- Both solvers were given the same nuclei. The Studio solver used its default settings and no CellMask channel, which it would normally benefit from.
- In the last row the Studio solver still reports about 68% membrane coverage, because it scales each image to its own brightest lines. This tool accepts none.
- The synthetic cells suit the method: each can be drawn as one loop around its nucleus. Real cells will score lower.
- Demo plate: planted EC50 0.2 nM, recovered 0.21 (95% interval 0.19 to 0.23); both unstained wells refused.

## Brightfield organoids

**Real images.** A published 8-frame time-lapse from the OrganoID project, compared with that tool's own published outlines. OrganoID's result is a reference, not ground truth.

| Comparison | Result |
| --- | --- |
| OrganoID outlines also found here at a similar size | 156 of 223 (70%) |
| Followed from first to last frame | 21 of 32 here; 17 of 19 in OrganoID |
| Median growth of 14 organoids tracked by both | 2.7-fold here, 3.4-fold in OrganoID |

This tool also outlines objects that OrganoID leaves out, more so in late, crowded frames. These images were used while developing the method, so expect somewhat lower agreement on new data. It was also inspected by eye on cystic organoids from the OrgaQuant project.

**Synthetic plate.** 26 organoids per field with blurred ones and debris: counts of 26 to 29, all tracked over 72 h, EC50 0.105 against 0.1 planted. Growth reads about 14% low, because the outer edge of the rim is measured.

## 3D spheroids (synthetic only)

| Planted | Recovered |
| --- | --- |
| Volume, z steps of 3 to 10 µm | 94 to 98% |
| Light loss, 63% every 80 to 130 µm | within 10% |
| Depth where signal halves | within 12% |
| Nuclei, z step 3 µm | 95% |
| Nuclei, z step 6 µm | 82% |
| Nuclei, z step 10 µm | 67% |

On the simulated stacks distributed with StarDist (nuclei only), centres were found with 90% precision and 58% recall. Counts in dense tissue are therefore a lower bound; compare wells rather than quote absolute numbers. No real spheroid stack has been tested.

## Uneven illumination

Planted 14% fall-off on the synthetic plate; estimated at 8 to 18% depending on the channel. Unit tests confirm that it ignores where cells sit and refuses to correct random variation.

## File reading

16 TIFF variants (8/16/32-bit, signed, float, big-endian, BigTIFF, tiled, striped, LZW, Deflate, PackBits, with and without predictors, RGB, inverted) agree with `tifffile`.

## Not validated

- Real multi-channel plates from any instrument. File-name patterns follow each vendor's convention but were tested on constructed names.
- Membrane tracing on real CellBrite images.
- 3D analysis on real spheroids or organoids from any instrument.
- Translocation, cell-body outlines, colocalization and cell-cycle phases on real annotated data.
- Private S3 through the companion (needs AWS credentials).

Before using it for decisions, run it beside your current Harmony, MetaXpress or IN Carta analysis on a plate you know, and work through the review list under the image.

## Single cells, organelles, trafficking and fate

Measured against planted truth on synthetic plates, each built from a separate seed per well. None of this has been checked on real plates yet. Run them yourself: the demo menu in the browser tool, or `npm test`.

| What | Measured | Planted |
|---|---|---|
| Responders, uniform shift | 92% of cells moved | 100% |
| Responders, resistant subset | 71% of cells moved | 65% |
| S phase from EdU, 20 wells | 4-43% of cells, within one cell (2.2 points) in every well | 4-41% |
| Mitosis from pH3, 20 wells | 0-6.5% of cells, same as planted in every well | 0-6.5% |
| Bliss excess over a dose grid | 0.087 ± 0.035 | 0.082 |
| Mitochondrial piece length, four arms (normal, uncoupler, mitophagy inducer, fusion promoter) | 36-44 / 8-9 / 9-11 / 60-64 px | filaments drawn at 40 / 10 / 12 / 80 steps |
| Membrane potential inside the network | 1.00 / 0.35 / 0.57 / 1.21 relative | 1 / 0.33 / 0.6 / 1.1 |
| Mitophagy, lysosomes on mitochondria above chance | 4.5-5.2x for the inducer, 0.6-2.1x for the rest | two thirds of lysosomes on mitochondria vs almost none |
| Cell Painting mechanism matching | 9 of 10 blinded compounds matched to the right reference | 5 mechanisms, 2 unknowns each |
| ADC internalization, final share inside | 43% and 62% | 40% and 72% |
| ADC uptake half-time | 1.4 and 0.8 frames | 2.1 and 1.1 |
| ADC vesicles reaching the lysosome | 38-44% and 46-57% | rises towards 50% and 62% |
| Cells that divided, three arms | 41-55% / 5-32% / 0-5% | 41-64% / 9-36% / 0-5% |
| Cells that died, three arms | 5% / 18-41% / 59-68% | 5% / 18-50% / 59-82% |

Divisions and deaths are both undercounted: over the nine wells, 42 of 49 planted divisions and 64 of 71 planted deaths were found. A nucleus that divides while crossing another is read as one cell that moved, and a dying cell that leaves the field or is lost between frames is not counted as a death. Treat both rates as a floor.

The mitochondria figures are for plates with no cell-body stain, where each cell is taken as the area nearest its nucleus. Very long filaments are still cut short (about 62 px measured for 80 drawn) because they cross and leave that area.

The one Cell Painting miss put a proteasome inhibitor with the DNA-damage reference at r = 0.84, which is the kind of error profile matching makes when two mechanisms share a morphology.

The planted and measured internalization shares are not the same quantity: the plate plants a fraction of cargo molecules, the tool measures a fraction of signal, and a ring of stain never empties completely. The same compression makes the fitted plateau too low, which in turn makes the half-time read about a third short on this plate: 1.4 and 0.8 frames against 2.1 and 1.1 planted. It ranks doses correctly and the fits are tight (r² 0.99 and 1.00), so treat it as a relative rate for comparing arms on one plate, not as an absolute rate constant.

## Deconvolution and spot size

Synthetic stacks blurred with an independent vectorial microscope model (`psfmodels`), then given photon and camera noise. Not yet tried on real images.

| Task | Original | Deconvolved |
|---|---|---|
| Network found, widefield 20x/0.75, dim | 70% | 95% |
| Network found, widefield 40x/0.95, dim | 75% | 87% |
| Network found, widefield 20x and 40x, bright | 96% and 85% | 97% and 88% |
| Network found, confocal 63x/1.15 | 81-82% | 86-87% |
| Network found, confocal 40x/1.1 | 91% | 91% |
| Whole tool, dim widefield mitochondria plate, network length | 52-65% of drawn | 56-67% of drawn |
| Foci per nucleus, widefield 40x (20 planted) | 19.7-19.9 | 19.9 |
| Foci per nucleus, confocal 40x (20 planted) | 19.6 | 18.1-18.4 |
| Foci per nucleus, very dim confocal 40x (20 planted) | 4.3-5.1 | 1.5-2.5 |
| Nuclei in a spheroid, widefield 20x | 97% | 94-95% |
| Nuclei in a spheroid, widefield 10x | 78% | 56-59% |
| Nuclei in a spheroid, confocal 10x and 20x | 100% | 100% |

So it helps networks in hazy or finely sampled images, and does not help counting. In the full tool the gain on networks was small. In very dim confocal images it makes counting worse.

**Spot size.** The same plates showed that the spot counter was tuned to the wrong size when nuclei are large in pixels (40x and above): it found 4 of 20 foci on a confocal plate. It now tries several sizes on the sample fields and finds 19.6 of 20. Very dim foci are still badly undercounted. Images with nuclei under about 32 px across are analysed exactly as before.

## A fault fixed on 23 December 2026

When a folder was chosen in the browser, files could arrive in a different order for each well, and some values were then read from the wrong channel. Any readout tied to a channel could be affected, in the plate view, the report and both CSV files. Counts and nuclear shape were not. Demos and the command line were not affected, because they list files in order. A test now shuffles the files and checks every value. Results made from a chosen or dropped folder before this date should be run again.

## Input faults found and fixed on 23 December 2026

- A damaged file stopped the whole plate. It is now skipped, and the findings name the wells with no result.
- With files named like `C05_w1.tif`, the well was read as channel 5. Vendor names (Harmony, ImageXpress, CellInsight, Yokogawa, IN Cell, Incucyte) were not affected.
- If the question named no channel, foci were counted in the brightest channel. They are now counted in the channel that has the most spots, and the log says so.
- A completely blank plate was segmented as thousands of cells. It now stops with a message. Empty wells on a normal plate were already correct: 12 wells from 30 cells down to 0 were all counted exactly.

## Workstation version

Two checks, and what each one covers:

- **On every commit:** the dim-membrane plate is run through the command line and through the engine called directly. The two well tables must match exactly, every well and every readout, and the EC50 must be within 50% of the planted value.
- **By hand, 22 December 2026:** the DNA-damage plate (60 wells) and the mitochondria plate (16 wells) were run in a real Chromium browser and from the command line. The well tables were identical in every value. This is not automated, so repeat it after changing how the browser page or its workers load the engine.
