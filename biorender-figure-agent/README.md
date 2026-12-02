# PathwayForge — BioRender Figure Agent

Publication-ready pathway, mechanism-of-action and workflow figures that are **scientifically exact**: every component and every arrow comes from a validated, literature-cited specification. Nothing is invented by an image model.

PathwayForge has two parts that share one engine:

| Part | What it does |
| --- | --- |
| **`/biorender-figure` agent** (Claude Code skill, [`.claude/skills/biorender-figure/SKILL.md`](../.claude/skills/biorender-figure/SKILL.md)) | Interviews you, builds the specification with **PubMed-verified** citations, validates it, shows it to you for approval, generates the figure in **BioRender** through the BioRender connector, then **audits** the result component by component and regenerates with corrections if needed. |
| **Browser studio** ([`index.html`](./index.html), zero install, works offline) | Edit the specification with live validation and a deterministic vector figure, drag to fine-tune, copy the compiled BioRender prompt, generate the legend, tick the audit checklist, and export SVG / PNG / TIFF at 300–600 dpi. |

## Why it can't draw a wrong pathway

AI image tools fail on scientific figures in predictable ways: invented proteins, reversed or wrong arrowheads, transcription factors acting from the cytoplasm, receptors in the nucleus, garbled labels, glossy decorative textures. PathwayForge stops each of these before and after generation:

1. **Specification first.** The figure is a text file listing components (type, compartment, exact label, HGNC/MGI symbol) and interactions (activation, inhibition, phosphorylation, ubiquitination, transcription, translocation, binding, conversion, indirect), each with evidence (`PMID:`, `DOI:`, `Reactome:`, `KEGG:`, `WP:`, `UniProt:`, `Protocol:`, `Internal:`).
2. **Deterministic validation** (`js/validator.js`): about 30 rules. Errors cover dangling arrows, self-loops, malformed identifiers, transcription not aimed at a gene, transcription by a non-nuclear factor, genes outside the nucleus, and translocation within one compartment. Warnings cover uncited interactions, misplaced receptors, contradictory arrows, duplicates, orphans, single-step compartment jumps, non-HGNC symbols, arrows into drugs, and phosphorylation by non-kinases. It also checks that labels print at or above the journal's minimum font size at the chosen column width.
3. **Exact vector rendering** (`js/layout.js`, `js/renderer.js`): a layered, deterministic layout (compartment bands; organelles drawn in their own lane; drugs placed beside their target; arrows bent around boxes) and flat SVG glyphs in a colour-blind-safe Okabe–Ito palette. This is your ground truth and an editable fallback.
4. **Strict BioRender prompt** (`js/prompt-compiler.js`): compiled mechanically from the specification. It counts and lists every component and arrow, quotes exact labels, describes each arrow style, tells duplicate labels apart by compartment, and forbids additions and photorealistic or decorative rendering. **Uncited interactions are excluded and explicitly listed as "do not draw".**
5. **Audit**: a per-component and per-arrow checklist that the agent (or you) checks against the BioRender preview, with automatic corrective regeneration.
6. **Legend**: an auto-numbered figure legend with references, an arrow-style key and the BioRender citation placeholder that journals require.

## Quick start

### Agent (Claude Code + BioRender connector)

1. Connect **BioRender** and **PubMed** in claude.ai → Settings → Connectors (or add the equivalent MCP servers to Claude Code).
2. Open this repository in Claude Code and ask, for example:
   > /biorender-figure PI3K–AKT–mTOR signalling in breast cancer cells with alpelisib and everolimus, Nature single column
3. The agent writes `figures/<slug>/` (spec, SVG, prompt, legend, checklist, validation report), asks you to approve the spec, generates in BioRender, audits it, and returns the BioRender editor link with the audit table.

Without the BioRender connector, the agent still produces everything else and gives you the prompt to paste into BioRender.

### Browser studio

Open `biorender-figure-agent/index.html` (double-click works), or run `./app.sh` for Domino or `python3 -m http.server` for local serving. Pick a template, edit, and export.

### CLI

```bash
node cli/pathwayforge.js presets                              # list curated templates
node cli/pathwayforge.js preset wnt-catenin -o wnt.pf         # start from one
node cli/pathwayforge.js validate wnt.pf                      # exit 1 on errors; --strict also fails on warnings
node cli/pathwayforge.js bundle wnt.pf -d figures/wnt         # svg + json + prompt + legend + checklist + report
node cli/pathwayforge.js png wnt.pf -o wnt.png --dpi 600      # needs Playwright/Chromium
node cli/pathwayforge.js prompt wnt.pf                        # BioRender prompt only
```

## Specification language (`.pf`)

