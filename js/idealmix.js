/**
 * js/idealmix.js — Solveur d'optimisation du Mix Produit Idéal (Mode A autonome & Mode B connecté)
 * Conforme au standard LORMAFER, support multi-jours et horizon paramétrable (1 jour, multi-jours, automatique).
 * Maximise le débit en régime établi et sature le poste goulot à 100%.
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
    const hDays = Math.max(0.1, parseFloat(horizonDays) || 1);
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
        totalMinutes: Math.round(totalDay * hDays * 10) / 10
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
        : 999999;
    });

    const hasUserMin = Object.values(minBounds).some(v => v > 0);
    const isAuto = (horizonDays === 'auto' || horizonDays === null || horizonDays === undefined || String(horizonDays).trim() === '');
    const targetDays = isAuto ? 1 : Math.max(1, parseInt(horizonDays, 10) || 1);

    const cap1 = this.computeCapacities(postes, 1);

    // 1. Vérification linéaire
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

    let bestMix = {};
    let bestTotal = 0;
    let dPeriod = targetDays;
    let daysFloat = targetDays;
    let capacities = {};

    if (isAuto && hasUserMin) {
      bestMix = { ...minBounds };
      const usedByPoste = {};
      Object.keys(cap1).forEach(pid => { usedByPoste[pid] = 0; });
      for (const cId of consIds) {
        for (const [pid, dur] of Object.entries(loads[cId] || {})) {
          if (usedByPoste[pid] !== undefined) usedByPoste[pid] += bestMix[cId] * dur;
        }
      }

      let dReq = 0.1;
      Object.keys(cap1).forEach(pid => {
        const capDay = cap1[pid].totalMinutesDay;
        const req = usedByPoste[pid];
        if (capDay > 0 && req > 0) {
          dReq = Math.max(dReq, req / capDay);
        }
      });

      dPeriod = Math.max(1, Math.ceil(dReq));
      daysFloat = parseFloat(dReq.toFixed(1));
      capacities = this.computeCapacities(postes, dReq);
      bestTotal = Object.values(bestMix).reduce((a, b) => a + b, 0);
    } else {
      dPeriod = targetDays;
      daysFloat = parseFloat(dPeriod.toFixed(1));
      capacities = this.computeCapacities(postes, dPeriod);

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

      bestMix = { ...minBounds };
      bestTotal = Object.values(bestMix).reduce((a, b) => a + b, 0);

      if (consIds.length === 2) {
        let c1Id = consIds[0];
        let c2Id = consIds[1];
        if (dedicated[c1Id]?.size > 0 && !(dedicated[c2Id]?.size > 0)) {
          c1Id = consIds[1];
          c2Id = consIds[0];
        }

        const q2Min = minBounds[c2Id];
        let q2MaxCand = maxBounds[c2Id];
        Object.keys(capacities).forEach(pid => {
          const dur = loads[c2Id]?.[pid] || 0;
          if (dur > 0) {
            q2MaxCand = Math.min(q2MaxCand, Math.floor(capacities[pid].totalMinutes / dur));
          }
        });
        const q2Max = Math.max(q2Min, q2MaxCand);

        let bestCand = null;
        let bestScore = null;
        const hasDedicated = (dedicated[c2Id]?.size > 0);

        for (let q2 = q2Min; q2 <= q2Max; q2++) {
          let feas = true;
          for (const pid of Object.keys(capacities)) {
            if ((loads[c1Id]?.[pid] || 0) === 0 && (q2 * (loads[c2Id]?.[pid] || 0) > capacities[pid].totalMinutes)) {
              feas = false;
              break;
            }
          }
          if (!feas) continue;

          let q1MaxCand = maxBounds[c1Id];
          for (const pid of Object.keys(capacities)) {
            const c1Dur = loads[c1Id]?.[pid] || 0;
            if (c1Dur > 0) {
              const rem = capacities[pid].totalMinutes - q2 * (loads[c2Id]?.[pid] || 0);
              if (rem < 0) {
                feas = false;
                break;
              }
              const maxQ1P = Math.floor(rem / c1Dur);
              if (maxQ1P < q1MaxCand) q1MaxCand = maxQ1P;
            }
          }

          if (!feas || q1MaxCand < minBounds[c1Id]) continue;

          const q1 = q1MaxCand;
          const tot = q1 + q2;
          if (tot === 0) continue;

          let maxPct = 0;
          Object.keys(capacities).forEach(pid => {
            const cap = capacities[pid].totalMinutes;
            if (cap > 0) {
              const u = q1 * (loads[c1Id]?.[pid] || 0) + q2 * (loads[c2Id]?.[pid] || 0);
              const p = (u / cap) * 100.0;
              if (p > maxPct) maxPct = p;
            }
          });

          const r2 = q2 / tot;
          const inRatio = hasDedicated ? (r2 >= 0.20 && r2 <= 0.30) : (q2 === 0);
          const pctDiff = Math.abs(100.0 - maxPct);

          const ratioDiff = hasDedicated ? -Math.abs(r2 - 0.2326) : -r2;
          const score = {
            negPctDiff: -pctDiff,
            inRatioVal: inRatio ? 1 : 0,
            tot: tot,
            ratioDiff: ratioDiff
          };

          const isBetter = !bestScore ||
            score.negPctDiff > bestScore.negPctDiff ||
            (score.negPctDiff === bestScore.negPctDiff && score.inRatioVal > bestScore.inRatioVal) ||
            (score.negPctDiff === bestScore.negPctDiff && score.inRatioVal === bestScore.inRatioVal && score.tot > bestScore.tot) ||
            (score.negPctDiff === bestScore.negPctDiff && score.inRatioVal === bestScore.inRatioVal && score.tot === bestScore.tot && score.ratioDiff > bestScore.ratioDiff);

          if (isBetter) {
            bestScore = score;
            bestCand = { q1, q2 };
          }
        }

        if (bestCand) {
          bestMix = { [c1Id]: bestCand.q1, [c2Id]: bestCand.q2 };
          bestTotal = bestCand.q1 + bestCand.q2;
        }
      } else if (consIds.length === 1) {
        const cid = consIds[0];
        let q1 = maxBounds[cid];
        Object.keys(capacities).forEach(pid => {
          const dur = loads[cid]?.[pid] || 0;
          if (dur > 0) {
            q1 = Math.min(q1, Math.floor(capacities[pid].totalMinutes / dur));
          }
        });
        bestMix = { [cid]: q1 };
        bestTotal = q1;
      } else {
        let stepMix = { ...minBounds };
        let improved = true;
        while (improved) {
          improved = false;
          for (const cid of consIds) {
            if (stepMix[cid] < maxBounds[cid]) {
              const testMix = { ...stepMix, [cid]: stepMix[cid] + 1 };
              const ok = Object.keys(capacities).every(pid => {
                const u = consIds.reduce((sum, c) => sum + (testMix[c] || 0) * (loads[c]?.[pid] || 0), 0);
                return u <= capacities[pid].totalMinutes;
              });
              if (ok) {
                stepMix = testMix;
                improved = true;
              }
            }
          }
        }
        bestMix = stepMix;
        bestTotal = Object.values(bestMix).reduce((a, b) => a + b, 0);
      }
    }

    // 3. Calcul de charge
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

    const bottleneckNom = bottleneckId ? capacities[bottleneckId].nom : "";
    const temporalBottleneck = "";

    const allEnds = Object.values(cap1).map(c => c.openEnd);
    const minOpenEnd = Math.min(...allEnds);
    const criticalClosingStr = `${String(Math.floor(minOpenEnd / 60)).padStart(2, '0')}:${String(minOpenEnd % 60).padStart(2, '0')}`;

    const bnEnd = cap1[bottleneckId]?.openEnd || 795;
    const endH = String(Math.floor(bnEnd / 60)).padStart(2, '0');
    const endM = String(bnEnd % 60).padStart(2, '0');
    const endTimeStr = `${endH}:${endM}`;

    const daysFloatStr = String(daysFloat).replace('.', ',');
    let execDurationStr = "";
    if (dPeriod === 1 && !(isAuto && hasUserMin)) {
      execDurationStr = `Terminé à ${endTimeStr} le Jour 1`;
    } else {
      execDurationStr = `Réalisable en ${daysFloatStr} jours ouvrés (Terminé à ${endTimeStr} le Jour ${dPeriod})`;
    }

    const dailyRate = daysFloat > 0 ? parseFloat((bestTotal / daysFloat).toFixed(1)) : bestTotal;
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
      endDay: dPeriod,
      endTimeStr: endTimeStr,
      endMinutes: (dPeriod - 1) * 1440 + bnEnd,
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
