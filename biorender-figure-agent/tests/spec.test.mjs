import test from 'node:test';
import assert from 'node:assert/strict';
import Spec from '../js/spec.js';

test('parses meta, nodes, all edge operators, evidence and references', () => {
  const { spec, errors } = Spec.parseDSL(`title: Demo
type: pathway
species: human
node A ligand @extracellular "Ligand A" symbol=LIGA
node B receptor @membrane "Rec B"
node C kinase @cytoplasm "C"
node C2 kinase @nucleus "C"
node G gene @nucleus "GENE"
node T tf @nucleus "TF"
node D drug @cytoplasm "Drug"
A -> B "binds" [PMID:123, DOI:10.1000/xyz]
B -p> C [PMID:1]
C => C2 [PMID:1]
C2 -u> T [PMID:1]
T -t> G [PMID:1]
D -| C [PMID:1]
B -- A [PMID:1]
C ..> T [PMID:1]
C -c> T [PMID:1]
ref PMID:123 = Some ref.`);
  assert.deepEqual(errors, []);
  assert.equal(spec.meta.title, 'Demo');
  assert.equal(spec.nodes.length, 7);
  assert.equal(spec.nodes[0].label, 'Ligand A');
  assert.equal(spec.nodes[0].symbol, 'LIGA');
  const types = spec.edges.map((e) => e.type);
  assert.deepEqual(types, ['activation', 'phosphorylation', 'translocation', 'ubiquitination', 'transcription', 'inhibition', 'binding', 'indirect', 'conversion']);
  assert.deepEqual(spec.edges[0].evidence, ['PMID:123', 'DOI:10.1000/xyz']);
  assert.equal(spec.edges[0].label, 'binds');
  assert.equal(spec.references['PMID:123'], 'Some ref.');
  assert.deepEqual(spec.compartments, ['extracellular', 'membrane', 'cytoplasm', 'nucleus']);
});

test('reports unparseable lines and unknown attributes', () => {
  const { errors } = Spec.parseDSL('node A banana @cytoplasm\nthis is nonsense');
  assert.equal(errors.length, 2);
  assert.equal(errors[1].line, 2);
});

test('DSL → spec → DSL round-trips losslessly', () => {
  const src = `title: RT
type: pathway
node A protein @cytoplasm "Alpha β" symbol=AAA note=two_words pos=10,20
node B protein @cytoplasm "B"
A -| B "lbl" [PMID:5]
ref PMID:5 = R.`;
  const a = Spec.parseDSL(src).spec;
  const b = Spec.parseDSL(Spec.toDSL(a)).spec;
  assert.deepEqual(b, a);
  assert.equal(a.nodes[0].x, 10);
  assert.equal(a.nodes[0].note, 'two words');
});

test('evidence classifier accepts standard identifiers and rejects junk', () => {
  for (const ok of ['PMID:20602996', 'DOI:10.1038/nm.3048', 'Reactome:R-HSA-177929', 'KEGG:hsa04010', 'WP:WP382', 'PMC:PMC2914105'])
    assert.ok(Spec.classifyEvidence(ok), ok);
  for (const bad of ['PMID:', 'PMID:abc', 'DOI:11.1/x', 'pubmed 123', 'Reactome:177929']) assert.equal(Spec.classifyEvidence(bad), null, bad);
});
