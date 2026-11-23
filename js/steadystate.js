/**
 * steadystate.js — Planificateur et optimisateur en régime stabilisé
 */

class SteadyStatePlanner {
  constructor() {
    this.sim = typeof window !== 'undefined' && window.simulator ? window.simulator : null;
    this.opt = typeof window !== 'undefined' && window.optimizer ? window.optimizer : null;
  }

  getSimulator() {
    if (this.sim) return this.sim;
    if (typeof window !== 'undefined' && window.simulator) return window.simulator;
    if (typeof global !== 'undefined' && global.simulator) return global.simulator;
    if (typeof simulator !== 'undefined') return simulator;
    try {
      const { Simulator } = require('./simulator.js');
      return new Simulator();
    } catch (e) {
      return null;
    }
  }

  getOptimizer() {
    if (this.opt) return this.opt;
    if (typeof window !== 'undefined' && window.optimizer) return window.optimizer;
    if (typeof global !== 'undefined' && global.optimizer) return global.optimizer;
    if (typeof optimizer !== 'undefined') return optimizer;
    try {
      const { Optimizer } = require('./optimizer.js');
      return new Optimizer(this.getSimulator());
    } catch (e) {
      return null;
    }
  }

  _getIdealMixOptimizer() {
    if (typeof window !== 'undefined' && window.idealMixOptimizer) return window.idealMixOptimizer;
    if (typeof IdealMixOptimizer !== 'undefined') return new IdealMixOptimizer();
    try {
      const { IdealMixOptimizer: IMO } = require('./idealmix.js');
      return new IMO();
    } catch (e) {
      return null;
    }
  }

  _getComputeDailyUnionMinutes() {
    if (typeof window !== 'undefined' && typeof window.computeDailyUnionMinutes === 'function') {
      return window.computeDailyUnionMinutes;
    }
    if (typeof computeDailyUnionMinutes === 'function') return computeDailyUnionMinutes;
    try {
      const { computeDailyUnionMinutes: fn } = require('./simulator.js');
      if (typeof fn === 'function') return fn;
    } catch (e) {}
    return null;
  }

  _getPosteRessource(p) {
    if (!p) return null;
    const raw = Object.prototype.hasOwnProperty.call(p, 'ressourcePartagee')
      ? p.ressourcePartagee
      : p.ressource_partagee;
    if (raw === null || raw === undefined) return null;
    const val = String(raw).trim();
    return val || null;
  }

  _pyRound(val) {
    const n = +val;
    if (Number.isNaN(n) || !Number.isFinite(n)) return 0;
    const floor = Math.floor(n);
    const diff = n - floor;
    if (Math.abs(diff - 0.5) < 1e-9) {
      return (floor % 2 === 0) ? floor : floor + 1;
    }
    return Math.round(n);
  }

  /**
   * Distribute a total number of items as evenly as possible into a number of bins.
   */
  _distribute(total, bins) {
    if (bins <= 0) return [];
    const base = Math.floor(total / bins);
    const extra = total % bins;
    const result = Array(bins).fill(base);
    for (let i = 0; i < extra; i++) {
      result[i]++;
    }
    return result;
  }

  /**
   * Generates automatic preloads: 1 axle of a target consistance per active post.
   */
  _generateAutoPreloads(targetObj, postes, consistances) {
    const preloads = {};
    postes.forEach(p => {
      // Find a consistance in targetObj that has an operation on this post
      const consId = Object.keys(targetObj).find(cId => {
        const cons = consistances.find(c => c.id === cId);
        return cons && cons.operations.some(op => op.posteId === p.id);
      });
      if (consId) {
        preloads[p.id] = { [consId]: 1 };
      }
    });
    return preloads;
  }