```text
title: EGFR–RAS–MAPK signalling
type: pathway                  # or: workflow
species: human                 # human → HGNC checks, mouse → MGI checks
cell: lung adenocarcinoma
journal: nature-double         # sets physical width + minimum font
description: One sentence used in the prompt and legend.

node EGF  ligand   @extracellular "EGF"   symbol=EGF
node EGFR receptor @membrane      "EGFR"  symbol=EGFR
node ERK  kinase   @cytoplasm     "ERK1/2" note=MAPK3/MAPK1
node ERK_N kinase  @nucleus       "ERK1/2"

EGF -> EGFR "binding" [PMID:20602996]
ERK => ERK_N               [PMID:32576977]
ref PMID:20602996 = Lemmon MA, Schlessinger J. Cell signaling by receptor tyrosine kinases. Cell. 2010;141(7):1117-34.
```

| Operator | Meaning | Drawn as |
| --- | --- | --- |
| `->` | activation (or next step in a workflow) | solid arrow |
| `-|` | inhibition | red blunt bar |
| `-p>` | phosphorylation | arrow with circled **P** |
| `-u>` | ubiquitination | arrow with **Ub** tag |
| `-t>` | transcriptional induction (target must be a `gene`) | arrow |
| `-c>` | conversion / production | grey arrow |
| `=>` | translocation / release (same molecule, two compartments) | thick dashed grey arrow |
| `..>` | indirect / multi-step | dashed open arrow |
| `--` | binding / association | line, no head |

**Component types:** `ligand receptor protein kinase enzyme adaptor gtpase tf gene complex molecule drug stimulus process` (pathways) and `step sample instrument data` (workflows).
**Compartments:** `extracellular membrane cytoplasm er mitochondrion nucleus outcome` (pathways), `none` (workflows).
**Options:** `symbol=` official gene symbol, `note=` free text (underscores become spaces), `pos=x,y` manual position.

## Curated templates

Every PMID was checked against PubMed when the library was written (title, journal, volume, pages, DOI). The templates are canonical starting points. Always edit them to match your own system and data.

| Template | Key sources |
| --- | --- |
| EGFR → RAS → RAF → MEK → ERK, with gefitinib and trametinib | Lemmon & Schlessinger 2010 (Cell); Lavoie et al. 2020 (Nat Rev Mol Cell Biol); Lynch et al. 2004 (NEJM); Flaherty et al. 2012 (NEJM) |
| PI3K → AKT → mTORC1, with alpelisib and everolimus | Manning & Toker 2017 (Cell); Saxton & Sabatini 2017 (Cell); André et al. 2019 (NEJM) |
| Canonical WNT/β-catenin | Nusse & Clevers 2017 (Cell) |
| Intrinsic apoptosis / BCL-2, with venetoclax | Singh, Letai & Sarosiek 2019 (Nat Rev Mol Cell Biol); Souers et al. 2013 (Nat Med) |
| p53–MDM2 DNA-damage response, with nutlin-3a | Kastenhuber & Lowe 2017 (Cell); Vassilev et al. 2004 (Science) |
| cGAS–STING | Hopfner & Hornung 2020 (Nat Rev Mol Cell Biol) |
| PROTAC targeted protein degradation | Békés, Langley & Crews 2022 (Nat Rev Drug Discov) |
| Western blot workflow | Towbin et al. 1979 (PNAS) |
| Droplet scRNA-seq workflow | Zheng et al. 2017 (Nat Commun); Luecken & Theis 2019 (Mol Syst Biol) |

A complete worked example (spec, SVG, PNG reference, BioRender prompt, legend, checklist and validation report) is in [`examples/egfr-mapk/`](./examples/egfr-mapk).

## Journal presets

Nature 89 / 120 / 183 mm (≥ 5 pt), Cell Press 85 / 114 / 174 mm (≥ 6 pt), Science 55 / 120 / 183 mm (≥ 6 pt), PLOS 190.5 mm (≥ 8 pt), and 16:9 slide. SVGs are written with physical `mm` dimensions. PNG files carry a `pHYs` DPI chunk and TIFF files carry X/YResolution tags, so the files report their true resolution.

## Publishing with BioRender

A figure made in BioRender needs a **publication licence** from BioRender, and the legend must include the citation BioRender gives you (`Created in BioRender. Author, A. (year) https://BioRender.com/xxxxxxx`). The generated legend contains a placeholder for this line. The deterministic SVG made by PathwayForge itself has no BioRender assets in it.

## Tests

```bash
npm test     # 24 tests: parser round-trip, validator rules, every template publication-ready,
             # deterministic layout without overlaps, SVG/prompt/legend/checklist content, PNG pHYs + TIFF encoders
```

## Files

```
biorender-figure-agent/
├── index.html, css/, js/app.js   browser studio
├── js/spec.js                    data model + .pf DSL parser/serializer
├── js/validator.js               scientific rule engine + typography check
├── js/layout.js                  deterministic compartment-aware layout
├── js/renderer.js                SVG renderer (Okabe–Ito, mm sizing)
├── js/prompt-compiler.js         BioRender prompt, legend, audit checklist
├── js/presets.js                 PubMed-verified templates
├── js/exporter.js                PNG DPI / TIFF encoders
├── cli/pathwayforge.js           CLI used by the agent
├── examples/egfr-mapk/           worked example bundle
└── tests/                        node:test suites
../.claude/skills/biorender-figure/SKILL.md   the interactive agent
```
