const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Simulator } = require('../js/simulator.js');
const { Optimizer } = require('../js/optimizer.js');
const { IdealMixOptimizer } = require('../js/idealmix.js');
const { SteadyStatePlanner } = require('../js/steadystate.js');

const configPath = path.join(__dirname, '..', 'config.json');
const workshopConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

console.log('=== TEST SUITE: JS IdealMix Steady State & Heijunka ===');

// 1. Test buildHeijunkaSequence
console.log('--- TEST 1: buildHeijunkaSequence spacing & attributes ---');
const idealOpt = new IdealMixOptimizer();
const consistances = workshopConfig.consistances;
const postes = workshopConfig.postes;
const is1Id = consistances[0].id;
const is2Id = consistances[1].id;

// Cas 1 : 12 IS1 et 4 IS2 (Total 16, ratio 3:1)
const seq12_4 = idealOpt.buildHeijunkaSequence({ [is1Id]: 12, [is2Id]: 4 }, consistances, postes);
assert.strictEqual(seq12_4.length, 16);
seq12_4.forEach((ax, i) => {
  assert(ax.id, `ax ${i} missing id`);
  assert(ax.nom, `ax ${i} missing nom`);
  assert(ax.consistanceId === is1Id || ax.consistanceId === is2Id);
  assert.strictEqual(typeof ax.arrivalTime, 'number');
});

const is2Idx12_4 = seq12_4.map((ax, idx) => ax.consistanceId === is2Id ? idx : -1).filter(idx => idx !== -1);
assert.strictEqual(is2Idx12_4.length, 4);
for (let k = 0; k < is2Idx12_4.length - 1; k++) {
  assert(is2Idx12_4[k + 1] - is2Idx12_4[k] > 1, 'Les essieux IS2 ne doivent pas être consécutifs');
  assert.strictEqual(is2Idx12_4[k + 1] - is2Idx12_4[k], 4, 'Espacement uniforme de 4');
}

// Cas 2 : 11 IS1 et 5 IS2 (Total 16, ratio 2.2:1)
const seq11_5 = idealOpt.buildHeijunkaSequence({ [is1Id]: 11, [is2Id]: 5 }, consistances, postes);
assert.strictEqual(seq11_5.length, 16);
const is2Idx11_5 = seq11_5.map((ax, idx) => ax.consistanceId === is2Id ? idx : -1).filter(idx => idx !== -1);
assert.strictEqual(is2Idx11_5.length, 5);
for (let k = 0; k < is2Idx11_5.length - 1; k++) {
  const diff = is2Idx11_5[k + 1] - is2Idx11_5[k];
  assert(diff >= 3 && diff <= 4, `IS2 spacing should be 3 or 4, got ${diff}`);
}
console.log('buildHeijunkaSequence PASSED !');

// 2. Test computeSteadyStateMix unconstrained
console.log('--- TEST 2: computeSteadyStateMix unconstrained ---');
const resUnconstrained = idealOpt.computeSteadyStateMix(consistances, postes);
assert.strictEqual(resUnconstrained.success, true);
assert(resUnconstrained.total >= 24, `Total volume N must reach >= 24, got ${resUnconstrained.total}`);
assert(resUnconstrained.mix[is1Id] > 0, 'Mix doit inclure IS1');
assert(resUnconstrained.mix[is2Id] > 0, 'Mix doit inclure IS2');

const grenPoste = postes.find(p => p.nom.includes('Grenaillage'));
assert(grenPoste, 'Poste grenaillage présent');
assert(resUnconstrained.rates[grenPoste.id] > 0, 'Grenaillage doit être actif');
assert(resUnconstrained.averageLoad > 0);
assert(resUnconstrained.bottleneckPosteId);
assert(
  resUnconstrained.rates[resUnconstrained.bottleneckPosteId] >= 90.0,
  `Bottleneck rate must reach >= 90%, got ${resUnconstrained.rates[resUnconstrained.bottleneckPosteId]}%`
);
assert.strictEqual(resUnconstrained.stable, true);
assert.strictEqual(resUnconstrained.sequence.length, resUnconstrained.total);
console.log('computeSteadyStateMix unconstrained PASSED !');

// 3. Test computeSteadyStateMix respects 24h capacity
console.log('--- TEST 3: computeSteadyStateMix 24h capacity ---');
for (const [pid, rate] of Object.entries(resUnconstrained.rates)) {
  assert(rate <= 100.0, `Poste ${pid} dépasse 100% (${rate}%)`);
}

// Contraintes minimales
const resConstrained = idealOpt.computeSteadyStateMix(consistances, postes, {
  [is1Id]: { min: 6 },
  [is2Id]: { min: 4 }
});
assert.strictEqual(resConstrained.success, true);
assert(resConstrained.mix[is1Id] >= 6);
assert(resConstrained.mix[is2Id] >= 4);
for (const [pid, rate] of Object.entries(resConstrained.rates)) {
  assert(rate <= 100.0, `Poste ${pid} dépasse 100% (${rate}%)`);
}
console.log('computeSteadyStateMix 24h capacity PASSED !');

