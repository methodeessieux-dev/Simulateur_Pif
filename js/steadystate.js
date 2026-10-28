/**
 * steadystate.js — Planificateur et optimisateur en régime stabilisé
 */

class SteadyStatePlanner {
  constructor() {
    this.sim = window.simulator;
    this.opt = window.optimizer;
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
    const method = dailyMix.length <= 8 ? 'exhaustive' : 'neh';
    const result = this.opt.optimize(method, dailyMix, virtualPostes, consistances, {
      preloads: {}
    });

    return {
      sequence: result.sequence,
      makespan: result.makespan
    };
  }

  /**
   * Calculates the ideal operating hours for each post to process the daily target.
   * We shift the schedule so the first task starts at startHour (e.g. 07:00).
   */
  calculateIdealHours(optimizedSequence, postes, consistances, startHourStr = '07:00', freezeStartHour = true, autoPreload = false, targetObj = {}) {
    if (optimizedSequence.length === 0) return { postesHours: {}, makespan: 0 };

    const virtualPostes = postes.map(p => ({
      ...p,
      openStart: '00:00',
      openEnd: '24:00'
    }));

    const preloads = autoPreload ? this._generateAutoPreloads(targetObj, postes, consistances) : {};

    // Simulate the daily optimized sequence on 24/7 posts
    const simResult = this.sim.simulate(optimizedSequence, virtualPostes, consistances, preloads);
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
      tasks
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
      return { tasks: [], makespan: 0, stats: {}, isStable: true, saturationByPoste: {} };
    }

    const preloads = autoPreload ? this._generateAutoPreloads(targetObj, postes, consistances) : {};

    // 2. Run simulation with CURRENT configured poste hours
    const simResult = this.sim.simulate(axlesList, postes, consistances, preloads);
    const tasks = simResult.tasks;

    // 3. Compute stability and saturation metrics
    const saturationByPoste = {};
    let isStable = true;

    postes.forEach(p => {
      const pTasks = tasks.filter(t => t.posteId === p.id);
      const totalWorkTime = pTasks.reduce((sum, t) => sum + t.duree, 0);

      // Calculate the total opening time available on this poste over 5 days
      const openStart = this._parseTimeToMinutes(p.openStart || '00:00');
      const openEnd = this._parseTimeToMinutes(p.openEnd || '23:59');
      let dailyOpeningMinutes = openEnd - openStart;
      if (dailyOpeningMinutes < 0) dailyOpeningMinutes = 0;
      
      const totalCapacityMinutes = dailyOpeningMinutes * simDays * p.emplacements;
      const saturationRate = totalCapacityMinutes > 0
        ? Math.round((totalWorkTime / totalCapacityMinutes) * 100)
        : 0;

      // Track queue accumulation by comparing tasks completed on Day 1 vs Day 5
      // Or checking if any tasks end after the 5-day mark (120 hours = 7200 min)
      const endsAfterPeriod = pTasks.some(t => t.end > totalMinutes);
      
      // We consider it unstable if saturation rate exceeds 100%, or if work builds up past 5 days
      const posteStable = saturationRate <= 100 && !endsAfterPeriod;
      if (!posteStable) {
        isStable = false;
      }

      saturationByPoste[p.id] = {
        nom: p.nom,
        saturationRate,
        totalWorkTime,
        totalCapacityMinutes,
        isStable: posteStable,
        endsAfterPeriod
      };
    });

    return {
      tasks,
      makespan: simResult.makespan,
      isStable,
      saturationByPoste,
      totalAxlesSimulated: axlesList.length
    };
  }

  /**
   * Helper to quickly sort/optimize a single batch.
   */
  _optimizeBatchSequenceLocal(batchAxles, postes, consistances) {
    if (batchAxles.length <= 1) return batchAxles;
    // We can use a simple NEH sort on 24/7 virtual postes to order the batch
    const virtualPostes = postes.map(p => ({ ...p, openStart: '00:00', openEnd: '24:00' }));
    const result = this.opt.neh(batchAxles, virtualPostes, consistances, {});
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
    const [h, m] = timeStr.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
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
}

window.steadyStatePlanner = new SteadyStatePlanner();
