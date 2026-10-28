/**
 * simulator.js — Moteur de simulation discrète par événements
 *
 * Règles appliquées :
 *   1. Séquentialité par essieu  : un essieu passe ses opérations dans l'ordre
 *      défini par sa consistance (essieuxTime garantit qu'op N+1 commence après op N).
 *   2. Emplacements parallèles   : un poste à N emplacements peut traiter N essieux
 *      simultanément (slots indépendants). L'emplacement libre le plus tôt est choisi.
 *   3. Ordre de séquence naturel : les essieux sont traités dans l'ordre de la séquence,
 *      donc le premier de la séquence est toujours affecté en priorité aux slots libres.
 *   4. Plages horaires d'ouverture : les opérations ne progressent et ne commencent
 *      que pendant les heures d'ouverture de chaque poste.
 */

function parseTimeToMinutes(timeStr) {
  if (!timeStr) return 0;
  if (timeStr === '24:00') return 1440;
  const [h, m] = timeStr.split(':').map(Number);
  const total = (h || 0) * 60 + (m || 0);
  if (total === 23 * 60 + 59) return 1440; // Traiter 23:59 comme fin de journée (1440 min)
  return total;
}

function addActiveMinutes(tStart, duration, openStart, openEnd) {
  let t = tStart;
  let remaining = duration;

  // Si la plage d'ouverture est invalide ou couvre 24h/24, on avance simplement
  const activeLength = openEnd - openStart;
  if (activeLength <= 0 || activeLength >= 1440) {
    return t + duration;
  }

  while (remaining > 0) {
    const day = Math.floor(t / 1440);
    const dayStart = day * 1440;
    const windowStart = dayStart + openStart;
    const windowEnd = dayStart + openEnd;

    if (t < windowStart) {
      t = windowStart;
    } else if (t >= windowEnd) {
      t = (day + 1) * 1440 + openStart;
    } else {
      const timeAvailable = windowEnd - t;
      if (remaining <= timeAvailable) {
        t += remaining;
        remaining = 0;
      } else {
        remaining -= timeAvailable;
        t = (day + 1) * 1440 + openStart;
      }
    }
  }

  // Alignement à la plage valide si duration === 0 (pour aligner startTime)
  if (duration === 0) {
    const day = Math.floor(t / 1440);
    const dayStart = day * 1440;
    const windowStart = dayStart + openStart;
    const windowEnd = dayStart + openEnd;

    if (t < windowStart) {
      t = windowStart;
    } else if (t >= windowEnd) {
      t = (day + 1) * 1440 + openStart;
    }
  }

  return t;
}

function getActiveMinutesBetween(tStart, tEnd, openStart, openEnd) {
  if (tEnd <= tStart) return 0;
  const activeLength = openEnd - openStart;
  if (activeLength <= 0 || activeLength >= 1440) {
    return tEnd - tStart;
  }

  const activeFromZero = (t) => {
    if (t <= 0) return 0;
    const fullDays = Math.floor(t / 1440);
    const rem = t % 1440;
    const partial = Math.max(0, Math.min(rem, openEnd) - openStart);
    return fullDays * activeLength + partial;
  };

  return activeFromZero(tEnd) - activeFromZero(tStart);
}

function getActiveIntervalsBetween(tStart, tEnd, openStart, openEnd) {
  if (tEnd <= tStart) return [];
  const activeLength = openEnd - openStart;
  if (activeLength <= 0 || activeLength >= 1440) {
    return [[tStart, tEnd]];
  }

  const intervals = [];
  const startDay = Math.max(0, Math.floor(tStart / 1440));
  const endDay = Math.max(0, Math.floor(tEnd / 1440));
  for (let day = startDay; day <= endDay; day++) {
    const wStart = day * 1440 + openStart;
    const wEnd = day * 1440 + openEnd;
    const segStart = Math.max(tStart, wStart);
    const segEnd = Math.min(tEnd, wEnd);
    if (segEnd > segStart) {
      intervals.push([segStart, segEnd]);
    }
  }
  return intervals;
}