// 4. Test computeSteadyStateMix with target ratios
console.log('--- TEST 4: computeSteadyStateMix with target ratios ---');
const res5050 = idealOpt.computeSteadyStateMix(consistances, postes, {}, {
  [is1Id]: 0.5,
  [is2Id]: 0.5
});
assert.strictEqual(res5050.success, true);
const q1 = res5050.mix[is1Id];
const q2 = res5050.mix[is2Id];
assert(q1 > 0 && q2 > 0);
assert(Math.abs(q1 - q2) <= 1, `50/50 mismatch: ${q1} vs ${q2}`);

const res7030 = idealOpt.computeSteadyStateMix(consistances, postes, {}, {
  [is1Id]: 0.7,
  [is2Id]: 0.3
});
assert.strictEqual(res7030.success, true);
assert(res7030.mix[is1Id] > res7030.mix[is2Id]);
const ratioIs1 = res7030.mix[is1Id] / res7030.total;
assert(ratioIs1 >= 0.60 && ratioIs1 <= 0.80, `Ratio IS1 should be near 70%, got ${ratioIs1}`);
console.log('computeSteadyStateMix with target ratios PASSED !');

// 5. Test computeSteadyStateMix infeasible constraints & empty
console.log('--- TEST 5: computeSteadyStateMix infeasible & empty ---');
const resInf = idealOpt.computeSteadyStateMix(consistances, postes, { [is1Id]: { min: 100 } });
assert.strictEqual(resInf.success, false);
assert(resInf.error.includes('dépassent la capacité journalière'));

const resEmpty = idealOpt.computeSteadyStateMix([], []);
assert.strictEqual(resEmpty.success, false);
assert.strictEqual(resEmpty.total, 0);
console.log('computeSteadyStateMix infeasible & empty PASSED !');

// 6. Test SteadyStatePlanner simulateMultiDay continuous stability
console.log('--- TEST 6: SteadyStatePlanner continuous pipeline stability ---');
const ssp = new SteadyStatePlanner();
const multiDayTarget = { [is1Id]: 16, [is2Id]: 6 };
const resMultiDay = ssp.simulateMultiDay(multiDayTarget, 24, postes, consistances, 5, false);

assert.strictEqual(resMultiDay.totalAxlesSimulated, 110);
const hasTasksAfter7200 = resMultiDay.tasks.some(t => t.end > 7200);
assert.strictEqual(hasTasksAfter7200, true, 'Des tâches doivent se terminer après 7200 min');
assert.strictEqual(resMultiDay.isStable, true, 'Le flux continu doit être STABLE');

for (const [pid, pinfo] of Object.entries(resMultiDay.saturationByPoste)) {
  assert(pinfo.saturationRate <= 100, `Poste ${pinfo.nom} saturé à ${pinfo.saturationRate}%`);
  assert.strictEqual(pinfo.isStable, true);
}
console.log('SteadyStatePlanner continuous stability PASSED !');

// 7. Test _optimizeBatchSequenceLocal uses Heijunka
console.log('--- TEST 7: SteadyStatePlanner._optimizeBatchSequenceLocal uses Heijunka ---');
const batchAxles = [];
for (let i = 0; i < 12; i++) {
  batchAxles.push({ id: `is1_${i}`, nom: `IS1-${i}`, consistanceId: is1Id, arrivalTime: 360 });
}
for (let i = 0; i < 4; i++) {
  batchAxles.push({ id: `is2_${i}`, nom: `IS2-${i}`, consistanceId: is2Id, arrivalTime: 360 });
}
const optBatch = ssp._optimizeBatchSequenceLocal(batchAxles, postes, consistances);
assert.strictEqual(optBatch.length, 16);
const is2OptIdx = optBatch.map((ax, idx) => ax.consistanceId === is2Id ? idx : -1).filter(idx => idx !== -1);
assert.strictEqual(is2OptIdx.length, 4);
for (let k = 0; k < is2OptIdx.length - 1; k++) {
  assert(is2OptIdx[k + 1] - is2OptIdx[k] > 1, 'IS2 ne doivent pas être consécutifs');
}
console.log('SteadyStatePlanner._optimizeBatchSequenceLocal Heijunka PASSED !');

// 8. Test IdealMixOptimizer mode branching & SteadyStatePlanner.planify
console.log('--- TEST 8: IdealMixOptimizer mode branching & SteadyStatePlanner.planify ---');
const modeOpt = new IdealMixOptimizer();
assert.strictEqual(modeOpt.mode, 'classic', 'Default mode must be classic');
modeOpt.setMode('steadystate');
assert.strictEqual(modeOpt.mode, 'steadystate', 'Mode must be updated to steadystate');

