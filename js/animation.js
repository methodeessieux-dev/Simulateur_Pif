/**
 * animation.js — Animation de l'atelier en temps réel
 * 
 * Représente schématiquement les postes comme des blocs et les essieux
 * comme des pastilles colorées qui se déplacent de poste en poste.
 */

class WorkshopAnimator {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.tasks = [];
    this.essieux = [];
    this.postes = [];
    this.makespan = 0;
    this.currentTime = 0;
    this.speed = 1;
    this.isPlaying = false;
    this.animFrame = null;
    this.lastTimestamp = null;
    this.accumulatedTime = 0; // temps simulé accumulé en millisecondes
    this.onTimeUpdate = null;
  }

  init(tasks, essieux, postes, makespan) {
    this.pause();
    this.tasks = tasks || [];
    this.essieux = essieux || [];
    this.postes = postes || [];
    this.makespan = makespan || 0;

    this._arrivalByEssieu = new Map();
    this.essieux.forEach(e => {
      this._arrivalByEssieu.set(e.id, Number(e.arrivalTime) || 0);
    });

    this._tasksByEssieu = new Map();
    this.tasks.forEach(task => {
      if (!this._tasksByEssieu.has(task.essieuxId)) {
        this._tasksByEssieu.set(task.essieuxId, []);
      }
      this._tasksByEssieu.get(task.essieuxId).push(task);
    });
    this._tasksByEssieu.forEach(list => list.sort((a, b) => a.start - b.start));

    this.currentTime = this._getInitialTime();
    this.accumulatedTime = 0;
    this.lastTimestamp = null;
    this._buildDOM();
    this._updateFrame();
  }

  _getInitialTime() {
    if (!this.tasks.length || this.makespan <= 0) return 0;
    const minStart = Math.min(...this.tasks.map(t => t.start));
    return Math.max(0, Math.min(this.makespan, minStart));
  }

  _getActiveMinutesBetween(tStart, tEnd, openStart, openEnd) {
    if (tEnd <= tStart) return 0;
    const activeLength = openEnd - openStart;
    if (activeLength <= 0 || activeLength >= 1440) return tEnd - tStart;
    const activeFromZero = (t) => {
      if (t <= 0) return 0;
      const fullDays = Math.floor(t / 1440);
      const rem = t % 1440;
      const partial = Math.max(0, Math.min(rem, openEnd) - openStart);
      return fullDays * activeLength + partial;
    };
    return activeFromZero(tEnd) - activeFromZero(tStart);
  }

  _escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  _buildDOM() {
    this.container.innerHTML = '';
    this._slotEls = new Map();
    this._queueEls = new Map();
    this._operatorEls = new Map();

    // Wrapper principal
    const wrapper = document.createElement('div');
    wrapper.className = 'anim-workshop';

    // Postes (colonnes)
    this.postes.forEach(poste => {
      const col = document.createElement('div');
      col.className = 'anim-poste';
      col.id = `anim-poste-${poste.id}`;

      const header = document.createElement('div');
      header.className = 'anim-poste-header';
      header.textContent = poste.nom;

      const opBadge = document.createElement('div');
      opBadge.className = 'anim-poste-operator';
      opBadge.id = `anim-operator-${poste.id}`;
      opBadge.style.display = 'none';
      this._operatorEls.set(poste.id, opBadge);

      const slots = document.createElement('div');
      slots.className = 'anim-slots';
      const nbSlots = Math.max(1, parseInt(poste.emplacements, 10) || 1);
      for (let s = 0; s < nbSlots; s++) {
        const slot = document.createElement('div');
        slot.className = 'anim-slot';
        slot.id = `anim-slot-${poste.id}-${s}`;
        slot.innerHTML = '<span class="anim-slot-empty">Libre</span>';
        slots.appendChild(slot);
        this._slotEls.set(`${poste.id}:${s}`, slot);
      }

      const queue = document.createElement('div');
      queue.className = 'anim-queue';
      queue.id = `anim-queue-${poste.id}`;
      this._queueEls.set(poste.id, queue);

      col.appendChild(header);
      col.appendChild(opBadge);
      col.appendChild(slots);
      col.appendChild(queue);
      wrapper.appendChild(col);
    });

    this.container.appendChild(wrapper);

    // Barre de temps
    const timeBar = document.createElement('div');
    timeBar.className = 'anim-timebar';
    const isMultiDay = this.makespan > 1440;
    const formatTimeDisplay = (mins) => {
      const rounded = Math.round(mins);
      if (isMultiDay) {
        const day = Math.floor(rounded / 1440) + 1;
        const timePart = rounded % 1440;
        const h = Math.floor(timePart / 60);
        const m = timePart % 60;
        return `J${day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      }
      return rounded + ' min';
    };

    timeBar.innerHTML = `
      <div class="anim-time-display">
        <span class="anim-time-icon">⏱</span>
        <span id="anim-time-current">${formatTimeDisplay(this.currentTime)}</span>
        <span class="anim-time-sep">/</span>
        <span id="anim-time-total">${formatTimeDisplay(this.makespan)}</span>
      </div>
      <div class="anim-progress-track" title="Cliquer ou glisser pour naviguer dans le temps">
        <div class="anim-progress-fill" id="anim-progress-fill" style="width:0%"></div>
      </div>
    `;
    this.container.appendChild(timeBar);

    this._fillEl = timeBar.querySelector('#anim-progress-fill');
    this._curEl = timeBar.querySelector('#anim-time-current');
    const track = timeBar.querySelector('.anim-progress-track');
    if (track) {
      const seekFromEvent = (e) => {
        if (this.makespan <= 0) return;
        const rect = track.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        this.seek(ratio * this.makespan);
      };
      let isSeeking = false;
      track.addEventListener('pointerdown', (e) => {
        isSeeking = true;
        if (track.setPointerCapture) track.setPointerCapture(e.pointerId);
        seekFromEvent(e);
      });
      track.addEventListener('pointermove', (e) => {
        if (isSeeking) seekFromEvent(e);
      });
      track.addEventListener('pointerup', () => { isSeeking = false; });
      track.addEventListener('pointercancel', () => { isSeeking = false; });
    }
  }

  _updateFrame() {
    const t = Number.isFinite(this.currentTime) ? this.currentTime : 0;

    // Réinitialiser les slots et files
    if (this._slotEls) {
      this._slotEls.forEach(slot => {
        slot.innerHTML = '<span class="anim-slot-empty">Libre</span>';
      });
    }
    if (this._queueEls) {
      this._queueEls.forEach(queue => {
        queue.innerHTML = '';
      });
    }
    if (this._operatorEls) {
      this._operatorEls.forEach(badge => {
        badge.textContent = '';
        badge.style.display = 'none';
      });
    }

    // Trouver les tâches actives au temps t (en usinage ou bloquées sur slot)
    const activeTasks = this.tasks.filter(task => task.start <= t && (task.departure ?? task.end) > t);
    const activeEssieux = new Set(activeTasks.map(task => task.essieuxId));
    const pendingByPoste = {};
    const activeOperatorsByPoste = new Map();

    // Essieux en attente dans chaque poste (uniquement la prochaine opération imminente)
    if (this._tasksByEssieu) {
      this._tasksByEssieu.forEach((list, essieuxId) => {
        if (activeEssieux.has(essieuxId)) return;
        const idx = list.findIndex(task => task.start > t);
        if (idx < 0) return;
        const nextTask = list[idx];
        const prevTask = idx > 0 ? list[idx - 1] : null;
        const arrival = this._arrivalByEssieu?.get(essieuxId) ?? 0;
        const hasArrived = prevTask ? (prevTask.departure ?? prevTask.end) <= t : arrival <= t;
        if (!hasArrived) return;
        if (!pendingByPoste[nextTask.posteId]) pendingByPoste[nextTask.posteId] = [];
        pendingByPoste[nextTask.posteId].push(nextTask);
      });
    }

    // Afficher les tâches actives
    activeTasks.forEach(task => {
      const slot = this._slotEls?.get(`${task.posteId}:${task.slotIdx}`);
      if (slot) {
        const timeOfDay = t % 1440;
        const openStart = typeof task.openStart === 'number' ? task.openStart : 0;
        const openEnd = typeof task.openEnd === 'number' ? task.openEnd : 1440;
        const isOpenNow = (openEnd <= openStart || openEnd - openStart >= 1440)
          ? true
          : (timeOfDay >= openStart && timeOfDay < openEnd);
        const isBlocked = isOpenNow && task.blocage > 0 && t >= task.end && (task.departure ?? task.end) > t;

        const hasWorkSegments = Array.isArray(task.workSegments) && task.workSegments.length > 0;
        let elapsedActive;
        let inSegment;
        if (hasWorkSegments) {
          elapsedActive = task.workSegments.reduce((sum, [s, e]) => sum + Math.max(0, Math.min(t, e) - s), 0);
          inSegment = task.workSegments.some(([s, e]) => t >= s && t < e);
        } else {
          elapsedActive = this._getActiveMinutesBetween(task.start, Math.min(t, task.end), openStart, openEnd);
          inSegment = isOpenNow && !isBlocked && t < task.end;
        }

        const isWaitingOperator = isOpenNow && !isBlocked && !inSegment && t < task.end;
        if (inSegment && task.ressourcePartagee) {
          if (!activeOperatorsByPoste.has(task.posteId)) {
            activeOperatorsByPoste.set(task.posteId, new Set());
          }
          activeOperatorsByPoste.get(task.posteId).add(task.ressourcePartagee);
        }

        const progress = t >= task.end ? 100 : Math.min(100, Math.max(0, (elapsedActive / Math.max(1, task.duree)) * 100));
        const statusBadge = isBlocked
          ? '<span style="color:#ef4444;font-size:10px;font-weight:700">⛔ Bloqué</span>'
          : (isWaitingOperator ? '<span style="color:#d97706;font-size:10px;font-weight:700">⏳ Attente opérateur</span>' : '');
        const cardColor = isBlocked ? '#ef4444' : (isWaitingOperator ? '#f59e0b' : this._escapeHtml(task.consistanceCouleur));
        const barBg = isBlocked
          ? 'repeating-linear-gradient(45deg, rgba(220, 38, 38, 0.7), rgba(220, 38, 38, 0.7) 3px, rgba(239, 68, 68, 0.9) 3px, rgba(239, 68, 68, 0.9) 6px)'
          : cardColor;

        slot.innerHTML = `
          <div class="anim-essieu-card" style="border-color:${cardColor}">
            <div class="anim-essieu-dot" style="background:${cardColor}"></div>
            <div class="anim-essieu-info">
              <div class="anim-essieu-name">${this._escapeHtml(task.essieuxNom)} ${statusBadge}</div>
              <div class="anim-essieu-op">${this._escapeHtml(task.operationNom)}</div>
            </div>
            <div class="anim-essieu-progress">
              <div class="anim-essieu-bar" style="width:${progress.toFixed(0)}%;background:${barBg}"></div>
            </div>
          </div>
        `;
      }
    });

    if (this._operatorEls) {
      activeOperatorsByPoste.forEach((ops, posteId) => {
        const opBadge = this._operatorEls.get(posteId);
        if (opBadge && ops.size > 0) {
          opBadge.textContent = `👤 ${Array.from(ops).join(', ')}`;
          opBadge.style.display = '';
        }
      });
    }

    // Afficher les files d'attente
    Object.entries(pendingByPoste).forEach(([posteId, tasks]) => {
      const queue = this._queueEls?.get(posteId);
      if (queue && tasks.length > 0) {
        queue.innerHTML = `<div class="anim-queue-label">File (${tasks.length})</div>` +
          tasks.slice(0, 3).map(item =>
            `<div class="anim-queue-item" style="border-color:${item.consistanceCouleur}">
              <div class="anim-essieu-dot small" style="background:${item.consistanceCouleur}"></div>
              <span>${item.essieuxNom}</span>
            </div>`
          ).join('') +
          (tasks.length > 3 ? `<div class="anim-queue-more">+${tasks.length - 3}</div>` : '');
      }
    });

    // Mettre à jour la barre de progression
    const pct = this.makespan > 0 ? Math.min(100, Math.max(0, (t / this.makespan) * 100)) : 0;
    if (this._fillEl) this._fillEl.style.width = pct + '%';
    if (this._curEl) {
      const rounded = Math.round(t);
      if (this.makespan > 1440) {
        const day = Math.floor(rounded / 1440) + 1;
        const timePart = rounded % 1440;
        const h = Math.floor(timePart / 60);
        const m = timePart % 60;
        this._curEl.textContent = `J${day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} (${rounded} min)`;
      } else {
        this._curEl.textContent = rounded + ' min';
      }
    }

    if (this.onTimeUpdate) this.onTimeUpdate(t, this.makespan);
  }

  play() {
    if (this.isPlaying || this.makespan <= 0) return;
    if (!Number.isFinite(this.currentTime) || this.currentTime >= this.makespan) {
      this.currentTime = this._getInitialTime();
    }
    this.isPlaying = true;
    this.lastTimestamp = null;
    this._updateFrame();
    this.animFrame = requestAnimationFrame((ts) => this._loop(ts));
  }

  pause() {
    this.isPlaying = false;
    if (this.animFrame) {
      cancelAnimationFrame(this.animFrame);
      this.animFrame = null;
    }
  }

  reset() {
    this.pause();
    this.currentTime = this._getInitialTime();
    this._updateFrame();
  }

  setSpeed(speed) {
    if (Number.isFinite(speed) && speed > 0) this.speed = speed;
  }

  seek(time) {
    this.currentTime = Math.max(0, Math.min(this.makespan, time));
    this._updateFrame();
  }

  _loop(timestamp) {
    if (!this.isPlaying) return;
    if (typeof timestamp !== 'number') {
      this.animFrame = requestAnimationFrame((ts) => this._loop(ts));
      return;
    }
    if (this.lastTimestamp === null) this.lastTimestamp = timestamp;
    const delta = Math.max(0, (timestamp - this.lastTimestamp) / 1000); // en secondes
    this.lastTimestamp = timestamp;
    // Avancer le temps simulé (speed = minutes simulées par seconde réelle)
    this.currentTime += delta * this.speed;
    if (this.currentTime >= this.makespan) {
      this.currentTime = this.makespan;
      this._updateFrame();
      this.isPlaying = false;
      this.animFrame = null;
      return;
    }
    this._updateFrame();
    this.animFrame = requestAnimationFrame((ts) => this._loop(ts));
  }
}

if (typeof window !== 'undefined') window.WorkshopAnimator = WorkshopAnimator;
if (typeof module !== 'undefined' && module.exports) module.exports = { WorkshopAnimator };
