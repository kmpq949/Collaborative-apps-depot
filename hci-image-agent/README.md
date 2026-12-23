# HCI Image Agent

Give it the location of a high-content imaging dataset and a question. It finds the images, plans the analysis, segments the cells, checks its own work, and reports an answer with the evidence.

**Live app:** https://kmpq949.github.io/Collaborative-apps-depot/hci-image-agent/

Images are processed in your browser and are not uploaded. Research use only.

## Pointing it at images

| Location | How |
| --- | --- |
| Folder on this computer or a mapped network drive | **Choose folder**, or drag it in |
| Typed path, such as `/data/plate7` or `\\server\share\plate7` | Run the companion (below) |
| `s3://bucket/folder`, private | Run the companion with your AWS credentials |
| Public S3 or web folder that allows browser access (CORS) | Paste the address |

TIFF (8/16/32-bit), PNG and JPEG. Recognises file names from Operetta and Opera Phenix (Harmony), ImageXpress, CellInsight, EVOS M7000, CellVoyager and IN Cell, or any name containing a well. Harmony's `Index.xml` supplies channel names and pixel size. A file with `platemap` in its name is loaded automatically.

### Companion

```bash
python3 bridge.py --root /data/plates            # open the link it prints
pip install boto3 && python3 bridge.py --s3 my-bucket/plates
```

Read-only, limited to the folders you list, reachable only from your own computer. Standard Python; `boto3` only for S3. On **Domino**, publish `app.sh` and set `HCI_ROOTS` and `HCI_S3`. Everyone who can open that app can read those folders.

## What the agent does

1. **Find images.** Works out plate, well, field, channel, z and time. Reads pixel size and z step from the files.
2. **Look at samples.** Measures signal, noise, saturation and object size in fields across the plate.
3. **Plan.** Reads your question, identifies the nuclear and cell-body channels, tries 16 or more segmentation settings and keeps the one that scores best.
4. **Measure.** Runs every field in parallel. Fields that score badly are re-segmented once, and logged.
5. **Check.** Excludes out-of-focus fields. Flags empty wells, low counts, crowded spots, edge effects and likely toxicity.
6. **Conclude.** Compares wells with controls, reports Z', fits dose response, and says when the data cannot support an answer.

Every decision is logged with its reason. You can pause before the full run, adjust the segmentation, exclude wells, and save a run file that applies identical settings to the next plate.

### Questions it understands

How deep a drug penetrates a spheroid, organoid growth over time, cell number, membrane signal, nucleus or spheroid size, foci and other spots, nuclear translocation, marker intensity, cell cycle, colocalization, mitochondrial networks and mitophagy, antibody or cargo trafficking from surface to lysosome, single-cell fate in a time-lapse, drug combinations, and overall phenotype. If the question names none of these it measures overall phenotype.

Some of these are worth spelling out:

- **Single-cell responders.** Whether a shift is the whole population moving or a subset moving a long way, gated against your own controls on a log scale, with the share of cells that moved and the share spared.
- **Cell cycle from markers.** EdU and phospho-H3 when they are on the plate, so S and M are called from the markers and not from DNA content alone; subG1 and over-4N are reported separately.
- **Drug combinations.** Bliss, highest single agent and a Loewe combination index over a dose grid, with the verdict held back unless the mean excess is more than twice its own standard error.
- **Mitochondria.** The network is skeletonised: pieces per cell, mean piece length, branch points and branch length, plus membrane potential inside the network only. Without a cell-body or membrane stain, each cell is taken as the area nearest its nucleus, out to 1.5 nuclear diameters. With a lysosome channel it reports mitophagy as overlap above chance, which is what a lysosome dropped at random would give.
- **Trafficking.** Cargo is split into a band at the cell surface and everything inside, vesicles inside are counted, and the share of them sitting on a lysosome is reported. Over a time course it fits the rise to a plateau and gives a half-time.
- **Single-cell fate.** Cells are followed frame to frame, bridging up to two missed frames. A division is one nucleus becoming two of about half the size beside it; a death is a track that ends after the nucleus has shrunk or condensed. Cells that leave the field are counted as lost, not dead, so the rates are a floor.
- **Cell Painting.** Radial and granularity features per channel, and unknown compounds matched to labelled reference compounds by the correlation of their whole z-profile.

### Is it AI?

By default the planner is a transparent rules engine with a self-scoring search. No model, no network, same answer every time. A language model is optional. It reads the question, chooses the analysis, and explains results. It receives the question, channel names, plate map treatment names and summary numbers, never images or paths. Enable it by setting `ANTHROPIC_API_KEY` before starting the companion (`HCI_MODEL` and `HCI_MODEL_URL` select a model or a company gateway), then ticking the box in settings. Measurements and statistics never come from the language model.

## 3D and brightfield

**True 3D** runs when there are at least 5 z planes and the question mentions depth, spheroids or organoids (or you choose it in settings). Every plate can have its own z step and number of planes. The step is read from Harmony `Index.xml`, OME-TIFF, ImageJ TIFF or MetaXpress files. If the files do not say, the tool stops and asks, because depth cannot be measured without it.

It reports volume, nuclei detected, core-to-rim ratio, and the depth at which a signal halves. Light lost on the way through tissue is estimated from the nuclear stain and corrected. That assumes the nuclear stain itself reaches the core evenly. If it does not, core signal is overestimated.

