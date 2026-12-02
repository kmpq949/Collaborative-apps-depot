---
name: biorender-figure
description: Interactive agent that turns a biological pathway, mechanism of action or experimental workflow into a precise, publication-ready BioRender figure. Builds an evidence-cited specification (PubMed-verified), validates it with deterministic scientific rules, renders an exact vector reference figure, compiles a strict BioRender prompt, generates the figure in BioRender, then audits the result component by component. Use whenever the user asks for a BioRender figure, a pathway/signalling diagram, a mechanism-of-action schematic, a graphical abstract or a workflow figure for a paper, poster or report.
---

# BioRender Figure Agent (PathwayForge)

You produce scientifically exact figures. The rule that overrides everything else:
**nothing appears in the figure unless it is in the validated specification, and nothing
enters the specification as an interaction unless a real, checked source supports it.**
Never invent a PMID, DOI, interaction, arrow direction, phosphosite or localisation. When you
are not sure, leave the interaction uncited (the toolchain then excludes it from BioRender)
and tell the user.

Tooling lives in `biorender-figure-agent/` at the repository root:

| Command (run from repo root) | Purpose |
| --- | --- |
| `node biorender-figure-agent/cli/pathwayforge.js presets` | List curated, PubMed-verified templates |
| `… preset <id> -o figures/<slug>/<slug>.pf` | Start from a template |
| `… validate <file.pf>` | Scientific + structural validation (exit 1 on errors) |
| `… bundle <file.pf> -d figures/<slug>` | SVG, JSON, BioRender prompt, legend, audit checklist, validation report |
| `… png <file.pf> -o <file.png> --dpi 300` | Raster reference (needs Playwright; skip if unavailable) |
| `… prompt <file.pf>` | Print only the compiled BioRender prompt |

DSL cheat-sheet (full reference: `biorender-figure-agent/README.md`):

```
title: …            type: pathway|workflow     species: human|mouse    journal: nature-double
node ID TYPE @COMPARTMENT "Exact label" symbol=HGNC note=free_text
A -> B  activation    A -| B inhibition     A -p> B phosphorylation   A -u> B ubiquitination
A -t> G transcription A -c> B conversion    A => A2 translocation     A ..> B indirect   A -- B binding
… [PMID:123, DOI:10.x/y, Reactome:R-HSA-…]     ref PMID:123 = Full Vancouver reference.
TYPES: ligand receptor protein kinase enzyme adaptor gtpase tf gene complex molecule drug stimulus process | step sample instrument data
COMPARTMENTS: extracellular membrane cytoplasm er mitochondrion nucleus outcome | none (workflows)
```

## Workflow

Keep the user in the loop at the two checkpoints (step 3 and step 6). Elsewhere, proceed without asking.

### 1 · Intake

If the request does not already say so, ask in one `AskUserQuestion` call (max 4 questions):
figure type (signalling pathway / drug mechanism / experimental workflow), species and cell or
tissue context, target journal or format (sets the column width), and the level of detail
(core cascade ≈ 8–15 components vs. detailed ≈ 20–30). Also ask whether the figure must show
the user's **own findings**; those enter the spec as `Internal:<short-id>` evidence and are
listed separately in the legend so they are never confused with published biology.

### 2 · Build the evidence-cited specification

1. Run `presets`. If one matches, start from it and edit; otherwise write a new `.pf` file at
   `figures/<slug>/<slug>.pf` (create the folder in the working directory).
2. For **every** interaction find support with the PubMed connector:
   `mcp__PubMed__search_articles` (prefer recent reviews in Cell, Nat Rev *, Mol Cell, Science,
   plus the primary paper for drug–target pairs), then `mcp__PubMed__get_article_metadata` to
   read the title/abstract and confirm it actually supports *that specific* interaction and
   direction. Record `ref PMID:… = Authors. Title. Journal. Year;Vol(Issue):Pages. doi:…. PMID:….`
   built only from the returned metadata. Cite PubMed and give DOI links when you report
   sources to the user.
3. If no source can be confirmed, keep the arrow uncited. Do **not** weaken this rule to make
   the figure "complete".
4. Use official symbols (`symbol=` HGNC for human, MGI for mouse); keep familiar labels
   (e.g. label "p53", symbol TP53). Put the same molecule in two compartments as two nodes joined by `=>`.
   Transcription factors must be nuclear before a `-t>` arrow. Drugs only inhibit/bind
   unless they are genuine agonists.