// Branching via calculate()
const branchedRes = modeOpt.calculate(consistances, postes);
assert(branchedRes.success, 'Branched calculate must succeed');
assert(branchedRes.averageLoad > 0, 'Branched calculate must return steadystate metrics');
assert(modeOpt.lastSteadyStateResult !== null, 'lastSteadyStateResult must be set');

// Branching via computeIdealMix()
const computeRes = modeOpt.computeIdealMix(consistances, postes, {}, 'auto', { mode: 'steadystate' });
assert(computeRes.success, 'computeIdealMix with mode steadystate must succeed');
assert(computeRes.mix[is2Id] > 0, 'Should incorporate IS2 in steadystate');

// SteadyStatePlanner planify method
assert.strictEqual(typeof ssp.planify, 'function', 'planify method must exist on SteadyStatePlanner');
assert.strictEqual(typeof ssp.bindUI, 'function', 'bindUI method must exist on SteadyStatePlanner');
console.log('IdealMixOptimizer mode branching & SteadyStatePlanner.planify PASSED !');

// 9. Test HTML UI Elements presence in index.html
console.log('--- TEST 9: HTML UI Elements in index.html ---');
const htmlContent = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const requiredIds = [
  'btn-mode-classic',
  'btn-mode-steadystate',
  'ideal-mix-ss-arrival',
  'ideal-mix-ss-strategy',
  'ideal-mix-heijunka-container',
  'ideal-mix-heijunka-ribbon',
  'btn-apply-steadystate-mix',
  'btn-ss-calculate-ideal-lot'
];
requiredIds.forEach(id => {
  assert(htmlContent.includes(`id="${id}"`), `index.html must contain element with id="${id}"`);
});
console.log('HTML UI Elements in index.html PASSED !');

// 10. Test JS Syntax validation for all core frontend files
console.log('--- TEST 10: JS Syntax validation (node -c) ---');
const { execSync } = require('child_process');
const jsFiles = ['js/app.js', 'js/idealmix.js', 'js/steadystate.js', 'js/simulator.js', 'js/optimizer.js'];
jsFiles.forEach(file => {
  const filePath = path.join(__dirname, '..', file);
  assert.doesNotThrow(() => {
    execSync(`node -c "${filePath}"`);
  }, `Syntax check failed for ${file}`);
});
console.log('JS Syntax validation (node -c) PASSED !');

// 11. Test SteadyStatePlanner.calculateIdealHours Day 3 extraction & normalization
console.log('--- TEST 11: SteadyStatePlanner.calculateIdealHours Day 3 extraction & normalization ---');
const targetObjDay3 = { [is1Id]: 15, [is2Id]: 14 };
const hoursDay3 = ssp.calculateIdealHours([], postes, consistances, '06:00', true, false, targetObjDay3, 3);
assert(hoursDay3.tasks.length > 0, 'Must have Day 3 tasks');
assert.strictEqual(hoursDay3.day, 3, 'Must report day 3');
assert.strictEqual(hoursDay3.makespan, 1800, 'Makespan for Day 3 must be 1800 (06:00 -> 06:00 clock window)');

// Tasks in clock window [360, 1800], real poste openStart/openEnd kept, no task starting after poste closing
const pById = Object.fromEntries(postes.map(p => [p.id, p]));
const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
for (const t of hoursDay3.tasks) {
  assert(t.start >= 360 && t.start <= 1800, `Task start out of bounds: ${t.start}`);
  assert(t.end >= 360 && t.end <= 1800, `Task end out of bounds: ${t.end}`);
  const p = pById[t.posteId];
  assert.strictEqual(t.openStart, toMin(p.openStart), 'openStart must be real poste opening');
  assert.strictEqual(t.openEnd, toMin(p.openEnd), 'openEnd must be real poste closing');
  if (t.openEnd < 1440) {
    assert(!(t.start >= t.openEnd && t.start < 1440), `Task started after poste closing: ${p.nom} ${t.start}`);
  }
  for (const [bs, be] of (t.blocageSegments || [])) {
    assert(bs >= 360 && bs <= 1800, `Blocage start out of bounds: ${bs}`);
    assert(be >= 360 && be <= 1800, `Blocage end out of bounds: ${be}`);
    assert(be >= bs, `Blocage interval inverted: ${bs} -> ${be}`);
  }
}

// Immediate downstream activity at 06:00 (t=360) on Day 3
const downstreamAtT0 = hoursDay3.tasks.filter(t => t.start === 360 && t.posteId !== 'p1');
assert(downstreamAtT0.length > 0, 'Downstream stations must have immediate active tasks at t=0 (06:00) on Day 3');
console.log(`Day 3 downstream tasks active at t=0: ${downstreamAtT0.length}`);
console.log('SteadyStatePlanner.calculateIdealHours Day 3 extraction PASSED !');

console.log('ALL JS TESTS PASSED SUCCESSFULLY !!!');
