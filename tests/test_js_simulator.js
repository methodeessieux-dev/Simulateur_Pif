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
const pNew = cm.addPoste("Poste Test", 2, "06:00", "18:00", 3, "  Op1  ");
assert.strictEqual(pNew.capaciteTampon, 3);
assert.strictEqual(pNew.nom, "Poste Test");
assert.strictEqual(pNew.ressourcePartagee, "Op1");

const pUpdated = cm.updatePoste(pNew.id, "Poste Test Renommé", 2, "06:00", "18:00", null);
assert.strictEqual(pUpdated.capaciteTampon, null);
assert.strictEqual(pUpdated.nom, "Poste Test Renommé");
assert.strictEqual(pUpdated.ressourcePartagee, "Op1");

const pUpdated2 = cm.updatePoste(pNew.id, "Poste Test Renommé", 2, "06:00", "18:00", "5", "  Op2  ");
assert.strictEqual(pUpdated2.capaciteTampon, 5);
assert.strictEqual(pUpdated2.ressourcePartagee, "Op2");

const pUpdated3 = cm.updatePoste(pNew.id, "Poste Test Renommé", 2, "06:00", "18:00", "", "");
assert.strictEqual(pUpdated3.capaciteTampon, null);
assert.strictEqual(pUpdated3.ressourcePartagee, null);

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
  [3, 3, 67, 52, 15],
  [5, 5, 116, 91, 25],
  [10, 10, 239, 187, 52],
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
  assert(r.bottleneckPercent >= 60.0, `Expected bottleneckPercent >= 60.0, got ${r.bottleneckPercent}`);
  assert(r.postesLoad['p_1781079461731_dxw3q'].percent >= 60.0, `Expected Reprofilage percent >= 60.0, got ${r.postesLoad['p_1781079461731_dxw3q'].percent}`);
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

console.log('--- TEST 10: test_preloads_continue_downstream_and_empty_essieux ---');
const samplePostes = [
  { id: "p1", nom: "Démontage", emplacements: 1, openStart: "06:00", openEnd: "13:15" },
  { id: "p2", nom: "Reprofilage", emplacements: 2, openStart: "06:00", openEnd: "13:15" }
];
const sampleConsistances = [
  {
    id: "c1",
    nom: "IS1",
    couleur: "#3b82f6",
    operations: [
      { id: "op1", posteId: "p1", nom: "Démontage", duree: 10, delai: 0 },
      { id: "op2", posteId: "p2", nom: "Reprofilage", duree: 30, delai: 5 }
    ]
  },
  {
    id: "c2",
    nom: "IS2",
    couleur: "#f500c8",
    operations: [
      { id: "op3", posteId: "p1", nom: "Démontage long", duree: 20, delai: 0 },
      { id: "op4", posteId: "p2", nom: "Reprofilage long", duree: 40, delai: 5 }
    ]
  }
];

// 1. essieux = [] avec préchargé sur p1 -> continue sur p2
const preloadsEmpty = { p1: { c1: 1 } };
const resEmpty = sim.simulate([], samplePostes, sampleConsistances, preloadsEmpty);
assert.strictEqual(resEmpty.tasks.length, 2);
assert.deepStrictEqual(resEmpty.tasks.map(t => t.posteId), ["p1", "p2"]);
assert.strictEqual(resEmpty.makespan, 405); // 06:00 (360) + 10 + 5 + 30
assert.strictEqual(resEmpty.stats.nbEssieux, 1);

// 2. Préchargé combiné avec 2 essieux normaux
const essieuxPre = [
  { id: "e1", nom: "IS1-01", consistanceId: "c1" },
  { id: "e2", nom: "IS2-01", consistanceId: "c2" }
];
const resPre = sim.simulate(essieuxPre, samplePostes, sampleConsistances, { p1: { c1: 1 } });
assert(resPre.makespan > 0);
assert.strictEqual(resPre.tasks.length, 6);
const preloadTasks = resPre.tasks.filter(t => t.isPreload);
assert.strictEqual(preloadTasks.length, 2);
assert.deepStrictEqual(preloadTasks.map(t => t.posteId), ["p1", "p2"]);
assert.strictEqual(preloadTasks[0].essieuxId, preloadTasks[1].essieuxId);
assert(preloadTasks[1].start >= preloadTasks[0].end + 5);
assert.strictEqual(resPre.stats.nbEssieux, 3);
console.log('test_preloads_continue_downstream_and_empty_essieux PASSED !');