  /**
   * Generates the list of axles for a single day's target.
   * @param {object} targetObj — { [consistanceId]: targetQty }
   * @param {Array} consistances
   * @returns {Array} — [{ id, nom, consistanceId }]
   */
  generateDailyMix(targetObj, consistances) {
    const dailyMix = [];
    let counter = 1;
    for (const [consId, qty] of Object.entries(targetObj)) {
      const cons = consistances.find(c => c.id === consId);
      if (!cons || qty <= 0) continue;
      for (let i = 0; i < qty; i++) {
        dailyMix.push({
          id: `ess_ss_daily_${consId}_${i}_${Date.now()}`,
          nom: `${cons.nom.slice(0, 3)}-${String(counter++).padStart(2, '0')}`,
          consistanceId: consId
        });
      }
    }
    return dailyMix;
  }

  /**
   * Optimizes the daily mix to find the ideal sequencing in steady state.
   */
  optimizeDailySequence(dailyMix, postes, consistances) {
    if (dailyMix.length === 0) return { sequence: [], makespan: 0 };
    
    // Create 24/7 virtual posts for optimization purposes (gives the absolute minimum makespan)
    const virtualPostes = postes.map(p => ({
      ...p,
      openStart: '00:00',
      openEnd: '24:00'
    }));

    // Choose the best method based on size
    const optInstance = this.getOptimizer();
    const method = dailyMix.length <= 8 ? 'exhaustive' : 'neh';
    const result = optInstance.optimize(method, dailyMix, virtualPostes, consistances, {
      preloads: {}
    });

    return {
      sequence: result.sequence,
      makespan: result.makespan
    };
  }

