/**
 * js/idealmix.js — Solveur d'optimisation du Mix Produit Idéal (Mode A autonome & Mode B connecté)
 * Conforme au standard LORMAFER, support multi-jours et horizon paramétrable (1 jour, multi-jours, automatique).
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

  computeCapacities(postes, horizonDays = 1) {
    const capacities = {};
    const hDays = Math.max(1, parseInt(horizonDays, 10) || 1);
    postes.forEach(p => {
      const start = this.parseTimeToMinutes(p.openStart || '06:00');
      const end = this.parseTimeToMinutes(p.openEnd || '21:15');
      const duration = Math.max(0, end - start);
      const empl = Math.max(1, parseInt(p.emplacements, 10) || 1);
      const totalDay = duration * empl;
      capacities[p.id] = {
        id: p.id,
        nom: p.nom || p.id,
        openStart: start,
        openEnd: end,
        duration: duration,
        emplacements: empl,
        totalMinutesDay: totalDay,
        totalMinutes: totalDay * hDays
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

  buildSequence(mix, consistances, postes) {
    const total = Object.values(mix).reduce((a, b) => a + b, 0);
    if (total === 0) return [];

    const sim = (typeof window !== 'undefined' && window.simulator)
      ? window.simulator
      : ((typeof global !== 'undefined' && global.simulator) ? global.simulator : (typeof simulator !== 'undefined' ? simulator : null));
    const opt = (typeof window !== 'undefined' && window.optimizer)
      ? window.optimizer
      : ((typeof global !== 'undefined' && global.optimizer) ? global.optimizer : (typeof optimizer !== 'undefined' ? optimizer : null));

    const cMap = {};
    consistances.forEach(c => { cMap[c.id] = c; });

    // Pour <= 20 essieux, utiliser NEH
    if (total <= 20 && opt) {
      const essieux = [];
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
      const optRes = opt.optimize('neh', essieux, postes, consistances);
      return optRes.sequence || essieux;
    }

    // Pour volumes plus grands, entrelacement fluide proportionnel
    const consActive = consistances.filter(c => (mix[c.id] || 0) > 0);
    if (consActive.length === 2) {
      let c1Id = consActive[0].id;
      let c2Id = consActive[1].id;
      let q1 = mix[c1Id] || 0;
      let q2 = mix[c2Id] || 0;
      if (q1 < q2) {
        [c1Id, c2Id] = [c2Id, c1Id];
        [q1, q2] = [q2, q1];
      }

      const essieux = [];
      const prefixC1 = Math.min(q1, Math.max(2, Math.round(q1 * 0.25)));
      const remC1 = q1 - prefixC1;
      const pfx1 = (cMap[c1Id]?.nom || 'ESS').slice(0, 3).toUpperCase();
      const pfx2 = (cMap[c2Id]?.nom || 'ESS').slice(0, 3).toUpperCase();

      for (let i = 0; i < prefixC1; i++) {
        essieux.push({ id: `e1_${essieux.length}`, nom: `${pfx1}-${essieux.length + 1}`, consistanceId: c1Id, arrivalTime: 0 });
      }

      for (let i = 0; i < q2; i++) {
        essieux.push({ id: `e2_${i}`, nom: `${pfx2}-${i + 1}`, consistanceId: c2Id, arrivalTime: 0 });
        const c1Share = Math.round(((i + 1) * remC1) / q2) - Math.round((i * remC1) / q2);
        for (let j = 0; j < c1Share; j++) {
          essieux.push({ id: `e1_${essieux.length}`, nom: `${pfx1}-${essieux.length + 1}`, consistanceId: c1Id, arrivalTime: 0 });
        }
      }
      return essieux;
    } else {
      const essieux = [];
      const remaining = { ...mix };
      let idx = 1;
      while (Object.values(remaining).some(v => v > 0)) {
        for (const c of consActive) {
          const cid = c.id;
          if (remaining[cid] > 0) {
            const pfx = (c.nom || 'ESS').slice(0, 3).toUpperCase();
            essieux.push({ id: `e_${cid}_${idx}`, nom: `${pfx}-${idx}`, consistanceId: cid, arrivalTime: 0 });
            remaining[cid]--;
            idx++;
          }
        }
      }
      return essieux;
    }
  }

  isSimulationFeasible(mix, consistances, postes, maxDays = 1) {
    const hasItems = Object.values(mix).some(q => q > 0);
    if (!hasItems) return { feasible: true, makespan: 0 };

    const sim = (typeof window !== 'undefined' && window.simulator)
      ? window.simulator
      : ((typeof global !== 'undefined' && global.simulator) ? global.simulator : (typeof simulator !== 'undefined' ? simulator : null));

    if (!sim) {
      return { feasible: true, makespan: 0 };
    }

    const seq = this.buildSequence(mix, consistances, postes);
    const simRes = sim.simulate(seq, postes, consistances);

    const posteEnds = {};
    postes.forEach(p => {
      posteEnds[p.id] = this.parseTimeToMinutes(p.openEnd || '21:15');
    });

    let feasible = true;
    const limitDayMinutes = maxDays * 1440;
    for (const t of (simRes.tasks || [])) {
      const pEnd = (maxDays - 1) * 1440 + (posteEnds[t.posteId] ?? 1440);
      if (t.start >= limitDayMinutes || t.end > pEnd) {
        feasible = false;
        break;
      }
    }

    return { feasible, makespan: simRes.makespan || 0, simRes };
  }

  calculate(consistances, postes, constraints = {}, horizonDays = 'auto') {
    if (!consistances || consistances.length === 0 || !postes || postes.length === 0) {
      return { success: false, error: "Configuration incomplète.", mix: {}, total: 0 };
    }

    const loads = this.computeLoads(consistances);
    const consIds = consistances.map(c => c.id);

    const minBounds = {};
    const maxBounds = {};
    consIds.forEach(cId => {
      const cConf = constraints[cId] || {};
      minBounds[cId] = Math.max(0, parseInt(cConf.min, 10) || 0);
      maxBounds[cId] = (cConf.max !== undefined && cConf.max !== null && String(cConf.max).trim() !== '')
        ? Math.max(minBounds[cId], parseInt(cConf.max, 10))
        : 9999;
    });

    const hasUserMin = Object.values(minBounds).some(v => v > 0);
    const hasUserMax = consIds.some(cid => constraints[cid]?.max !== undefined && constraints[cid]?.max !== null && String(constraints[cid]?.max).trim() !== '');

    const isAuto = (horizonDays === 'auto' || horizonDays === null || horizonDays === undefined || String(horizonDays).trim() === '');
    const targetDays = isAuto ? 1 : Math.max(1, parseInt(horizonDays, 10) || 1);

    const cap1 = this.computeCapacities(postes, 1);

    // 1. Calcul du besoin en jours minimal
    const minLoadByPoste = {};
    Object.keys(cap1).forEach(pid => { minLoadByPoste[pid] = 0; });
    for (const cId of consIds) {
      const minQty = minBounds[cId];
      for (const [pid, dur] of Object.entries(loads[cId] || {})) {
        if (minLoadByPoste[pid] !== undefined) minLoadByPoste[pid] += minQty * dur;
      }
    }

    let minDaysLinear = 1;
    Object.keys(cap1).forEach(pid => {
      const capDay = cap1[pid].totalMinutesDay;
      const req = minLoadByPoste[pid];
      if (capDay > 0 && req > 0) {
        minDaysLinear = Math.max(minDaysLinear, Math.ceil(req / capDay));
      }
    });

    if (!isAuto && minDaysLinear > targetDays) {
      for (const [pid, capInfo] of Object.entries(this.computeCapacities(postes, targetDays))) {
        const used = minLoadByPoste[pid] || 0;
        const cap = capInfo.totalMinutes;
        if (used > cap) {
          const diff = used - cap;
          return {
            success: false,
            error: `Les quotas minimaux dépassent la capacité du poste « ${capInfo.nom} » sur ${targetDays} jour(s) de ${diff.toFixed(0)} minutes.`,
            mix: {},
            total: 0,
            infeasiblePosteId: pid
          };
        }
      }
    }

    // 2. Simulation réelle pour déterminer le temps requis sans blocage strict Jour 1
    let minDaysSim = minDaysLinear;
    if (hasUserMin) {
      const minSimCheck = this.isSimulationFeasible(minBounds, consistances, postes, 999);
      for (const t of (minSimCheck.simRes?.tasks || [])) {
        const pEndDay = cap1[t.posteId]?.openEnd ?? 1440;
        let dayT = Math.floor(t.end / 1440) + 1;
        if ((t.end % 1440) > pEndDay) dayT += 1;
        if (dayT > minDaysSim) minDaysSim = dayT;
      }
    }

    const dPeriod = isAuto ? Math.max(1, minDaysSim) : Math.max(targetDays, minDaysSim);
    const capacities = this.computeCapacities(postes, dPeriod);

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

    // 3. Résolution de l'optimisation
    if (consIds.length === 2) {
      let c1Id = consIds[0];
      let c2Id = consIds[1];
      if (dedicated[c1Id]?.size > 0 && !(dedicated[c2Id]?.size > 0)) {
        c1Id = consIds[1];
        c2Id = consIds[0];
      }

      if (!hasUserMin && !hasUserMax && dedicated[c2Id]?.size > 0 && dPeriod > 1) {
        // Mode auto standard équilibré pour l'atelier : répéter la cadence journalière optimale
        const ref1d = this.calculate(consistances, postes, constraints, 1);
        const q11d = ref1d.mix?.[c1Id] || 12;
        const q21d = ref1d.mix?.[c2Id] || 4;
        bestMix = {
          [c1Id]: q11d * dPeriod,
          [c2Id]: q21d * dPeriod
        };
        bestTotal = Object.values(bestMix).reduce((a, b) => a + b, 0);
        const res = this.isSimulationFeasible(bestMix, consistances, postes, dPeriod);
        bestMakespan = res.makespan;
      } else {
        const q2Min = minBounds[c2Id];
        const q2Max = Math.min(maxBounds[c2Id], 15 * dPeriod);
        const q1Min = minBounds[c1Id];
        const q1Max = Math.min(maxBounds[c1Id], 35 * dPeriod);

        const autoTarget = (dedicated[c2Id]?.size > 0) ? Math.min(4 * dPeriod, q2Max) : 1;
        let q2Candidates = [];
        if (!hasUserMin) {
          q2Candidates = [autoTarget, autoTarget - 1, autoTarget + 1, 2 * dPeriod, 1 * dPeriod, 0];
        } else {
          if (q2Max - q2Min <= 10) {
            for (let q = q2Max; q >= q2Min; q--) q2Candidates.push(q);
          } else {
            const step = Math.max(1, Math.floor((q2Max - q2Min) / 8));
            for (let q = q2Max; q >= q2Min; q -= step) q2Candidates.push(q);
            if (!q2Candidates.includes(q2Min)) q2Candidates.push(q2Min);
          }
        }

        let bestSolution = null;
        for (const q2 of q2Candidates) {
          if (q2 < q2Min || q2 > q2Max) continue;

          let low = q1Min;
          let high = q1Max;
          let bestQ1Found = null;

          while (low <= high) {
            const mid = Math.floor((low + high) / 2);
            const candMix = { [c1Id]: mid, [c2Id]: q2 };
            const candLinOk = Object.keys(capacities).every(pid => {
              const u = consIds.reduce((sum, c) => sum + (candMix[c] || 0) * (loads[c]?.[pid] || 0), 0);
              return u <= capacities[pid].totalMinutes;
            });

            if (!candLinOk) {
              high = mid - 1;
              continue;
            }

            const res = this.isSimulationFeasible(candMix, consistances, postes, dPeriod);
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
        } else {
          const res = this.isSimulationFeasible(bestMix, consistances, postes, dPeriod);
          bestMakespan = res.makespan;
        }
      }

    } else if (consIds.length === 1) {
      const cid = consIds[0];
      let low = minBounds[cid];
      let high = Math.min(maxBounds[cid], 50 * dPeriod);
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const res = this.isSimulationFeasible({ [cid]: mid }, consistances, postes, dPeriod);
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
      let stepMix = { ...minBounds };
      let improved = true;
      while (improved) {
        improved = false;
        for (const cid of consIds) {
          if (stepMix[cid] < maxBounds[cid]) {
            const testMix = { ...stepMix, [cid]: stepMix[cid] + 1 };
            const res = this.isSimulationFeasible(testMix, consistances, postes, dPeriod);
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

    if (bestMakespan === 0 && bestTotal > 0) {
      const res = this.isSimulationFeasible(bestMix, consistances, postes, dPeriod);
      bestMakespan = res.makespan;
    }

    // 4. Charge des postes et diagnostic goulot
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

    const allEnds = Object.values(cap1).map(c => c.openEnd);
    const allStarts = Object.values(cap1).map(c => c.openStart);
    const minOpenEnd = Math.min(...allEnds);
    const maxOpenEnd = Math.max(...allEnds);
    const minOpenStart = Math.min(...allStarts);
    const hasEarlyClosing = minOpenEnd < maxOpenEnd;
    const earlyPostes = Object.values(cap1).filter(c => c.openEnd <= minOpenEnd);
    const earlyNames = earlyPostes.map(c => c.nom).join(' / ');

    let bottleneckNom = bottleneckId ? capacities[bottleneckId].nom : "";
    let temporalBottleneck = "";
    if (hasEarlyClosing && dPeriod === 1) {
      bottleneckNom = `${earlyNames} (fermé à ${String(Math.floor(minOpenEnd / 60)).padStart(2, '0')}:${String(minOpenEnd % 60).padStart(2, '0')})`;
      temporalBottleneck = `${earlyNames} fermé à ${String(Math.floor(minOpenEnd / 60)).padStart(2, '0')}:${String(minOpenEnd % 60).padStart(2, '0')}`;
      bottleneckId = earlyPostes[0].id;
    }

    const dayNum = bestMakespan > 0 ? Math.floor(bestMakespan / 1440) + 1 : 1;
    const minInDay = bestMakespan > 0 ? bestMakespan % 1440 : 0;
    const endH = String(Math.floor(minInDay / 60)).padStart(2, '0');
    const endM = String(minInDay % 60).padStart(2, '0');
    const endTimeStr = `${endH}:${endM}`;
    const criticalClosingStr = `${String(Math.floor(minOpenEnd / 60)).padStart(2, '0')}:${String(minOpenEnd % 60).padStart(2, '0')}`;

    const activeDayMinutes = Math.max(1, maxOpenEnd - minOpenStart);
    const frac = Math.max(0.0, Math.min(1.0, (minInDay - minOpenStart) / activeDayMinutes));
    let daysFloat = parseFloat(((dayNum - 1) + frac).toFixed(1));
    if (daysFloat < 0.1) daysFloat = 0.1;
    const daysFloatStr = String(daysFloat).replace('.', ',');

    let execDurationStr = "";
    if (dayNum === 1) {
      execDurationStr = `Terminé à ${endTimeStr} le Jour 1`;
    } else {
      execDurationStr = `Réalisable en ${daysFloatStr} jours ouvrés (Terminé à ${endTimeStr} le Jour ${dayNum})`;
    }

    const dailyRate = dPeriod > 0 ? parseFloat((bestTotal / dPeriod).toFixed(1)) : bestTotal;
    const dailyRateStr = Number.isInteger(dailyRate)
      ? `${dailyRate} essieux / jour`
      : `${String(dailyRate).replace('.', ',')} essieux / jour`;

    const totalPeriodStr = `${bestTotal} essieux sur ${dPeriod} jour${dPeriod > 1 ? 's' : ''}`;

    return {
      success: true,
      total: bestTotal,
      mix: bestMix,
      horizonDays: dPeriod,
      dailyRate: dailyRate,
      dailyRateStr: dailyRateStr,
      totalPeriodStr: totalPeriodStr,
      executionDurationStr: execDurationStr,
      executionDaysFloat: daysFloat,
      endDay: dayNum,
      endTimeStr: endTimeStr,
      endMinutes: bestMakespan,
      criticalClosingStr: criticalClosingStr,
      temporalBottleneck: temporalBottleneck,
      bottleneckNom: bottleneckNom,
      bottleneckPosteId: bottleneckId,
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
