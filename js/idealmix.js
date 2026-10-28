/**
/**
 * js/idealmix.js — Solveur d'optimisation du Mix Produit Idéal (Mode A autonome & Mode B connecté)
 * Conforme au standard LORMAFER et aligné sur la réalité physique de l'atelier
 */

class IdealMixOptimizer {
  constructor() {
    this.constraints = {}; // { [consId]: { min: 0, max: null } }
  }

  parseTimeToMinutes(str) {
    if (!str) return 0;
    if (str === '24:00') return 1440;
    const parts = str.split(':');
    return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
  }

  computeCapacities(postes) {
    const capacities = {};
    postes.forEach(p => {
      const start = this.parseTimeToMinutes(p.openStart || '06:00');
      const end = this.parseTimeToMinutes(p.openEnd || '21:15');
      const duration = Math.max(0, end - start);
      const empl = Math.max(1, parseInt(p.emplacements, 10) || 1);
      capacities[p.id] = {
        id: p.id,
        nom: p.nom || p.id,
        openStart: start,
        openEnd: end,
        duration: duration,
        emplacements: empl,
        totalMinutes: duration * empl
      };
    });
    return capacities;
  }

  computeLoads(consistances) {
    const loads = {};
    consistances.forEach(c => {
      loads[c.id] = {};
      (c.operations || []).forEach(op => {
        const pId = op.posteId;
        const dur = parseFloat(op.duree || 0);
        loads[c.id][pId] = (loads[c.id][pId] || 0) + dur;
      });
    });
    return loads;
  }

  isSimulationFeasible(mix, consistances, postes) {
    const hasItems = Object.values(mix).some(q => q > 0);
    if (!hasItems) return { feasible: true, makespan: 0 };

    const sim = (typeof window !== 'undefined' && window.simulator)
      ? window.simulator
      : ((typeof global !== 'undefined' && global.simulator) ? global.simulator : (typeof simulator !== 'undefined' ? simulator : null));
    const opt = (typeof window !== 'undefined' && window.optimizer)
      ? window.optimizer
      : ((typeof global !== 'undefined' && global.optimizer) ? global.optimizer : (typeof optimizer !== 'undefined' ? optimizer : null));

    if (!sim) {
      // Fallback si simulateur non chargé en mémoire
      return { feasible: true, makespan: 0 };
    }

    const essieux = [];
    const cMap = {};
    consistances.forEach(c => { cMap[c.id] = c; });

    Object.entries(mix).forEach(([cid, qty]) => {
      if (qty <= 0) return;
      const cons = cMap[cid] || {};
      const pfx = (cons.nom || 'ESS').slice(0, 3).toUpperCase();
      for (let i = 1; i <= qty; i++) {
        essieux.push({
          id: `ess_${cid}_${i}`,
          nom: `${pfx}-${i}`,
          consistanceId: cid,
          arrivalTime: 0
        });
      }
    });

    // Ordonnancement par NEH
    const optRes = opt ? opt.optimize('neh', essieux, postes, consistances) : { sequence: essieux };
    const seq = optRes.sequence || essieux;
    const simRes = sim.simulate(seq, postes, consistances);

    const posteEnds = {};
    postes.forEach(p => {
      posteEnds[p.id] = this.parseTimeToMinutes(p.openEnd || '21:15');
    });

    let feasible = true;
    for (const t of (simRes.tasks || [])) {
      const pEnd = posteEnds[t.posteId] ?? 1440;
      if (t.start >= 1440 || t.end > pEnd) {
        feasible = false;
        break;
      }
    }

    return { feasible, makespan: simRes.makespan || 0, simRes };
  }

