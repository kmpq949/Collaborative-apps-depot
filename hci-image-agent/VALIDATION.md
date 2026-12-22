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

## File reading

16 TIFF variants (8/16/32-bit, signed, float, big-endian, BigTIFF, tiled, striped, LZW, Deflate, PackBits, with and without predictors, RGB, inverted) agree with `tifffile`.

## Not validated

- Real multi-channel plates from any instrument. File-name patterns follow each vendor's convention but were tested on constructed names.
- Spheroids and organoids, translocation, cell-body outlines, colocalization and cell-cycle phases on real annotated data.
- Private S3 through the companion (needs AWS credentials).

Before using it for decisions, run it beside your current Harmony, MetaXpress or IN Carta analysis on a plate you know.
