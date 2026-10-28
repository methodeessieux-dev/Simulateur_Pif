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
    this.tasks = tasks;
    this.essieux = essieux;
    this.postes = postes;
    this.makespan = makespan;
    this.currentTime = 0;
    this.accumulatedTime = 0;
    this.isPlaying = false;
    this.lastTimestamp = null;
    this._buildDOM();
    this._updateFrame();
  }

  _buildDOM() {
    this.container.innerHTML = '';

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

      const slots = document.createElement('div');
      slots.className = 'anim-slots';
      for (let s = 0; s < poste.emplacements; s++) {
        const slot = document.createElement('div');
        slot.className = 'anim-slot';
        slot.id = `anim-slot-${poste.id}-${s}`;
        slot.innerHTML = '<span class="anim-slot-empty">Libre</span>';
        slots.appendChild(slot);
      }

      const queue = document.createElement('div');
      queue.className = 'anim-queue';
      queue.id = `anim-queue-${poste.id}`;

      col.appendChild(header);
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
      if (isMultiDay) {
        const day = Math.floor(mins / 1440) + 1;
        const timePart = Math.round(mins) % 1440;
        const h = Math.floor(timePart / 60);
        const m = timePart % 60;
        return `J${day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      }
      return Math.round(mins) + ' min';
    };

    timeBar.innerHTML = `
      <div class="anim-time-display">
        <span class="anim-time-icon">⏱</span>
        <span id="anim-time-current">${formatTimeDisplay(0)}</span>
        <span class="anim-time-sep">/</span>
        <span id="anim-time-total">${formatTimeDisplay(this.makespan)}</span>
      </div>
      <div class="anim-progress-track">
        <div class="anim-progress-fill" id="anim-progress-fill" style="width:0%"></div>
      </div>
    `;
    this.container.appendChild(timeBar);
  }

  _updateFrame() {
    const t = this.currentTime;

    // Réinitialiser les slots
    this.postes.forEach(poste => {
      for (let s = 0; s < poste.emplacements; s++) {
        const slot = document.getElementById(`anim-slot-${poste.id}-${s}`);
        if (slot) slot.innerHTML = '<span class="anim-slot-empty">Libre</span>';
      }
      const queue = document.getElementById(`anim-queue-${poste.id}`);
      if (queue) queue.innerHTML = '';
    });

    // Trouver les tâches actives au temps t (en usinage ou bloquées sur slot)
    const activeTasks = this.tasks.filter(task => task.start <= t && (task.departure || task.end) > t);
    const waitingTasks = this.tasks.filter(task => (task.departure || task.end) <= t);
    const pendingByPoste = {};

    // Essieux en attente dans chaque poste (en file)
    this.tasks.filter(task => {
      // En attente = la tâche n'a pas encore commencé, mais l'essieu a libéré le poste précédent
      const prevTask = this.tasks.filter(prev =>
        prev.essieuxId === task.essieuxId && (prev.departure || prev.end) <= t
      ).sort((a, b) => (b.departure || b.end) - (a.departure || a.end))[0];
      return task.start > t && (prevTask || task.start === 0) && t < task.end;
    }).forEach(task => {
      if (!pendingByPoste[task.posteId]) pendingByPoste[task.posteId] = [];
      if (!pendingByPoste[task.posteId].find(x => x.essieuxId === task.essieuxId)) {
        pendingByPoste[task.posteId].push(task);
      }
    });

    // Afficher les tâches actives
    activeTasks.forEach(task => {
      const slot = document.getElementById(`anim-slot-${task.posteId}-${task.slotIdx}`);
      if (slot) {
        const timeOfDay = t % 1440;
        const openStart = typeof task.openStart === 'number' ? task.openStart : 0;
        const openEnd = typeof task.openEnd === 'number' ? task.openEnd : 1440;
        const isOpenNow = (openEnd <= openStart || openEnd - openStart >= 1440)
          ? true
          : (timeOfDay >= openStart && timeOfDay < openEnd);
        const isBlocked = isOpenNow && task.blocage > 0 && t >= task.end && (task.departure || task.end) > t;
        const progress = t >= task.end ? 100 : Math.min(100, Math.max(0, ((t - task.start) / Math.max(1, task.duree)) * 100));
        slot.innerHTML = `
          <div class="anim-essieu-card" style="border-color:${isBlocked ? '#ef4444' : task.consistanceCouleur}">
            <div class="anim-essieu-dot" style="background:${isBlocked ? '#ef4444' : task.consistanceCouleur}"></div>
            <div class="anim-essieu-info">
              <div class="anim-essieu-name">${task.essieuxNom} ${isBlocked ? '<span style="color:#ef4444;font-size:10px;font-weight:700">⛔ Bloqué</span>' : ''}</div>
              <div class="anim-essieu-op">${task.operationNom}</div>
            </div>
            <div class="anim-essieu-progress">
              <div class="anim-essieu-bar" style="width:${progress.toFixed(0)}%;background:${isBlocked ? 'repeating-linear-gradient(45deg, rgba(220, 38, 38, 0.7), rgba(220, 38, 38, 0.7) 3px, rgba(239, 68, 68, 0.9) 3px, rgba(239, 68, 68, 0.9) 6px)' : task.consistanceCouleur}"></div>
            </div>
          </div>
        `;
      }
    });

    // Afficher les files d'attente
    Object.entries(pendingByPoste).forEach(([posteId, tasks]) => {
      const queue = document.getElementById(`anim-queue-${posteId}`);
      if (queue && tasks.length > 0) {
        queue.innerHTML = `<div class="anim-queue-label">File (${tasks.length})</div>` +
          tasks.slice(0, 3).map(t =>
            `<div class="anim-queue-item" style="border-color:${t.consistanceCouleur}">
              <div class="anim-essieu-dot small" style="background:${t.consistanceCouleur}"></div>
              <span>${t.essieuxNom}</span>
            </div>`
          ).join('') +
          (tasks.length > 3 ? `<div class="anim-queue-more">+${tasks.length - 3}</div>` : '');
      }
    });

    // Mettre à jour la barre de progression
    const pct = this.makespan > 0 ? Math.min(100, (t / this.makespan) * 100) : 0;
    const fill = document.getElementById('anim-progress-fill');
    if (fill) fill.style.width = pct + '%';
    const cur = document.getElementById('anim-time-current');
    if (cur) {
      if (this.makespan > 1440) {
        const day = Math.floor(t / 1440) + 1;
        const timePart = Math.round(t) % 1440;
        const h = Math.floor(timePart / 60);
        const m = timePart % 60;
        cur.textContent = `J${day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} (${Math.round(t)} min)`;
      } else {
        cur.textContent = Math.round(t) + ' min';
      }
    }

    if (this.onTimeUpdate) this.onTimeUpdate(t, this.makespan);
  }

  play() {
    if (this.isPlaying) return;
    if (this.currentTime >= this.makespan) this.currentTime = 0;
    this.isPlaying = true;
    this.lastTimestamp = null;
    this._loop();
  }

  pause() {
    this.isPlaying = false;
    if (this.animFrame) cancelAnimationFrame(this.animFrame);
  }

  reset() {
    this.pause();
    this.currentTime = 0;
    this._updateFrame();
  }

  setSpeed(speed) {
    this.speed = speed;
  }

  seek(time) {
    this.currentTime = Math.max(0, Math.min(this.makespan, time));
    this._updateFrame();
  }

  _loop(timestamp) {
    if (!this.isPlaying) return;
    if (this.lastTimestamp === null) this.lastTimestamp = timestamp;
    const delta = (timestamp - this.lastTimestamp) / 1000; // en secondes
    this.lastTimestamp = timestamp;
    // Avancer le temps simulé (speed = minutes simulées par seconde réelle)
    this.currentTime += delta * this.speed;
    if (this.currentTime >= this.makespan) {
      this.currentTime = this.makespan;
      this._updateFrame();
      this.isPlaying = false;
      return;
    }
    this._updateFrame();
    this.animFrame = requestAnimationFrame((ts) => this._loop(ts));
  }
}

window.WorkshopAnimator = WorkshopAnimator;
