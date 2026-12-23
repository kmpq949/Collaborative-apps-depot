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

Before using it for decisions, run it beside your current Harmony, MetaXpress or IN Carta analysis on a plate you know.