  /**
   * Calculates the ideal operating hours for each post to process the daily target.
   * We shift the schedule so the first task starts at startHour (e.g. 06:00).
   * In steady-state multi-day flow (Day >= 2), extracts the primed daily cycle from Day J (default: Day 3),
   * normalized to [0, 1440[ relative to baseMinutes (06:00), with openStart=0 and openEnd=1440 for clean Gantt rendering.
   */
  calculateIdealHours(optimizedSequence, postes, consistances, startHourStr = '06:00', freezeStartHour = true, autoPreload = false, targetObj = {}, steadyStateDay = 3) {
    if ((!optimizedSequence || optimizedSequence.length === 0) && (!targetObj || Object.keys(targetObj).length === 0)) {
      return { postesHours: {}, makespan: 0, tasks: [], day: 1 };
    }

    // En régime stabilisé multi-jours (Day >= 2), extraire le cycle quotidien type du Jour J (défaut: Jour 3)
    const hasTargetObj = targetObj && Object.values(targetObj).some(v => (parseInt(v, 10) || 0) > 0);
    if (hasTargetObj && steadyStateDay && steadyStateDay >= 2) {
      const openStarts = (postes || [])
        .filter(p => p.openStart)
        .map(p => this._parseTimeToMinutes(p.openStart));
      const earliestPosteOpen = openStarts.length > 0
        ? Math.min(...openStarts)
        : this._parseTimeToMinutes(startHourStr || '06:00');
      const baseMinutes = Math.min(this._parseTimeToMinutes(startHourStr || '06:00'), earliestPosteOpen);

      const simDays = Math.max(3, steadyStateDay);
      const multiSim = this.simulateMultiDay(
        targetObj,
        24,
        postes,
        consistances,
        simDays,
        autoPreload
      );

      const dayStart = (steadyStateDay - 1) * 1440 + baseMinutes;
      const dayEnd = dayStart + 1440;

      const dayTasks = (multiSim.tasks || []).filter(t => t.start < dayEnd && t.end > dayStart);
      const normalizedTasks = [];

      for (const t of dayTasks) {
        const normT = { ...t };
        const normStart = Math.max(baseMinutes, t.start - dayStart + baseMinutes);
        const normEnd = Math.min(baseMinutes + 1440, t.end - dayStart + baseMinutes);
        normT.start = normStart;
        normT.end = normEnd;
        normT.duree = t.duree !== undefined ? t.duree : Math.max(1, normEnd - normStart);
        if (normT.departure !== undefined) {
          normT.departure = Math.min(baseMinutes + 1440, Math.max(normStart, t.departure - dayStart + baseMinutes));
        }

        // Normalisation des segments de blocage dans la fenêtre horloge [base, base+1440[
        const normalizedBlocageSegments = [];
        for (const seg of (t.blocageSegments || [])) {
          const bs = seg[0];
          const be = seg[1];
          const nbs = Math.max(baseMinutes, bs - dayStart + baseMinutes);
          const nbe = Math.min(baseMinutes + 1440, be - dayStart + baseMinutes);
          if (nbe > nbs) {
            normalizedBlocageSegments.push([nbs, nbe]);
          }
        }
        normT.blocageSegments = normalizedBlocageSegments;
        normT.blocage = normalizedBlocageSegments.reduce((sum, s) => sum + (s[1] - s[0]), 0);

        // Normalisation des segments d'usinage (ressources partagées) dans la fenêtre horloge [base, base+1440]
        if (Array.isArray(t.workSegments)) {
          const normalizedWorkSegments = [];
          for (const seg of t.workSegments) {
            const ws = seg[0];
            const we = seg[1];
            const ns = Math.max(baseMinutes, ws - dayStart + baseMinutes);
            const ne = Math.min(baseMinutes + 1440, we - dayStart + baseMinutes);
            if (ne > ns) {
              normalizedWorkSegments.push([ns, ne]);
            }
          }
          normT.workSegments = normalizedWorkSegments;
          if (normalizedWorkSegments.length > 0) {
            normT.duree = normalizedWorkSegments.reduce((sum, s) => sum + (s[1] - s[0]), 0);
          }
        }

        // openStart/openEnd réels du poste conservés : fins de poste respectées + hachures de fermeture

        normalizedTasks.push(normT);
      }

      normalizedTasks.sort((a, b) => a.start - b.start || a.end - b.end);

      const postesHours = {};
      for (const p of postes) {
        const pTasks = normalizedTasks.filter(t => t.posteId === p.id);
        if (pTasks.length === 0) {
          postesHours[p.id] = {
            active: false,
            openStart: this._formatMinutesToTime(baseMinutes),
            openEnd: this._formatMinutesToTime(baseMinutes),
            duration: 0,
            startMin: baseMinutes,
            endMin: baseMinutes
          };
          continue;
        }

        const effEnd = t => (typeof t.openEnd === 'number' && t.openEnd < 1440 && t.start < t.openEnd) ? Math.min(t.end, t.openEnd) : t.end;
        const startMinRel = freezeStartHour ? 0 : Math.min(...pTasks.map(t => t.start)) - baseMinutes;
        const endMinRel = Math.max(...pTasks.map(effEnd)) - baseMinutes;
        const duration = Math.max(0, endMinRel - startMinRel);

        const absStart = baseMinutes + startMinRel;
        const absEnd = baseMinutes + endMinRel;

        postesHours[p.id] = {
          active: true,
          openStart: this._formatMinutesToTime(absStart),
          openEnd: this._formatMinutesToTime(absEnd),
          duration: duration,
          startMin: absStart,
          endMin: absEnd
        };
      }

      const makespan = normalizedTasks.length > 0
        ? Math.max(...normalizedTasks.map(t => t.end))
        : 0;

      return {
        postesHours,
        makespan,
        tasks: normalizedTasks,
        day: steadyStateDay
      };
    }

    if (!optimizedSequence || optimizedSequence.length === 0) {
      return { postesHours: {}, makespan: 0, tasks: [], day: 1 };
    }

    const virtualPostes = postes.map(p => ({
      ...p,
      openStart: '00:00',
      openEnd: '24:00'
    }));

    const preloads = autoPreload ? this._generateAutoPreloads(targetObj, postes, consistances) : {};

    // Simulate the daily optimized sequence on 24/7 posts
    const simInstance = this.getSimulator();
    const simResult = simInstance.simulate(optimizedSequence, virtualPostes, consistances, preloads);
    const tasks = simResult.tasks;

    const baseMinutes = this._parseTimeToMinutes(startHourStr);
    const postesHours = {};

    postes.forEach(p => {
      const posteTasks = tasks.filter(t => t.posteId === p.id);
      if (posteTasks.length === 0) {
        // No tasks on this post
        postesHours[p.id] = {
          active: false,
          openStart: startHourStr,
          openEnd: startHourStr,
          duration: 0,
          startMin: baseMinutes,
          endMin: baseMinutes
        };
        return;
      }

      // Find first start and last end
      const startMinRelative = freezeStartHour ? 0 : Math.min(...posteTasks.map(t => t.start));
      const endMinRelative = Math.max(...posteTasks.map(t => t.end));
      const duration = endMinRelative - startMinRelative;

      const absoluteStart = baseMinutes + startMinRelative;
      const absoluteEnd = baseMinutes + endMinRelative;

      postesHours[p.id] = {
        active: true,
        openStart: this._formatMinutesToTime(absoluteStart),
        openEnd: this._formatMinutesToTime(absoluteEnd),
        duration: duration,
        startMin: absoluteStart,
        endMin: absoluteEnd
      };
    });

    return {
      postesHours,
      makespan: simResult.makespan,
      tasks,
      day: 1
    };
  }

