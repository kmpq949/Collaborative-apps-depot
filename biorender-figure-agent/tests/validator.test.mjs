import test from 'node:test';
import assert from 'node:assert/strict';
import Spec from '../js/spec.js';
import Validator from '../js/validator.js';
import Presets from '../js/presets.js';

const codes = (dsl) => Validator.validate(Spec.parseDSL(dsl).spec).issues.map((i) => i.code);

test('every curated preset parses and is publication-ready with zero errors/warnings', () => {
  for (const p of Presets.PRESETS) {
    const { spec, errors } = Spec.parseDSL(p.dsl);
    assert.deepEqual(errors, [], p.id);
    const v = Validator.validate(spec);
    assert.equal(v.counts.error, 0, `${p.id}: ${JSON.stringify(v.issues.filter((i) => i.severity === 'error'))}`);
    assert.equal(v.counts.warning, 0, `${p.id}: ${JSON.stringify(v.issues.filter((i) => i.severity === 'warning'))}`);
    assert.ok(v.publicationReady, p.id);
  }
});

test('every PMID cited in presets has a full reference entry', () => {
  for (const p of Presets.PRESETS) {
    const { spec } = Spec.parseDSL(p.dsl);
    for (const ev of Spec.citedEvidence(spec)) assert.ok(spec.references[ev], `${p.id} missing ref for ${ev}`);
  }
});

test('flags dangling arrows, self loops and malformed evidence', () => {
  const c = codes('title: X\nnode A protein @cytoplasm "A"\nA -> B [PMID:1]\nA -> A [PMID:1]\nnode C protein @cytoplasm "C"\nA -> C [PMID:x1]');
  assert.ok(c.includes('E002'));
  assert.ok(c.includes('E004'));
  assert.ok(c.includes('E008'));
});

test('transcription from the cytoplasm is an error; must translocate first', () => {
  const c = codes('title: X\nnode T tf @cytoplasm "TF"\nnode G gene @nucleus "G"\nT -t> G [PMID:1]');
  assert.ok(c.includes('E006'));
  const ok = codes('title: X\nnode T tf @cytoplasm "TF"\nnode T2 tf @nucleus "TF"\nnode G gene @nucleus "G"\nT => T2 [PMID:1]\nT2 -t> G [PMID:1]');
  assert.ok(!ok.includes('E006'));
});

test('transcription must target a gene; genes must be nuclear', () => {
  const c = codes('title: X\nnode T tf @nucleus "TF"\nnode P protein @nucleus "P"\nnode G gene @cytoplasm "G"\nT -t> P [PMID:1]\nT -t> G [PMID:1]');
  assert.ok(c.includes('E005'));
  assert.ok(c.includes('E010'));
});

test('misplaced receptor, uncited and contradictory arrows are warnings that block readiness', () => {
  const { spec } = Spec.parseDSL('title: X\nnode R receptor @nucleus "R"\nnode B protein @nucleus "B"\nR -> B\nR -| B [PMID:1]');
  const v = Validator.validate(spec);
  const c = v.issues.map((i) => i.code);
  assert.ok(c.includes('W104'));
  assert.ok(c.includes('W101'));
  assert.ok(c.includes('W108'));
  assert.equal(v.publicationReady, false);
  assert.deepEqual(v.uncitedEdges, ['e1']);
});

test('translocation must cross compartments and keep molecule identity', () => {
  assert.ok(codes('title: X\nnode A protein @cytoplasm "A"\nnode B protein @cytoplasm "A"\nA => B [PMID:1]').includes('E007'));
  assert.ok(codes('title: X\nnode A protein @cytoplasm "A"\nnode B protein @nucleus "B"\nA => B [PMID:1]').includes('W107'));
});

test('gene-symbol nomenclature by species', () => {
  assert.ok(Validator.isHumanSymbol('TP53'));
  assert.ok(Validator.isHumanSymbol('HLA-A'));
  assert.ok(!Validator.isHumanSymbol('Trp53'));
  assert.ok(Validator.isMouseSymbol('Trp53'));
  assert.ok(codes('title: X\nspecies: human\nnode A protein @cytoplasm "p53" symbol=Tp53\nnode B protein @cytoplasm "B" symbol=MDM2\nB -| A [PMID:1]').includes('W110'));
});

test('workflow figures do not require citations', () => {
  const v = Validator.validate(Spec.parseDSL('title: W\ntype: workflow\nnode A step "A"\nnode B step "B"\nA -> B').spec);
  assert.equal(v.counts.error + v.counts.warning, 0);
});

test('typography check converts layout units to printed points', () => {
  const t = Validator.checkTypography({ width: 1000 }, 'nature-single', 13);
  assert.ok(!t.ok);
  assert.ok(t.effectivePt < 5);
  assert.ok(Validator.checkTypography({ width: 600 }, 'nature-double', 13).ok);
});