function getActiveOpeningMinutes(makespan, openStartStr, openEndStr) {
  if (makespan <= 0) return 0;
  let openStart = parseTimeToMinutes(openStartStr || '00:00');
  let openEnd = parseTimeToMinutes(openEndStr || '23:59');
  if (openEnd <= openStart) {
    openStart = 0;
    openEnd = 1440;
  }
  return getActiveMinutesBetween(0, makespan, openStart, openEnd);
}

class Simulator {
  /**
   * Détermine l'heure au plus tôt (>= earliestArr) à laquelle le poste peut accueillir
   * un essieu (soit directement sur un slot libre, soit dans son stock tampon amont).
   */
  _findEarliestAcceptanceTime(poste, earliestArr) {
    const capaciteTampon = poste.capaciteTampon;
    // Tampon illimité (null, undefined ou < 0) : accueil immédiat dès earliestArr
    if (capaciteTampon === null || capaciteTampon === undefined || capaciteTampon < 0) {
      return earliestArr;
    }

    const slots = poste.slots;
    const bufferIntervals = poste.bufferIntervals;

    const isAcceptedAt = (t) => {
      // 1. Un slot est libre à l'instant t
      if (Math.min(...slots) <= t) {
        return true;
      }
      // 2. Le tampon amont a de la place à l'instant t
      if (capaciteTampon > 0) {
        let countInBuffer = 0;
        for (let i = 0; i < bufferIntervals.length; i++) {
          const [arr, start] = bufferIntervals[i];
          if (arr <= t && t < start) {
            countInBuffer++;
          }
        }
        if (countInBuffer < capaciteTampon) {
          return true;
        }
      }
      return false;
    };

    if (isAcceptedAt(earliestArr)) {
      return earliestArr;
    }

    // Le poste est saturé à earliestArr. On recherche le premier instant t > earliestArr
    // où un slot se libère ou un essieu du tampon commence son usinage (ce qui libère une place).
    const candidates = new Set();
    slots.forEach(s => {
      if (s > earliestArr) candidates.add(s);
    });
    bufferIntervals.forEach(([arr, start]) => {
      if (start > earliestArr) candidates.add(start);
    });

    const sortedCandidates = Array.from(candidates).sort((a, b) => a - b);
    for (const tCand of sortedCandidates) {
      if (isAcceptedAt(tCand)) {
        return tCand;
      }
    }

    return Math.max(earliestArr, Math.min(...slots));
  }

