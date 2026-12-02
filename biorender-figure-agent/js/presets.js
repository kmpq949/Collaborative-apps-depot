/**
 * PathwayForge — Curated, literature-cited starting templates.
 *
 * Every PMID below was verified against PubMed (title, journal, volume, pages,
 * DOI) when this library was written. Templates are deliberately canonical and
 * conservative: they are starting points to be edited to match your own data,
 * not a substitute for checking the biology in your system.
 */
(function (root) {
  'use strict';

  const REFS = {
    'PMID:20602996': 'Lemmon MA, Schlessinger J. Cell signaling by receptor tyrosine kinases. Cell. 2010;141(7):1117-34. doi:10.1016/j.cell.2010.06.011. PMID:20602996.',
    'PMID:32576977': 'Lavoie H, Gagnon J, Therrien M. ERK signalling: a master regulator of cell behaviour, life and fate. Nat Rev Mol Cell Biol. 2020;21(10):607-632. doi:10.1038/s41580-020-0255-7. PMID:32576977.',
    'PMID:15118073': 'Lynch TJ, et al. Activating mutations in the epidermal growth factor receptor underlying responsiveness of non-small-cell lung cancer to gefitinib. N Engl J Med. 2004;350(21):2129-39. doi:10.1056/NEJMoa040938. PMID:15118073.',
    'PMID:22663011': 'Flaherty KT, et al. Improved survival with MEK inhibition in BRAF-mutated melanoma. N Engl J Med. 2012;367(2):107-14. doi:10.1056/NEJMoa1203421. PMID:22663011.',
    'PMID:28431241': 'Manning BD, Toker A. AKT/PKB signaling: navigating the network. Cell. 2017;169(3):381-405. doi:10.1016/j.cell.2017.04.001. PMID:28431241.',
    'PMID:28283069': 'Saxton RA, Sabatini DM. mTOR signaling in growth, metabolism, and disease. Cell. 2017;168(6):960-976. doi:10.1016/j.cell.2017.02.004. PMID:28283069.',
    'PMID:31091374': 'André F, et al. Alpelisib for PIK3CA-mutated, hormone receptor-positive advanced breast cancer. N Engl J Med. 2019;380(20):1929-1940. doi:10.1056/NEJMoa1813904. PMID:31091374.',
    'PMID:28575679': 'Nusse R, Clevers H. Wnt/β-catenin signaling, disease, and emerging therapeutic modalities. Cell. 2017;169(6):985-999. doi:10.1016/j.cell.2017.05.016. PMID:28575679.',
    'PMID:30655609': 'Singh R, Letai A, Sarosiek K. Regulation of apoptosis in health and disease: the balancing act of BCL-2 family proteins. Nat Rev Mol Cell Biol. 2019;20(3):175-193. doi:10.1038/s41580-018-0089-8. PMID:30655609.',
    'PMID:23291630': 'Souers AJ, et al. ABT-199, a potent and selective BCL-2 inhibitor, achieves antitumor activity while sparing platelets. Nat Med. 2013;19(2):202-8. doi:10.1038/nm.3048. PMID:23291630.',
    'PMID:28886379': 'Kastenhuber ER, Lowe SW. Putting p53 in context. Cell. 2017;170(6):1062-1078. doi:10.1016/j.cell.2017.08.028. PMID:28886379.',
    'PMID:14704432': 'Vassilev LT, et al. In vivo activation of the p53 pathway by small-molecule antagonists of MDM2. Science. 2004;303(5659):844-8. doi:10.1126/science.1092472. PMID:14704432.',
    'PMID:32424334': 'Hopfner KP, Hornung V. Molecular mechanisms and cellular functions of cGAS-STING signalling. Nat Rev Mol Cell Biol. 2020;21(9):501-521. doi:10.1038/s41580-020-0244-x. PMID:32424334.',
    'PMID:35042991': 'Békés M, Langley DR, Crews CM. PROTAC targeted protein degraders: the past is prologue. Nat Rev Drug Discov. 2022;21(3):181-200. doi:10.1038/s41573-021-00371-6. PMID:35042991.',
    'PMID:388439': 'Towbin H, Staehelin T, Gordon J. Electrophoretic transfer of proteins from polyacrylamide gels to nitrocellulose sheets: procedure and some applications. Proc Natl Acad Sci U S A. 1979;76(9):4350-4. doi:10.1073/pnas.76.9.4350. PMID:388439.',
    'PMID:28091601': 'Zheng GX, et al. Massively parallel digital transcriptional profiling of single cells. Nat Commun. 2017;8:14049. doi:10.1038/ncomms14049. PMID:28091601.',
    'PMID:31217225': 'Luecken MD, Theis FJ. Current best practices in single-cell RNA-seq analysis: a tutorial. Mol Syst Biol. 2019;15(6):e8746. doi:10.15252/msb.20188746. PMID:31217225.',
  };

  function refsFor(dsl) {
    const ids = [...new Set((dsl.match(/PMID:\d+/g) || []))];
    return ids.map((id) => `ref ${id} = ${REFS[id]}`).join('\n');
  }

  const RAW = [
    {
      id: 'egfr-mapk',
      name: 'EGFR → RAS → RAF → MEK → ERK (MAPK)',
      category: 'Signalling',
      dsl: `title: EGFR–RAS–MAPK signalling
type: pathway
species: human
journal: nature-double
description: Ligand-activated EGFR signals through GRB2–SOS1 and KRAS to the RAF–MEK–ERK kinase cascade; nuclear ERK1/2 phosphorylates ELK1 to induce immediate-early genes.
node EGF ligand @extracellular "EGF" symbol=EGF
node EGFR receptor @membrane "EGFR" symbol=EGFR
node GEFITINIB drug @cytoplasm "Gefitinib"
node GRB2 adaptor @cytoplasm "GRB2" symbol=GRB2
node SOS1 protein @cytoplasm "SOS1" symbol=SOS1
node KRAS gtpase @cytoplasm "KRAS-GTP" symbol=KRAS note=membrane-anchored
node BRAF kinase @cytoplasm "BRAF" symbol=BRAF
node MEK kinase @cytoplasm "MEK1/2" note=MAP2K1/MAP2K2
node TRAMETINIB drug @cytoplasm "Trametinib"
node ERK kinase @cytoplasm "ERK1/2" note=MAPK3/MAPK1
node ERK_N kinase @nucleus "ERK1/2" note=MAPK3/MAPK1
node ELK1 tf @nucleus "ELK1" symbol=ELK1
node FOS gene @nucleus "FOS" symbol=FOS
node PROLIF process @outcome "Proliferation"
EGF -> EGFR "binding, dimerization" [PMID:20602996]
EGFR -> GRB2 "pTyr recruitment" [PMID:20602996]
GRB2 -- SOS1 [PMID:20602996]
SOS1 -> KRAS "GDP→GTP exchange" [PMID:32576977]
KRAS -> BRAF [PMID:32576977]
BRAF -p> MEK [PMID:32576977]
MEK -p> ERK [PMID:32576977]
ERK => ERK_N [PMID:32576977]
ERK_N -p> ELK1 [PMID:32576977]
ELK1 -t> FOS [PMID:32576977]
FOS ..> PROLIF [PMID:32576977]
GEFITINIB -| EGFR [PMID:15118073]
TRAMETINIB -| MEK [PMID:22663011]`,
    },
    {
      id: 'pi3k-akt-mtor',
      name: 'PI3K → AKT → mTORC1',
      category: 'Signalling',
      dsl: `title: PI3K–AKT–mTORC1 signalling
type: pathway
species: human
journal: nature-double
description: Class I PI3K generates PIP3, recruiting PDK1 and AKT; AKT inhibits the TSC complex, relieving RHEB inhibition and activating mTORC1, which phosphorylates S6K1 and 4E-BP1.
node GF ligand @extracellular "Growth factor"
node RTK receptor @membrane "RTK"
node PIP3 molecule @membrane "PIP3"
node PI3K kinase @cytoplasm "PI3Kα" symbol=PIK3CA
node ALPELISIB drug @cytoplasm "Alpelisib"
node PTEN enzyme @cytoplasm "PTEN" symbol=PTEN
node PDK1 kinase @cytoplasm "PDK1" symbol=PDPK1
node MTORC2 complex @cytoplasm "mTORC2"
node AKT kinase @cytoplasm "AKT" note=AKT1-3
node TSC complex @cytoplasm "TSC1/TSC2"
node RHEB gtpase @cytoplasm "RHEB" symbol=RHEB
node MTORC1 complex @cytoplasm "mTORC1"
node EVEROLIMUS drug @cytoplasm "Everolimus"
node S6K1 kinase @cytoplasm "S6K1" symbol=RPS6KB1
node EBP1 protein @cytoplasm "4E-BP1" symbol=EIF4EBP1
node EIF4E protein @cytoplasm "eIF4E" symbol=EIF4E
node GROWTH process @outcome "Protein synthesis & cell growth"
GF -> RTK [PMID:28431241]
RTK -> PI3K [PMID:28431241]
PI3K -c> PIP3 "PIP2 → PIP3" [PMID:28431241]
PTEN -| PIP3 "PIP3 → PIP2" [PMID:28431241]
PIP3 -> PDK1 "recruits" [PMID:28431241]
PIP3 -> AKT "recruits" [PMID:28431241]
PDK1 -p> AKT "T308" [PMID:28431241]
MTORC2 -p> AKT "S473" [PMID:28431241]
AKT -| TSC [PMID:28431241]
TSC -| RHEB "GAP activity" [PMID:28283069]
RHEB -> MTORC1 [PMID:28283069]
MTORC1 -p> S6K1 [PMID:28283069]
MTORC1 -| EBP1 "phosphorylation" [PMID:28283069]
EBP1 -| EIF4E [PMID:28283069]
S6K1 ..> GROWTH [PMID:28283069]
EIF4E ..> GROWTH [PMID:28283069]
ALPELISIB -| PI3K [PMID:31091374]
EVEROLIMUS -| MTORC1 [PMID:28283069]`,
    },
    {
      id: 'wnt-catenin',
      name: 'Canonical WNT / β-catenin (pathway ON)',
      category: 'Signalling',
      dsl: `title: Canonical WNT/β-catenin signalling (WNT-on state)
type: pathway
species: human
journal: nature-double
description: WNT engagement of FZD and LRP5/6 recruits DVL and inhibits the destruction complex, allowing β-catenin to accumulate, enter the nucleus and co-activate TCF/LEF target genes.
node WNT ligand @extracellular "WNT3A" symbol=WNT3A
node FZD receptor @membrane "FZD"
node LRP receptor @membrane "LRP5/6"
node DVL protein @cytoplasm "DVL"
node DC complex @cytoplasm "Destruction complex" note=AXIN1,_APC,_GSK3β,_CK1α
node BCAT protein @cytoplasm "β-catenin" symbol=CTNNB1
node BCAT_N protein @nucleus "β-catenin" symbol=CTNNB1
node TCF tf @nucleus "TCF/LEF"
node AXIN2 gene @nucleus "AXIN2" symbol=AXIN2
node MYC gene @nucleus "MYC" symbol=MYC
WNT -- FZD [PMID:28575679]
WNT -- LRP [PMID:28575679]
FZD -> DVL [PMID:28575679]
DVL -| DC [PMID:28575679]
LRP -| DC [PMID:28575679]
DC -| BCAT "phosphorylation-dependent degradation" [PMID:28575679]
BCAT => BCAT_N [PMID:28575679]
BCAT_N -- TCF [PMID:28575679]
TCF -t> AXIN2 [PMID:28575679]
TCF -t> MYC [PMID:28575679]`,
    },
    {
      id: 'intrinsic-apoptosis',
      name: 'Intrinsic (mitochondrial) apoptosis & BCL-2',
      category: 'Cell death',
      dsl: `title: Intrinsic apoptosis regulated by BCL-2 family proteins
type: pathway
species: human
journal: nature-double
description: Stress-induced BH3-only proteins neutralise BCL-2 and activate BAX/BAK, causing mitochondrial outer-membrane permeabilization, cytochrome c release, apoptosome formation and caspase activation.
node STRESS stimulus @cytoplasm "Cellular stress"
node BH3 protein @cytoplasm "BIM / PUMA" note=BH3-only_proteins
node VENETOCLAX drug @cytoplasm "Venetoclax"
node BCL2 protein @mitochondrion "BCL-2" symbol=BCL2
node BAX protein @mitochondrion "BAX/BAK"
node CYCS_M protein @mitochondrion "Cytochrome c" symbol=CYCS
node CYCS_C protein @cytoplasm "Cytochrome c" symbol=CYCS
node APAF1 protein @cytoplasm "APAF1" symbol=APAF1
node CASP9 enzyme @cytoplasm "Caspase-9" symbol=CASP9
node CASP3 enzyme @cytoplasm "Caspase-3/7"
node APOP process @outcome "Apoptosis"
STRESS -> BH3 [PMID:30655609]
BH3 -| BCL2 [PMID:30655609]
BH3 -> BAX "direct activation" [PMID:30655609]
BCL2 -| BAX [PMID:30655609]
VENETOCLAX -| BCL2 [PMID:23291630]
BAX -> CYCS_M "MOMP" [PMID:30655609]
CYCS_M => CYCS_C "release" [PMID:30655609]
CYCS_C -- APAF1 "apoptosome" [PMID:30655609]
APAF1 -> CASP9 [PMID:30655609]
CASP9 -> CASP3 "cleavage" [PMID:30655609]
CASP3 ..> APOP [PMID:30655609]`,
    },
    {
      id: 'p53-mdm2',
      name: 'p53–MDM2 DNA-damage response',
      category: 'Cell cycle & DNA damage',
      dsl: `title: p53–MDM2 feedback in the DNA-damage response
type: pathway
species: human
journal: nature-1.5
description: DNA damage activates ATM, which phosphorylates and stabilises p53; p53 induces CDKN1A, BBC3 and its own negative regulator MDM2, an E3 ligase that ubiquitinates p53.
compartments: nucleus, outcome
node DNA_DAMAGE stimulus @nucleus "DNA damage"
node ATM kinase @nucleus "ATM" symbol=ATM
node TP53 tf @nucleus "p53" symbol=TP53
node MDM2 enzyme @nucleus "MDM2" symbol=MDM2
node NUTLIN drug @nucleus "Nutlin-3a"
node MDM2_G gene @nucleus "MDM2" symbol=MDM2
node CDKN1A gene @nucleus "CDKN1A" symbol=CDKN1A note=p21
node BBC3 gene @nucleus "BBC3" symbol=BBC3 note=PUMA
node ARREST process @outcome "Cell-cycle arrest"
node APOP process @outcome "Apoptosis"
DNA_DAMAGE -> ATM [PMID:28886379]
ATM -p> TP53 "Ser15" [PMID:28886379]
MDM2 -u> TP53 [PMID:28886379]
TP53 -t> MDM2_G [PMID:28886379]
MDM2_G ..> MDM2 "expression" [PMID:28886379]
TP53 -t> CDKN1A [PMID:28886379]
TP53 -t> BBC3 [PMID:28886379]
CDKN1A ..> ARREST [PMID:28886379]
BBC3 ..> APOP [PMID:28886379]
NUTLIN -| MDM2 [PMID:14704432]`,
    },
    {
      id: 'cgas-sting',
      name: 'cGAS–STING innate DNA sensing',
      category: 'Immunology',
      dsl: `title: cGAS–STING cytosolic DNA sensing
type: pathway
species: human
journal: nature-double
description: Cytosolic dsDNA activates cGAS to synthesise 2′3′-cGAMP, which activates ER-resident STING; STING recruits TBK1, which phosphorylates IRF3 to drive type I interferon transcription.
node DNA molecule @cytoplasm "Cytosolic dsDNA"
node CGAS enzyme @cytoplasm "cGAS" symbol=CGAS
node CGAMP molecule @cytoplasm "2′3′-cGAMP"
node STING protein @er "STING" symbol=STING1
node TBK1 kinase @cytoplasm "TBK1" symbol=TBK1
node IRF3 tf @cytoplasm "IRF3" symbol=IRF3
node IRF3_N tf @nucleus "IRF3" symbol=IRF3
node IFNB1 gene @nucleus "IFNB1" symbol=IFNB1
node IFN process @outcome "Type I interferon response"
DNA -- CGAS [PMID:32424334]
CGAS -c> CGAMP "ATP + GTP" [PMID:32424334]
CGAMP -> STING [PMID:32424334]
STING -> TBK1 "recruits" [PMID:32424334]
TBK1 -p> IRF3 [PMID:32424334]
IRF3 => IRF3_N "dimer" [PMID:32424334]
IRF3_N -t> IFNB1 [PMID:32424334]
IFNB1 ..> IFN [PMID:32424334]`,
    },
    {
      id: 'protac',
      name: 'PROTAC-mediated targeted protein degradation',
      category: 'Drug mechanism',
      dsl: `title: PROTAC-mediated targeted protein degradation
type: pathway
species: human
journal: nature-1.5
description: A heterobifunctional PROTAC binds the protein of interest and an E3 ubiquitin ligase, forming a ternary complex that polyubiquitinates the target for proteasomal degradation.
compartments: cytoplasm, outcome
node PROTAC drug @cytoplasm "PROTAC"
node POI protein @cytoplasm "Protein of interest"
node E3 complex @cytoplasm "E3 ligase (CRBN or VHL)"
node PROT complex @cytoplasm "26S proteasome"
node DEG process @outcome "Target degradation"
PROTAC -- POI "warhead" [PMID:35042991]
PROTAC -- E3 "E3 ligand" [PMID:35042991]
E3 -u> POI "ternary complex" [PMID:35042991]
POI -> PROT "poly-Ub recognition" [PMID:35042991]
PROT ..> DEG [PMID:35042991]`,
    },
    {
      id: 'western-blot',
      name: 'Western blot workflow',
      category: 'Workflow',
      dsl: `title: Western blot workflow
type: workflow
journal: nature-double
node LYSATE sample "Cell lysate"
node BCA step "Protein quantification (BCA)"
node SDS step "SDS-PAGE"
node TRANSFER step "Transfer to membrane"
node BLOCK step "Blocking"
node PRIMARY step "Primary antibody"
node SECONDARY step "Secondary antibody"
node IMAGE instrument "Imaging (ECL / near-IR)"
node QUANT data "Densitometry & normalization"
LYSATE -> BCA
BCA -> SDS
SDS -> TRANSFER [PMID:388439]
TRANSFER -> BLOCK [PMID:388439]
BLOCK -> PRIMARY
PRIMARY -> SECONDARY
SECONDARY -> IMAGE
IMAGE -> QUANT`,
    },
    {
      id: 'scrnaseq',
      name: 'Droplet single-cell RNA-seq workflow',
      category: 'Workflow',
      dsl: `title: Droplet-based single-cell RNA-seq workflow
type: workflow
journal: nature-double
node TISSUE sample "Tissue / tumour sample"
node DISSOC step "Single-cell dissociation"
node QC step "Viability QC & counting"
node DROPLET instrument "Droplet encapsulation"
node LIB step "Barcoded RT & library prep"
node SEQ instrument "Sequencing"
node ALIGN data "Alignment & UMI counting"
node CLUSTER data "QC, normalization, clustering"
node ANNOT data "Cell-type annotation & DE"
TISSUE -> DISSOC
DISSOC -> QC
QC -> DROPLET [PMID:28091601]
DROPLET -> LIB [PMID:28091601]
LIB -> SEQ
SEQ -> ALIGN [PMID:28091601]
ALIGN -> CLUSTER [PMID:31217225]
CLUSTER -> ANNOT [PMID:31217225]`,
    },
  ];

  const PRESETS = RAW.map((p) => Object.assign({}, p, { dsl: p.dsl + '\n' + refsFor(p.dsl) + '\n' }));

  const api = { PRESETS, REFS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.PathwayForge = root.PathwayForge || {};
    root.PathwayForge.Presets = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
