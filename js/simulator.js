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

function _normalizeRessource(raw) {
  if (raw === null || raw === undefined) return null;
  const val = String(raw).trim();
  return val || null;
}

function _getPosteRessource(p) {
  if (!p) return null;
  const raw = Object.prototype.hasOwnProperty.call(p, 'ressourcePartagee')
    ? p.ressourcePartagee
    : p.ressource_partagee;
  return _normalizeRessource(raw);
}

function _getPosteBounds(p) {
  const rawStart = p ? p.openStart : undefined;
  const rawEnd = p ? p.openEnd : undefined;
  const openStart = Number.isInteger(rawStart)
    ? rawStart
    : parseTimeToMinutes(rawStart || '00:00');
  const openEnd = Number.isInteger(rawEnd)
    ? rawEnd
    : parseTimeToMinutes(rawEnd || '23:59');
  if (openEnd <= openStart || openEnd - openStart >= 1440) {
    return [0, 1440];
  }
  return [openStart, openEnd];
}

function _mergeDailyIntervals(postesGroup) {
  if (!postesGroup || postesGroup.length === 0) return [];
  const intervals = postesGroup
    .map(p => _getPosteBounds(p))
    .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const merged = [];
  for (const [start, end] of intervals) {
    if (merged.length === 0 || start > merged[merged.length - 1][1]) {
      merged.push([start, end]);
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], end);
    }
  }
  return merged;
}

function computeDailyUnionMinutes(postesGroup) {
  return _mergeDailyIntervals(postesGroup).reduce((sum, [start, end]) => sum + (end - start), 0);
}

function getUnionActiveMinutes(makespan, postesGroup) {
  if (!makespan || makespan <= 0 || !postesGroup || postesGroup.length === 0) return 0;
  const merged = _mergeDailyIntervals(postesGroup);
  const dailyUnion = merged.reduce((sum, [start, end]) => sum + (end - start), 0);
  const totalMins = Math.trunc(makespan);
  const fullDays = Math.floor(totalMins / 1440);
  const rem = totalMins % 1440;
  const partial = merged.reduce((sum, [start, end]) => sum + Math.max(0, Math.min(rem, end) - start), 0);
  return fullDays * dailyUnion + partial;
}

function _isOpenAt(t, openStart, openEnd) {
  if (openEnd <= openStart || openEnd - openStart >= 1440) {
    return true;
  }
  const mod = ((Math.trunc(t) % 1440) + 1440) % 1440;
  return openStart <= mod && mod < openEnd;
}

function _currentWindowEnd(t, openStart, openEnd) {
  if (openEnd <= openStart || openEnd - openStart >= 1440) {
    return null;
  }
  return Math.floor(Math.trunc(t) / 1440) * 1440 + openEnd;
}

function _compareCandidateScores(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function pyRound(val) {
  const n = +val;
  if (Number.isNaN(n) || !Number.isFinite(n)) return 0;
  const floor = Math.floor(n);
  const diff = n - floor;
  if (Math.abs(diff - 0.5) < 1e-9) {
    return (floor % 2 === 0) ? floor : floor + 1;
  }
  return Math.round(n);
}

class MinHeap {
  constructor() {
    this.heap = [];
  }

  size() {
    return this.heap.length;
  }

  push(item) {
    this.heap.push(item);
    this._siftUp(this.heap.length - 1);
  }

  pop() {
    if (this.heap.length === 0) return null;
    const top = this.heap[0];
    const bottom = this.heap.pop();
    if (this.heap.length > 0) {
      this.heap[0] = bottom;
      this._siftDown(0);
    }
    return top;
  }

  _compare(a, b) {
    if (a.t !== b.t) return a.t - b.t;
    if (a.eventPrio !== b.eventPrio) return a.eventPrio - b.eventPrio;
    if (a.tier !== b.tier) return a.tier - b.tier;
    return a.seq - b.seq;
  }

  _siftUp(idx) {
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1;
      if (this._compare(this.heap[idx], this.heap[parentIdx]) < 0) {
        const tmp = this.heap[idx];
        this.heap[idx] = this.heap[parentIdx];
        this.heap[parentIdx] = tmp;
        idx = parentIdx;
      } else {
        break;
      }
    }
  }

  _siftDown(idx) {
    const length = this.heap.length;
    while (true) {
      const leftIdx = (idx << 1) + 1;
      const rightIdx = leftIdx + 1;
      let smallest = idx;

      if (leftIdx < length && this._compare(this.heap[leftIdx], this.heap[smallest]) < 0) {
        smallest = leftIdx;
      }
      if (rightIdx < length && this._compare(this.heap[rightIdx], this.heap[smallest]) < 0) {
        smallest = rightIdx;
      }
      if (smallest !== idx) {
        const tmp = this.heap[idx];
        this.heap[idx] = this.heap[smallest];
        this.heap[smallest] = tmp;
        idx = smallest;
      } else {
        break;
      }
    }
  }
}

