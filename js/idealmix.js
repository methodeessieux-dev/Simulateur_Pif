/**
 * js/idealmix.js — Solveur d'optimisation et Gestionnaire de l'onglet « Mix Idéal »
 * Conforme au standard LORMAFER (Mode A autonome & Mode B connecté)
 */

class IdealMixOptimizer {
  constructor() {
    this.constraints = {}; // { [consId]: { min: 0, max: null } }
  }

  parseTimeToMinutes(str) {
    if (!str) return 0;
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
        : null;
    });

    // 1. Vérification de faisabilité des minima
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

    // 2. Branch and Bound
    let bestMix = { ...minBounds };
    let bestTotal = Object.values(bestMix).reduce((a, b) => a + b, 0);

    const upperLimits = {};
    consIds.forEach(cId => {
      let limit = 999;
      if (maxBounds[cId] !== null) limit = Math.min(limit, maxBounds[cId]);
      for (const [pId, dur] of Object.entries(loads[cId] || {})) {
        if (dur > 0 && capacities[pId]) {
          const rem = capacities[pId].totalMinutes - initialUsage[pId];
          limit = Math.min(limit, minBounds[cId] + Math.floor(rem / dur));
        }
      }
      upperLimits[cId] = Math.max(minBounds[cId], limit);
    });

    const solve = (idx, currentMix, currentUsage, currentTotal) => {
      if (idx === consIds.length) {
        if (currentTotal > bestTotal) {
          bestTotal = currentTotal;
          bestMix = { ...currentMix };
        }
        return;
      }

      const cId = consIds[idx];
      const minQ = minBounds[cId];
      let maxQ = upperLimits[cId];

      for (const [pId, dur] of Object.entries(loads[cId] || {})) {
        if (dur > 0 && capacities[pId]) {
          const avail = capacities[pId].totalMinutes - currentUsage[pId];
          maxQ = Math.min(maxQ, (currentMix[cId] || minQ) + Math.floor(avail / dur));
        }
      }

      for (let q = maxQ; q >= minQ; q--) {
        const addedQ = q - minQ;
        let feasible = true;
        const newUsage = { ...currentUsage };
        for (const [pId, dur] of Object.entries(loads[cId] || {})) {
          if (newUsage[pId] !== undefined) {
            newUsage[pId] += addedQ * dur;
            if (newUsage[pId] > capacities[pId].totalMinutes + 1e-4) {
              feasible = false;
              break;
            }
          }
        }
        if (feasible) {
          currentMix[cId] = q;
          let potential = currentTotal + addedQ;
          for (let rem = idx + 1; rem < consIds.length; rem++) {
            potential += (upperLimits[consIds[rem]] - minBounds[consIds[rem]]);
          }
          if (potential >= bestTotal) {
            solve(idx + 1, currentMix, newUsage, currentTotal + addedQ);
          }
        }
      }
    };

    solve(0, { ...minBounds }, { ...initialUsage }, bestTotal);

    // 3. Taux de charge et diagnostic goulot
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

    return {
      success: true,
      total: Object.values(bestMix).reduce((a, b) => a + b, 0),
      mix: bestMix,
      postesLoad: postesLoad,
      bottleneckPosteId: bottleneckId,
      bottleneckNom: bottleneckId ? capacities[bottleneckId].nom : "",
      bottleneckPercent: maxPct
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
