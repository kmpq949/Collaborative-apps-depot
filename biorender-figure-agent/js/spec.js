/**
 * PathwayForge — Pathway / Workflow Specification model + text DSL.
 *
 * The specification is the single source of truth for a figure. Every
 * component and every arrow that appears in the rendered SVG, in the
 * BioRender prompt, and in the figure legend comes from this object, so
 * nothing can be "invented" downstream.
 *
 * Dual browser (window.PathwayForge.Spec) and Node.js (module.exports) module.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- vocab --
  const NODE_TYPES = {
    ligand: { name: 'Ligand / growth factor', biorender: 'secreted ligand icon' },
    receptor: { name: 'Receptor', biorender: 'transmembrane receptor icon' },
    protein: { name: 'Protein', biorender: 'generic protein icon' },
    kinase: { name: 'Kinase', biorender: 'kinase protein icon' },
    enzyme: { name: 'Enzyme', biorender: 'enzyme protein icon' },
    adaptor: { name: 'Adaptor / scaffold', biorender: 'adaptor protein icon' },
    gtpase: { name: 'Small GTPase', biorender: 'small GTPase icon' },
    tf: { name: 'Transcription factor', biorender: 'transcription factor icon' },
    gene: { name: 'Gene / promoter', biorender: 'DNA strand with gene label' },
    complex: { name: 'Protein complex', biorender: 'multi-subunit complex icon' },
    molecule: { name: 'Small molecule / second messenger', biorender: 'small molecule icon' },
    drug: { name: 'Drug / inhibitor', biorender: 'generic drug icon (pill or plain compound symbol; never draw a chemical structure, which would be invented)' },
    stimulus: { name: 'Stimulus / stress', biorender: 'stimulus symbol (e.g. lightning bolt)' },
    process: { name: 'Cellular outcome', biorender: 'text box describing the cellular outcome' },
    step: { name: 'Workflow step', biorender: 'labelled step panel' },
    sample: { name: 'Sample / specimen', biorender: 'sample tube or tissue icon' },
    instrument: { name: 'Instrument', biorender: 'laboratory instrument icon' },
    data: { name: 'Data / analysis output', biorender: 'data plot or computer icon' },
  };

  const COMPARTMENTS = {
    extracellular: { name: 'Extracellular space', order: 0 },
    membrane: { name: 'Plasma membrane', order: 1 },
    cytoplasm: { name: 'Cytoplasm', order: 2 },
    er: { name: 'Endoplasmic reticulum', order: 3 },
    mitochondrion: { name: 'Mitochondrion', order: 4 },
    nucleus: { name: 'Nucleus', order: 5 },
    outcome: { name: 'Cellular outcome', order: 6 },
    none: { name: 'No compartment (workflow)', order: 7 },
  };

  // Order matters: longest operator tokens first.
  const EDGE_TYPES = {
    phosphorylation: { op: '-p>', name: 'Phosphorylation', symbol: '→ (P)', legend: 'phosphorylation (circled P)' },
    ubiquitination: { op: '-u>', name: 'Ubiquitination', symbol: '→ (Ub)', legend: 'ubiquitination (Ub)' },
    transcription: { op: '-t>', name: 'Transcriptional induction', symbol: '→ gene', legend: 'transcriptional induction' },
    conversion: { op: '-c>', name: 'Conversion / production', symbol: '→', legend: 'conversion or production' },
    indirect: { op: '..>', name: 'Indirect / multi-step effect', symbol: '⇢', legend: 'indirect or multi-step effect (dashed)' },
    translocation: { op: '=>', name: 'Translocation / release', symbol: '⇒', legend: 'translocation or release between compartments' },
    inhibition: { op: '-|', name: 'Inhibition', symbol: '⊣', legend: 'inhibition (blunt end)' },
    binding: { op: '--', name: 'Binding / association', symbol: '—', legend: 'binding or association (no arrowhead)' },
    activation: { op: '->', name: 'Activation', symbol: '→', legend: 'activation' },
  };

  const OP_TO_EDGE = Object.fromEntries(Object.entries(EDGE_TYPES).map(([k, v]) => [v.op, k]));
  const OPS_SORTED = Object.values(EDGE_TYPES)
    .map((e) => e.op)
    .sort((a, b) => b.length - a.length);

  const JOURNAL_PRESETS = {
    'nature-single': { name: 'Nature — single column (89 mm)', widthMm: 89, minFontPt: 5 },
    'nature-1.5': { name: 'Nature — 1.5 column (120 mm)', widthMm: 120, minFontPt: 5 },
    'nature-double': { name: 'Nature — double column (183 mm)', widthMm: 183, minFontPt: 5 },
    'cell-single': { name: 'Cell Press — single column (85 mm)', widthMm: 85, minFontPt: 6 },
    'cell-1.5': { name: 'Cell Press — 1.5 column (114 mm)', widthMm: 114, minFontPt: 6 },
    'cell-double': { name: 'Cell Press — full width (174 mm)', widthMm: 174, minFontPt: 6 },
    'science-single': { name: 'Science — 1 column (55 mm)', widthMm: 55, minFontPt: 6 },
    'science-double': { name: 'Science — 2 columns (120 mm)', widthMm: 120, minFontPt: 6 },
    'science-triple': { name: 'Science — 3 columns (183 mm)', widthMm: 183, minFontPt: 6 },
    'plos-full': { name: 'PLOS — full page (190.5 mm)', widthMm: 190.5, minFontPt: 8 },
    'slide-16x9': { name: 'Presentation slide (338 mm, 16:9)', widthMm: 338.7, minFontPt: 14 },
  };

  const EVIDENCE_PATTERNS = {
    PMID: /^PMID:\d{1,9}$/,
    DOI: /^DOI:10\.\d{4,9}\/\S+$/i,
    PMC: /^PMC:?PMC\d+$/i,
    Reactome: /^Reactome:R-[A-Z]{3}-\d+(\.\d+)?$/,
    KEGG: /^KEGG:(hsa|mmu|rno|map|ko)\d{5}$/,
    WikiPathways: /^WP:WP\d+$/,
    UniProt: /^UniProt:[A-Z0-9]{6,10}$/,
    Protocol: /^Protocol:\S+/,
    Internal: /^Internal:\S+/,
  };

  function classifyEvidence(ev) {
    for (const [k, re] of Object.entries(EVIDENCE_PATTERNS)) if (re.test(ev)) return k;
    return null;
  }

  // -------------------------------------------------------------- helpers --
  function emptySpec() {
    return {
      meta: {
        title: 'Untitled figure',
        type: 'pathway',
        species: 'human',
        cellType: '',
        journal: 'nature-double',
        description: '',
      },
      compartments: [],
      nodes: [],
      edges: [],
      references: {},
    };
  }

  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }

  function normalizeSpec(input) {
    const s = emptySpec();
    const src = input || {};
    Object.assign(s.meta, src.meta || {});
    s.nodes = (src.nodes || []).map((n) => {
      const node = {
        id: String(n.id),
        label: n.label != null ? String(n.label) : String(n.id),
        type: n.type || (s.meta.type === 'workflow' ? 'step' : 'protein'),
        compartment: n.compartment || (s.meta.type === 'workflow' ? 'none' : 'cytoplasm'),
      };
      if (n.symbol) node.symbol = String(n.symbol);
      if (n.note) node.note = String(n.note);
      if (Number.isFinite(n.x) && Number.isFinite(n.y)) {
        node.x = n.x;
        node.y = n.y;
      }
      return node;
    });
    s.edges = (src.edges || []).map((e, i) => ({
      id: e.id || 'e' + (i + 1),
      source: String(e.source),
      target: String(e.target),
      type: e.type || 'activation',
      label: e.label ? String(e.label) : '',
      evidence: Array.isArray(e.evidence) ? e.evidence.map(String) : e.evidence ? [String(e.evidence)] : [],
    }));
    s.references = Object.assign({}, src.references || {});
    const declared = Array.isArray(src.compartments) ? src.compartments.slice() : [];
    const used = new Set(s.nodes.map((n) => n.compartment));
    const comps = declared.filter((c) => COMPARTMENTS[c]);
    for (const c of used) if (!comps.includes(c) && COMPARTMENTS[c]) comps.push(c);
    s.compartments = comps.sort((a, b) => COMPARTMENTS[a].order - COMPARTMENTS[b].order);
    return s;
  }

  // ------------------------------------------------------------------ DSL --
  /*
   * Line-oriented DSL. Example:
   *
   *   title: EGFR–RAS–MAPK signalling
   *   type: pathway
   *   species: human
   *   node EGF ligand @extracellular "EGF"
   *   node EGFR receptor @membrane "EGFR" symbol=EGFR
   *   EGF -> EGFR "binds" [PMID:20602996]
   *   ref PMID:20602996 = Lemmon MA, Schlessinger J. Cell. 2010;141:1117-34.
   */
  function tokenizeQuoted(str) {
    const out = [];
    const re = /"([^"]*)"|(\S+)/g;
    let m;
    while ((m = re.exec(str))) out.push(m[1] != null ? { q: true, v: m[1] } : { q: false, v: m[2] });
    return out;
  }

  function parseDSL(text) {
    const spec = emptySpec();
    const errors = [];
    const lines = String(text || '').split(/\r?\n/);
    let edgeCounter = 0;
    lines.forEach((raw, idx) => {
      const lineNo = idx + 1;
      const line = raw.replace(/\s+#.*$/, '').trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) return;

      // meta
      let m = line.match(/^(title|type|species|cell|celltype|journal|description)\s*:\s*(.*)$/i);
      if (m) {
        const key = m[1].toLowerCase();
        const val = m[2].trim();
        if (key === 'cell' || key === 'celltype') spec.meta.cellType = val;
        else spec.meta[key] = val;
        return;
      }
      m = line.match(/^compartments\s*:\s*(.*)$/i);
      if (m) {
        spec.compartments = m[1].split(/[,\s]+/).filter(Boolean);
        return;
      }
      m = line.match(/^ref\s+(\S+)\s*=\s*(.+)$/i);
      if (m) {
        spec.references[m[1]] = m[2].trim();
        return;
      }
      m = line.match(/^node\s+(.+)$/i);
      if (m) {
        const toks = tokenizeQuoted(m[1]);
        if (!toks.length) {
          errors.push({ line: lineNo, message: 'node needs an id' });
          return;
        }
        const node = { id: toks[0].v };
        for (const t of toks.slice(1)) {
          if (t.q) node.label = t.v;
          else if (t.v.startsWith('@')) node.compartment = t.v.slice(1);
          else if (/^symbol=/i.test(t.v)) node.symbol = t.v.slice(7);
          else if (/^note=/i.test(t.v)) node.note = t.v.slice(5).replace(/_/g, ' ');
          else if (/^pos=/i.test(t.v)) {
            const [x, y] = t.v.slice(4).split(',').map(Number);
            if (Number.isFinite(x) && Number.isFinite(y)) {
              node.x = x;
              node.y = y;
            }
          } else if (NODE_TYPES[t.v]) node.type = t.v;
          else errors.push({ line: lineNo, message: `Unknown node attribute "${t.v}"` });
        }
        spec.nodes.push(node);
        return;
      }
      // edge
      const evMatch = line.match(/\[([^\]]*)\]\s*$/);
      const evidence = evMatch
        ? evMatch[1]
            .split(/[,;\s]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const body = evMatch ? line.slice(0, evMatch.index).trim() : line;
      let found = null;
      for (const op of OPS_SORTED) {
        const re = new RegExp('^(\\S+)\\s+' + op.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+(\\S+)(.*)$');
        const mm = body.match(re);
        if (mm) {
          found = { op, source: mm[1], target: mm[2], rest: mm[3].trim() };
          break;
        }
      }
      if (found) {
        const lab = found.rest.match(/^"([^"]*)"/);
        edgeCounter++;
        spec.edges.push({
          id: 'e' + edgeCounter,
          source: found.source,
          target: found.target,
          type: OP_TO_EDGE[found.op],
          label: lab ? lab[1] : '',
          evidence,
        });
        return;
      }
      errors.push({ line: lineNo, message: `Cannot parse line: "${line}"` });
    });
    return { spec: normalizeSpec(spec), errors };
  }

  function q(s) {
    return '"' + String(s).replace(/"/g, "'") + '"';
  }

  function toDSL(specIn) {
    const s = normalizeSpec(specIn);
    const out = [];
    out.push(`title: ${s.meta.title}`);
    out.push(`type: ${s.meta.type}`);
    if (s.meta.species) out.push(`species: ${s.meta.species}`);
    if (s.meta.cellType) out.push(`cell: ${s.meta.cellType}`);
    if (s.meta.journal) out.push(`journal: ${s.meta.journal}`);
    if (s.meta.description) out.push(`description: ${s.meta.description}`);
    if (s.compartments.length) out.push(`compartments: ${s.compartments.join(', ')}`);
    out.push('');
    out.push('# --- components ---');
    for (const n of s.nodes) {
      let l = `node ${n.id} ${n.type} @${n.compartment} ${q(n.label)}`;
      if (n.symbol) l += ` symbol=${n.symbol}`;
      if (n.note) l += ` note=${n.note.replace(/\s+/g, '_')}`;
      if (Number.isFinite(n.x)) l += ` pos=${Math.round(n.x)},${Math.round(n.y)}`;
      out.push(l);
    }
    out.push('');
    out.push('# --- interactions ---');
    for (const e of s.edges) {
      let l = `${e.source} ${EDGE_TYPES[e.type] ? EDGE_TYPES[e.type].op : '->'} ${e.target}`;
      if (e.label) l += ` ${q(e.label)}`;
      if (e.evidence.length) l += ` [${e.evidence.join(', ')}]`;
      out.push(l);
    }
    const refs = Object.entries(s.references);
    if (refs.length) {
      out.push('');
      out.push('# --- references ---');
      for (const [k, v] of refs) out.push(`ref ${k} = ${v}`);
    }
    return out.join('\n') + '\n';
  }

  /** Ordered unique list of evidence ids actually cited by edges (citation order). */
  function citedEvidence(specIn) {
    const s = normalizeSpec(specIn);
    const seen = [];
    for (const e of s.edges) for (const ev of e.evidence) if (!seen.includes(ev)) seen.push(ev);
    return seen;
  }

  const api = {
    NODE_TYPES,
    COMPARTMENTS,
    EDGE_TYPES,
    OP_TO_EDGE,
    JOURNAL_PRESETS,
    EVIDENCE_PATTERNS,
    classifyEvidence,
    emptySpec,
    normalizeSpec,
    parseDSL,
    toDSL,
    citedEvidence,
    clone,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.PathwayForge = root.PathwayForge || {};
    root.PathwayForge.Spec = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