  /**
   * @param {Array} essieux      — [{ id, nom, consistanceId }, ...]
   * @param {Array} postes       — [{ id, nom, emplacements, capaciteTampon, openStart, openEnd }, ...]
   * @param {Array} consistances — depuis configManager
   * @param {object} preloads    — { [posteId]: { [consistanceId]: nb } } (optionnel)
   */
  simulate(essieux, postes, consistances, preloads = {}) {
    if (!essieux || essieux.length === 0) return { tasks: [], makespan: 0, stats: {} };

    preloads = preloads || {};
    const tasks = [];
    const posteMap = {};

    const consById = new Map();
    (consistances || []).forEach(c => consById.set(c.id, c));

    // Initialiser les postes et planifier les essieux préchargés (en attente)
    (postes || []).forEach(p => {
      const emplacements = Math.max(1, parseInt(p.emplacements || 1, 10));
      const slots = Array(emplacements).fill(0);
      const openStart = parseTimeToMinutes(p.openStart || '00:00');
      const openEnd = parseTimeToMinutes(p.openEnd || '23:59');

      let capTampon = p.capaciteTampon;
      if (capTampon !== null && capTampon !== undefined && String(capTampon).trim() !== '') {
        const val = parseInt(capTampon, 10);
        capTampon = !isNaN(val) && val >= 0 ? val : null;
      } else {
        capTampon = null;
      }

      const postePreloads = preloads[p.id] || {};
      const preloadList = [];
      for (const [consId, nb] of Object.entries(postePreloads)) {
        const nbInt = parseInt(nb || 0, 10);
        if (nbInt <= 0) continue;
        const cons = consById.get(consId);
        if (!cons) continue;
        const op = (cons.operations || []).find(o => o.posteId === p.id);
        const duree = op ? parseInt(op.duree || 0, 10) : 0;
        if (duree <= 0) continue;
        for (let i = 0; i < nbInt; i++) {
          preloadList.push({ consId, cons, op, duree });
        }
      }

      preloadList.forEach((preloadItem, idx) => {
        const minVal = Math.min(...slots);
        const slotIdx = slots.indexOf(minVal);
        const startEarliest = slots[slotIdx];
        const startTime = addActiveMinutes(startEarliest, 0, openStart, openEnd);
        const endTime = addActiveMinutes(startTime, preloadItem.duree, openStart, openEnd);
        slots[slotIdx] = endTime;

        tasks.push({
          essieuxId: `preload_${p.id}_${preloadItem.consId}_${idx}`,
          essieuxNom: `[Attente] ${preloadItem.cons.nom}`,
          consistanceId: preloadItem.consId,
          consistanceNom: preloadItem.cons.nom,
          consistanceCouleur: preloadItem.cons.couleur || '#888',
          posteId: p.id,
          posteNom: p.nom,
          operationNom: `En cours (${preloadItem.op.nom})`,
          slotIdx,
          start: startTime,
          end: endTime,
          departure: endTime,
          duree: preloadItem.duree,
          delai: 0,
          attente: 0,
          blocage: 0,
          blocageSegments: [],
          attenteTampon: 0,
          openStart,
          openEnd,
          isPreload: true
        });
      });

      posteMap[p.id] = {
        ...p,
        emplacements,
        capaciteTampon: capTampon,
        slots,
        openStart,
        openEnd,
        bufferIntervals: []
      };
    });

    // Simuler le passage séquentiel de chaque essieu
    for (const essieu of essieux) {
      const consistance = consById.get(essieu.consistanceId);
      if (!consistance) continue;

      const validOps = (consistance.operations || []).filter(op => posteMap[op.posteId]);
      if (validOps.length === 0) continue;

      const arrivalTime = parseInt(essieu.arrivalTime || 0, 10) || 0;
      const essieuTasks = [];

      for (let opIdx = 0; opIdx < validOps.length; opIdx++) {
        const op = validOps[opIdx];
        const poste = posteMap[op.posteId];
        const delai = parseInt(op.delai || 0, 10) || 0;
        const duree = parseInt(op.duree || 0, 10) || 0;

        // 1. Calcul de l'heure d'arrivée au plus tôt devant ce poste
        let earliestArr;
        if (opIdx === 0) {
          earliestArr = arrivalTime + delai;
        } else {
          const prevTask = essieuTasks[essieuTasks.length - 1];
          earliestArr = prevTask.end + delai;
        }

        // 2. Heure d'acceptation sur ce poste (tampon ou slot direct)
        const tArr = this._findEarliestAcceptanceTime(poste, earliestArr);

        // 3. Si ce n'est pas la 1ère op, mettre à jour le départ et le blocage de l'op précédente
        if (opIdx > 0) {
          const prevTask = essieuTasks[essieuTasks.length - 1];
          const prevPoste = posteMap[prevTask.posteId];
          const prevDeparture = tArr - delai;
          const prevBlocage = getActiveMinutesBetween(
            prevTask.end,
            prevDeparture,
            prevPoste.openStart,
            prevPoste.openEnd
          );
          prevTask.departure = prevDeparture;
          prevTask.blocage = prevBlocage;
          prevTask.blocageSegments = getActiveIntervalsBetween(
            prevTask.end,
            prevDeparture,
            prevPoste.openStart,
            prevPoste.openEnd
          );
          prevPoste.slots[prevTask.slotIdx] = prevDeparture;
        }

        // 4. Planifier l'usinage sur ce poste
        const minSlotTime = Math.min(...poste.slots);
        const slotIdx = poste.slots.indexOf(minSlotTime);
        const slotFreeAt = poste.slots[slotIdx];

        const startEarliest = Math.max(tArr, slotFreeAt);
        const startTime = addActiveMinutes(startEarliest, 0, poste.openStart, poste.openEnd);
        const endTime = addActiveMinutes(startTime, duree, poste.openStart, poste.openEnd);

        const attenteTampon = getActiveMinutesBetween(
          tArr,
          startTime,
          poste.openStart,
          poste.openEnd
        );
        if (startTime > tArr) {
          poste.bufferIntervals.push([tArr, startTime]);
        }

        poste.slots[slotIdx] = endTime;

        const task = {
          essieuxId: essieu.id,
          essieuxNom: essieu.nom,
          consistanceId: essieu.consistanceId,
          consistanceNom: consistance.nom,
          consistanceCouleur: consistance.couleur || '#888',
          posteId: op.posteId,
          posteNom: poste.nom,
          operationNom: op.nom,
          slotIdx,
          start: startTime,
          end: endTime,
          departure: endTime, // mis à jour par l'op suivante si blocage
          duree,
          delai,
          attente: attenteTampon,
          blocage: 0,
          blocageSegments: [],
          attenteTampon,
          openStart: poste.openStart,
          openEnd: poste.openEnd
        };
        essieuTasks.push(task);
        tasks.push(task);
      }
    }

    const makespan = tasks.length > 0 ? Math.max(...tasks.map(t => t.departure)) : 0;
    const stats = this._computeStats(tasks, postes, makespan, essieux.length);

    return { tasks, makespan, stats };
  }

