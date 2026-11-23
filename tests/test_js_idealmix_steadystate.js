const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Simulator } = require('../js/simulator.js');
const { Optimizer } = require('../js/optimizer.js');
const { IdealMixOptimizer } = require('../js/idealmix.js');
const { SteadyStatePlanner } = require('../js/steadystate.js');

function runSharedResourceTests() {
  console.log('=== SHARED RESOURCE TESTS: JS IdealMix & SteadyState ===');
  const planner = new IdealMixOptimizer();
  const ssp = new SteadyStatePlanner();

  // 1. computeSharedCapacities (union quotidienne non multipliée par emplacements)
  const postesCap = [
    { id: 'p1', nom: 'Poste 1', emplacements: 2, openStart: '07:00', openEnd: '13:00', ressourcePartagee: 'OpA' },
    { id: 'p2', nom: 'Poste 2', emplacements: 1, openStart: '10:00', openEnd: '15:00', ressourcePartagee: '  OpA  ' },
    { id: 'p3', nom: 'Poste 3', emplacements: 1, openStart: '06:00', openEnd: '14:00', ressourcePartagee: null }
  ];
  const sharedCap = planner.computeSharedCapacities(postesCap, 2);
  assert.deepStrictEqual(Object.keys(sharedCap), ['OpA']);
  assert.strictEqual(sharedCap.OpA.nom, 'OpA');
  assert.deepStrictEqual(sharedCap.OpA.postesIds, ['p1', 'p2']);
  assert.deepStrictEqual(sharedCap.OpA.postesNoms, ['Poste 1', 'Poste 2']);
  assert.strictEqual(sharedCap.OpA.dailyMinutes, 480);
  assert.strictEqual(sharedCap.OpA.totalMinutes, 960.0);
  console.log('SHARED TEST 1 (computeSharedCapacities) PASSED !');

  // 2. computeIdealMix caps total <= 6 and flags bottleneck OpA
  const postes1 = [
    { id: 'p1', nom: 'Poste 1', emplacements: 1, openStart: '07:00', openEnd: '13:00', ressourcePartagee: 'OpA' },
    { id: 'p2', nom: 'Poste 2', emplacements: 1, openStart: '07:00', openEnd: '13:00', ressourcePartagee: 'OpA' }
  ];
  const cons1 = [
    {
      id: 'c1',
      nom: 'IS1',
      operations: [
        { posteId: 'p1', duree: 30, nom: 'Op 1' },
        { posteId: 'p2', duree: 30, nom: 'Op 2' }
      ]
    }
  ];
  const idealRes = planner.computeIdealMix(cons1, postes1, {}, 1);
  assert.strictEqual(idealRes.success, true);
  assert(idealRes.total <= 6, `Total must be <= 6, got ${idealRes.total}`);
  assert.strictEqual(idealRes.total, 6);
  assert(idealRes.ressourcesLoad && idealRes.ressourcesLoad.OpA, 'ressourcesLoad.OpA must exist');
  assert.strictEqual(idealRes.ressourcesLoad.OpA.usedMinutes, 360.0);
  assert.strictEqual(idealRes.ressourcesLoad.OpA.rawCapacityMinutes, 360.0);
  assert.strictEqual(idealRes.ressourcesLoad.OpA.percent, 100.0);
  assert(idealRes.bottleneckNom.includes('OpA'), `bottleneckNom must flag OpA, got ${idealRes.bottleneckNom}`);
  assert.strictEqual(idealRes.bottleneckNom, 'OpA (Poste 1 + Poste 2)');
  assert.strictEqual(idealRes.bottleneckPercent, 100.0);
  assert.strictEqual(idealRes.bottleneckPosteId, 'OpA');

  const idealInf = planner.computeIdealMix(cons1, postes1, { c1: { min: 7 } }, 1);
  assert.strictEqual(idealInf.success, false);
  assert(idealInf.error.includes('OpA'));
  console.log('SHARED TEST 2 (computeIdealMix shared resource cap & bottleneck) PASSED !');

  // 3. SteadyStatePlanner.simulateMultiDay detects saturationByRessource > 100% -> isStable = false
  const postesUnstable = [
    { id: 'p1', nom: 'Poste 1', emplacements: 1, openStart: '07:00', openEnd: '17:00', ressourcePartagee: 'OpA' },
    { id: 'p2', nom: 'Poste 2', emplacements: 1, openStart: '07:00', openEnd: '17:00', ressourcePartagee: 'OpA' }
  ];
  const consUnstable = [
    {
      id: 'c1',
      nom: 'IS1',
      operations: [
        { posteId: 'p1', duree: 60, nom: 'Op 1' },
        { posteId: 'p2', duree: 60, nom: 'Op 2' }
      ]
    }
  ];
  const multiUnstable = ssp.simulateMultiDay({ c1: 6 }, 24, postesUnstable, consUnstable, 3);
  assert.strictEqual(multiUnstable.saturationByPoste.p1.saturationRate, 60);
  assert.strictEqual(multiUnstable.saturationByPoste.p2.saturationRate, 60);
  assert.strictEqual(multiUnstable.saturationByPoste.p1.isStable, true);
  assert.strictEqual(multiUnstable.saturationByPoste.p2.isStable, true);
  assert(multiUnstable.saturationByRessource && multiUnstable.saturationByRessource.OpA, 'saturationByRessource.OpA must exist');
  assert.strictEqual(multiUnstable.saturationByRessource.OpA.saturationRate, 120);
  assert.strictEqual(multiUnstable.saturationByRessource.OpA.isStable, false);
  assert.strictEqual(multiUnstable.isStable, false);
  console.log('SHARED TEST 3 (simulateMultiDay saturationByRessource unstable) PASSED !');

  // 4. computeSteadyStateMix shared resource caps, targetRatios, infeasible & bottleneck
  const ssRes = planner.computeSteadyStateMix(cons1, postes1);
  assert.strictEqual(ssRes.success, true);
  assert.strictEqual(ssRes.total, 6);
  assert.strictEqual(ssRes.stable, true);
  assert(ssRes.ressourcesLoad && ssRes.ressourcesLoad.OpA, 'ssRes.ressourcesLoad.OpA must exist');
  assert.strictEqual(ssRes.ressourcesLoad.OpA.percent, 100.0);
  assert.strictEqual(ssRes.bottleneckPosteId, 'OpA');
  assert.strictEqual(ssRes.bottleneckNom, 'OpA (Poste 1 + Poste 2)');
  assert.strictEqual(ssRes.bottleneckPercent, 100.0);

  const ssInf = planner.computeSteadyStateMix(cons1, postes1, { c1: { min: 7 } });
  assert.strictEqual(ssInf.success, false);
  assert(ssInf.error.includes('OpA'));
  assert(ssInf.error.includes('dépassent la capacité journalière'));

  const cons2Ratio = [
    {
      id: 'c1',
      nom: 'IS1',
      operations: [
        { posteId: 'p1', duree: 20, nom: 'Op 1' },
        { posteId: 'p2', duree: 20, nom: 'Op 2' }
      ]
    },
    {
      id: 'c2',
      nom: 'IS2',
      operations: [
        { posteId: 'p1', duree: 40, nom: 'Op 1' },
        { posteId: 'p2', duree: 40, nom: 'Op 2' }
      ]
    }
  ];
  const ssRatio = planner.computeSteadyStateMix(cons2Ratio, postes1, {}, { c1: 0.5, c2: 0.5 });
  assert.strictEqual(ssRatio.success, true);
  assert.strictEqual(ssRatio.stable, true);
  assert(ssRatio.ressourcesLoad.OpA.usedMinutes <= 360.0);
  assert(Math.abs(ssRatio.mix.c1 - ssRatio.mix.c2) <= 1);
  console.log('SHARED TEST 4 (computeSteadyStateMix shared resource & targetRatios) PASSED !');

  // 5. Python <-> JS Parity check across shared resource scenarios
  const postes2Cons = [
    { id: 'p1', nom: 'Poste 1', emplacements: 1, openStart: '07:00', openEnd: '13:00', ressourcePartagee: 'OpA' },
    { id: 'p2', nom: 'Poste 2', emplacements: 1, openStart: '07:00', openEnd: '13:00', ressourcePartagee: 'OpA' },
    { id: 'p3', nom: 'Poste 3', emplacements: 1, openStart: '07:00', openEnd: '13:00' }
  ];
  const cons2 = [
    {
      id: 'c1',
      nom: 'IS1',
      operations: [
        { posteId: 'p1', duree: 20, nom: 'Op 1' },
        { posteId: 'p2', duree: 20, nom: 'Op 2' }
      ]
    },
    {
      id: 'c2',
      nom: 'IS2',
      operations: [
        { posteId: 'p1', duree: 30, nom: 'Op 1' },
        { posteId: 'p2', duree: 30, nom: 'Op 2' },
        { posteId: 'p3', duree: 40, nom: 'Op 3' }
      ]
    }
  ];
  const pyCode = [
    'import json, sys',
    'from backend.idealmix import IdealMixPlanner',
    'from backend.steadystate import steady_state_planner',
    'payload = json.load(sys.stdin)',
    'p = IdealMixPlanner()',
    'out = {',
    '  "shared_cap": p.compute_shared_capacities(payload["postesCap"], 2),',
    '  "ideal_1": p.compute_ideal_mix(payload["cons1"], payload["postes1"], {}, horizon_days=1),',
    '  "ideal_2": p.compute_ideal_mix(payload["cons2"], payload["postes2Cons"], {}, horizon_days=1),',
    '  "ss_1": p.compute_steady_state_mix(payload["cons1"], payload["postes1"]),',
    '  "ss_2": p.compute_steady_state_mix(payload["cons2"], payload["postes2Cons"]),',
    '  "ss_ratio": p.compute_steady_state_mix(payload["cons2Ratio"], payload["postes1"], target_ratios={"c1": 0.5, "c2": 0.5}),',
    '  "multi_unstable": steady_state_planner.simulate_multi_day({"c1": 6}, 24, payload["postesUnstable"], payload["consUnstable"], sim_days=3),',
    '}',
    'print(json.dumps(out))'
  ].join('\n');

  const pyRaw = execFileSync('python', ['-c', pyCode], {
    input: JSON.stringify({
      postesCap,
      postes1,
      cons1,
      postes2Cons,
      cons2,
      cons2Ratio,
      postesUnstable,
      consUnstable
    }),
    encoding: 'utf8',
    cwd: path.join(__dirname, '..')
  });
  const pyOut = JSON.parse(pyRaw);

  // Parity: computeSharedCapacities
  assert.strictEqual(sharedCap.OpA.dailyMinutes, pyOut.shared_cap.OpA.daily_minutes);
  assert.strictEqual(sharedCap.OpA.totalMinutes, pyOut.shared_cap.OpA.total_minutes);
  assert.deepStrictEqual(sharedCap.OpA.postesIds, pyOut.shared_cap.OpA.postesIds);
  assert.deepStrictEqual(sharedCap.OpA.postesNoms, pyOut.shared_cap.OpA.postesNoms);

  // Parity: computeIdealMix
  const idealRes2 = planner.computeIdealMix(cons2, postes2Cons, {}, 1);
  for (const [jsR, pyR, label] of [[idealRes, pyOut.ideal_1, 'ideal_1'], [idealRes2, pyOut.ideal_2, 'ideal_2']]) {
    assert.strictEqual(jsR.success, pyR.success, `${label}.success`);
    assert.strictEqual(jsR.total, pyR.total, `${label}.total`);
    assert.deepStrictEqual(jsR.mix, pyR.mix, `${label}.mix`);
    assert.strictEqual(jsR.endMinutes, pyR.endMinutes, `${label}.endMinutes`);
    assert.strictEqual(jsR.bottleneckNom, pyR.bottleneckNom, `${label}.bottleneckNom`);
    assert.strictEqual(jsR.bottleneckPosteId, pyR.bottleneckPosteId, `${label}.bottleneckPosteId`);
    assert.strictEqual(jsR.bottleneckPercent, pyR.bottleneckPercent, `${label}.bottleneckPercent`);
    assert.deepStrictEqual(jsR.postesLoad, pyR.postesLoad, `${label}.postesLoad`);
    assert.deepStrictEqual(jsR.ressourcesLoad, pyR.ressourcesLoad, `${label}.ressourcesLoad`);
  }

  // Parity: computeSteadyStateMix
  const ssRes2 = planner.computeSteadyStateMix(cons2, postes2Cons);
  for (const [jsS, pyS, label] of [[ssRes, pyOut.ss_1, 'ss_1'], [ssRes2, pyOut.ss_2, 'ss_2'], [ssRatio, pyOut.ss_ratio, 'ss_ratio']]) {
    assert.strictEqual(jsS.success, pyS.success, `${label}.success`);
    assert.strictEqual(jsS.total, pyS.total, `${label}.total`);
    assert.deepStrictEqual(jsS.mix, pyS.mix, `${label}.mix`);
    assert.deepStrictEqual(jsS.rates, pyS.rates, `${label}.rates`);
    assert.strictEqual(jsS.averageLoad, pyS.averageLoad, `${label}.averageLoad`);
    assert.strictEqual(jsS.bottleneckPosteId, pyS.bottleneckPosteId, `${label}.bottleneckPosteId`);
    assert.strictEqual(jsS.bottleneckNom, pyS.bottleneckNom, `${label}.bottleneckNom`);
    assert.strictEqual(jsS.bottleneckPercent, pyS.bottleneckPercent, `${label}.bottleneckPercent`);
    assert.strictEqual(jsS.stable, pyS.stable, `${label}.stable`);
    assert.deepStrictEqual(jsS.postesLoad, pyS.postesLoad, `${label}.postesLoad`);
    assert.deepStrictEqual(jsS.ressourcesLoad, pyS.ressourcesLoad, `${label}.ressourcesLoad`);
    assert.strictEqual(jsS.makespan, pyS.makespan, `${label}.makespan`);
    assert.strictEqual(jsS.totalBlocage, pyS.totalBlocage, `${label}.totalBlocage`);
  }

  // Parity: simulateMultiDay
  assert.strictEqual(multiUnstable.makespan, pyOut.multi_unstable.makespan);
  assert.strictEqual(multiUnstable.isStable, pyOut.multi_unstable.isStable);
  assert.strictEqual(multiUnstable.totalAxlesSimulated, pyOut.multi_unstable.totalAxlesSimulated);
  assert.deepStrictEqual(multiUnstable.saturationByPoste, pyOut.multi_unstable.saturationByPoste);
  assert.deepStrictEqual(multiUnstable.saturationByRessource, pyOut.multi_unstable.saturationByRessource);
  console.log('SHARED TEST 5 (Python <-> JS parity) PASSED !');

  // 6. Day 3 workSegments normalization with shared resource & J2/J3 + J3/J4 boundaries
  const postesBoundary = [
    { id: 'p1', nom: 'Poste 1', emplacements: 1, openStart: '22:00', openEnd: '24:00', ressourcePartagee: 'OpA' },
    { id: 'p2', nom: 'Poste 2', emplacements: 1, openStart: '00:00', openEnd: '23:50', ressourcePartagee: 'OpA' }
  ];
  const consBoundary = [
    {
      id: 'c1',
      nom: 'IS1',
      operations: [
        { posteId: 'p1', duree: 90, nom: 'Op 1' },
        { posteId: 'p2', duree: 60, nom: 'Op 2' }
      ]
    }
  ];
  const hoursBoundary = ssp.calculateIdealHours([], postesBoundary, consBoundary, '00:00', true, false, { c1: 1 }, 3);
  assert.strictEqual(hoursBoundary.day, 3);
  assert.strictEqual(hoursBoundary.tasks.length, 3);
  for (const t of hoursBoundary.tasks) {
    assert(t.start >= 0 && t.start < t.end && t.end <= 1440, `Task bounds invalid: [${t.start}, ${t.end}]`);
    assert(Array.isArray(t.workSegments) && t.workSegments.length > 0, 'workSegments must be non-empty');
    for (const [ws, we] of t.workSegments) {
      assert(ws >= 0 && ws < we && we <= 1440, `workSegment out of [0, 1440]: [${ws}, ${we}]`);
      assert(ws >= t.start && we <= t.end, `workSegment [${ws}, ${we}] outside [${t.start}, ${t.end}]`);
    }
    const segSum = t.workSegments.reduce((s, seg) => s + (seg[1] - seg[0]), 0);
    assert.strictEqual(t.duree, segSum, `duree ${t.duree} must equal sum(workSegments)=${segSum}`);
  }
  const tJ2J3 = hoursBoundary.tasks.find(t => t.posteId === 'p2' && t.start === 0);
  assert(tJ2J3, 'Must find straddling J2/J3 task');
  assert.strictEqual(tJ2J3.end, 40);
  assert.deepStrictEqual(tJ2J3.workSegments, [[0, 40]]);
  assert.strictEqual(tJ2J3.duree, 40);

  const tJ3J4 = hoursBoundary.tasks.find(t => t.posteId === 'p2' && t.start === 1410);
  assert(tJ3J4, 'Must find straddling J3/J4 task');
  assert.strictEqual(tJ3J4.end, 1440);
  assert.deepStrictEqual(tJ3J4.workSegments, [[1410, 1430]]);
  assert.strictEqual(tJ3J4.duree, 20);

  const postesStd = [
    { id: 'p1', nom: 'Poste 1', emplacements: 1, openStart: '06:00', openEnd: '14:00', ressourcePartagee: 'OpA' },
    { id: 'p2', nom: 'Poste 2', emplacements: 1, openStart: '06:00', openEnd: '18:00', ressourcePartagee: 'OpA' }
  ];
  const consStd = [
    {
      id: 'c1',
      nom: 'IS1',
      operations: [
        { posteId: 'p1', duree: 30, nom: 'Op 1' },
        { posteId: 'p2', duree: 45, nom: 'Op 2' }
      ]
    }
  ];
  const hoursStd = ssp.calculateIdealHours([], postesStd, consStd, '06:00', true, false, { c1: 4 }, 3);
  assert.strictEqual(hoursStd.day, 3);
  assert(hoursStd.tasks.length > 0);
  for (const t of hoursStd.tasks) {
    assert(t.start >= 360 && t.start < t.end && t.end <= 1800);
    assert(Array.isArray(t.workSegments) && t.workSegments.length > 0);
    for (const [ws, we] of t.workSegments) {
      assert(ws >= 360 && ws < we && we <= 1800, `workSegment out of [360, 1800]: [${ws}, ${we}]`);
      assert(ws >= t.start && we <= t.end);
    }
    const segSum = t.workSegments.reduce((s, seg) => s + (seg[1] - seg[0]), 0);
    assert.strictEqual(t.duree, segSum);
  }
  console.log('SHARED TEST 6 (Day 3 workSegments normalization) PASSED !');

  // 7. Remontage tie-breaker must not lower ceiling below true max poste ratio (89.5% vs OpA 89.0%)
  const postesRem = [
    { id: 'p1', nom: 'Poste 1', emplacements: 1, openStart: '06:00', openEnd: '22:40' },
    { id: 'p2', nom: 'Poste 2', emplacements: 1, openStart: '06:00', openEnd: '22:40', ressourcePartagee: 'OpA' },
    { id: 'p3', nom: 'Remontage', emplacements: 1, openStart: '06:00', openEnd: '22:40' },
    { id: 'p4', nom: 'Poste 4', emplacements: 1, openStart: '06:00', openEnd: '22:40', ressourcePartagee: 'OpA' }
  ];
  const consRem = [
    { id: 'c1', nom: 'C1', operations: [{ posteId: 'p1', duree: 895, nom: 'Op 1' }] },
    { id: 'c2', nom: 'C2', operations: [{ posteId: 'p2', duree: 445, nom: 'Op 2' }, { posteId: 'p4', duree: 445, nom: 'Op 4' }] },
    { id: 'c3', nom: 'C3', operations: [{ posteId: 'p3', duree: 886, nom: 'Op 3' }] }
  ];
  const remConstraints = { c1: { min: 1, max: 1 }, c2: { min: 1, max: 1 }, c3: { min: 1, max: 1 } };
  const resRem = planner.computeIdealMix(consRem, postesRem, remConstraints, 1);
  assert.strictEqual(resRem.success, true);
  assert.strictEqual(resRem.postesLoad.p1.percent, 89.5);
  assert.strictEqual(resRem.postesLoad.p3.percent, 88.6);
  assert.strictEqual(resRem.ressourcesLoad.OpA.percent, 89.0);
  assert.notStrictEqual(resRem.bottleneckPosteId, 'OpA', 'OpA at 89.0% must NOT steal bottleneck when p1 is at 89.5%');
  assert.strictEqual(resRem.bottleneckPosteId, 'p3');

  const consRemHigh = [
    consRem[0],
    { id: 'c2', nom: 'C2', operations: [{ posteId: 'p2', duree: 450, nom: 'Op 2' }, { posteId: 'p4', duree: 450, nom: 'Op 4' }] },
    consRem[2]
  ];
  const resRemHigh = planner.computeIdealMix(consRemHigh, postesRem, remConstraints, 1);
  assert.strictEqual(resRemHigh.ressourcesLoad.OpA.percent, 90.0);
  assert.strictEqual(resRemHigh.bottleneckPosteId, 'OpA');

  const pyFixCode = [
    'import json, sys',
    'from backend.idealmix import IdealMixPlanner',
    'from backend.steadystate import steady_state_planner',
    'd = json.load(sys.stdin)',
    'p = IdealMixPlanner()',
    'out = {',
    '  "hb": steady_state_planner.calculate_ideal_hours([], d["postesBoundary"], d["consBoundary"], "00:00", True, False, {"c1": 1}, 3),',
    '  "hs": steady_state_planner.calculate_ideal_hours([], d["postesStd"], d["consStd"], "06:00", True, False, {"c1": 4}, 3),',
    '  "rem": p.compute_ideal_mix(d["consRem"], d["postesRem"], d["remConstraints"], horizon_days=1),',
    '  "rem_high": p.compute_ideal_mix(d["consRemHigh"], d["postesRem"], d["remConstraints"], horizon_days=1),',
    '}',
    'print(json.dumps(out))'
  ].join('\n');
  const pyFixOut = JSON.parse(execFileSync('python', ['-c', pyFixCode], {
    input: JSON.stringify({ postesBoundary, consBoundary, postesStd, consStd, postesRem, consRem, consRemHigh, remConstraints }),
    encoding: 'utf8',
    cwd: path.join(__dirname, '..')
  }));
  const projTasks = list => list.map(t => ({
    posteId: t.posteId, start: t.start, end: t.end, duree: t.duree, workSegments: t.workSegments
  }));
  assert.deepStrictEqual(projTasks(hoursBoundary.tasks), projTasks(pyFixOut.hb.tasks), 'Day 3 boundary tasks parity');
  assert.deepStrictEqual(projTasks(hoursStd.tasks), projTasks(pyFixOut.hs.tasks), 'Day 3 std tasks parity');
  assert.strictEqual(resRem.bottleneckPosteId, pyFixOut.rem.bottleneckPosteId);
  assert.strictEqual(resRem.bottleneckNom, pyFixOut.rem.bottleneckNom);
  assert.strictEqual(resRem.bottleneckPercent, pyFixOut.rem.bottleneckPercent);
  assert.deepStrictEqual(resRem.postesLoad, pyFixOut.rem.postesLoad);
  assert.deepStrictEqual(resRem.ressourcesLoad, pyFixOut.rem.ressourcesLoad);
  assert.strictEqual(resRemHigh.bottleneckPosteId, pyFixOut.rem_high.bottleneckPosteId);
  console.log('SHARED TEST 7 (Remontage tie-breaker & shared resource bottleneck + parity) PASSED !');

  // 8. UI security & hygiene: XSS on mixResult.error, bottleneckPosteId vs ressourcesLoad collision, trim ressourcePartagee
  const vm = require('vm');
  const { GanttRenderer } = require('../js/gantt.js');
  const makeMockEl = () => ({
    innerHTML: '',
    textContent: '',
    style: {},
    disabled: false,
    value: '',
    children: [],
    appendChild(c) { this.children.push(c); return c; },
    querySelectorAll() { return []; },
    addEventListener() {}
  });
  const domMap = {
    'ideal-mix-total-qty': makeMockEl(),
    'ideal-mix-total-sub': makeMockEl(),
    'ideal-mix-period-badge': makeMockEl(),
    'ideal-mix-endtime-badge': makeMockEl(),
    'ideal-mix-endtime-text': makeMockEl(),
    'ideal-mix-breakdown-list': makeMockEl(),
    'ideal-mix-bottleneck-alert': makeMockEl(),
    'ideal-mix-postes-load-list': makeMockEl(),
    'btn-apply-and-simulate-mix': makeMockEl(),
    'btn-apply-steadystate-mix': makeMockEl(),
    'ideal-mix-heijunka-container': makeMockEl(),
    'postes-list': makeMockEl(),
    'ressources-datalist': makeMockEl()
  };
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
  const sandbox = {
    window: {
      addEventListener() {},
      idealMixOptimizer: { mode: 'steadystate', renderHeijunkaRibbon() {} }
    },
    document: {
      getElementById: (id) => domMap[id] || null,
      createElement: () => makeMockEl()
    },
    console,
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(appSrc + '\nthis.__App = App;', sandbox);
  const appInstance = Object.create(sandbox.__App.prototype);

  // 8a. XSS on mixResult.error
  appInstance._renderIdealMixResults({ success: false, error: '<img src=x onerror=alert(1)>' }, [], []);
  assert(!domMap['ideal-mix-breakdown-list'].innerHTML.includes('<img '), 'mixResult.error must be HTML-escaped');
  assert(domMap['ideal-mix-breakdown-list'].innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;'));

  // 8b. Collision bottleneckPosteId === 'p1' when 'p1' is a shared resource key in ressourcesLoad
  const postesCollision = [
    { id: 'p1', nom: 'Poste Un', emplacements: 1 },
    { id: 'p2', nom: 'Poste Deux', emplacements: 1 }
  ];
  appInstance._renderIdealMixResults(
    {
      success: true,
      total: 10,
      mix: {},
      rates: { p1: 50, p2: 50 },
      averageLoad: 50,
      bottleneckPosteId: 'p1',
      bottleneckNom: 'p1 (Poste Un + Poste Deux)',
      bottleneckPercent: 95,
      postesLoad: { p1: { percent: 50, usedMinutes: 100, capacityMinutes: 200, emplacements: 1 }, p2: { percent: 50, usedMinutes: 100, capacityMinutes: 200, emplacements: 1 } },
      ressourcesLoad: { p1: { nom: 'p1', postesNoms: ['Poste Un', 'Poste Deux'], percent: 95, usedMinutes: 190, capacityMinutes: 200 } },
      sequence: []
    },
    [],
    postesCollision
  );
  const alertHtml = domMap['ideal-mix-bottleneck-alert'].innerHTML;
  assert(alertHtml.includes('p1 (Poste Un + Poste Deux)'), `Expected resource bottleneckNom, got: ${alertHtml}`);
  assert(alertHtml.includes('95%'), `Expected resource percent 95%, got: ${alertHtml}`);

  // 8c. Trim ressourcePartagee in App._renderPostes & GanttRenderer._buildRows
  const trimPostes = [
    { id: 'p1', nom: 'P1', emplacements: 1, ressourcePartagee: '  OpA  ' },
    { id: 'p2', nom: 'P2', emplacements: 1, ressourcePartagee: 'OpA' },
    { id: 'p3', nom: 'P3', emplacements: 1, ressourcePartagee: '   ' }
  ];
  appInstance.cfg = { getPostes: () => trimPostes };
  appInstance._bindPostesEvents = () => {};
  appInstance._renderPostes();
  assert(domMap['postes-list'].innerHTML.includes('👤 OpA (2)'), 'groupCounts must count trimmed OpA as 2');
  assert(!domMap['postes-list'].innerHTML.includes('undefined'), 'groupCounts lookup must never produce undefined');

  const ganttRows = GanttRenderer.prototype._buildRows.call({
    postes: trimPostes,
    tasks: [],
    _getPosteOpeningBounds: () => ({ openStart: 0, openEnd: 1440 })
  });
  assert.strictEqual(ganttRows[0].ressourcePartagee, 'OpA');
  assert.strictEqual(ganttRows[0].label, 'P1 (👤 OpA)');
  assert.strictEqual(ganttRows[2].ressourcePartagee, null);
  assert.strictEqual(ganttRows[2].label, 'P3');
  console.log('SHARED TEST 8 (UI XSS, collision & trim hygiene) PASSED !');
}

if (process.argv.includes('--shared')) {
  runSharedResourceTests();
  console.log('ALL SHARED RESOURCE JS TESTS PASSED SUCCESSFULLY !');
  process.exit(0);
}

runSharedResourceTests();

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