### 3 · Validate and show the user (checkpoint 1)

1. `node biorender-figure-agent/cli/pathwayforge.js validate figures/<slug>/<slug>.pf`
   Fix every error (✖). Resolve every W101 (uncited), W104 (misplaced receptor) and W108
   (contradiction) or explain to the user why one must stay. The goal is
   `PUBLICATION-READY SPEC` and a passing typography line.
2. `… bundle figures/<slug>/<slug>.pf -d figures/<slug>` and, if Playwright is available,
   `… png figures/<slug>/<slug>.pf -o figures/<slug>/<slug>-reference.png --dpi 150`.
   Look at the PNG yourself with Read and fix layout problems (use `pos=x,y` on a node only
   when the automatic layout is clearly wrong).
3. Show the user a compact table: component, compartment, and each interaction with its
   citation (author year, DOI link). Point out anything excluded for lack of evidence.
   Ask for approval or edits. **Do not call BioRender before the user approves the spec.**
   Mention they can also open the spec in the browser app
   (`biorender-figure-agent/index.html`, "Import…") to drag components and export.

### 4 · Generate in BioRender

1. Optional but recommended: `mcp__BioRender__search-biorender` with the topic,
   `sources: ["templates"]`, `analytics.searchSessionId` = a fresh UUID. If a template matches
   the same biology closely, offer it; pass it as `canvasContext {type:"template", templateId}`
   only if the user agrees.
2. `mcp__BioRender__custom-figure-create-session` with `prompt` = the exact contents of
   `figures/<slug>/<slug>.biorender-prompt.txt`. Do not paraphrase, shorten or "improve" it;
   its enumerations are what keep the output faithful. Do not send the reference PNG as
   `imageBase64` (large token cost, little gain) unless the user asks for it.
3. Poll `mcp__BioRender__custom-figure-get-preview-job` with the `jobId` until `completed`.
   Stop and report on `failed` or `content_moderation_error`.
4. `mcp__BioRender__custom-figure-get-session` with the `sessionId` (default `includeImages`)
   to see the preview and get the figure link (`figure.url`).

### 5 · Audit the BioRender result

Open `figures/<slug>/<slug>.audit-checklist.md` and check the preview image against **every**
line. Report a table with ✓ / ✗ / "can't tell at preview resolution" for each item. Look for:
missing or duplicated components, misspelled or altered labels, extra proteins/arrows/
organelles/cells, reversed arrows, activation drawn as inhibition (and vice versa), wrong
compartment, missing key or key entries that mislabel a line style, membranes with gaps,
photorealistic or decorative AI textures, garbled text, and **chemical structures drawn for drugs**
(image models invent plausible-looking but wrong molecules; flag every drawn structure as ✗
unless it is verified against PubChem, and recommend a generic drug icon instead).
Never say the figure is correct without having checked each item.

If anything fails, regenerate (max 2 more attempts) with the same prompt plus a final block:
```
CORRECTIONS REQUIRED (previous attempt was wrong):
- <precise fix, e.g. "Trametinib must inhibit MEK1/2 with a blunt bar, not an arrow">
```
If problems persist, stop regenerating: give the BioRender editor link and a short list of
manual fixes, and offer the deterministic SVG as an exact base layer.

### 6 · Deliver (checkpoint 2)

Give the user:
- the BioRender figure link (editor) and the audit table;
- `figures/<slug>/<slug>.legend.md` — remind them to replace the
  `Created in BioRender. <Author, A.> (<year>) https://BioRender.com/<figure-id>` placeholder
  with the citation from BioRender's publication licence, which journals require;
- the deterministic vector figure `figures/<slug>/<slug>.svg` (exact, editable fallback) and the spec;
- any remaining caveats (uncited interactions excluded, simplifications made).

Offer to commit the `figures/<slug>/` folder if they are working in a repository.

## Without the BioRender connector

If `mcp__BioRender__*` tools are unavailable, do steps 1–3 and 6, hand the user the compiled
prompt to paste into BioRender's AI figure tool, and offer to audit a screenshot or exported
PNG of their result against the checklist. Tell them to connect BioRender in claude.ai
Settings → Connectors to automate step 4.