  /**
   * Simulates the workshop over 5 days to check stability.
   * Axles arrive in batches at the specified frequency.
   * The workshop operates under its CURRENT configured opening hours.
   */
  simulateMultiDay(targetObj, frequencyHours, postes, consistances, simDays = 5, autoPreload = false) {
    const totalMinutes = simDays * 24 * 60;
    const batchIntervalMinutes = frequencyHours * 60;
    const totalBatches = Math.floor((simDays * 24) / frequencyHours);

    // 1. Generate all axles distributed across batches
    const axlesList = [];
    let axleCounter = 1;

    // For each consistance, distribute its 5-day target across the batches
    const targetDistributions = {};
    for (const [consId, dailyQty] of Object.entries(targetObj)) {
      const totalQty = dailyQty * simDays;
      targetDistributions[consId] = this._distribute(totalQty, totalBatches);
    }

    // Populate batches
    for (let b = 0; b < totalBatches; b++) {
      const arrivalTime = b * batchIntervalMinutes;
      const batchAxles = [];

      for (const [consId, dist] of Object.entries(targetDistributions)) {
        const qty = dist[b] || 0;
        const cons = consistances.find(c => c.id === consId);
        if (!cons || qty <= 0) continue;

        for (let i = 0; i < qty; i++) {
          batchAxles.push({
            id: `ess_ss_multiday_${b}_${consId}_${i}`,
            nom: `${cons.nom.slice(0, 3)}-B${b+1}-${String(i+1).padStart(2, '0')}`,
            consistanceId: consId,
            arrivalTime: arrivalTime
          });
        }
      }

      // Optimize sequence within this batch to be realistic
      if (batchAxles.length > 0) {
        const optimizedBatch = this._optimizeBatchSequenceLocal(batchAxles, postes, consistances);
        axlesList.push(...optimizedBatch);
      }
    }

    if (axlesList.length === 0) {
      return { tasks: [], makespan: 0, stats: {}, isStable: true, saturationByPoste: {}, saturationByRessource: {}, totalAxlesSimulated: 0 };
    }

    const preloads = autoPreload ? this._generateAutoPreloads(targetObj, postes, consistances) : {};

    // 2. Run simulation with CURRENT configured poste hours
    const simInstance = this.getSimulator();
    const simResult = simInstance.simulate(axlesList, postes, consistances, preloads);
    const tasks = simResult.tasks;

    // 3. Compute stability and saturation metrics
    const saturationByPoste = {};

    postes.forEach(p => {
      const pTasks = tasks.filter(t => t.posteId === p.id);
      const totalWorkTime = pTasks.reduce((sum, t) => sum + t.duree, 0);

      // Calculate the total opening time available on this poste over 5 days
      const openStart = this._parseTimeToMinutes(p.openStart || '00:00');
      const openEnd = this._parseTimeToMinutes(p.openEnd || '23:59');
      let dailyOpeningMinutes = openEnd - openStart;
      if (dailyOpeningMinutes < 0) dailyOpeningMinutes = 0;
      
      const empl = Math.max(1, parseInt(p.emplacements, 10) || 1);
      const totalCapacityMinutes = dailyOpeningMinutes * simDays * empl;
      const saturationRate = totalCapacityMinutes > 0
        ? Math.round((totalWorkTime / totalCapacityMinutes) * 100)
        : 0;

      const endsAfterPeriod = pTasks.some(t => t.end > totalMinutes);
      const posteStable = (saturationRate <= 100);

      saturationByPoste[p.id] = {
        nom: p.nom,
        saturationRate,
        totalWorkTime,
        totalCapacityMinutes,
        isStable: posteStable,
        endsAfterPeriod
      };
    });

    // Diagnostic de stabilité en régime permanent (flux continu multi-jours) :
    // 1. Tous les postes et toutes les ressources partagées doivent présenter une charge <= 100%.
    // 2. Conservation du débit et encours borné :
    //    - L'encours journalier (WIP) ne doit pas diverger d'un jour sur l'autre (J >= 2)
    //    - L'intervalle de complétion des lots successifs ne doit pas dériver
    const groups = {};
    postes.forEach(p => {
      const gName = this._getPosteRessource(p);
      if (gName) {
        if (!groups[gName]) groups[gName] = [];
        groups[gName].push(p);
      }
    });

    const computeUnion = this._getComputeDailyUnionMinutes();
    const saturationByRessource = {};
    for (const [gName, gPostes] of Object.entries(groups)) {
      const gPids = new Set(gPostes.map(p => p.id));
      const gTasks = tasks.filter(t => gPids.has(t.posteId));
      const totalWorkTime = gTasks.reduce((sum, t) => sum + t.duree, 0);

      const dailyUnionMinutes = computeUnion ? computeUnion(gPostes) : 0;
      const totalCapacityMinutes = dailyUnionMinutes * simDays;
      const saturationRate = totalCapacityMinutes > 0
        ? this._pyRound((totalWorkTime / totalCapacityMinutes) * 100)
        : 0;
      const endsAfterPeriod = gTasks.some(t => t.end > totalMinutes);
      const resStable = (saturationRate <= 100);

      saturationByRessource[gName] = {
        nom: gName,
        postes: gPostes.map(p => p.nom || p.id),
        postesIds: gPostes.map(p => p.id),
        saturationRate,
        totalWorkTime,
        totalCapacityMinutes,
        isStable: resStable,
        endsAfterPeriod
      };
    }

    const allPostesStable = Object.values(saturationByPoste).every(pInfo => pInfo.isStable);
    const allRessourcesStable = Object.values(saturationByRessource).every(rInfo => rInfo.isStable);
    let isStable = allPostesStable && allRessourcesStable;

    if (isStable && totalBatches > 1) {
      const axleEnds = {};
      for (const t of tasks) {
        const axId = t.essieuxId;
        axleEnds[axId] = Math.max(axleEnds[axId] || 0, t.end);
      }

      // Suivi des encours (WIP) à chaque jalon quotidien J (t = J * 1440)
      const dailyWip = [];
      for (let j = 1; j <= simDays; j++) {
        const tJ = j * 1440;
        let wipJ = 0;
        for (const ax of axlesList) {
          const arr = ax.arrivalTime || 0;
          const end = axleEnds[ax.id] || 0;
          if (arr < tJ && end > tJ) {
            wipJ++;
          }
        }
        dailyWip.push(wipJ);
      }

      // Vérification encours borné : en régime permanent (J >= 2), l'encours ne doit pas dériver
      let wipExploding = false;
      if (dailyWip.length >= 3) {
        for (let j = 2; j < dailyWip.length; j++) {
          if (dailyWip[j] - dailyWip[j - 1] > 2) {
            wipExploding = true;
            break;
          }
        }
      }

      // Dérive d'espacement des fins de lots successifs
      const batchEnds = [];
      for (let b = 0; b < totalBatches; b++) {
        const prefix = `ess_ss_multiday_${b}_`;
        let maxBEnd = -Infinity;
        for (const ax of axlesList) {
          if (ax.id.startsWith(prefix) && axleEnds[ax.id] !== undefined) {
            if (axleEnds[ax.id] > maxBEnd) {
              maxBEnd = axleEnds[ax.id];
            }
          }
        }
        if (maxBEnd > -Infinity) {
          batchEnds.push(maxBEnd);
        }
      }

      let batchDrift = false;
      if (batchEnds.length >= 2) {
        for (let b = 1; b < batchEnds.length; b++) {
          if ((batchEnds[b] - batchEnds[b - 1]) > batchIntervalMinutes * 1.35) {
            batchDrift = true;
            break;
          }
        }
      }

      if (wipExploding || batchDrift) {
        isStable = false;
      }
    }

    return {
      tasks,
      makespan: simResult.makespan,
      isStable,
      saturationByPoste,
      saturationByRessource,
      totalAxlesSimulated: axlesList.length
    };
  }

