const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const {
  Simulator,
  parseTimeToMinutes,
  addActiveMinutes,
  getActiveOpeningMinutes,
  getActiveMinutesBetween,
  getActiveIntervalsBetween,
  computeDailyUnionMinutes,
  getUnionActiveMinutes
} = require('../js/simulator.js');
const { Optimizer } = require('../js/optimizer.js');
const { defaultConfig, ConfigManager } = require('../js/config.js');
const { IdealMixOptimizer } = require('../js/idealmix.js');

function runSharedResourceTests() {
  const sim = new Simulator();

  console.log('--- SHARED TEST 1: two_postes_no_overlap ---');
  {
    const postes = [
      { id: 'p1', nom: 'P1', emplacements: 1, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' },
      { id: 'p2', nom: 'P2', emplacements: 1, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' }
    ];
    const consistances = [
      {
        id: 'c1',
        nom: 'C1',
        operations: [
          { id: 'o1', posteId: 'p1', nom: 'O1', duree: 10, delai: 0 },
          { id: 'o2', posteId: 'p2', nom: 'O2', duree: 15, delai: 0 }
        ]
      }
    ];
    const essieux = [
      { id: 'e1', nom: 'E1', consistanceId: 'c1', arrivalTime: 0 },
      { id: 'e2', nom: 'E2', consistanceId: 'c1', arrivalTime: 0 }
    ];

    const res = sim.simulate(essieux, postes, consistances);
    assert.strictEqual(res.makespan, 50);

    const sortedTasks = res.tasks.slice().sort((a, b) => (a.start - b.start) || (a.end - b.end));
    for (let i = 0; i < sortedTasks.length - 1; i++) {
      assert(sortedTasks[i].end <= sortedTasks[i + 1].start, 'Tasks sharing Op1 must not overlap');
    }

    assert.strictEqual(res.stats.occupationByPoste.p1.ressourcePartagee, 'Op1');
    assert(res.stats.occupationByRessource && res.stats.occupationByRessource.Op1, 'occupationByRessource.Op1 must exist');
    const op1Stats = res.stats.occupationByRessource.Op1;
    assert.strictEqual(op1Stats.nom, 'Op1');
    assert.deepStrictEqual(op1Stats.postes, ['P1', 'P2']);
    assert.strictEqual(op1Stats.dureeUsinage, 50);
    assert.strictEqual(op1Stats.capaciteMinutes, 50);
    assert.strictEqual(op1Stats.taux, 100);
  }
  console.log('SHARED TEST 1 PASSED !');

  console.log('--- SHARED TEST 2: single_poste_multi_slots ---');
  {
    const postes = [
      { id: 'p1', nom: 'P1', emplacements: 2, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' }
    ];
    const consistances = [
      {
        id: 'c1',
        nom: 'C1',
        operations: [
          { id: 'o1', posteId: 'p1', nom: 'O1', duree: 20, delai: 0 }
        ]
      }
    ];
    const essieux = [
      { id: 'e1', nom: 'E1', consistanceId: 'c1', arrivalTime: 0 },
      { id: 'e2', nom: 'E2', consistanceId: 'c1', arrivalTime: 0 }
    ];

    const res = sim.simulate(essieux, postes, consistances);
    assert.strictEqual(res.makespan, 40);

    const tasksSorted = res.tasks.slice().sort((a, b) => a.start - b.start);
    assert.strictEqual(tasksSorted.length, 2);
    assert.strictEqual(tasksSorted[0].slotIdx, 0);
    assert.strictEqual(tasksSorted[0].start, 0);
    assert.strictEqual(tasksSorted[0].end, 20);
    assert.strictEqual(tasksSorted[1].slotIdx, 1);
    assert.strictEqual(tasksSorted[1].start, 20);
    assert.strictEqual(tasksSorted[1].end, 40);
    assert.deepStrictEqual(tasksSorted[1].workSegments, [[20, 40]]);
    assert.strictEqual(res.stats.occupationByPoste.p1.taux, 50);
    assert.strictEqual(res.stats.occupationByRessource.Op1.taux, 100);
  }
  console.log('SHARED TEST 2 PASSED !');

  console.log('--- SHARED TEST 3: different_hours_switch_and_resume ---');
  {
    const postes = [
      { id: 'p1', nom: 'P1', emplacements: 1, openStart: '06:00', openEnd: '06:20', ressourcePartagee: 'Op1' },
      { id: 'p2', nom: 'P2', emplacements: 1, openStart: '06:20', openEnd: '07:00', ressourcePartagee: 'Op1' }
    ];
    const consistances = [
      {
        id: 'c1',
        nom: 'C1',
        operations: [{ id: 'o1', posteId: 'p1', nom: 'O1', duree: 30, delai: 0 }]
      },
      {
        id: 'c2',
        nom: 'C2',
        operations: [{ id: 'o2', posteId: 'p2', nom: 'O2', duree: 20, delai: 0 }]
      }
    ];
    const essieux = [
      { id: 'e1', nom: 'E1', consistanceId: 'c1', arrivalTime: 360 },
      { id: 'e2', nom: 'E2', consistanceId: 'c2', arrivalTime: 380 }
    ];

    const res = sim.simulate(essieux, postes, consistances);
    const tE1 = res.tasks.find(t => t.essieuxId === 'e1');
    const tE2 = res.tasks.find(t => t.essieuxId === 'e2');

    assert.strictEqual(tE1.start, 360);
    assert.strictEqual(tE1.end, 1810);
    assert.strictEqual(tE1.departure, 1810);
    assert.strictEqual(tE1.duree, 30);
    assert.deepStrictEqual(tE1.workSegments, [[360, 380], [1800, 1810]]);
    assert.strictEqual(tE1.ressourcePartagee, 'Op1');

    assert.strictEqual(tE2.start, 380);
    assert.strictEqual(tE2.end, 400);
    assert.deepStrictEqual(tE2.workSegments, [[380, 400]]);
    assert.strictEqual(res.makespan, 1810);

    assert.strictEqual(computeDailyUnionMinutes(postes), 60);
    assert.strictEqual(getUnionActiveMinutes(1810, postes), 70);
    assert.strictEqual(res.stats.occupationByRessource.Op1.capaciteMinutes, 70);
  }
  console.log('SHARED TEST 3 PASSED !');

  console.log('--- SHARED TEST 4: closed_poste_does_not_block_open_poste ---');
  {
    const postes = [
      { id: 'p1', nom: 'P1', emplacements: 1, openStart: '08:00', openEnd: '12:00', ressourcePartagee: 'Op1' },
      { id: 'p2', nom: 'P2', emplacements: 1, openStart: '06:00', openEnd: '12:00', ressourcePartagee: 'Op1' }
    ];
    const consistances = [
      {
        id: 'c1',
        nom: 'C1',
        operations: [{ id: 'o1', posteId: 'p1', nom: 'O1', duree: 20, delai: 0 }]
      },
      {
        id: 'c2',
        nom: 'C2',
        operations: [{ id: 'o2', posteId: 'p2', nom: 'O2', duree: 140, delai: 0 }]
      }
    ];
    const essieux = [
      { id: 'e1', nom: 'E1', consistanceId: 'c1', arrivalTime: 360 },
      { id: 'e2', nom: 'E2', consistanceId: 'c2', arrivalTime: 360 }
    ];

    const res = sim.simulate(essieux, postes, consistances);
    const tE1 = res.tasks.find(t => t.essieuxId === 'e1');
    const tE2 = res.tasks.find(t => t.essieuxId === 'e2');

    assert.strictEqual(tE2.start, 360);
    assert.strictEqual(tE2.end, 500);
    assert.deepStrictEqual(tE2.workSegments, [[360, 500]]);
    assert.strictEqual(tE1.start, 500);
    assert.strictEqual(tE1.end, 520);
    assert.deepStrictEqual(tE1.workSegments, [[500, 520]]);
    assert.strictEqual(res.makespan, 520);
    assert(res.stats.occupationByRessource.Op1, 'Op1 stats must exist');
  }
  console.log('SHARED TEST 4 PASSED !');

  console.log('--- SHARED TEST 5: arbitration_unblocks_downstream ---');
  {
    // Cas A (unblocks_upstream)
    const postesA = [
      { id: 'p1', nom: 'P1', emplacements: 2, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' },
      { id: 'p2', nom: 'P2', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59' },
      { id: 'p3', nom: 'P3', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' },
      { id: 'p4', nom: 'P4', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59' }
    ];
    const consA = [
      { id: 'c_busy', nom: 'Busy', operations: [{ id: 'o1', posteId: 'p1', nom: 'O1', duree: 20, delai: 0 }] },
      {
        id: 'c_p1_p4',
        nom: 'P1P4',
        operations: [
          { id: 'o2', posteId: 'p1', nom: 'O2', duree: 10, delai: 0 },
          { id: 'o3', posteId: 'p4', nom: 'O3', duree: 10, delai: 0 }
        ]
      },
      { id: 'c_p3', nom: 'P3Only', operations: [{ id: 'o4', posteId: 'p3', nom: 'O4', duree: 10, delai: 0 }] },
      {
        id: 'c_p2_p3',
        nom: 'P2P3',
        operations: [
          { id: 'o5', posteId: 'p2', nom: 'O5', duree: 5, delai: 0 },
          { id: 'o6', posteId: 'p3', nom: 'O6', duree: 10, delai: 0 }
        ]
      }
    ];
    const essieuxA = [
      { id: 'e_busy', nom: 'EB', consistanceId: 'c_busy', arrivalTime: 0 },
      { id: 'e_p1', nom: 'EP1', consistanceId: 'c_p1_p4', arrivalTime: 2 },
      { id: 'e_p3', nom: 'EP3', consistanceId: 'c_p3', arrivalTime: 5 },
      { id: 'e_p2', nom: 'EP2', consistanceId: 'c_p2_p3', arrivalTime: 5 }
    ];
    const resA = sim.simulate(essieuxA, postesA, consA);
    const tEp3 = resA.tasks.find(t => t.essieuxId === 'e_p3' && t.posteId === 'p3');
    const tEp1 = resA.tasks.find(t => t.essieuxId === 'e_p1' && t.posteId === 'p1');
    const tEp2 = resA.tasks.find(t => t.essieuxId === 'e_p2' && t.posteId === 'p2');
    assert.strictEqual(tEp3.start, 20);
    assert.strictEqual(tEp2.departure, 30);
    assert.strictEqual(tEp1.start, 30);

    // Cas B1 (feeds_idle_downstream)
    const postesB1 = [
      { id: 'p3', nom: 'P3', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' },
      { id: 'p4', nom: 'P4', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59' },
      { id: 'p1', nom: 'P1', emplacements: 2, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' }
    ];
    const consB1 = [
      { id: 'c_busy', nom: 'Busy', operations: [{ id: 'o1', posteId: 'p1', nom: 'O1', duree: 20, delai: 0 }] },
      { id: 'c_p1', nom: 'P1', operations: [{ id: 'o2', posteId: 'p1', nom: 'O2', duree: 10, delai: 0 }] },
      {
        id: 'c_p3_p4',
        nom: 'P3P4',
        operations: [
          { id: 'o3', posteId: 'p3', nom: 'O3', duree: 10, delai: 0 },
          { id: 'o4', posteId: 'p4', nom: 'O4', duree: 10, delai: 0 }
        ]
      }
    ];
    const essieuxB1 = [
      { id: 'e_busy', nom: 'EB', consistanceId: 'c_busy', arrivalTime: 0 },
      { id: 'e_p1', nom: 'EP1', consistanceId: 'c_p1', arrivalTime: 2 },
      { id: 'e_p3', nom: 'EP3', consistanceId: 'c_p3_p4', arrivalTime: 5 }
    ];
    const resB1 = sim.simulate(essieuxB1, postesB1, consB1);
    const tB1P3 = resB1.tasks.find(t => t.essieuxId === 'e_p3' && t.posteId === 'p3');
    const tB1P1 = resB1.tasks.find(t => t.essieuxId === 'e_p1' && t.posteId === 'p1');
    assert.strictEqual(tB1P3.start, 20);
    assert.strictEqual(tB1P1.start, 30);

    // Cas B2 (poste_order_desc)
    const postesB2 = [
      { id: 'p1', nom: 'P1', emplacements: 2, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' },
      { id: 'p3', nom: 'P3', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' }
    ];
    const consB2 = [
      { id: 'c_busy', nom: 'Busy', operations: [{ id: 'o1', posteId: 'p1', nom: 'O1', duree: 20, delai: 0 }] },
      { id: 'c_p1', nom: 'P1', operations: [{ id: 'o2', posteId: 'p1', nom: 'O2', duree: 10, delai: 0 }] },
      { id: 'c_p3', nom: 'P3', operations: [{ id: 'o3', posteId: 'p3', nom: 'O3', duree: 10, delai: 0 }] }
    ];
    const essieuxB2 = [
      { id: 'e_busy', nom: 'EB', consistanceId: 'c_busy', arrivalTime: 0 },
      { id: 'e_p1', nom: 'EP1', consistanceId: 'c_p1', arrivalTime: 2 },
      { id: 'e_p3', nom: 'EP3', consistanceId: 'c_p3', arrivalTime: 5 }
    ];
    const resB2 = sim.simulate(essieuxB2, postesB2, consB2);
    const tB2P3 = resB2.tasks.find(t => t.essieuxId === 'e_p3' && t.posteId === 'p3');
    const tB2P1 = resB2.tasks.find(t => t.essieuxId === 'e_p1' && t.posteId === 'p1');
    assert.strictEqual(tB2P3.start, 20);
    assert.strictEqual(tB2P1.start, 30);
  }
  console.log('SHARED TEST 5 PASSED !');

  console.log('--- SHARED TEST 6: Python <-> JS parity ---');
  {
    const parityScenarios = [
      {
        name: 'mixed_shared_dedicated_preloads_buffers_delays',
        postes: [
          { id: 'p1', nom: 'Démontage', emplacements: 2, capaciteTampon: 0, openStart: '06:00', openEnd: '14:00', ressourcePartagee: ' OpA ' },
          { id: 'p2', nom: 'Contrôle', emplacements: 1, capaciteTampon: 1, openStart: '06:00', openEnd: '12:00' },
          { id: 'p3', nom: 'Usinage', emplacements: 1, capaciteTampon: 0, openStart: '07:00', openEnd: '13:00', ressource_partagee: 'OpA' },
          { id: 'p4', nom: 'Finition', emplacements: 2, capaciteTampon: 2, openStart: '08:00', openEnd: '16:00', ressourcePartagee: 'OpB' }
        ],
        consistances: [
          {
            id: 'c1',
            nom: 'TypeA',
            couleur: '#112233',
            operations: [
              { id: 'o1', posteId: 'p1', nom: 'O1', duree: 35, delai: 0 },
              { id: 'o2', posteId: 'p2', nom: 'O2', duree: 50, delai: 5 },
              { id: 'o3', posteId: 'p3', nom: 'O3', duree: 45, delai: 0 },
              { id: 'o4', posteId: 'p4', nom: 'O4', duree: 30, delai: 10 }
            ]
          },
          {
            id: 'c2',
            nom: 'TypeB',
            couleur: '#445566',
            operations: [
              { id: 'o5', posteId: 'p1', nom: 'O5', duree: 25, delai: 10 },
              { id: 'o6', posteId: 'p3', nom: 'O6', duree: 60, delai: 0 },
              { id: 'o7', posteId: 'p4', nom: 'O7', duree: 40, delai: 0 }
            ]
          }
        ],
        essieux: [
          { id: 'e1', nom: 'E1', consistanceId: 'c1', arrivalTime: 360 },
          { id: 'e2', nom: 'E2', consistanceId: 'c2', arrivalTime: 370 },
          { id: 'e3', nom: 'E3', consistanceId: 'c1', arrivalTime: 700 },
          { id: 'e4', nom: 'E4', consistanceId: 'c2', arrivalTime: 720 }
        ],
        preloads: {
          p3: { c1: 1 },
          p1: { c2: 1 }
        }
      },
      {
        name: 'switch_and_overnight_resume',
        postes: [
          { id: 'p1', nom: 'P1', emplacements: 1, capaciteTampon: 0, openStart: '06:00', openEnd: '06:20', ressourcePartagee: 'Op1' },
          { id: 'p2', nom: 'P2', emplacements: 1, capaciteTampon: 0, openStart: '06:20', openEnd: '07:00', ressourcePartagee: 'Op1' },
          { id: 'p3', nom: 'P3', emplacements: 1, capaciteTampon: 0, openStart: '06:00', openEnd: '12:00', ressourcePartagee: '   ' }
        ],
        consistances: [
          {
            id: 'c1',
            nom: 'C1',
            operations: [
              { id: 'o1', posteId: 'p1', nom: 'O1', duree: 30, delai: 0 },
              { id: 'o2', posteId: 'p3', nom: 'O3', duree: 15, delai: 0 }
            ]
          },
          {
            id: 'c2',
            nom: 'C2',
            operations: [{ id: 'o3', posteId: 'p2', nom: 'O2', duree: 20, delai: 0 }]
          }
        ],
        essieux: [
          { id: 'e1', nom: 'E1', consistanceId: 'c1', arrivalTime: 360 },
          { id: 'e2', nom: 'E2', consistanceId: 'c2', arrivalTime: 380 }
        ],
        preloads: {}
      },
      {
        name: 'arbitration_unblocks_and_downstream',
        postes: [
          { id: 'p1', nom: 'P1', emplacements: 2, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' },
          { id: 'p2', nom: 'P2', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59' },
          { id: 'p3', nom: 'P3', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59', ressourcePartagee: 'Op1' },
          { id: 'p4', nom: 'P4', emplacements: 1, capaciteTampon: 0, openStart: '00:00', openEnd: '23:59' }
        ],
        consistances: [
          { id: 'c_busy', nom: 'Busy', operations: [{ id: 'o1', posteId: 'p1', nom: 'O1', duree: 20, delai: 0 }] },
          {
            id: 'c_p1_p4',
            nom: 'P1P4',
            operations: [
              { id: 'o2', posteId: 'p1', nom: 'O2', duree: 10, delai: 0 },
              { id: 'o3', posteId: 'p4', nom: 'O3', duree: 10, delai: 0 }
            ]
          },
          { id: 'c_p3', nom: 'P3Only', operations: [{ id: 'o4', posteId: 'p3', nom: 'O4', duree: 10, delai: 0 }] },
          {
            id: 'c_p2_p3',
            nom: 'P2P3',
            operations: [
              { id: 'o5', posteId: 'p2', nom: 'O5', duree: 5, delai: 0 },
              { id: 'o6', posteId: 'p3', nom: 'O6', duree: 10, delai: 0 }
            ]
          }
        ],
        essieux: [
          { id: 'e_busy', nom: 'EB', consistanceId: 'c_busy', arrivalTime: 0 },
          { id: 'e_p1', nom: 'EP1', consistanceId: 'c_p1_p4', arrivalTime: 2 },
          { id: 'e_p3', nom: 'EP3', consistanceId: 'c_p3', arrivalTime: 5 },
          { id: 'e_p2', nom: 'EP2', consistanceId: 'c_p2_p3', arrivalTime: 5 }
        ],
        preloads: {}
      }
    ];

    const pyCode = [
      'import json, sys',
      'from backend.simulator import simulator, compute_daily_union_minutes, get_union_active_minutes',
      'scenarios = json.load(sys.stdin)',
      'out = []',
      'for sc in scenarios:',
      '    res = simulator.simulate(sc["essieux"], sc["postes"], sc["consistances"], sc["preloads"])',
      '    res["dailyUnion"] = compute_daily_union_minutes(sc["postes"])',
      '    res["unionActive"] = get_union_active_minutes(res["makespan"], sc["postes"])',
      '    out.append(res)',
      'print(json.dumps(out))'
    ].join('\n');

    const pyStdout = execFileSync('python', ['-c', pyCode], {
      input: JSON.stringify(parityScenarios),
      encoding: 'utf8',
      cwd: path.join(__dirname, '..')
    });
    const pyResults = JSON.parse(pyStdout);

    assert.strictEqual(pyResults.length, parityScenarios.length);

    parityScenarios.forEach((sc, idx) => {
      const jsRes = sim.simulate(sc.essieux, sc.postes, sc.consistances, sc.preloads);
      const pyRes = pyResults[idx];

      assert.strictEqual(jsRes.makespan, pyRes.makespan, `[${sc.name}] makespan mismatch`);
      assert.strictEqual(
        computeDailyUnionMinutes(sc.postes),
        pyRes.dailyUnion,
        `[${sc.name}] computeDailyUnionMinutes mismatch`
      );
      assert.strictEqual(
        getUnionActiveMinutes(jsRes.makespan, sc.postes),
        pyRes.unionActive,
        `[${sc.name}] getUnionActiveMinutes mismatch`
      );

      assert.strictEqual(jsRes.tasks.length, pyRes.tasks.length, `[${sc.name}] tasks length mismatch`);

      const sortTasks = (arr) => arr.slice().sort((a, b) =>
        a.essieuxId.localeCompare(b.essieuxId) ||
        a.posteId.localeCompare(b.posteId) ||
        a.start - b.start ||
        a.slotIdx - b.slotIdx
      );

      const jsTasks = sortTasks(jsRes.tasks);
      const pyTasks = sortTasks(pyRes.tasks);

      for (let i = 0; i < jsTasks.length; i++) {
        const jt = jsTasks[i];
        const pt = pyTasks[i];
        assert.strictEqual(jt.essieuxId, pt.essieuxId, `[${sc.name}] task[${i}].essieuxId`);
        assert.strictEqual(jt.posteId, pt.posteId, `[${sc.name}] task[${i}].posteId`);
        assert.strictEqual(jt.slotIdx, pt.slotIdx, `[${sc.name}] task[${i}].slotIdx`);
        assert.strictEqual(jt.start, pt.start, `[${sc.name}] task[${i}].start`);
        assert.strictEqual(jt.end, pt.end, `[${sc.name}] task[${i}].end`);
        assert.strictEqual(jt.departure, pt.departure, `[${sc.name}] task[${i}].departure`);
        assert.strictEqual(jt.blocage, pt.blocage, `[${sc.name}] task[${i}].blocage`);
        assert.deepStrictEqual(jt.blocageSegments, pt.blocageSegments, `[${sc.name}] task[${i}].blocageSegments`);
        assert.strictEqual(jt.attenteTampon, pt.attenteTampon, `[${sc.name}] task[${i}].attenteTampon`);
        assert.deepStrictEqual(jt.workSegments, pt.workSegments, `[${sc.name}] task[${i}].workSegments`);
        assert.strictEqual(jt.ressourcePartagee, pt.ressourcePartagee, `[${sc.name}] task[${i}].ressourcePartagee`);
      }

      assert.deepStrictEqual(
        jsRes.stats.occupationByRessource,
        pyRes.stats.occupationByRessource,
        `[${sc.name}] occupationByRessource mismatch`
      );
      assert.deepStrictEqual(
        jsRes.stats.occupationByPoste,
        pyRes.stats.occupationByPoste,
        `[${sc.name}] occupationByPoste mismatch`
      );
      assert.strictEqual(jsRes.stats.totalBlocage, pyRes.stats.totalBlocage, `[${sc.name}] totalBlocage`);
      assert.strictEqual(jsRes.stats.avgWait, pyRes.stats.avgWait, `[${sc.name}] avgWait`);
      assert.strictEqual(jsRes.stats.avgBlocage, pyRes.stats.avgBlocage, `[${sc.name}] avgBlocage`);
      assert.strictEqual(jsRes.stats.totalOccupation, pyRes.stats.totalOccupation, `[${sc.name}] totalOccupation`);
    });
  }
  console.log('SHARED TEST 6 (Python <-> JS parity) PASSED !');
}

if (process.argv.includes('--shared')) {
  runSharedResourceTests();
  console.log('ALL SHARED RESOURCE JS TESTS PASSED SUCCESSFULLY !');
  process.exit(0);
}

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

runSharedResourceTests();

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