  _computeStats(tasks, postes, makespan, nbEssieux) {
    if (makespan === 0) return {};

    const nonPreloadTasks = tasks.filter(t => !t.isPreload);

    // Taux d'occupation par poste
    const occupationByPoste = {};
    (postes || []).forEach(p => {
      const posteTasks = tasks.filter(t => t.posteId === p.id);
      const totalWork = posteTasks.reduce((s, t) => s + t.duree, 0);
      const totalBlocage = posteTasks.reduce((s, t) => s + (t.blocage || 0), 0);
      const emplacements = Math.max(1, parseInt(p.emplacements || 1, 10));
      const activeMins = getActiveOpeningMinutes(makespan, p.openStart, p.openEnd);
      const capacity = emplacements * activeMins;
      const taux = capacity > 0 ? Math.round((totalWork / capacity) * 100) : 0;
      const tauxBlocage = capacity > 0 ? Math.round((totalBlocage / capacity) * 100) : 0;
      occupationByPoste[p.id] = {
        nom: p.nom,
        taux,
        dureeUsinage: totalWork,
        dureeBlocage: totalBlocage,
        tauxBlocage: tauxBlocage,
        capaciteMinutes: capacity
      };
    });

    // Temps d'attente moyen par essieu (exclure les essieux déjà en attente au début)
    const waitByEssieu = {};
    nonPreloadTasks.forEach(t => {
      const eid = t.essieuxId;
      waitByEssieu[eid] = (waitByEssieu[eid] || 0) + (t.attenteTampon || 0);
    });
    const essieuxIds = Object.keys(waitByEssieu);
    const avgWait = essieuxIds.length > 0
      ? Math.round(essieuxIds.reduce((s, id) => s + waitByEssieu[id], 0) / essieuxIds.length)
      : 0;

    const totalBlocage = nonPreloadTasks.reduce((s, t) => s + (t.blocage || 0), 0);
    const avgBlocage = Math.round(totalBlocage / Math.max(1, nbEssieux));

    const totalOccupation = Object.keys(occupationByPoste).length > 0
      ? Math.round(
          Object.values(occupationByPoste).reduce((s, p) => s + p.taux, 0) /
          Object.keys(occupationByPoste).length
        )
      : 0;

    return {
      makespan,
      nbEssieux,
      avgWait,
      totalBlocage,
      avgBlocage,
      occupationByPoste,
      totalOccupation
    };
  }
}

if (typeof window !== 'undefined') {
  window.simulator = new Simulator();
  window.getActiveOpeningMinutes = getActiveOpeningMinutes;
  window.getActiveMinutesBetween = getActiveMinutesBetween;
  window.getActiveIntervalsBetween = getActiveIntervalsBetween;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    Simulator,
    parseTimeToMinutes,
    addActiveMinutes,
    getActiveOpeningMinutes,
    getActiveMinutesBetween,
    getActiveIntervalsBetween
  };
}
