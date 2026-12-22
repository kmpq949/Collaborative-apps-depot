/* PhenoPilot HCI — Optional Privacy-Safe LLM Gateway Adapter
 * Never transmits raw microscopy images or local filesystem paths.
 * Sends only anonymized channel names, assay question, treatment metadata, and summary numbers.
 * All segmentation, quantification, and statistical metrics remain 100% deterministic.
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  const SYSTEM_RULES =
    'You are an expert high-content imaging scientist. Answer strictly using the provided quantitative summary. ' +
    'Never invent measurements or wells. Highlight cytotoxicity confounders, QC caveats, and concrete next steps.';

  function digest(st, maxWells = 60) {
    const s = st.summary;
    const prim = s.readouts.find((d) => d.id === s.primary);
    const pm = s.zMetrics[s.primary];
    const rows = s.rows.filter((g) => g.used.length).slice().sort((a, b) => Math.abs(b.z[s.primary] || 0) - Math.abs(a.z[s.primary] || 0)).slice(0, maxWells);
    return [
      `Question: ${st.input.goal || '(none)'}`,
      `Format: ${st.format.name}, ${st.wells.length} wells, ${st.fields.length} fields (${st.qcStats.passedN} pass focus QC)`,
      `Channels: ${st.channels.map((c) => st.label(c)).join(', ')}`,
      `Primary readout: ${prim.label} (${prim.unit})`,
      `Assay Z': ${Number.isFinite(pm.zPrime) ? pm.zPrime.toFixed(2) : 'N/A'}, SSMD: ${Number.isFinite(pm.ssmd) ? pm.ssmd.toFixed(2) : 'N/A'}`,
      `Selective hits: ${s.hits.length}, Cytotoxic confounders: ${s.confoundedHits.length}, Edge effect flagged: ${s.edgeTest.flagged}`,
      `Dose-response fits: ${s.fits.map((f) => f.ok ? `${f.compound} EC50=${f.ec50.toPrecision(3)} ${f.concUnit} (R2=${f.r2})` : `${f.compound} (no fit: ${f.reason})`).join('; ') || 'none'}`,
      'Top wells (well|role|class|compound|conc|value|z|fdr_q|cells):',
      ...rows.map((g) => `${g.well}|${g.info.role}|${s.hitClasses[g.key]}|${g.info.compound || ''}|${g.info.conc ?? ''}|${Number.isFinite(g.v[s.primary]) ? g.v[s.primary].toPrecision(4) : ''}|${g.z[s.primary]}|${g.q[s.primary].toExponential(1)}|${Math.round(g.v.count)}`)
    ].join('\n');
  }

  function make(name, send) {
    return {
      name,
      async plan(st, goals) {
        const ch = st.channels.map((k) => `${k}: "${st.label(k)}", SNR=${st.channelStats[k].snr.toFixed(0)}, nucLike=${st.channelStats[k].nucLike.toFixed(2)}`).join('\n');
        const txt = await send(`${SYSTEM_RULES}\nQuestion: ${st.input.goal}\nChannels:\n${ch}\nRules guess: ${goals.map((g) => g.id).join(', ')}\nReturn JSON only: {"segChannel":"id","targetChannel":"id or null","rationale":"1 sentence"}`);
        const a = txt.indexOf('{'), b = txt.lastIndexOf('}');
        if (a < 0 || b < a) throw new Error('Malformed JSON plan');
        return JSON.parse(txt.slice(a, b + 1));
      },
      async interpret(st) {
        return send(`${SYSTEM_RULES}\n\n${digest(st)}\n\nWrite a crisp 80-110 word executive summary for scientific leadership: lead with the hit/potency conclusion, note any QC or toxicity confounders, and propose the single highest-value follow-up experiment.`);
      },
      async ask(st, question) {
        return send(`${SYSTEM_RULES}\n\n${digest(st, 80)}\n\nScientist asks: ${question}\nAnswer concisely (<120 words) citing exact wells and numbers.`);
      }
    };
  }

  async function connect() {
    const comp = PP.sources && PP.sources.companion;
    if (comp && comp.model) {
      return make(comp.model, async (prompt) => {
        const r = await fetch('api/ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-PP': '1' },
          body: JSON.stringify({ prompt })
        });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        return j.text;
      });
    }
    return null;
  }

  PP.model = { connect, make, digest };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