class Simulator {
  /**
   * Moteur de simulation événementielle chronologique d'atelier d'essieux.
   *
   * @param {Array} essieux      — [{ id, nom, consistanceId, arrivalTime }, ...]
   * @param {Array} postes       — [{ id, nom, emplacements, capaciteTampon, openStart, openEnd }, ...]
   * @param {Array} consistances — depuis configManager
   * @param {object} preloads    — { [posteId]: { [consistanceId]: nb } } (optionnel)
   */
  simulate(essieux, postes, consistances, preloads = {}) {
    preloads = preloads || {};
    const consById = new Map();
    (consistances || []).forEach(c => consById.set(c.id, c));

    // 1. Initialiser l'état des postes
    const posteState = {};
    const posteOrder = {};
    const opGroups = {};
    (postes || []).forEach((p, idx) => {
      const emplacements = Math.max(1, parseInt(p.emplacements || 1, 10) || 1);
      let openStart = parseTimeToMinutes(p.openStart || '00:00');
      let openEnd = parseTimeToMinutes(p.openEnd || '23:59');
      if (openEnd <= openStart) {
        openStart = 0;
        openEnd = 1440;
      }

      let capTampon = p.capaciteTampon;
      if (capTampon !== null && capTampon !== undefined && String(capTampon).trim() !== '') {
        const val = parseInt(capTampon, 10);
        capTampon = !isNaN(val) && val >= 0 ? val : null;
      } else {
        capTampon = null;
      }

      const resName = _getPosteRessource(p);
      posteOrder[p.id] = idx;
      if (resName !== null) {
        if (!opGroups[resName]) {
          opGroups[resName] = {
            busy: false,
            postesIds: [],
            scheduledChecks: new Set()
          };
        }
        opGroups[resName].postesIds.push(p.id);
      }

      const slots = [];
      for (let i = 0; i < emplacements; i++) {
        slots.push({
          state: 'IDLE',
          task: null,
          axle: null,
          opIdx: null,
          remaining: 0,
          tReady: 0,
          tArrBuffer: null
        });
      }

      posteState[p.id] = {
        id: p.id,
        nom: p.nom,
        emplacements,
        capaciteTampon: capTampon,
        openStart,
        openEnd,
        ressourcePartagee: resName,
        slots,
        buffer: [],
        waitingOutside: []
      };
    });

    // 2. Construire les essieux préchargés (parcours aval)
    const preloadedAxles = [];
    const reversedPostes = (postes || []).slice().reverse();
    for (const p of reversedPostes) {
      const pId = p.id;
      const postePreloads = preloads[pId] || {};
      for (const [consId, nb] of Object.entries(postePreloads)) {
        const nbInt = parseInt(nb || 0, 10);
        if (nbInt <= 0) continue;
        const cons = consById.get(consId);
        if (!cons) continue;
        const opsAll = cons.operations || [];
        let k = null;
        for (let i = 0; i < opsAll.length; i++) {
          const op = opsAll[i];
          if (op.posteId === pId && parseInt(op.duree || 0, 10) > 0) {
            k = i;
            break;
          }
        }
        if (k === null) continue;

        const validOps = opsAll.slice(k)
          .filter(op => posteState[op.posteId])
          .map(op => ({ ...op }));
        if (validOps.length === 0) continue;
        validOps[0].delai = 0;

        for (let idx = 0; idx < nbInt; idx++) {
          preloadedAxles.push({
            id: `preload_${pId}_${consId}_${idx}`,
            nom: `[Attente] ${cons.nom || consId}`,
            consistanceId: consId,
            arrivalTime: 0,
            isPreload: true,
            operations: validOps
          });
        }
      }
    }

    // 3. Construire les essieux normaux
    const regularAxles = [];
    for (const e of (essieux || [])) {
      const cons = consById.get(e.consistanceId);
      if (!cons) continue;
      const validOps = (cons.operations || [])
        .filter(op => posteState[op.posteId])
        .map(op => ({ ...op }));
      if (validOps.length === 0) continue;
      regularAxles.push({
        id: e.id,
        nom: e.nom || e.id,
        consistanceId: e.consistanceId,
        arrivalTime: parseInt(e.arrivalTime || 0, 10) || 0,
        isPreload: false,
        operations: validOps
      });
    }

    const totalAxles = regularAxles.length + preloadedAxles.length;
    if (totalAxles === 0) {
      return { tasks: [], makespan: 0, stats: {} };
    }

    // 4. File de priorité événementielle
    // { t, eventPrio, tier, seq, type, payload }
    // eventPrio: 0 = FINISH_WORK / STEP_WORK, 1 = ARRIVE_AT_POSTE, 2 = CHECK_OPERATOR
    // tier: 0 = preload, 1 = regular
    const heap = new MinHeap();
    let seqCounter = 0;

    for (const axle of preloadedAxles) {
      seqCounter++;
      heap.push({
        t: 0,
        eventPrio: 1,
        tier: 0,
        seq: seqCounter,
        type: 'ARRIVE_AT_POSTE',
        payload: { axle, opIdx: 0 }
      });
    }

    for (const axle of regularAxles) {
      seqCounter++;
      const firstOpDelai = parseInt(axle.operations[0].delai || 0, 10) || 0;
      const tArr = axle.arrivalTime + firstOpDelai;
      heap.push({
        t: tArr,
        eventPrio: 1,
        tier: 1,
        seq: seqCounter,
        type: 'ARRIVE_AT_POSTE',
        payload: { axle, opIdx: 0 }
      });
    }

    const tasks = [];

    function canAdmitOutside(pSt) {
      if (pSt.slots.some(s => s.state === 'IDLE')) return true;
      if (pSt.capaciteTampon === null || pSt.capaciteTampon === undefined) return true;
      return pSt.buffer.length < pSt.capaciteTampon;
    }

    function scheduleCheck(resName, tCheck) {
      const grp = opGroups[resName];
      if (grp.scheduledChecks.has(tCheck)) return;
      grp.scheduledChecks.add(tCheck);
      seqCounter++;
      heap.push({
        t: tCheck,
        eventPrio: 2,
        tier: 0,
        seq: seqCounter,
        type: 'CHECK_OPERATOR',
        payload: resName
      });
    }

    function _clearSlot(slot) {
      slot.state = 'IDLE';
      slot.task = null;
      slot.axle = null;
      slot.opIdx = null;
      slot.remaining = 0;
      slot.tReady = 0;
      slot.tArrBuffer = null;
    }

    function _createTask(pSt, slotIdx, axle, opIdx, startTime, endTime, attenteTampon, resName = null) {
      const ops = axle.operations;
      const op = ops[opIdx];
      const duree = parseInt(op.duree || 0, 10) || 0;
      const delai = parseInt(op.delai || 0, 10) || 0;
      const cons = consById.get(axle.consistanceId) || {};
      const isPreload = !!axle.isPreload;

      let opNom;
      if (isPreload && opIdx === 0) {
        opNom = `En cours (${op.nom || pSt.nom})`;
      } else {
        opNom = op.nom || pSt.nom;
      }

      const task = {
        essieuxId: axle.id,
        essieuxNom: axle.nom,
        consistanceId: axle.consistanceId,
        consistanceNom: cons.nom || axle.consistanceId,
        consistanceCouleur: cons.couleur || '#888',
        posteId: pSt.id,
        posteNom: pSt.nom,
        operationNom: opNom,
        slotIdx,
        start: startTime,
        end: endTime,
        departure: endTime,
        duree,
        delai,
        attente: attenteTampon,
        blocage: 0,
        blocageSegments: [],
        attenteTampon,
        openStart: pSt.openStart,
        openEnd: pSt.openEnd
      };
      if (isPreload) {
        task.isPreload = true;
      }
      if (resName !== null && resName !== undefined) {
        task.workSegments = [];
        task.ressourcePartagee = resName;
      }
      return task;
    }

    function startWorkOnSlot(pSt, slotIdx, axle, opIdx, t, tArrBuffer = null) {
      const op = axle.operations[opIdx];
      const duree = parseInt(op.duree || 0, 10) || 0;
      const resName = pSt.ressourcePartagee;

      if (resName !== null) {
        pSt.slots[slotIdx] = {
          state: 'WAITING_OPERATOR',
          task: null,
          axle,
          opIdx,
          remaining: duree,
          tReady: t,
          tArrBuffer
        };
        scheduleCheck(resName, t);
        return;
      }

      const startTime = addActiveMinutes(t, 0, pSt.openStart, pSt.openEnd);
      const endTime = addActiveMinutes(startTime, duree, pSt.openStart, pSt.openEnd);

      let attenteTampon = 0;
      if (tArrBuffer !== null && tArrBuffer !== undefined) {
        attenteTampon = getActiveMinutesBetween(
          tArrBuffer, startTime, pSt.openStart, pSt.openEnd
        );
      }

      const task = _createTask(pSt, slotIdx, axle, opIdx, startTime, endTime, attenteTampon);
      tasks.push(task);
      pSt.slots[slotIdx] = {
        state: 'WORKING',
        task,
        axle,
        opIdx,
        remaining: 0,
        tReady: t,
        tArrBuffer: null
      };
      seqCounter++;
      heap.push({
        t: endTime,
        eventPrio: 0,
        tier: 0,
        seq: seqCounter,
        type: 'FINISH_WORK',
        payload: { posteId: pSt.id, slotIdx }
      });
    }

    function admitAxleDirectly(pSt, axle, opIdx, t) {
      let idleSlotIdx = null;
      for (let idx = 0; idx < pSt.slots.length; idx++) {
        if (pSt.slots[idx].state === 'IDLE') {
          idleSlotIdx = idx;
          break;
        }
      }
      if (idleSlotIdx !== null) {
        startWorkOnSlot(pSt, idleSlotIdx, axle, opIdx, t);
      } else {
        pSt.buffer.push({
          axle,
          opIdx,
          tArr: t
        });
      }
    }

    function onSlotFreed(pSt, freedSlotIdx, t) {
      // 1. Si buffer non vide, lancer le 1er du buffer sur le slot libre
      if (pSt.buffer.length > 0) {
        const bufItem = pSt.buffer.shift();
        startWorkOnSlot(
          pSt,
          freedSlotIdx,
          bufItem.axle,
          bufItem.opIdx,
          t,
          bufItem.tArr
        );
      }

      // 2. Tant que waitingOutside non vide et que le poste a de la capacité
      while (pSt.waitingOutside.length > 0 && canAdmitOutside(pSt)) {
        const wItem = pSt.waitingOutside.shift();
        const wAxle = wItem.axle;
        const wOpIdx = wItem.opIdx;
        const prevPId = wItem.prevPosteId;
        const prevSIdx = wItem.prevSlotIdx;

        if (prevPId !== null && prevPId !== undefined) {
          // Débloquer le slot amont
          const prevPSt = posteState[prevPId];
          const prevS = prevPSt.slots[prevSIdx];
          const prevTask = prevS.task;
          prevTask.departure = t;
          prevTask.blocage = getActiveMinutesBetween(
            prevTask.end, t, prevPSt.openStart, prevPSt.openEnd
          );
          prevTask.blocageSegments = getActiveIntervalsBetween(
            prevTask.end, t, prevPSt.openStart, prevPSt.openEnd
          );
          _clearSlot(prevS);
          onSlotFreed(prevPSt, prevSIdx, t);
        }

        const wDelai = parseInt(wAxle.operations[wOpIdx].delai || 0, 10) || 0;
        if (wDelai > 0) {
          seqCounter++;
          const tier = wAxle.isPreload ? 0 : 1;
          heap.push({
            t: t + wDelai,
            eventPrio: 1,
            tier,
            seq: seqCounter,
            type: 'ARRIVE_AT_POSTE',
            payload: { axle: wAxle, opIdx: wOpIdx }
          });
        } else {
          admitAxleDirectly(pSt, wAxle, wOpIdx, t);
        }
      }
    }

    function completeOperationOnSlot(pSt, slot, sIdx, t) {
      const task = slot.task;
      const axle = slot.axle;
      const opIdx = slot.opIdx;
      const ops = axle.operations;

      if (opIdx === ops.length - 1) {
        // Dernière opération
        task.departure = t;
        task.blocage = 0;
        task.blocageSegments = [];
        _clearSlot(slot);
        onSlotFreed(pSt, sIdx, t);
      } else {
        const nextOp = ops[opIdx + 1];
        const nextPSt = posteState[nextOp.posteId];
        const delai = parseInt(nextOp.delai || 0, 10) || 0;

        // Peut-il être admis sur nextPSt immédiatement ?
        if (nextPSt.waitingOutside.length === 0 && canAdmitOutside(nextPSt)) {
          task.departure = t;
          task.blocage = 0;
          task.blocageSegments = [];
          _clearSlot(slot);
          onSlotFreed(pSt, sIdx, t);

          if (delai > 0) {
            seqCounter++;
            const tierAxle = axle.isPreload ? 0 : 1;
            heap.push({
              t: t + delai,
              eventPrio: 1,
              tier: tierAxle,
              seq: seqCounter,
              type: 'ARRIVE_AT_POSTE',
              payload: { axle, opIdx: opIdx + 1 }
            });
          } else {
            admitAxleDirectly(nextPSt, axle, opIdx + 1, t);
          }
        } else {
          // Bloqué sur le slot courant
          slot.state = 'BLOCKED';
          nextPSt.waitingOutside.push({
            axle,
            opIdx: opIdx + 1,
            prevPosteId: pSt.id,
            prevSlotIdx: sIdx
          });
        }
      }
    }

    // 5. Boucle principale événementielle
    while (heap.size() > 0) {
      const evt = heap.pop();
      const t = evt.t;

      if (evt.type === 'FINISH_WORK') {
        const { posteId: pId, slotIdx: sIdx } = evt.payload;
        const pSt = posteState[pId];
        const slot = pSt.slots[sIdx];
        if (slot.state !== 'WORKING') {
          continue;
        }
        completeOperationOnSlot(pSt, slot, sIdx, t);
      } else if (evt.type === 'STEP_WORK') {
        const { posteId: pId, slotIdx: sIdx, segStart, remAfter } = evt.payload;
        const pSt = posteState[pId];
        const slot = pSt.slots[sIdx];
        if (slot.state !== 'WORKING') {
          continue;
        }

        const resName = pSt.ressourcePartagee;
        const task = slot.task;
        task.workSegments.push([segStart, t]);
        task.end = t;
        opGroups[resName].busy = false;

        if (remAfter > 0) {
          slot.state = 'WAITING_OPERATOR';
          slot.remaining = remAfter;
          slot.tReady = t;
          scheduleCheck(resName, t);
          const nextOpen = addActiveMinutes(t, 0, pSt.openStart, pSt.openEnd);
          scheduleCheck(resName, nextOpen);
        } else {
          completeOperationOnSlot(pSt, slot, sIdx, t);
          scheduleCheck(resName, t);
        }
      } else if (evt.type === 'ARRIVE_AT_POSTE') {
        const { axle, opIdx } = evt.payload;
        const pId = axle.operations[opIdx].posteId;
        const pSt = posteState[pId];

        if (pSt.waitingOutside.length === 0 && canAdmitOutside(pSt)) {
          admitAxleDirectly(pSt, axle, opIdx, t);
        } else {
          pSt.waitingOutside.push({
            axle,
            opIdx,
            prevPosteId: null,
            prevSlotIdx: null
          });
        }
      } else if (evt.type === 'CHECK_OPERATOR') {
        const resName = evt.payload;
        const grp = opGroups[resName];
        grp.scheduledChecks.delete(t);
        if (grp.busy) {
          continue;
        }

        const waitingCandidates = [];
        for (const pid of grp.postesIds) {
          const candPSt = posteState[pid];
          for (let sIdx = 0; sIdx < candPSt.slots.length; sIdx++) {
            const candSlot = candPSt.slots[sIdx];
            if (candSlot.state === 'WAITING_OPERATOR') {
              waitingCandidates.push({ candPSt, sIdx, candSlot });
            }
          }
        }

        if (waitingCandidates.length === 0) {
          continue;
        }

        const openCandidates = waitingCandidates.filter(({ candPSt }) =>
          _isOpenAt(t, candPSt.openStart, candPSt.openEnd)
        );

        if (openCandidates.length === 0) {
          let tNext = Infinity;
          for (const { candPSt } of waitingCandidates) {
            const candidateOpen = addActiveMinutes(t, 0, candPSt.openStart, candPSt.openEnd);
            if (candidateOpen < tNext) tNext = candidateOpen;
          }
          scheduleCheck(resName, tNext);
          continue;
        }

        let best = null;
        let bestScore = null;
        for (const cand of openCandidates) {
          const { candPSt, sIdx, candSlot } = cand;
          const unblocksUpstream = candPSt.waitingOutside.some(
            w => w.prevPosteId !== null && w.prevPosteId !== undefined
          ) ? 1 : 0;

          let feedsIdleDownstream = 0;
          const candOps = candSlot.axle.operations;
          const candOpIdx = candSlot.opIdx;
          if (candOpIdx + 1 < candOps.length) {
            const nextPid = candOps[candOpIdx + 1].posteId;
            const nextPSt = posteState[nextPid];
            if (
              nextPSt.slots.some(s => s.state === 'IDLE') &&
              nextPSt.buffer.length === 0 &&
              nextPSt.waitingOutside.length === 0
            ) {
              feedsIdleDownstream = 1;
            }
          }

          const score = [
            unblocksUpstream,
            feedsIdleDownstream,
            posteOrder[candPSt.id],
            -candSlot.tReady,
            -sIdx
          ];
          if (bestScore === null || _compareCandidateScores(score, bestScore) > 0) {
            best = cand;
            bestScore = score;
          }
        }

        const { candPSt: bestPSt, sIdx: bestSIdx, candSlot: bestSlot } = best;
        grp.busy = true;
        bestSlot.state = 'WORKING';

        if (bestSlot.task === null) {
          const tArrBuf = bestSlot.tArrBuffer;
          const attenteTampon = (tArrBuf !== null && tArrBuf !== undefined)
            ? getActiveMinutesBetween(tArrBuf, t, bestPSt.openStart, bestPSt.openEnd)
            : 0;
          const task = _createTask(
            bestPSt,
            bestSIdx,
            bestSlot.axle,
            bestSlot.opIdx,
            t,
            t,
            attenteTampon,
            resName
          );
          tasks.push(task);
          bestSlot.task = task;
        }

        const rem = bestSlot.remaining;
        const wEnd = _currentWindowEnd(t, bestPSt.openStart, bestPSt.openEnd);
        let segEnd;
        let remAfter;
        if (wEnd === null || t + rem <= wEnd) {
          segEnd = t + rem;
          remAfter = 0;
        } else {
          segEnd = wEnd;
          remAfter = rem - (wEnd - t);
        }

        seqCounter++;
        heap.push({
          t: segEnd,
          eventPrio: 0,
          tier: 0,
          seq: seqCounter,
          type: 'STEP_WORK',
          payload: {
            posteId: bestPSt.id,
            slotIdx: bestSIdx,
            segStart: t,
            remAfter
          }
        });
      }
    }

    const makespan = tasks.length > 0 ? Math.max(...tasks.map(t => t.departure)) : 0;
    const stats = this._computeStats(tasks, postes, makespan, totalAxles);

    return {
      tasks,
      makespan,
      stats
    };
  }

