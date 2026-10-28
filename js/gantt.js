/**
 * gantt.js — Rendu SVG du diagramme de Gantt interactif
 */

class GanttRenderer {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.tasks = [];
    this.postes = [];
    this.makespan = 0;
    this.zoom = 1;
    this.panX = 0;
    this.tooltip = null;
    this.lastLabel = '';
    this._setupTooltip();
    this._setupWheelZoom();
  }

  _setupTooltip() {
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'gantt-tooltip';
    this.tooltip.style.cssText = `
      position:fixed; background:rgba(15,23,42,0.97); color:#e2e8f0;
      border:1px solid rgba(248,166,64,0.4); border-radius:10px;
      padding:10px 14px; font-size:12px; pointer-events:none;
      z-index:9999; display:none; max-width:260px;
      box-shadow:0 8px 32px rgba(0,0,0,0.5); line-height:1.6;
    `;
    document.body.appendChild(this.tooltip);
  }

  /**
   * Rend le Gantt pour un jeu de tasks donné.
   * @param {Array} tasks — sortie de simulator.simulate()
   * @param {Array} postes
   * @param {number} makespan
   * @param {string} label — titre optionnel
   */
  render(tasks, postes, makespan, label = '') {
    this.tasks = tasks;
    this.postes = postes;
    this.makespan = makespan;
    this.lastLabel = label;
    if (!tasks || tasks.length === 0) {
      this.container.innerHTML = '<div class="gantt-empty">Aucune donnée à afficher</div>';
      return;
    }
    this._draw(label);
  }

  _draw(label) {
    if (this.container) this.container.innerHTML = '';
    const HEADER_HEIGHT = 48;
    const ROW_HEIGHT = 38;
    const LABEL_WIDTH = 160;
    const MIN_DURATION_WIDTH = 2;

    // Calculer les lignes (poste × slot)
    const rows = [];
    this.postes.forEach(poste => {
      const maxSlot = Math.max(0, ...this.tasks.filter(t => t.posteId === poste.id).map(t => t.slotIdx));
      for (let s = 0; s <= maxSlot; s++) {
        rows.push({ posteId: poste.id, posteNom: poste.nom, slot: s, label: s === 0 ? poste.nom : `↳ Emplac. ${s + 1}` });
      }
    });

    if (rows.length === 0) {
      this.container.innerHTML = '<div class="gantt-empty">Aucune tâche à afficher</div>';
      return;
    }

    const totalWidth = this.container.clientWidth || 800;
    const contentWidth = (totalWidth - LABEL_WIDTH) * this.zoom;
    const svgHeight = HEADER_HEIGHT + rows.length * ROW_HEIGHT + 20;
    const timeScale = contentWidth / Math.max(this.makespan, 1);

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', totalWidth);
    svg.setAttribute('height', svgHeight);
    svg.style.cssText = 'display:block; overflow:visible; user-select:none;';

    // Motif SVG hachuré pour le blocage machine
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.innerHTML = `
      <pattern id="gantt-blocking-pattern" width="10" height="10" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
        <rect width="10" height="10" fill="rgba(220, 38, 38, 0.45)" />
        <line x1="0" y1="0" x2="0" y2="10" stroke="rgba(239, 68, 68, 0.85)" stroke-width="4" />
      </pattern>
    `;
    svg.appendChild(defs);

    // Fond
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('width', totalWidth); bg.setAttribute('height', svgHeight);
    bg.setAttribute('fill', 'rgba(15,23,42,0.6)'); bg.setAttribute('rx', '12');
    svg.appendChild(bg);

    if (label) {
      const lbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      lbl.setAttribute('x', LABEL_WIDTH + 8); lbl.setAttribute('y', 18);
      lbl.setAttribute('fill', 'rgba(248,166,64,0.8)'); lbl.setAttribute('font-size', '11');
      lbl.setAttribute('font-family', 'Inter, sans-serif');
      lbl.textContent = label;
      svg.appendChild(lbl);
    }

    // Grille temporelle (repères toutes les ~60 min ou selon makespan)
    const step = this._niceStep(this.makespan);
    const gridG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    for (let t = 0; t <= this.makespan; t += step) {
      const x = LABEL_WIDTH + t * timeScale;
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', x); line.setAttribute('x2', x);
      line.setAttribute('y1', HEADER_HEIGHT); line.setAttribute('y2', svgHeight);
      line.setAttribute('stroke', 'rgba(148,163,184,0.12)'); line.setAttribute('stroke-width', '1');
      gridG.appendChild(line);

      const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      txt.setAttribute('x', x + 3); txt.setAttribute('y', HEADER_HEIGHT - 6);
      txt.setAttribute('fill', 'rgba(148,163,184,0.7)'); txt.setAttribute('font-size', '10');
      txt.setAttribute('font-family', 'Inter, sans-serif');
      
      let labelText = `${t} min`;
      if (this.makespan > 1440) {
        const day = Math.floor(t / 1440) + 1;
        const timePart = t % 1440;
        const h = Math.floor(timePart / 60);
        const m = timePart % 60;
        labelText = `J${day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      }
      txt.textContent = labelText;
      gridG.appendChild(txt);
    }
    svg.appendChild(gridG);

    // Lignes de rangées
    rows.forEach((row, i) => {
      const y = HEADER_HEIGHT + i * ROW_HEIGHT;
      const isFirst = i === 0 || rows[i - 1].posteId !== row.posteId;
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', 0); rect.setAttribute('y', y);
      rect.setAttribute('width', totalWidth); rect.setAttribute('height', ROW_HEIGHT);
      rect.setAttribute('fill', i % 2 === 0 ? 'rgba(30,41,59,0.4)' : 'rgba(15,23,42,0.3)');
      svg.appendChild(rect);

      if (isFirst) {
        const sep = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        sep.setAttribute('x1', 0); sep.setAttribute('x2', totalWidth);
        sep.setAttribute('y1', y); sep.setAttribute('y2', y);
        sep.setAttribute('stroke', 'rgba(248,166,64,0.2)'); sep.setAttribute('stroke-width', '1');
        svg.appendChild(sep);
      }

      const lbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      lbl.setAttribute('x', 10); lbl.setAttribute('y', y + ROW_HEIGHT / 2 + 4);
      lbl.setAttribute('fill', isFirst ? '#cbd5e1' : '#64748b');
      lbl.setAttribute('font-size', isFirst ? '12' : '10');
      lbl.setAttribute('font-weight', isFirst ? '600' : '400');
      lbl.setAttribute('font-family', 'Inter, sans-serif');
      lbl.textContent = row.label.length > 18 ? row.label.slice(0, 17) + '…' : row.label;
      svg.appendChild(lbl);
    });

    // Tâches
    this.tasks.forEach(task => {
      const rowIdx = rows.findIndex(r => r.posteId === task.posteId && r.slot === task.slotIdx);
      if (rowIdx < 0) return;

      const y = HEADER_HEIGHT + rowIdx * ROW_HEIGHT + 4;
      const h = ROW_HEIGHT - 8;
      const x = LABEL_WIDTH + task.start * timeScale;
      const w = Math.max(MIN_DURATION_WIDTH, task.duree * timeScale);

      // Barre de déplacement (délai) si applicable
      if (task.delai > 0) {
        const delaiW = task.delai * timeScale;
        const delaiX = x - delaiW;
        const delaiRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        delaiRect.setAttribute('x', Math.max(LABEL_WIDTH, delaiX));
        delaiRect.setAttribute('y', y + h * 0.25);
        delaiRect.setAttribute('width', Math.min(delaiW, x - LABEL_WIDTH));
        delaiRect.setAttribute('height', h * 0.5);
        delaiRect.setAttribute('rx', '3');
        delaiRect.setAttribute('fill', 'rgba(139,92,246,0.25)');
        delaiRect.setAttribute('stroke', 'rgba(139,92,246,0.5)');
        delaiRect.setAttribute('stroke-width', '1');
        delaiRect.setAttribute('stroke-dasharray', '3,2');
        delaiRect.setAttribute('pointer-events', 'none');
        svg.appendChild(delaiRect);
      }

      // Barre de tâche
      const barRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      barRect.setAttribute('x', x); barRect.setAttribute('y', y);
      barRect.setAttribute('width', w); barRect.setAttribute('height', h);
      barRect.setAttribute('rx', '5');
      barRect.setAttribute('fill', task.consistanceCouleur || '#3b82f6');
      barRect.setAttribute('opacity', task.isPreload ? '0.45' : '0.85');
      if (task.isPreload) {
        barRect.setAttribute('stroke', 'rgba(255, 255, 255, 0.6)');
        barRect.setAttribute('stroke-width', '1.5');
        barRect.setAttribute('stroke-dasharray', '3,2');
      }
      barRect.style.cursor = 'pointer';
      barRect.style.transition = 'opacity 0.15s';

      // Texte dans la barre
      const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      txt.setAttribute('x', x + Math.min(6, w / 2)); txt.setAttribute('y', y + h / 2 + 4);
      txt.setAttribute('fill', '#fff'); txt.setAttribute('font-size', '10');
      txt.setAttribute('font-family', 'Inter, sans-serif');
      txt.setAttribute('pointer-events', 'none');
      txt.textContent = w > 40 ? (task.essieuxNom.length > 10 ? task.essieuxNom.slice(0, 9) + '…' : task.essieuxNom) : '';

      // Tooltip
      const tooltipData = task;
      barRect.addEventListener('mouseenter', (e) => {
        barRect.setAttribute('opacity', '1');
        barRect.setAttribute('stroke', '#fff'); barRect.setAttribute('stroke-width', '2');
        this._showTooltip(e, tooltipData);
      });
      barRect.addEventListener('mousemove', (e) => this._moveTooltip(e));
      barRect.addEventListener('mouseleave', () => {
        barRect.setAttribute('opacity', '0.85');
        barRect.removeAttribute('stroke');
        this._hideTooltip();
      });

      svg.appendChild(barRect);
      svg.appendChild(txt);

      // Barre de blocage machine (tampon aval saturé)
      if (task.blocage > 0 && task.departure > task.end) {
        const blockX = LABEL_WIDTH + task.end * timeScale;
        const blockW = Math.max(MIN_DURATION_WIDTH, (task.departure - task.end) * timeScale);
        const blockRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        blockRect.setAttribute('class', 'gantt-task-blocking');
        blockRect.setAttribute('x', blockX);
        blockRect.setAttribute('y', y);
        blockRect.setAttribute('width', blockW);
        blockRect.setAttribute('height', h);
        blockRect.setAttribute('rx', '4');
        blockRect.setAttribute('fill', 'url(#gantt-blocking-pattern)');
        blockRect.setAttribute('stroke', '#ef4444');
        blockRect.setAttribute('stroke-width', '1.5');
        blockRect.style.cursor = 'pointer';

        blockRect.addEventListener('mouseenter', (e) => {
          blockRect.setAttribute('stroke', '#ffffff');
          blockRect.setAttribute('stroke-width', '2');
          this._showTooltip(e, task);
        });
        blockRect.addEventListener('mousemove', (e) => this._moveTooltip(e));
        blockRect.addEventListener('mouseleave', () => {
          blockRect.setAttribute('stroke', '#ef4444');
          blockRect.setAttribute('stroke-width', '1.5');
          this._hideTooltip();
        });

        svg.appendChild(blockRect);

        if (blockW > 25) {
          const blockTxt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
          blockTxt.setAttribute('x', blockX + Math.min(6, blockW / 2 - 6));
          blockTxt.setAttribute('y', y + h / 2 + 4);
          blockTxt.setAttribute('fill', '#ffffff');
          blockTxt.setAttribute('font-size', '10');
          blockTxt.setAttribute('font-family', 'Inter, sans-serif');
          blockTxt.setAttribute('pointer-events', 'none');
          blockTxt.textContent = blockW > 55 ? `⛔ ${task.blocage}m` : '⛔';
          svg.appendChild(blockTxt);
        }
      }
    });

    // Barre de makespan
    const makespanX = LABEL_WIDTH + this.makespan * timeScale;
    const makeLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    makeLine.setAttribute('x1', makespanX); makeLine.setAttribute('x2', makespanX);
    makeLine.setAttribute('y1', HEADER_HEIGHT); makeLine.setAttribute('y2', svgHeight);
    makeLine.setAttribute('stroke', '#f59e0b'); makeLine.setAttribute('stroke-width', '2');
    makeLine.setAttribute('stroke-dasharray', '6,3');
    svg.appendChild(makeLine);

    const makeLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    makeLabel.setAttribute('x', makespanX - 4); makeLabel.setAttribute('y', HEADER_HEIGHT - 6);
    makeLabel.setAttribute('fill', '#f59e0b'); makeLabel.setAttribute('font-size', '11');
    makeLabel.setAttribute('font-family', 'Inter, sans-serif'); makeLabel.setAttribute('text-anchor', 'end');
    makeLabel.textContent = `Fin : ${this.makespan} min`;
    svg.appendChild(makeLabel);

    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'overflow-x:auto; overflow-y:hidden; border-radius:12px;';
    wrapper.appendChild(svg);
    this.container.appendChild(wrapper);
  }

  _showTooltip(e, task) {
    const delaiLine = task.delai > 0
      ? `<div>🚚 Déplacement : <b>${task.delai} min</b></div>`
      : '';
    
    const formatTime = (mins) => {
      const day = Math.floor(mins / 1440) + 1;
      const timePart = mins % 1440;
      const h = Math.floor(timePart / 60);
      const m = timePart % 60;
      return `J${day} à ${String(h).padStart(2, '0')}h${String(m).padStart(2, '0')} (${mins} min)`;
    };

    const attenteTampon = task.attenteTampon ?? task.attente ?? 0;
    const blocageLine = (task.blocage && task.blocage > 0)
      ? `<div style="color:#ef4444;font-weight:600">⛔ Blocage machine amont : <b>${task.blocage} min</b></div>`
      : '';

    this.tooltip.innerHTML = `
      <div style="font-weight:700;color:${task.consistanceCouleur};margin-bottom:4px;">
        ${task.essieuxNom}
      </div>
      <div><b>Opération :</b> ${task.operationNom}</div>
      <div><b>Poste :</b> ${task.posteNom}</div>
      <div><b>Consistance :</b> ${task.consistanceNom}</div>
      <hr style="border-color:rgba(255,255,255,0.1);margin:6px 0">
      <div>⏱ Début : <b>${formatTime(task.start)}</b></div>
      <div>⏱ Fin : <b>${formatTime(task.end)}</b></div>
      ${task.departure > task.end ? `<div>🚪 Sortie poste : <b>${formatTime(task.departure)}</b></div>` : ''}
      <div>⏱ Usinage : <b>${task.duree} min</b></div>
      ${delaiLine}
      <div>📦 Attente tampon amont : <b>${attenteTampon} min</b></div>
      ${blocageLine}
    `;
    this.tooltip.style.display = 'block';
    this._moveTooltip(e);
  }

  _moveTooltip(e) {
    const x = e.clientX + 16, y = e.clientY - 10;
    const { innerWidth, innerHeight } = window;
    const rect = this.tooltip.getBoundingClientRect();
    this.tooltip.style.left = (x + rect.width > innerWidth ? x - rect.width - 32 : x) + 'px';
    this.tooltip.style.top  = (y + rect.height > innerHeight ? y - rect.height : y) + 'px';
  }

  _hideTooltip() { this.tooltip.style.display = 'none'; }

  _setupWheelZoom() {
    if (!this.container) return;
    this.container.addEventListener('wheel', (e) => {
      if (!this.tasks || this.tasks.length === 0) return;
      e.preventDefault();
      this.zoom = Math.max(0.5, Math.min(10, this.zoom * (e.deltaY < 0 ? 1.15 : 0.87)));
      this._draw(this.lastLabel || '');
    }, { passive: false });
  }

  _niceStep(makespan) {
    const targets = [5, 10, 15, 20, 30, 60, 90, 120, 180, 240, 300, 480];
    for (const t of targets) if (makespan / t <= 12) return t;
    return Math.ceil(makespan / 10);
  }
}

window.GanttRenderer = GanttRenderer;
