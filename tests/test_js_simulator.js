const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  Simulator,
  parseTimeToMinutes,
  addActiveMinutes,
  getActiveOpeningMinutes,
  getActiveMinutesBetween,
  getActiveIntervalsBetween
} = require('../js/simulator.js');
const { Optimizer } = require('../js/optimizer.js');
const { defaultConfig, ConfigManager } = require('../js/config.js');
const { IdealMixOptimizer } = require('../js/idealmix.js');

console.log('--- TEST 1: defaultConfig & ConfigManager ---');
assert.strictEqual(defaultConfig.postes[0].capaciteTampon, null);
assert.strictEqual(defaultConfig.postes[1].capaciteTampon, null);

// Test ConfigManager addPoste & updatePoste en mémoire (sans localStorage)
const fakeLS = {};
global.localStorage = {
  getItem: (k) => fakeLS[k] || null,
  setItem: (k, v) => { fakeLS[k] = v; },
};
global.fetch = async () => ({ ok: false }); // offline fallback

const cm = new ConfigManager();
const pNew = cm.addPoste("Poste Test", 2, "06:00", "18:00", 3);
assert.strictEqual(pNew.capaciteTampon, 3);
assert.strictEqual(pNew.nom, "Poste Test");

const pUpdated = cm.updatePoste(pNew.id, "Poste Test Renommé", 2, "06:00", "18:00", null);
assert.strictEqual(pUpdated.capaciteTampon, null);
assert.strictEqual(pUpdated.nom, "Poste Test Renommé");

const pUpdated2 = cm.updatePoste(pNew.id, "Poste Test Renommé", 2, "06:00", "18:00", "5");
assert.strictEqual(pUpdated2.capaciteTampon, 5);

const pUpdated3 = cm.updatePoste(pNew.id, "Poste Test Renommé", 2, "06:00", "18:00", "");
assert.strictEqual(pUpdated3.capaciteTampon, null);

console.log('ConfigManager tests PASSED !');