**Brightfield** runs when the images are transmitted light. Organoids are found by their dark rim, each traced as its own closed outline, and followed over time. Incucyte file names give real hours. Fluorescence in the same field is measured inside each outline.

**Uneven illumination** is learned from the brightness of nuclei against their position over many fields. It is corrected only when two halves of the plate agree, and can be switched off.

## Deconvolution

Off unless you turn it on in settings, or with `--deconv` on the command line. It is Richardson-Lucy, with a blur computed from the objective NA, immersion, wavelength and voxel size. NA, microscope type and wavelengths are read from Harmony `Index.xml` when present. If something that matters is missing it stops and asks; it skips itself when the pixels are too coarse to have recorded any detail.

- **Used for** tracing mitochondria and other networks. Brightness, nuclear outlines and membrane tracing always stay on the original image.
- **Not used for** spots and vesicles unless you ask (`--deconv-spots`), or for 3D nuclei, because tests found no gain. See [VALIDATION.md](VALIDATION.md).
- **You decide.** In the browser it shows a sample field and waits. Untick *Deconvolved* to compare with the original, and stop if you see speckle or rings.
- **Time.** On one core, about a minute per channel for a 1080 px widefield field with 16 planes. Confocal is faster. For whole plates use the workstation version.

```bash
hci ./Plate1/Images -q "Is the mitochondrial network fragmented?" --deconv --na 0.75 --scope widefield
```

## Reviewing what it did

The agent ranks the fields where its own measurement is least certain -- out of focus, a segmentation score well below the rest of the plate, far too few or too many cells, saturated pixels, membrane loops without support -- and lists them under the image, worst first. Clicking one opens it. **Outlines look right** records your judgement; **Exclude this field** also changes the numbers. Both are written into the run file, so the next person can see what was looked at and what was not. On a clean plate nothing trips a threshold, so it offers the five weakest fields as a spot check.

This is the honest part of the tool: it does not know whether its outlines are right on your cells, and it says which ones to check rather than hiding the doubt in an average.

## Workstation version

The same engine, run from the command line instead of a browser, for whole plates on a lab workstation or a shared server. It is the same JavaScript, and a test on every commit checks that the command line gives exactly the same well table as the engine called directly.

```bash
npm install -g .    # or run it in place with: node bin/hci.mjs
hci ./Plate1/Images -q "Does the compound raise gH2AX foci per nucleus, and at what dose?" \
    --channels ch1=Hoechst,ch2=gH2AX,ch3=Tubulin --map platemap.csv -o ./report
```

It writes `report.html`, `wells.csv`, `run.json` and, with `--cells`, one row per cell. `--jobs` sets how many fields are measured at once (one worker thread each, default: cores minus one). `--json` prints the findings as JSON for a pipeline. Nothing leaves the machine. `hci --help` lists the options.

## Methods

- **Segmentation:** tile background, Gaussian smoothing, Otsu, Li, triangle or local-contrast threshold, exact distance transform, seeded watershed. Self-score combines solidity, size consistency, edge alignment, contrast and coverage.
- **Cells:** watershed outward from nuclei within the body stain, or a ring when there is none.
- **Membranes:** when a membrane stain is present (CellBrite, WGA, cadherin and similar, by channel name) or the question is about membranes, each nucleus is given one closed loop. The image is unwrapped around the nucleus, averaged along the membrane direction, and the best closed path is found by dynamic programming. The same tracer is run on pure noise in every field; a loop counts only if it is stronger than nearly all noise loops and at least half its length is supported. Yellow outlines pass. Red ones do not, and are left out of membrane, cytoplasm and cell-area results. The headline readout is membrane minus adjacent cytoplasm. The method follows the closed-loop solver in MembraneColoc Studio, which remains the place for point-and-click correction of single images.
- **Spots:** difference of Gaussians with one threshold for the whole plate.
- **Intensity:** minus one constant offset per channel for the whole plate.
- **Statistics:** the well is the replicate. Robust z within plate and time point against negative controls, or the plate median when there are fewer than 3 (marked exploratory). Hits are |z| of 3 or more. EC50 needs 5 or more doses, a clear response, and a 95% interval that lies inside the tested range and spans less than 10-fold; intervals are from a residual bootstrap.

## Limits

- Classical segmentation. See [VALIDATION.md](VALIDATION.md) for accuracy and known failures.
- Membrane loops need a nucleus to start from and are drawn outward from it, so long, branched or strongly curved cells will be wrong. Support is judged against camera-like noise, not against autofluorescence or debris: always include an unstained control well.
- 3D nuclei are counted as centres, not outlined, and are undercounted when the z step is more than half a nucleus. Large stacks are reduced to about 540 px across.
- Other modes flatten z stacks. Only organoids in brightfield, and nuclei when you ask about division, death or tracking, are followed over time.
- Without deconvolution, blurred light in widefield or thick samples stays in the measurements. Deconvolution assumes one blur for the whole field: it does not model the extra blur an air or oil objective picks up deep inside tissue, and it takes no measured bead stacks.
- Brightfield needs organoids with a rim darker than the gel. Flat cell layers and phase-contrast single cells are not supported. There is no automatic focus check in 3D or brightfield.
- A multi-page TIFF with no metadata and more than 5 pages is read as a z stack, even if it is a time series.
- No OME-Zarr, ND2 or CZI.
- z scores are not adjusted for testing many wells. Confirm hits on a second plate.

## Development

```bash
npm test
python3 -m unittest discover -s tests
```