  /**
   * Helper to quickly sort/optimize a single batch.
   */
  _optimizeBatchSequenceLocal(batchAxles, postes, consistances) {
    if (batchAxles.length <= 1) return batchAxles;

    // Si le lot contient plusieurs consistances, appliquer l'entrelacement Heijunka (Bresenham)
    // pour garantir l'espacement protecteur régulier entre consistances (IS2) sans blocage machine.
    const cCounts = {};
    for (const ax of batchAxles) {
      const cid = ax.consistanceId;
      cCounts[cid] = (cCounts[cid] || 0) + 1;
    }

    if (Object.keys(cCounts).length > 1) {
      const opt = this._getIdealMixOptimizer();
      if (opt && typeof opt.buildHeijunkaSequence === 'function') {
        const heijunkaPattern = opt.buildHeijunkaSequence(cCounts, consistances, postes);
        const byCons = {};
        for (const cid of Object.keys(cCounts)) {
          byCons[cid] = [];
        }
        for (const ax of batchAxles) {
          byCons[ax.consistanceId].push(ax);
        }
        const result = [];
        for (const item of heijunkaPattern) {
          const cid = item.consistanceId;
          if (byCons[cid] && byCons[cid].length > 0) {
            result.push(byCons[cid].shift());
          }
        }
        for (const cid of Object.keys(byCons)) {
          if (byCons[cid].length > 0) {
            result.push(...byCons[cid]);
          }
        }
        return result;
      }
    }

    // We can use a simple NEH sort on 24/7 virtual postes to order the batch
    const virtualPostes = postes.map(p => ({ ...p, openStart: '00:00', openEnd: '24:00' }));
    const optInstance = this.getOptimizer();
    const result = optInstance.neh(batchAxles, virtualPostes, consistances, {});
    // Keep arrivalTime on the sorted axles
    const arrivalTime = batchAxles[0].arrivalTime;
    result.sequence.forEach(ax => {
      ax.arrivalTime = arrivalTime;
    });
    return result.sequence;
  }

