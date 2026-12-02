/**
 * PathwayForge — BioRender prompt compiler, figure-legend writer and
 * post-generation audit checklist.
 *
 * The prompt is compiled mechanically from the validated specification: it
 * enumerates every component and every arrow, states the exact labels, and
 * forbids additions. Uncited interactions are excluded by default, so an
 * unsupported claim can never leak into the BioRender figure.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const Spec = isNode ? require('./spec.js') : root.PathwayForge.Spec;

  const PROMPT_EDGE_PHRASE = {
    activation: 'activation arrow (solid line, filled arrowhead)',
    inhibition: 'inhibition line (solid line ending in a flat blunt bar ⊣, no arrowhead)',
    phosphorylation: 'phosphorylation arrow (solid arrow with a small circled "P" on the line)',
    ubiquitination: 'ubiquitination arrow (solid arrow with a small "Ub" tag on the line)',
    transcription: 'transcriptional-induction arrow (solid arrow onto the gene)',
    conversion: 'conversion/production arrow (solid arrow)',
    indirect: 'indirect-effect arrow (dashed line, open arrowhead)',
    translocation: 'translocation arrow (thick dashed grey arrow crossing the compartment boundary)',
    binding: 'binding contact (short solid line, no arrowhead; icons may touch)',
  };
  const WORKFLOW_EDGE_PHRASE = 'flow arrow (solid arrow to the next step)';

  function q(s) {
    return '"' + s + '"';
  }

  function refNumbers(s) {
    const cited = Spec.citedEvidence(s);
    const num = new Map();
    cited.forEach((ev, i) => num.set(ev, i + 1));
    return { cited, num };
  }

  function compileBioRenderPrompt(specIn, opts) {
    const o = Object.assign({ includeUncited: false, layoutHint: true, compact: false }, opts || {});
    const s = Spec.normalizeSpec(specIn);
    const isWf = s.meta.type === 'workflow';
    const byId = new Map(s.nodes.map((n) => [n.id, n]));
    const edges = s.edges.filter((e) => byId.has(e.source) && byId.has(e.target));
    const kept = isWf || o.includeUncited ? edges : edges.filter((e) => e.evidence.length);
    const dropped = edges.filter((e) => !kept.includes(e));
    const usedIds = new Set();
    kept.forEach((e) => {
      usedIds.add(e.source);
      usedIds.add(e.target);
    });
    const nodes = s.nodes.filter((n) => usedIds.has(n.id) || !edges.some((e) => e.source === n.id || e.target === n.id));
    const journal = Spec.JOURNAL_PRESETS[s.meta.journal];
    const L = [];
    const subject = [s.meta.species, s.meta.cellType].filter(Boolean).join(', ');
    L.push(
      `Create a publication-quality ${isWf ? 'experimental workflow schematic' : 'signalling-pathway schematic'} of ${s.meta.title}${subject ? ` (${subject})` : ''} using BioRender's standard flat 2D library icons. Do not draw a figure title (the title belongs in the legend).`
    );
    if (s.meta.description) L.push(`Scientific context: ${s.meta.description}`);
    L.push('');
    L.push('STRICT ACCURACY RULES — follow exactly:');
    L.push(
      `1. Depict ONLY the ${nodes.length} components and ${kept.length} ${isWf ? 'arrows' : 'interactions'} listed below. Do not add, remove, merge, duplicate or rename any component, arrow, organelle, cell, label or annotation.`
    );
    L.push('2. Use each label exactly as written inside quotes (case-sensitive; keep Greek letters, hyphens, subscripts and italics for gene names). Text in square brackets is guidance for you only: never draw it.');
    L.push('   The only text allowed in the figure is: the quoted component labels, the quoted arrow labels, compartment names, and the arrow-style key. Do not write words such as "translocation", "phosphorylation" or compartment qualifiers next to components or arrows.');
    L.push('3. Every listed arrow must be drawn as a visible line from the stated source to the stated target with the stated arrow style; never reverse direction, and never replace an arrow by docking icons together (except binding contacts).');
    L.push(
      '4. Style: clean flat vector BioRender icons on a white background; no photorealistic rendering, no 3D shading, no textures, glow or decorative backgrounds, no invented microscopy images, no chemical structures, no extra text, no watermark-like elements. Draw membranes as continuous bands without gaps.'
    );
    L.push('5. Use a colour-blind-safe palette; label text ≥ 7 pt at final size, Arial/Helvetica.');
    if (journal) L.push(`6. Canvas proportioned for ${journal.name}.`);
    L.push('');
    if (!isWf) {
      L.push(`CELLULAR COMPARTMENTS (top → bottom): ${s.compartments.map((c) => Spec.COMPARTMENTS[c].name).join(' → ')}.`);
      if (s.compartments.includes('membrane'))
        L.push('Draw a single horizontal plasma-membrane lipid bilayer across the canvas; receptors span it.');
      if (s.compartments.includes('nucleus')) L.push('Draw one nucleus (double-membrane envelope) at the bottom; genes are drawn as DNA segments inside it.');
      if (s.compartments.includes('outcome')) L.push('Cellular-outcome boxes sit outside and below the cell/nucleus, never inside an organelle.');
      if (s.compartments.includes('mitochondrion')) L.push('Draw one mitochondrion in the cytoplasm for mitochondrial components.');
      if (s.compartments.includes('er')) L.push('Draw the endoplasmic reticulum as a membrane sheet in the cytoplasm for ER components.');
      L.push('');
    }
    L.push('COMPONENTS (exact label — icon — location):');
    nodes.forEach((n, i) => {
      const t = Spec.NODE_TYPES[n.type] || { biorender: 'icon' };
      const loc = isWf ? '' : ` — in ${Spec.COMPARTMENTS[n.compartment].name.toLowerCase()}`;
      const sym = n.symbol && n.symbol !== n.label ? ` [gene symbol ${n.symbol}]` : '';
      L.push(`${i + 1}. ${q(n.label)}${sym} — ${t.biorender}${loc}${n.note ? ` [${n.note}]` : ''}`);
    });
    L.push('');
    L.push(isWf ? 'STEP ORDER (left → right, wrap to the next row if needed):' : 'INTERACTIONS (draw exactly these arrows):');
    // Disambiguate labels that occur more than once (e.g. ERK1/2 in cytoplasm and nucleus).
    const labelCount = new Map();
    s.nodes.forEach((n) => labelCount.set(n.label, (labelCount.get(n.label) || 0) + 1));
    const ref = (n) =>
      labelCount.get(n.label) > 1
        ? `${q(n.label)} [the copy in the ${n.type === 'gene' ? 'gene (DNA)' : isWf ? n.id : Spec.COMPARTMENTS[n.compartment].name.toLowerCase()}]`
        : q(n.label);
    kept.forEach((e, i) => {
      const a = byId.get(e.source);
      const b = byId.get(e.target);
      const phrase = isWf ? WORKFLOW_EDGE_PHRASE : PROMPT_EDGE_PHRASE[e.type] || PROMPT_EDGE_PHRASE.activation;
      const arrow = e.type === 'binding' && !isWf ? '—' : '→';
      if (e.type === 'transcription') {
        L.push(`${i + 1}. ${ref(a)} → ${ref(b)}: ${phrase}; draw a visible arrow that starts at the ${q(a.label)} icon and whose arrowhead points at the ${q(b.label)} gene (never from the DNA towards ${q(a.label)})${e.label ? `, labelled ${q(e.label)}` : ''}.`);
        return;
      }
      L.push(`${i + 1}. ${ref(a)} ${arrow} ${ref(b)}: ${phrase}${e.label ? `, labelled ${q(e.label)}` : ''}.`);
    });
    if (dropped.length) {
      L.push('');
      L.push('DO NOT DRAW these relationships (not supported by cited evidence):');
      dropped.forEach((e) => L.push(`- ${ref(byId.get(e.source))} → ${ref(byId.get(e.target))}`));
    }
    if (o.layoutHint && !isWf) {
      L.push('');
      L.push('LAYOUT: signal flows from top (extracellular) to bottom (nucleus); keep each linear cascade vertically aligned; place inhibitors and drugs beside the component they act on.');
    }
    if (!isWf) {
      L.push('');
      const used = [...new Set(kept.map((e) => e.type))].filter((t) => Spec.EDGE_TYPES[t]);
      L.push(`Add a small key with exactly these entries: ${used.map((t) => Spec.EDGE_TYPES[t].name).join('; ')}.`);
    }
    const text = L.join('\n');
    return {
      text: o.compact ? text.replace(/\n{2,}/g, '\n') : text,
      componentCount: nodes.length,
      interactionCount: kept.length,
      excluded: dropped.map((e) => e.id),
    };
  }

  function joinList(xs) {
    if (xs.length <= 1) return xs.join('');
    return xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
  }

  function compressRange(nums) {
    const n = [...new Set(nums)].sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < n.length; i++) {
      let j = i;
      while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
      out.push(j - i >= 2 ? `${n[i]}–${n[j]}` : j > i ? `${n[i]}, ${n[j]}` : `${n[i]}`);
      i = j;
    }
    return out.join(', ');
  }

  function formatReference(ev, refs) {
    const full = refs[ev];
    if (full) return `${full}${/PMID/.test(full) || !ev.startsWith('PMID:') ? '' : ` ${ev}.`}`;
    return ev;
  }

  function buildLegend(specIn, opts) {
    const o = Object.assign({ figureNumber: 1, biorenderCitation: '' }, opts || {});
    const s = Spec.normalizeSpec(specIn);
    const isWf = s.meta.type === 'workflow';
    const { cited, num } = refNumbers(s);
    const used = [...new Set(s.edges.map((e) => e.type))];
    const parts = [];
    parts.push(`Figure ${o.figureNumber} | ${s.meta.title}.`);
    if (isWf) {
      parts.push(`Schematic overview of the ${s.nodes.length}-step experimental workflow${s.meta.cellType ? ` in ${s.meta.cellType}` : ''}.`);
      const byId = new Map(s.nodes.map((n) => [n.id, n]));
      const order = s.edges.length ? [s.edges[0].source, ...s.edges.map((e) => e.target)] : s.nodes.map((n) => n.id);
      const seen = [];
      for (const id of order) if (!seen.includes(id) && byId.has(id)) seen.push(id);
      parts.push(`Steps: ${seen.map((id, i) => `(${i + 1}) ${byId.get(id).label}`).join('; ')}.`);
    } else {
      const subj = [s.meta.species, s.meta.cellType].filter(Boolean).join(' ');
      parts.push(
        `Schematic of ${s.meta.title.replace(/\.$/, '')}${subj ? ` in ${subj} cells` : ''}, showing ${s.nodes.length} components across ${joinList(
          s.compartments.filter((c) => c !== 'outcome' && c !== 'none').map((c) => Spec.COMPARTMENTS[c].name.toLowerCase())
        )}.`
      );
      if (s.meta.description) parts.push(s.meta.description.replace(/\.?$/, '.'));
      const key = used.filter((t) => Spec.EDGE_TYPES[t]).map((t) => Spec.EDGE_TYPES[t].legend);
      if (key.length) parts.push(`Line styles denote ${key.join('; ')}.`);
      const drugs = s.nodes.filter((n) => n.type === 'drug').map((n) => n.label);
      if (drugs.length) parts.push(`Pharmacological agents are shown in red pills (${drugs.join(', ')}).`);
      if (cited.length) {
        parts.push(`Interactions are drawn according to ${cited.length > 1 ? 'refs.' : 'ref.'} ${compressRange(cited.map((ev) => num.get(ev)))}.`);
      }
      const unc = s.edges.filter((e) => !e.evidence.length).length;
      if (unc) parts.push(`[CHECK: ${unc} interaction(s) lack citations and must be cited or removed before submission.]`);
    }
    parts.push(o.biorenderCitation || 'Created in BioRender. <Author, A.> (<year>) https://BioRender.com/<figure-id>');
    const references = cited.map((ev) => `${num.get(ev)}. ${formatReference(ev, s.references)}`);
    return { legend: parts.join(' '), references, cited };
  }

  function auditChecklist(specIn, opts) {
    const o = Object.assign({ includeUncited: false }, opts || {});
    const s = Spec.normalizeSpec(specIn);
    const isWf = s.meta.type === 'workflow';
    const byId = new Map(s.nodes.map((n) => [n.id, n]));
    const items = [];
    const edges = s.edges.filter((e) => byId.has(e.source) && byId.has(e.target) && (isWf || o.includeUncited || e.evidence.length));
    for (const n of s.nodes)
      items.push({
        id: 'node:' + n.id,
        group: 'Components',
        text: `"${n.label}" present once, spelled exactly${isWf ? '' : `, located in ${Spec.COMPARTMENTS[n.compartment].name.toLowerCase()}`}`,
      });
    for (const e of edges) {
      const a = byId.get(e.source).label;
      const b = byId.get(e.target).label;
      items.push({
        id: 'edge:' + e.id,
        group: isWf ? 'Step order' : 'Interactions',
        text: `${a} → ${b}: ${isWf ? 'arrow in correct direction' : (Spec.EDGE_TYPES[e.type] || {}).name + ' style, correct direction'}`,
      });
    }
    items.push({ id: 'global:extra', group: 'Global', text: 'No extra components, arrows, organelles, cells or text beyond the specification' });
    items.push({ id: 'global:style', group: 'Global', text: 'Flat vector style; no photorealistic / AI-textured imagery; membranes continuous' });
    if (s.nodes.some((n) => n.type === 'drug'))
      items.push({ id: 'global:chem', group: 'Global', text: 'Drugs shown as generic icons; any drawn chemical structure verified against PubChem (or removed)' });
    items.push({ id: 'global:labels', group: 'Global', text: 'All labels legible at final print size (≥ journal minimum font)' });
    if (!isWf) items.push({ id: 'global:key', group: 'Global', text: 'Arrow-style key present and matches the specification' });
    items.push({ id: 'global:license', group: 'Global', text: 'BioRender publication licence / citation obtained for the final figure' });
    return items;
  }

  const api = { compileBioRenderPrompt, buildLegend, auditChecklist, compressRange, PROMPT_EDGE_PHRASE };
  if (isNode) module.exports = api;
  else {
    root.PathwayForge = root.PathwayForge || {};
    root.PathwayForge.Prompt = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