console.log('--- TEST 2: test_simulator_blocking_with_zero_buffer ---');
const sim = new Simulator();
const postesZero = [
  { id: "p1", nom: "Poste 1", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" },
  { id: "p2", nom: "Poste 2", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" }
];
const consistancesZero = [
  {
    id: "c1",
    nom: "C1",
    operations: [
      { id: "o1", posteId: "p1", nom: "Op1", duree: 10, delai: 0 },
      { id: "o2", posteId: "p2", nom: "Op2", duree: 50, delai: 0 }
    ]
  }
];
const essieuxZero = [
  { id: "e1", nom: "E1", consistanceId: "c1" },
  { id: "e2", nom: "E2", consistanceId: "c1" }
];

const resZero = sim.simulate(essieuxZero, postesZero, consistancesZero);
const taskE2P1 = resZero.tasks.find(t => t.essieuxId === "e2" && t.posteId === "p1");
assert(taskE2P1, "task_e2_p1 must exist");
assert.strictEqual(taskE2P1.end, 20);
assert.strictEqual(taskE2P1.departure, 60);
assert.strictEqual(taskE2P1.blocage, 40);
assert.strictEqual(resZero.makespan, 110);
assert.strictEqual(resZero.stats.totalBlocage, 40);
assert.strictEqual(resZero.stats.avgBlocage, 20);
assert.strictEqual(resZero.stats.occupationByPoste.p1.dureeBlocage, 40);
assert.strictEqual(resZero.stats.occupationByPoste.p1.tauxBlocage, Math.round((40 / 110) * 100));

console.log('test_simulator_blocking_with_zero_buffer PASSED !');

console.log('--- TEST 3: test_simulator_with_finite_buffer ---');
const postesFinite = [
  { id: "p1", nom: "Poste 1", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" },
  { id: "p2", nom: "Poste 2", emplacements: 1, capaciteTampon: 1, openStart: "00:00", openEnd: "23:59" }
];
const essieuxFinite = [
  { id: "e1", nom: "E1", consistanceId: "c1" },
  { id: "e2", nom: "E2", consistanceId: "c1" },
  { id: "e3", nom: "E3", consistanceId: "c1" }
];
const resFinite = sim.simulate(essieuxFinite, postesFinite, consistancesZero);

const tE2P1 = resFinite.tasks.find(t => t.essieuxId === "e2" && t.posteId === "p1");
assert.strictEqual(tE2P1.departure, 20);
assert.strictEqual(tE2P1.blocage, 0);

const tE2P2 = resFinite.tasks.find(t => t.essieuxId === "e2" && t.posteId === "p2");
assert.strictEqual(tE2P2.attenteTampon, 40);
assert.strictEqual(tE2P2.start, 60);

const tE3P1 = resFinite.tasks.find(t => t.essieuxId === "e3" && t.posteId === "p1");
assert.strictEqual(tE3P1.end, 30);
assert.strictEqual(tE3P1.departure, 60);
assert.strictEqual(tE3P1.blocage, 30);

const tE3P2 = resFinite.tasks.find(t => t.essieuxId === "e3" && t.posteId === "p2");
assert.strictEqual(tE3P2.attenteTampon, 50);
assert.strictEqual(tE3P2.start, 110);

assert.strictEqual(resFinite.makespan, 160);
assert.strictEqual(resFinite.stats.totalBlocage, 30);

console.log('test_simulator_with_finite_buffer PASSED !');

console.log('--- TEST 4: test_retrocompatibilite_tampon_none ---');
const postesNone = [
  { id: "p1", nom: "Poste 1", emplacements: 1, openStart: "00:00", openEnd: "23:59" },
  { id: "p2", nom: "Poste 2", emplacements: 1, openStart: "00:00", openEnd: "23:59" }
];
const resNone = sim.simulate(essieuxZero, postesNone, consistancesZero);
const tE2P1None = resNone.tasks.find(t => t.essieuxId === "e2" && t.posteId === "p1");
assert.strictEqual(tE2P1None.end, 20);
assert.strictEqual(tE2P1None.departure, 20);
assert.strictEqual(tE2P1None.blocage, 0);
assert.strictEqual(resNone.stats.totalBlocage, 0);

console.log('test_retrocompatibilite_tampon_none PASSED !');

console.log('--- TEST 5: test_optimizer_avoids_blocking ---');
const opt = new Optimizer(sim);
const postesOpt = [
  { id: "p1", nom: "P1", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" },
  { id: "p2", nom: "P2", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" }
];
const consistancesOpt = [
  {
    id: "c_slow_fast",
    nom: "SlowFast",
    operations: [
      { id: "o1", posteId: "p1", nom: "O1", duree: 50, delai: 0 },
      { id: "o2", posteId: "p2", nom: "O2", duree: 10, delai: 0 }
    ]
  },
  {
    id: "c_fast_slow",
    nom: "FastSlow",
    operations: [
      { id: "o3", posteId: "p1", nom: "O3", duree: 10, delai: 0 },
      { id: "o4", posteId: "p2", nom: "O4", duree: 50, delai: 0 }
    ]
  }
];
const essieuxOpt = [
  { id: "e1", nom: "FastSlow", consistanceId: "c_fast_slow" },
  { id: "e2", nom: "SlowFast", consistanceId: "c_slow_fast" }
];

const resOptExh = opt.optimize("exhaustive", essieuxOpt, postesOpt, consistancesOpt);
assert(resOptExh.makespan <= 110, `Makespan should be <= 110, got ${resOptExh.makespan}`);

const resOptNeh = opt.optimize("neh", essieuxOpt, postesOpt, consistancesOpt);
assert(resOptNeh.makespan <= 120, `NEH makespan: ${resOptNeh.makespan}`);

console.log('test_optimizer_avoids_blocking PASSED !');

console.log('--- TEST 6: test_opening_hours_capacity ---');
assert.strictEqual(getActiveOpeningMinutes(1440, "00:00", "23:59"), 1440);
assert.strictEqual(getActiveOpeningMinutes(360, "06:00", "13:15"), 0);
assert.strictEqual(getActiveOpeningMinutes(400, "06:00", "13:15"), 40);
assert.strictEqual(getActiveOpeningMinutes(795, "06:00", "13:15"), 435);
assert.strictEqual(getActiveOpeningMinutes(1440, "06:00", "13:15"), 435);
assert.strictEqual(getActiveOpeningMinutes(5 * 1440, "06:00", "13:15"), 2175);

const postesOpen = [
  { id: "p_remontage", nom: "Remontage", emplacements: 1, openStart: "06:00", openEnd: "13:15" }
];
const consistancesOpen = [
  {
    id: "c1",
    nom: "IS1",
    operations: [
      { id: "op1", posteId: "p_remontage", nom: "Remontage", duree: 435, delai: 0 }
    ]
  }
];
const essieuxOpen = [{ id: "e1", nom: "E1", consistanceId: "c1" }];
const resOpen = sim.simulate(essieuxOpen, postesOpen, consistancesOpen);
assert.strictEqual(resOpen.makespan, 795);
assert.strictEqual(resOpen.stats.occupationByPoste.p_remontage.dureeUsinage, 435);
assert.strictEqual(resOpen.stats.occupationByPoste.p_remontage.capaciteMinutes, 435);
assert.strictEqual(resOpen.stats.occupationByPoste.p_remontage.taux, 100);
console.log('test_opening_hours_capacity PASSED !');

console.log('--- TEST 7: IdealMixOptimizer all horizons 100% saturation ---');
global.simulator = sim;
const idealOpt = new IdealMixOptimizer();
const realCfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
const c1Id = realCfg.consistances[0].id;
const c2Id = realCfg.consistances[1].id;

const expectedHorizons = [
  [1, 1, 18, 14, 4],
  [3, 3, 74, 57, 17],
  [5, 5, 131, 102, 29],
  [10, 10, 276, 214, 62],
  ['auto', 1, 18, 14, 4]
];

for (const [hDays, expDay, expTotal, expQ1, expQ2] of expectedHorizons) {
  const r = idealOpt.calculate(realCfg.consistances, realCfg.postes, {}, hDays);
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.total, expTotal, `Expected total ${expTotal} for horizon ${hDays}, got ${r.total}`);
  assert.strictEqual(r.mix[c1Id], expQ1);
  assert.strictEqual(r.mix[c2Id], expQ2);
  assert.strictEqual(r.endDay, expDay, `Expected endDay ${expDay} for horizon ${hDays}, got ${r.endDay}`);
  const targetEnd = (expDay - 1) * 1440 + 795;
  assert(r.endMinutes <= targetEnd, `Expected endMinutes <= ${targetEnd}, got ${r.endMinutes}`);
  const seq = idealOpt.generateSampleFromMix(r.mix, realCfg.consistances, realCfg.postes);
  const nehRes = opt.optimize('neh', seq, realCfg.postes, realCfg.consistances);
  assert(nehRes.makespan <= targetEnd, `Expected NEH makespan <= ${targetEnd}, got ${nehRes.makespan}`);
  assert.strictEqual(r.bottleneckPosteId, 'p_1781079461731_dxw3q');
  assert(r.bottleneckPercent >= 96.0, `Expected bottleneckPercent >= 96.0, got ${r.bottleneckPercent}`);
  assert(r.postesLoad['p_1781079461731_dxw3q'].percent >= 96.0, `Expected Reprofilage percent >= 96.0, got ${r.postesLoad['p_1781079461731_dxw3q'].percent}`);
}
console.log('test_idealmix_all_horizons PASSED !');

console.log('--- TEST 8: test_blocking_excludes_closed_night_hours ---');
// Blocage de J1 15:00 (900) à J2 07:00 (1860) sur un poste ouvert de 06:00 (360) à 21:15 (1275)
// Doit compter (21:15 - 15:00) + (07:00 - 06:00) = 375 + 60 = 435 min (et non 960 min)
assert.strictEqual(getActiveMinutesBetween(900, 1860, 360, 1275), 435);
assert.deepStrictEqual(getActiveIntervalsBetween(900, 1860, 360, 1275), [[900, 1275], [1800, 1860]]);

const postesNight = [
  { id: "p1", nom: "Démontage", emplacements: 1, capaciteTampon: 0, openStart: "06:00", openEnd: "21:15" },
  { id: "p2", nom: "Remontage", emplacements: 1, capaciteTampon: 0, openStart: "06:00", openEnd: "13:15" }
];
const consistancesNight = [
  {
    id: "c_long_p2",
    nom: "LongP2",
    operations: [
      { id: "o1", posteId: "p1", nom: "Op1", duree: 15, delai: 0 },
      { id: "o2", posteId: "p2", nom: "Op2", duree: 480, delai: 0 }
    ]
  },
  {
    id: "c_blocked",
    nom: "BlockedAxle",
    operations: [
      { id: "o3", posteId: "p1", nom: "Op1", duree: 60, delai: 0 },
      { id: "o4", posteId: "p2", nom: "Op2", duree: 30, delai: 0 }
    ]
  }
];
const essieuxNight = [
  { id: "e1", nom: "E1", consistanceId: "c_long_p2", arrivalTime: 360 },
  { id: "e2", nom: "E2", consistanceId: "c_blocked", arrivalTime: 840 }
];
const resNight = sim.simulate(essieuxNight, postesNight, consistancesNight);
const taskNightE2P1 = resNight.tasks.find(t => t.essieuxId === "e2" && t.posteId === "p1");
assert(taskNightE2P1, "taskNightE2P1 must exist");
assert.strictEqual(taskNightE2P1.start, 840);
assert.strictEqual(taskNightE2P1.end, 900);
assert.strictEqual(taskNightE2P1.departure, 1860);
assert.strictEqual(taskNightE2P1.blocage, 435);
assert.deepStrictEqual(taskNightE2P1.blocageSegments, [[900, 1275], [1800, 1860]]);
assert.strictEqual(resNight.stats.totalBlocage, 435);
assert.strictEqual(resNight.stats.occupationByPoste.p1.dureeBlocage, 435);
console.log('test_blocking_excludes_closed_night_hours PASSED !');

console.log('--- TEST 9: GanttRenderer segment helpers ---');
const { GanttRenderer } = require('../js/gantt.js');
const ganttProto = GanttRenderer.prototype;
assert.deepStrictEqual(
  ganttProto._getActiveSegments(900, 1860, 360, 1275),
  [[900, 1275], [1800, 1860]]
);
assert.deepStrictEqual(
  ganttProto._getClosedSegments(1440, 360, 795),
  [[0, 360], [795, 1440]]
);
console.log('GanttRenderer segment helpers PASSED !');

console.log('ALL JS TESTS PASSED SUCCESSFULLY !');