  // ── Helper Time Methods ───────────────────────────────────────────────────

  _parseTimeToMinutes(timeStr) {
    if (!timeStr) return 0;
    if (timeStr === '24:00') return 1440;
    const [h, m] = timeStr.split(':').map(Number);
    const total = (h || 0) * 60 + (m || 0);
    if (total === 23 * 60 + 59) return 1440;
    return total;
  }

  _formatMinutesToTime(mins) {
    const roundedMins = Math.round(mins);
    const dayOffset = Math.floor(roundedMins / 1440);
    const dayMinutes = roundedMins % 1440;
    const h = Math.floor(dayMinutes / 60);
    const m = dayMinutes % 60;
    const timeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    return dayOffset > 0 ? `J${dayOffset + 1} ${timeStr}` : timeStr;
  }

  /**
   * Déclenche la planification en régime stabilisé avec ou sans objectifs injectés.
   */
  planify(targets = null) {
    if (targets && typeof document !== 'undefined') {
      const container = document.getElementById('ss-targets-inputs');
      if (container) {
        for (const [cid, qty] of Object.entries(targets)) {
          const inp = container.querySelector(`.ss-target-row-input[data-cons-id="${cid}"]`);
          if (inp) inp.value = qty;
        }
      }
    }
    if (typeof window !== 'undefined' && window.app && typeof window.app._runSteadyStateAnalysis === 'function') {
      return window.app._runSteadyStateAnalysis();
    }
    return null;
  }

