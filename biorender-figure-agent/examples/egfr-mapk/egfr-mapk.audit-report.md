# Agent run: EGFR–RAS–MAPK signalling (worked example)

This is a real end-to-end run of the `/biorender-figure` agent with the BioRender connector,
made while the tool was being built. The BioRender figures live in the account that ran it.
They are not committed here because BioRender content is licensed per account.

| Step | Result |
| --- | --- |
| Specification | `egfr-mapk.pf`: 14 components, 13 interactions, 4 PubMed-verified sources |
| Validation | 0 errors, 0 warnings, 3 notes (family names MEK1/2 and ERK1/2 have no single HGNC symbol). Labels print at 9.9 pt at 183 mm |
| Reference figure | `egfr-mapk.svg` / `egfr-mapk-reference.png` (deterministic, exact) |
| BioRender attempt 1 | 14/14 components present. ✗ Compartment qualifiers "(cytoplasm)/(nucleus)" printed as text, extra "translocation" word and title, no EGFR → GRB2 arrow, no ELK1 → *FOS* arrow, "Proliferation" inside the nucleus |
| Prompt compiler fix | Bracketed guidance marked "never draw", explicit "only allowed text" rule, no-title rule, explicit transcription-arrow wording, outcome placement |
| BioRender attempt 2 (with CORRECTIONS block) | ✓ All text and label problems fixed, EGFR → GRB2 arrow added, every cascade, phosphorylation and inhibition arrow correct. ✗ Transcription arrow points from DNA to ELK1 (reversed), "Proliferation" still inside the nucleus, key calls the dashed arrow "Induction", gap in the bilayer, **gefitinib and trametinib drawn with invented chemical structures** |
| Second compiler fix | Drugs requested as generic icons with "never draw a chemical structure", key entries listed explicitly, direction-explicit transcription wording, continuous-membrane rule |
| Decision | Stop regenerating; finish the remaining fixes manually in the BioRender editor (below), per the agent's 3-attempt limit |

## Manual fixes for attempt 2 in the BioRender editor

1. Reverse the bent arrow so it runs from ELK1 to the *FOS* gene.
2. Move the "Proliferation" box below and outside the nucleus.
3. Rename the key entry "Induction" to "Indirect effect" and add "Transcriptional induction".
4. Replace both drawn chemical structures with the generic drug icon from the BioRender library.
5. Close the gap in the plasma-membrane bilayer.

## Lesson built into the toolchain

Image-generating figure tools treat any text in the prompt as something to draw, and they will add
plausible-looking chemistry. The prompt now separates *labels to draw* from *guidance*, lists the
key entries, and forbids drawn structures. The audit checklist and the skill now flag drawn
structures as wrong by default.