  _computeStats(tasks, postes, makespan, nbEssieux) {
    if (makespan === 0) return {};

    // Taux d'occupation par poste
    const occupationByPoste = {};
    const ressourcesGroups = {};
    (postes || []).forEach(p => {
      const posteTasks = tasks.filter(t => t.posteId === p.id);
      const totalWork = posteTasks.reduce((s, t) => s + t.duree, 0);
      const totalBlocage = posteTasks.reduce((s, t) => s + (t.blocage || 0), 0);
      const emplacements = Math.max(1, parseInt(p.emplacements || 1, 10) || 1);
      const activeMins = getActiveOpeningMinutes(makespan, p.openStart, p.openEnd);
      const capacity = emplacements * activeMins;
      const taux = capacity > 0 ? pyRound((totalWork / capacity) * 100) : 0;
      const tauxBlocage = capacity > 0 ? pyRound((totalBlocage / capacity) * 100) : 0;
      const resName = _getPosteRessource(p);
      occupationByPoste[p.id] = {
        nom: p.nom,
        taux,
        dureeUsinage: totalWork,
        dureeBlocage: totalBlocage,
        tauxBlocage: tauxBlocage,
        capaciteMinutes: capacity,
        ressourcePartagee: resName
      };
      if (resName !== null) {
        if (!ressourcesGroups[resName]) {
          ressourcesGroups[resName] = [];
        }
        ressourcesGroups[resName].push(p);
      }
    });

    const occupationByRessource = {};
    for (const [resName, groupPostes] of Object.entries(ressourcesGroups)) {
      const groupIds = new Set(groupPostes.map(p => p.id));
      const totalWork = tasks
        .filter(t => groupIds.has(t.posteId))
        .reduce((s, t) => s + t.duree, 0);
      const cap = getUnionActiveMinutes(makespan, groupPostes);
      const taux = cap > 0 ? pyRound((totalWork / cap) * 100) : 0;
      occupationByRessource[resName] = {
        nom: resName,
        postes: groupPostes.map(p => p.nom),
        dureeUsinage: totalWork,
        capaciteMinutes: cap,
        taux
      };
    }

    const waitByEssieu = {};
    tasks.forEach(t => {
      const eid = t.essieuxId;
      waitByEssieu[eid] = (waitByEssieu[eid] || 0) + (t.attenteTampon || 0);
    });
    const essieuxIds = Object.keys(waitByEssieu);
    const avgWait = essieuxIds.length > 0
      ? pyRound(essieuxIds.reduce((s, id) => s + waitByEssieu[id], 0) / essieuxIds.length)
      : 0;

    const totalBlocage = tasks.reduce((s, t) => s + (t.blocage || 0), 0);
    const avgBlocage = pyRound(totalBlocage / Math.max(1, nbEssieux));

    const totalOccupation = Object.keys(occupationByPoste).length > 0
      ? pyRound(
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
      occupationByRessource,
      totalOccupation
    };
  }
}

if (typeof window !== 'undefined') {
  window.simulator = new Simulator();
  window.getActiveOpeningMinutes = getActiveOpeningMinutes;
  window.getActiveMinutesBetween = getActiveMinutesBetween;
  window.getActiveIntervalsBetween = getActiveIntervalsBetween;
  window.computeDailyUnionMinutes = computeDailyUnionMinutes;
  window.getUnionActiveMinutes = getUnionActiveMinutes;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    Simulator,
    parseTimeToMinutes,
    addActiveMinutes,
    getActiveOpeningMinutes,
    getActiveMinutesBetween,
    getActiveIntervalsBetween,
    computeDailyUnionMinutes,
    getUnionActiveMinutes
  };
}