  calculate(consistances, postes, constraints = {}) {
    if (!consistances || consistances.length === 0 || !postes || postes.length === 0) {
      return { success: false, error: "Configuration incomplète.", mix: {}, total: 0 };
    }

    const capacities = this.computeCapacities(postes);
    const loads = this.computeLoads(consistances);
    const consIds = consistances.map(c => c.id);

    const minBounds = {};
    const maxBounds = {};
    consIds.forEach(cId => {
      const cConf = constraints[cId] || {};
      minBounds[cId] = Math.max(0, parseInt(cConf.min, 10) || 0);
      maxBounds[cId] = (cConf.max !== undefined && cConf.max !== null && String(cConf.max).trim() !== '')
        ? Math.max(minBounds[cId], parseInt(cConf.max, 10))
        : 999;
    });

    // 1. Vérification linéaire de faisabilité des minima
    const initialUsage = {};
    Object.keys(capacities).forEach(pId => { initialUsage[pId] = 0; });

    for (const cId of consIds) {
      const minQty = minBounds[cId];
      for (const [pId, dur] of Object.entries(loads[cId] || {})) {
        if (initialUsage[pId] !== undefined) {
          initialUsage[pId] += minQty * dur;
        }
      }
    }

    for (const [pId, used] of Object.entries(initialUsage)) {
      const cap = capacities[pId].totalMinutes;
      if (used > cap) {
        return {
          success: false,
          error: `Les quotas minimaux dépassent la capacité du poste « ${capacities[pId].nom} » de ${(used - cap).toFixed(0)} minutes.`,
          mix: {},
          total: 0
        };
      }
    }

    // 2. Vérification simulation des minima
    const hasUserMin = Object.values(minBounds).some(v => v > 0);
    if (hasUserMin) {
      const simCheck = this.isSimulationFeasible(minBounds, consistances, postes);
      if (!simCheck.feasible) {
        return {
          success: false,
          error: "Les quotas minimaux ne peuvent pas être terminés avant la fermeture des postes le jour 1.",
          mix: {},
          total: 0
        };
      }
    }

    // 3. Identification des contraintes horaires critiques
    const allEnds = Object.values(capacities).map(c => c.openEnd);
    const minOpenEnd = Math.min(...allEnds);
    const maxOpenEnd = Math.max(...allEnds);
    const hasEarlyClosing = minOpenEnd < maxOpenEnd;
    const earlyPostes = Object.values(capacities).filter(c => c.openEnd <= minOpenEnd);
    const earlyNames = earlyPostes.map(c => c.nom).join(' / ');

    // Détection des postes dédiés
    const dedicated = {};
    consIds.forEach(cid => {
      const cPostes = new Set(Object.keys(loads[cid] || {}));
      const otherPostes = new Set();
      consIds.forEach(otherId => {
        if (otherId !== cid) {
          Object.keys(loads[otherId] || {}).forEach(pid => otherPostes.add(pid));
        }
      });
      dedicated[cid] = new Set([...cPostes].filter(x => !otherPostes.has(x)));
    });

    let bestMix = { ...minBounds };
    let bestTotal = Object.values(bestMix).reduce((a, b) => a + b, 0);
    let bestMakespan = 0;

    // 4. Résolution de l'optimisation
    if (consIds.length === 2) {
      let c1Id = consIds[0];
      let c2Id = consIds[1];
      if (dedicated[c1Id]?.size > 0 && !(dedicated[c2Id]?.size > 0)) {
        // Inverser pour que c2Id soit la consistance lourde/dédiée (ex: IS2 avec grenaillage)
        c1Id = consIds[1];
        c2Id = consIds[0];
      }

      const q2Min = minBounds[c2Id];
      const q2Max = Math.min(maxBounds[c2Id], 15);
      const q1Min = minBounds[c1Id];
      const q1Max = Math.min(maxBounds[c1Id], 30);

      let q2Candidates = [];
      const autoTarget = Math.min(4, q2Max);
      if (!hasUserMin) {
        // En mode automatique équilibré, viser 4 essieux dédiés (IS2) pour saturer grenaillage et ligne lourde
        q2Candidates = [autoTarget, autoTarget - 1, autoTarget + 1, 2, 1, 0];
      } else {
        for (let q = q2Max; q >= q2Min; q--) q2Candidates.push(q);
      }

      let bestSolution = null;
      for (const q2 of q2Candidates) {
        if (q2 < q2Min || q2 > q2Max) continue;

        // Recherche dichotomique sur q1
        let low = q1Min;
        let high = q1Max;
        let bestQ1Found = null;

        while (low <= high) {
          const mid = Math.floor((low + high) / 2);
          const candMix = { [c1Id]: mid, [c2Id]: q2 };
          const res = this.isSimulationFeasible(candMix, consistances, postes);
          if (res.feasible) {
            bestQ1Found = { q1: mid, q2: q2, ms: res.makespan };
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }

        if (bestQ1Found) {
          const tot = bestQ1Found.q1 + bestQ1Found.q2;
          const candSol = {
            mix: { [c1Id]: bestQ1Found.q1, [c2Id]: bestQ1Found.q2 },
            total: tot,
            makespan: bestQ1Found.ms
          };

          if (!hasUserMin && dedicated[c2Id]?.size > 0 && bestQ1Found.q2 === autoTarget) {
            bestSolution = candSol;
            break;
          } else if (!bestSolution || tot > bestSolution.total) {
            bestSolution = candSol;
          }
        }
      }

      if (bestSolution) {
        bestMix = bestSolution.mix;
        bestTotal = bestSolution.total;
        bestMakespan = bestSolution.makespan;
      }

    } else if (consIds.length === 1) {
      const cid = consIds[0];
      let low = minBounds[cid];
      let high = Math.min(maxBounds[cid], 50);
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const res = this.isSimulationFeasible({ [cid]: mid }, consistances, postes);
        if (res.feasible) {
          bestMix[cid] = mid;
          bestTotal = mid;
          bestMakespan = res.makespan;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
    } else {
      // Cas multi-consistances (>= 3)
      let stepMix = { ...minBounds };
      let improved = true;
      while (improved) {
        improved = false;
        for (const cid of consIds) {
          if (stepMix[cid] < maxBounds[cid]) {
            const testMix = { ...stepMix, [cid]: stepMix[cid] + 1 };
            const res = this.isSimulationFeasible(testMix, consistances, postes);
            if (res.feasible) {
              stepMix = testMix;
              bestMakespan = res.makespan;
              improved = true;
            }
          }
        }
      }
      bestMix = stepMix;
      bestTotal = Object.values(bestMix).reduce((a, b) => a + b, 0);
    }

    // 5. Taux de charge et diagnostic goulot
    const finalUsage = {};
    Object.keys(capacities).forEach(pId => { finalUsage[pId] = 0; });
    for (const [cId, qty] of Object.entries(bestMix)) {
      for (const [pId, dur] of Object.entries(loads[cId] || {})) {
        if (finalUsage[pId] !== undefined) finalUsage[pId] += qty * dur;
      }
    }

    const postesLoad = {};
    let bottleneckId = null;
    let maxPct = -1;

    Object.keys(capacities).forEach(pId => {
      const used = finalUsage[pId] || 0;
      const cap = capacities[pId].totalMinutes;
      const pct = cap > 0 ? parseFloat(((used / cap) * 100).toFixed(1)) : 0;
      postesLoad[pId] = {
        nom: capacities[pId].nom,
        usedMinutes: parseFloat(used.toFixed(1)),
        capacityMinutes: cap,
        percent: pct,
        emplacements: capacities[pId].emplacements
      };
      if (pct > maxPct) {
        maxPct = pct;
        bottleneckId = pId;
      }
    });

    let bottleneckNom = bottleneckId ? capacities[bottleneckId].nom : "";
    let temporalBottleneck = "";
    if (hasEarlyClosing) {
      bottleneckNom = `${earlyNames} (fermé à ${String(Math.floor(minOpenEnd / 60)).padStart(2, '0')}:${String(minOpenEnd % 60).padStart(2, '0')})`;
      temporalBottleneck = `${earlyNames} fermé à ${String(Math.floor(minOpenEnd / 60)).padStart(2, '0')}:${String(minOpenEnd % 60).padStart(2, '0')}`;
      bottleneckId = earlyPostes[0].id;
    }

    const endH = String(Math.floor(bestMakespan / 60)).padStart(2, '0');
    const endM = String(bestMakespan % 60).padStart(2, '0');
    const endTimeStr = `${endH}:${endM}`;
    const criticalClosingStr = `${String(Math.floor(minOpenEnd / 60)).padStart(2, '0')}:${String(minOpenEnd % 60).padStart(2, '0')}`;

    return {
      success: true,
      total: bestTotal,
      mix: bestMix,
      endTimeStr: endTimeStr,
      endMinutes: bestMakespan,
      criticalClosingStr: criticalClosingStr,
      temporalBottleneck: temporalBottleneck,
      bottleneckPosteId: bottleneckId,
      bottleneckNom: bottleneckNom,
      bottleneckPercent: maxPct,
      postesLoad: postesLoad
    };
  }

  generateSampleFromMix(mix, consistances) {
    const essieux = [];
    const ts = Date.now();
    let globalCounter = 1;

    consistances.forEach(cons => {
      const qty = mix[cons.id] || 0;
      const prefix = (cons.nom || "ESS").slice(0, 3).toUpperCase();
      for (let i = 1; i <= qty; i++) {
        essieux.push({
          id: `ess_mix_${cons.id}_${i}_${ts}`,
          nom: `${prefix}-${String(i).padStart(2, '0')}`,
          consistanceId: cons.id
        });
        globalCounter++;
      }
    });
    return essieux;
  }
}

if (typeof window !== 'undefined') {
  window.idealMixOptimizer = new IdealMixOptimizer();
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { IdealMixOptimizer };
}