console.log('--- TEST 11: test_preloads_downstream_blocking_and_priority ---');
const postesPrio = [
  { id: "p1", nom: "P1", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" },
  { id: "p2", nom: "P2", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" },
  { id: "p3", nom: "P3", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" }
];
const consistancesPrio = [
  {
    id: "c1",
    nom: "C1",
    operations: [
      { id: "o1", posteId: "p1", nom: "O1", duree: 10, delai: 0 },
      { id: "o2", posteId: "p2", nom: "O2", duree: 30, delai: 0 },
      { id: "o3", posteId: "p3", nom: "O3", duree: 20, delai: 0 }
    ]
  }
];
const preloadsPrio = { p2: { c1: 1 }, p1: { c1: 1 } };
const essieuxPrio = [{ id: "e1", nom: "E1", consistanceId: "c1" }];
const resPrio = sim.simulate(essieuxPrio, postesPrio, consistancesPrio, preloadsPrio);

const p2PreTasks = resPrio.tasks.filter(t => t.essieuxId.startsWith("preload_p2_"));
const p1PreTasks = resPrio.tasks.filter(t => t.essieuxId.startsWith("preload_p1_"));
const e1Tasks = resPrio.tasks.filter(t => t.essieuxId === "e1");

assert.deepStrictEqual(p2PreTasks.map(t => t.posteId), ["p2", "p3"]);
assert.strictEqual(p2PreTasks[0].start, 0);
assert.strictEqual(p2PreTasks[0].end, 30);
assert.strictEqual(p2PreTasks[1].start, 30);
assert.strictEqual(p2PreTasks[1].end, 50);

assert.strictEqual(p1PreTasks[0].end, 10);
assert.strictEqual(p1PreTasks[0].departure, 30);
assert.strictEqual(p1PreTasks[0].blocage, 20);
assert.strictEqual(p1PreTasks[1].start, 30);
assert.strictEqual(p1PreTasks[1].end, 60);
assert.strictEqual(p1PreTasks[2].start, 60);
assert.strictEqual(p1PreTasks[2].end, 80);

assert.strictEqual(e1Tasks[0].start, 30);
assert.strictEqual(e1Tasks[0].end, 40);
assert.strictEqual(e1Tasks[0].blocage, 20);
assert.strictEqual(resPrio.stats.nbEssieux, 3);
assert.strictEqual(resPrio.stats.totalBlocage, 40);
assert.strictEqual(resPrio.stats.avgBlocage, Math.round(40 / 3));
console.log('test_preloads_downstream_blocking_and_priority PASSED !');

console.log('--- TEST 12: test_multiple_preloads_finite_and_zero_buffer ---');
const postesBufZero = [
  { id: "p1", nom: "P1", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" },
  { id: "p2", nom: "P2", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" }
];
const postesBufFin = [
  { id: "p1", nom: "P1", emplacements: 1, capaciteTampon: 2, openStart: "00:00", openEnd: "23:59" },
  { id: "p2", nom: "P2", emplacements: 1, capaciteTampon: 2, openStart: "00:00", openEnd: "23:59" }
];
const consistancesBuf = [
  {
    id: "c1",
    nom: "C1",
    operations: [
      { id: "o1", posteId: "p1", nom: "O1", duree: 10, delai: 0 },
      { id: "o2", posteId: "p2", nom: "O2", duree: 15, delai: 0 }
    ]
  }
];
const preloadsBuf = { p1: { c1: 3 } };
const resBufZero = sim.simulate([], postesBufZero, consistancesBuf, preloadsBuf);
assert.strictEqual(resBufZero.tasks.length, 6);
const p1Zero = resBufZero.tasks.filter(t => t.posteId === "p1").sort((a, b) => a.start - b.start);
assert.deepStrictEqual(p1Zero.map(t => t.attenteTampon), [0, 0, 0]);

const resBufFin = sim.simulate([], postesBufFin, consistancesBuf, preloadsBuf);
const p1Fin = resBufFin.tasks.filter(t => t.posteId === "p1").sort((a, b) => a.start - b.start);
assert.deepStrictEqual(p1Fin.map(t => t.attenteTampon), [0, 10, 20]);
assert(resBufFin.stats.avgWait > 0);
console.log('test_multiple_preloads_finite_and_zero_buffer PASSED !');

console.log('--- TEST 13: test_preloads_night_closing_hours ---');
const postesNightPre = [
  { id: "p1", nom: "Démontage", emplacements: 1, capaciteTampon: 0, openStart: "06:00", openEnd: "21:15" },
  { id: "p2", nom: "Remontage", emplacements: 1, capaciteTampon: 0, openStart: "06:00", openEnd: "13:00" }
];
const consistancesNightPre = [
  {
    id: "c_long",
    nom: "Long",
    operations: [
      { id: "o1", posteId: "p1", nom: "O1", duree: 15, delai: 0 },
      { id: "o2", posteId: "p2", nom: "O2", duree: 480, delai: 0 }
    ]
  },
  {
    id: "c_short",
    nom: "Short",
    operations: [
      { id: "o3", posteId: "p1", nom: "O1", duree: 60, delai: 0 },
      { id: "o4", posteId: "p2", nom: "O2", duree: 30, delai: 0 }
    ]
  }
];
const resNightPre = sim.simulate(
  [{ id: "e1", nom: "E1", consistanceId: "c_short", arrivalTime: 840 }],
  postesNightPre,
  consistancesNightPre,
  { p2: { c_long: 1 } }
);
const e1P1 = resNightPre.tasks.find(t => t.essieuxId === "e1" && t.posteId === "p1");
assert(e1P1, "e1P1 must exist");
assert.strictEqual(e1P1.departure, 1860);
assert.strictEqual(e1P1.blocage, 435);
assert.deepStrictEqual(e1P1.blocageSegments, [[900, 1275], [1800, 1860]]);
console.log('test_preloads_night_closing_hours PASSED !');

console.log('--- TEST 14: GanttRenderer _buildRows displays all configured emplacements ---');
const ganttRows = ganttProto._buildRows.call({
  postes: [{ id: 'p_sec', nom: 'Séchage', emplacements: 3, openStart: '06:15', openEnd: '20:30' }],
  tasks: [
    { posteId: 'p_sec', slotIdx: 0, openStart: 375, openEnd: 1230 },
    { posteId: 'p_sec', slotIdx: 1, openStart: 375, openEnd: 1230 }
  ],
  _getPosteOpeningBounds: ganttProto._getPosteOpeningBounds,
  _parseTime: ganttProto._parseTime
});
assert.strictEqual(ganttRows.length, 3);
assert.deepStrictEqual(ganttRows.map(r => r.label), ['Séchage', '↳ Emplac. 2', '↳ Emplac. 3']);
console.log('GanttRenderer _buildRows PASSED !');

console.log('--- TEST 15: test_external_arrival_waiting_outside_no_double_delai ---');
const postesDelai = [
  { id: "p1", nom: "Poste 1", emplacements: 1, capaciteTampon: 0, openStart: "00:00", openEnd: "23:59" }
];
const consistancesDelai = [
  {
    id: "c1",
    nom: "C1",
    operations: [
      { id: "o1", posteId: "p1", nom: "Op1", duree: 10, delai: 5 }
    ]
  }
];
const essieuxDelai = [
  { id: "e1", nom: "E1", consistanceId: "c1", arrivalTime: 0 },
  { id: "e2", nom: "E2", consistanceId: "c1", arrivalTime: 0 }
];
const resDelai = sim.simulate(essieuxDelai, postesDelai, consistancesDelai);
const taskE1Delai = resDelai.tasks.find(t => t.essieuxId === "e1" && t.posteId === "p1");
const taskE2Delai = resDelai.tasks.find(t => t.essieuxId === "e2" && t.posteId === "p1");
assert(taskE1Delai, "taskE1Delai must exist");
assert(taskE2Delai, "taskE2Delai must exist");
assert.strictEqual(taskE1Delai.start, 5);
assert.strictEqual(taskE1Delai.end, 15);
assert.strictEqual(taskE2Delai.start, 15);
assert.strictEqual(taskE2Delai.end, 25);
assert.strictEqual(resDelai.makespan, 25);
console.log('test_external_arrival_waiting_outside_no_double_delai PASSED !');

console.log('ALL JS TESTS PASSED SUCCESSFULLY !');
