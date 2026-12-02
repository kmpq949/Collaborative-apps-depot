/**
 * PathwayForge — Scientific validator.
 *
 * Deterministic, rule-based checks that catch the classic errors of
 * AI-drawn pathway figures *before* anything is drawn or sent to BioRender:
 * dangling arrows, transcription factors acting on genes from the cytoplasm,
 * receptors floating in the nucleus, uncited interactions, contradictory
 * arrows, malformed PMIDs/DOIs, non-HGNC gene symbols, etc.
 *
 * Severity: 'error' blocks "publication ready"; 'warning' needs review;
 * 'info' is advisory.
 */
(function (root) {
  'use strict';

  const Spec =
    typeof module !== 'undefined' && module.exports ? require('./spec.js') : root.PathwayForge.Spec;

  const KINASE_LIKE = new Set(['kinase', 'receptor', 'complex', 'enzyme']);
  const MOLECULAR = new Set(['ligand', 'receptor', 'protein', 'kinase', 'enzyme', 'adaptor', 'gtpase', 'tf', 'gene', 'complex']);
  const WORKFLOW_TYPES = new Set(['step', 'sample', 'instrument', 'data', 'process']);

  function issue(severity, code, message, ref) {
    return Object.assign({ severity, code, message }, ref || {});
  }

  function isHumanSymbol(sym) {
    // HGNC: upper-case letters/digits, optionally with hyphen (e.g. HLA-A, NKX2-1, C1orf112 is an exception).
    return /^[A-Z0-9][A-Z0-9-]*(orf\d+)?[A-Z0-9-]*$/.test(sym);
  }
  function isMouseSymbol(sym) {
    // MGI: first letter upper-case, rest lower-case/digits (e.g. Trp53, Mapk1, Cdkn1a).
    return /^[A-Z][a-z0-9-]*[a-z0-9]*$/.test(sym) || /^[A-Z][a-z]+\d+[a-z]?\d*$/.test(sym);
  }

  function findCycles(nodes, edges) {
    const adj = new Map(nodes.map((n) => [n.id, []]));
    for (const e of edges) if (adj.has(e.source) && adj.has(e.target)) adj.get(e.source).push(e.target);
    const state = new Map();
    let hasCycle = false;
    function dfs(u) {
      state.set(u, 1);
      for (const v of adj.get(u)) {
        if (state.get(v) === 1) hasCycle = true;
        else if (!state.get(v)) dfs(v);
      }
      state.set(u, 2);
    }
    for (const n of nodes) if (!state.get(n.id)) dfs(n.id);
    return hasCycle;
  }

  function validate(specIn, opts) {
    const options = Object.assign({ requireEvidence: true }, opts || {});
    const s = Spec.normalizeSpec(specIn);
    const out = [];
    const isWorkflow = s.meta.type === 'workflow';
    const byId = new Map();

    if (!s.meta.title || s.meta.title === 'Untitled figure')
      out.push(issue('warning', 'W001', 'Figure has no title; a descriptive title is required for the legend.'));
    if (!['pathway', 'workflow'].includes(s.meta.type))
      out.push(issue('error', 'E000', `Unknown figure type "${s.meta.type}" (use pathway or workflow).`));
    if (!s.nodes.length) out.push(issue('error', 'E000', 'Specification has no components.'));

    // ---- nodes
    for (const n of s.nodes) {
      if (byId.has(n.id)) out.push(issue('error', 'E001', `Duplicate component id "${n.id}".`, { node: n.id }));
      byId.set(n.id, n);
      if (!Spec.NODE_TYPES[n.type])
        out.push(issue('error', 'E003', `Component "${n.id}" has unknown type "${n.type}".`, { node: n.id }));
      if (!Spec.COMPARTMENTS[n.compartment])
        out.push(issue('error', 'E003', `Component "${n.id}" has unknown compartment "${n.compartment}".`, { node: n.id }));
      if (!n.label.trim()) out.push(issue('error', 'E009', `Component "${n.id}" has an empty label.`, { node: n.id }));
      if (n.label.length > 28)
        out.push(issue('info', 'I113', `Label "${n.label}" is long (${n.label.length} chars); consider abbreviating and defining it in the legend.`, { node: n.id }));

      if (!isWorkflow) {
        if (n.type === 'receptor' && n.compartment !== 'membrane' && n.compartment !== 'er')
          out.push(issue('warning', 'W104', `Receptor "${n.label}" is placed in ${n.compartment}; cell-surface receptors belong in the plasma membrane (nuclear receptors: use type tf).`, { node: n.id }));
        if (n.type === 'ligand' && n.compartment !== 'extracellular')
          out.push(issue('info', 'I105', `Ligand "${n.label}" is not extracellular — confirm this is an intracellular/autocrine ligand.`, { node: n.id }));
        if (n.type === 'gene' && n.compartment !== 'nucleus' && n.compartment !== 'mitochondrion')
          out.push(issue('error', 'E010', `Gene "${n.label}" must be in the nucleus (or mitochondrion for mtDNA genes).`, { node: n.id }));
        if (WORKFLOW_TYPES.has(n.type) && n.type !== 'process')
          out.push(issue('warning', 'W115', `Workflow-only type "${n.type}" used in a pathway figure ("${n.label}").`, { node: n.id }));
        if (n.symbol && MOLECULAR.has(n.type)) {
          const sp = (s.meta.species || '').toLowerCase();
          if ((sp === 'human' || sp === 'homo sapiens') && !isHumanSymbol(n.symbol))
            out.push(issue('warning', 'W110', `"${n.symbol}" is not formatted as an HGNC human gene symbol (all caps, e.g. TP53).`, { node: n.id }));
          if ((sp === 'mouse' || sp === 'mus musculus') && !isMouseSymbol(n.symbol))
            out.push(issue('warning', 'W110', `"${n.symbol}" is not formatted as an MGI mouse gene symbol (e.g. Trp53).`, { node: n.id }));
        }
        if (MOLECULAR.has(n.type) && n.type !== 'complex' && !n.symbol)
          out.push(issue('info', 'I116', `"${n.label}" has no official gene symbol; add symbol= to make the identity unambiguous.`, { node: n.id }));
      }
    }

    // duplicate labels inside a compartment (ambiguous figure)
    const labelSeen = new Map();
    for (const n of s.nodes) {
      const k = n.compartment + '|' + n.label.toLowerCase() + '|' + (n.type === 'gene' ? 'gene' : 'product');
      if (labelSeen.has(k))
        out.push(issue('warning', 'W112', `Two components labelled "${n.label}" in ${n.compartment} (${labelSeen.get(k)}, ${n.id}).`, { node: n.id }));
      else labelSeen.set(k, n.id);
    }

    // ---- edges
    const degree = new Map(s.nodes.map((n) => [n.id, 0]));
    const pairTypes = new Map();
    const references = s.references || {};
    for (const e of s.edges) {
      const a = byId.get(e.source);
      const b = byId.get(e.target);
      if (!a) out.push(issue('error', 'E002', `Interaction ${e.id} references unknown source "${e.source}".`, { edge: e.id }));
      if (!b) out.push(issue('error', 'E002', `Interaction ${e.id} references unknown target "${e.target}".`, { edge: e.id }));
      if (!Spec.EDGE_TYPES[e.type])
        out.push(issue('error', 'E003', `Interaction ${e.id} has unknown type "${e.type}".`, { edge: e.id }));
      if (e.source === e.target)
        out.push(issue('error', 'E004', `Self-loop on "${e.source}" — draw auto-regulation explicitly with a note instead.`, { edge: e.id }));
      if (!a || !b) continue;
      degree.set(a.id, degree.get(a.id) + 1);
      degree.set(b.id, degree.get(b.id) + 1);
      const name = `${a.label} ${Spec.EDGE_TYPES[e.type] ? Spec.EDGE_TYPES[e.type].symbol : '?'} ${b.label}`;

      // evidence
      if (!isWorkflow && options.requireEvidence && !e.evidence.length)
        out.push(issue('warning', 'W101', `Uncited interaction: ${name}. Add a PMID/DOI/Reactome ID or it will be marked as unsupported.`, { edge: e.id }));
      for (const ev of e.evidence) {
        if (!Spec.classifyEvidence(ev))
          out.push(issue('error', 'E008', `Malformed evidence identifier "${ev}" on ${name} (expected e.g. PMID:12345678, DOI:10.xxxx/..., Reactome:R-HSA-123456).`, { edge: e.id }));
        else if ((ev.startsWith('PMID:') || ev.startsWith('DOI:')) && !references[ev])
          out.push(issue('info', 'I103', `${ev} has no full reference text; it will appear as a bare identifier in the legend.`, { edge: e.id }));
      }

      if (isWorkflow) continue;

      // compartment logic
      if (e.type === 'transcription') {
        if (b.type !== 'gene')
          out.push(issue('error', 'E005', `Transcription arrow ${name} must point to a gene (type gene), not a ${b.type}.`, { edge: e.id }));
        if (!['tf', 'complex', 'protein'].includes(a.type))
          out.push(issue('warning', 'W005', `Transcriptional regulator "${a.label}" is typed "${a.type}"; expected tf/complex.`, { edge: e.id }));
        if (a.compartment !== 'nucleus')
          out.push(issue('error', 'E006', `"${a.label}" drives transcription from the ${a.compartment}. Add a translocation (=>) to a nuclear copy of "${a.label}" first.`, { edge: e.id }));
      }
      if (e.type === 'translocation') {
        if (a.compartment === b.compartment)
          out.push(issue('error', 'E007', `Translocation ${name} stays within ${a.compartment}; translocation must cross compartments.`, { edge: e.id }));
        const sa = (a.symbol || a.label).toLowerCase();
        const sb = (b.symbol || b.label).toLowerCase();
        if (sa !== sb)
          out.push(issue('warning', 'W107', `Translocation ${name} links two different molecules; translocation should connect the same molecule in two compartments.`, { edge: e.id }));
      }
      if (e.type === 'phosphorylation' && !KINASE_LIKE.has(a.type))
        out.push(issue('warning', 'W106', `"${a.label}" phosphorylates "${b.label}" but is typed "${a.type}" (expected kinase/receptor/complex).`, { edge: e.id }));
      if (e.type === 'ubiquitination' && !['enzyme', 'complex', 'protein'].includes(a.type))
        out.push(issue('info', 'I106', `"${a.label}" ubiquitinates "${b.label}" — confirm it is an E3 ligase (type enzyme/complex).`, { edge: e.id }));
      if (a.type === 'drug' && ['activation', 'phosphorylation', 'transcription'].includes(e.type))
        out.push(issue('info', 'I111', `Drug "${a.label}" activates "${b.label}" — correct only for agonists/activators.`, { edge: e.id }));
      if (b.type === 'drug')
        out.push(issue('warning', 'W117', `Arrow points into drug "${b.label}"; drugs are normally sources of inhibition/binding.`, { edge: e.id }));
      if (a.type === 'process')
        out.push(issue('info', 'I118', `Cellular outcome "${a.label}" has an outgoing arrow; outcomes are usually terminal.`, { edge: e.id }));

      const order = (c) => Spec.COMPARTMENTS[c].order;
      if (
        e.type !== 'translocation' &&
        e.type !== 'indirect' &&
        Math.abs(order(a.compartment) - order(b.compartment)) >= 3 &&
        !['none', 'outcome'].includes(a.compartment) &&
        !['none', 'outcome'].includes(b.compartment)
      )
        out.push(issue('warning', 'W119', `${name} jumps from ${a.compartment} to ${b.compartment} in one step; show intermediates or use an indirect (..>) arrow.`, { edge: e.id }));

      const key = a.id + '>' + b.id;
      if (!pairTypes.has(key)) pairTypes.set(key, []);
      pairTypes.get(key).push(e.type);
    }

    for (const [key, types] of pairTypes) {
      const [src, tgt] = key.split('>');
      const la = byId.get(src).label;
      const lb = byId.get(tgt).label;
      const pos = types.some((t) => ['activation', 'phosphorylation', 'transcription'].includes(t));
      if (pos && types.includes('inhibition'))
        out.push(issue('warning', 'W108', `Contradictory arrows: "${la}" both activates and inhibits "${lb}". Keep both only if context-dependent and explained in the legend.`));
      const dup = types.filter((t, i) => types.indexOf(t) !== i);
      if (dup.length) out.push(issue('warning', 'W109', `Duplicate ${dup[0]} arrow from "${la}" to "${lb}".`));
    }

    for (const n of s.nodes)
      if (degree.get(n.id) === 0 && s.nodes.length > 1)
        out.push(issue('warning', 'W111', `"${n.label}" is not connected to anything (orphan component).`, { node: n.id }));

    if (isWorkflow && findCycles(s.nodes, s.edges))
      out.push(issue('warning', 'W201', 'Workflow contains a cycle; make sure iterative loops are intentional and labelled.'));
    if (s.nodes.length > 40)
      out.push(issue('info', 'I114', `${s.nodes.length} components in one panel; consider splitting into sub-panels (journals favour ≤ 25–30).`));

    const counts = { error: 0, warning: 0, info: 0 };
    for (const i of out) counts[i.severity]++;
    const sevRank = { error: 0, warning: 1, info: 2 };
    out.sort((x, y) => sevRank[x.severity] - sevRank[y.severity]);
    return {
      issues: out,
      counts,
      publicationReady: counts.error === 0 && !out.some((i) => i.code === 'W101' || i.code === 'W104' || i.code === 'W108'),
      uncitedEdges: isWorkflow ? [] : s.edges.filter((e) => !e.evidence.length).map((e) => e.id),
    };
  }

  /** Check rendered font size against journal minimum. */
  function checkTypography(layoutInfo, journalKey, fontSize) {
    const preset = Spec.JOURNAL_PRESETS[journalKey];
    if (!preset || !layoutInfo || !layoutInfo.width) return null;
    const ptPerUnit = (preset.widthMm * 72) / 25.4 / layoutInfo.width;
    const effectivePt = fontSize * ptPerUnit;
    return {
      effectivePt: Math.round(effectivePt * 10) / 10,
      minPt: preset.minFontPt,
      ok: effectivePt >= preset.minFontPt,
      message:
        effectivePt >= preset.minFontPt
          ? `Labels print at ${effectivePt.toFixed(1)} pt at ${preset.widthMm} mm width (minimum ${preset.minFontPt} pt).`
          : `Labels print at only ${effectivePt.toFixed(1)} pt at ${preset.widthMm} mm width (journal minimum ${preset.minFontPt} pt). Increase the font size, widen the figure, or split the panel.`,
    };
  }

  const api = { validate, checkTypography, isHumanSymbol, isMouseSymbol };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.PathwayForge = root.PathwayForge || {};
    root.PathwayForge.Validator = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