  /**
   * Câble les écouteurs IHM pour l'onglet Régime Stabilisé (notamment le bouton Calculer le Lot Idéal)
   */
  bindUI() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('btn-ss-calculate-ideal-lot');
    if (btn && !btn._hasCalculateListener) {
      btn._hasCalculateListener = true;
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        btn.disabled = true;
        const origText = btn.innerHTML;
        btn.innerHTML = '⏳ Calcul du lot…';
        try {
          const consistances = (typeof window !== 'undefined' && window.app?.cfg)
            ? window.app.cfg.getConsistances()
            : (typeof window !== 'undefined' && window.configManager ? window.configManager.getConsistances() : []);
          const postes = (typeof window !== 'undefined' && window.app?.cfg)
            ? window.app.cfg.getPostes()
            : (typeof window !== 'undefined' && window.configManager ? window.configManager.getPostes() : []);

          let optResult = null;
          // Essai API en Mode B
          try {
            const resp = await fetch('/api/idealmix/steadystate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ consistances, postes, batchArrivalTime: '06:00' })
            });
            if (resp.ok) {
              optResult = await resp.json();
            }
          } catch (_) {}

          // Fallback autonome Mode A
          if (!optResult || !optResult.success) {
            const imo = this._getIdealMixOptimizer();
            if (imo) {
              optResult = imo.computeSteadyStateMix(consistances, postes, {}, null, '06:00');
            }
          }

          if (optResult && optResult.success && optResult.mix) {
            // Fréquence quotidienne 24h & heure 06:00
            const freqEl = document.getElementById('ss-frequency');
            if (freqEl) freqEl.value = '24';
            const startHourEl = document.getElementById('ss-start-hour');
            if (startHourEl) startHourEl.value = '06:00';

            // Remplir les inputs cibles
            const container = document.getElementById('ss-targets-inputs');
            if (container) {
              for (const [cid, qty] of Object.entries(optResult.mix)) {
                const inp = container.querySelector(`.ss-target-row-input[data-cons-id="${cid}"]`);
                if (inp) inp.value = qty;
              }
            }

            if (typeof window !== 'undefined' && window.app && typeof window.app._toast === 'function') {
              window.app._toast(`Lot idéal calculé : ${optResult.total} essieux/jour (Charge max atelier) !`, 'success');
            }

            // Lancer la planification
            this.planify(optResult.mix);
          } else {
            if (typeof window !== 'undefined' && window.app && typeof window.app._toast === 'function') {
              window.app._toast('Impossible de calculer le lot idéal : ' + (optResult?.error || 'erreur inconnue'), 'error');
            }
          }
        } catch (err) {
          console.error('Erreur calcul lot idéal:', err);
        } finally {
          btn.disabled = false;
          btn.innerHTML = origText;
        }
      });
    }
  }
}

if (typeof window !== 'undefined') {
  window.steadyStatePlanner = new SteadyStatePlanner();
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.steadyStatePlanner.bindUI());
    } else {
      window.steadyStatePlanner.bindUI();
    }
  }
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SteadyStatePlanner };
}
