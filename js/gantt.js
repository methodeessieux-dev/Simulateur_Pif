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

  _parseTime(timeStr) {
    if (typeof timeStr === 'number') return timeStr;
    if (!timeStr) return 0;
    if (timeStr === '24:00') return 1440;
    const [h, m] = String(timeStr).split(':').map(Number);
    const total = (h || 0) * 60 + (m || 0);
    if (total === 23 * 60 + 59) return 1440;
    return total;
  }

  _getPosteOpeningBounds(posteId) {
    const taskWithBounds = this.tasks.find(
      t => t.posteId === posteId && typeof t.openStart === 'number' && typeof t.openEnd === 'number'
    );
    let openStart = 0;
    let openEnd = 1440;
    if (taskWithBounds) {
      openStart = taskWithBounds.openStart;
      openEnd = taskWithBounds.openEnd;
    } else {
      const poste = (this.postes || []).find(p => p.id === posteId);
      if (poste) {
        openStart = this._parseTime(poste.openStart || '00:00');
        openEnd = this._parseTime(poste.openEnd || '23:59');
      }
    }
    if (openEnd <= openStart || openEnd - openStart >= 1440) {
      return { openStart: 0, openEnd: 1440 };
    }
    return { openStart, openEnd };
  }

  _getActiveSegments(tStart, tEnd, openStart, openEnd) {
    if (tEnd <= tStart) return [];
    const activeLength = openEnd - openStart;
    if (activeLength <= 0 || activeLength >= 1440) {
      return [[tStart, tEnd]];
    }
    const segments = [];
    const startDay = Math.max(0, Math.floor(tStart / 1440));
    const endDay = Math.max(0, Math.floor(tEnd / 1440));
    for (let day = startDay; day <= endDay; day++) {
      const wStart = day * 1440 + openStart;
      const wEnd = day * 1440 + openEnd;
      const segStart = Math.max(tStart, wStart);
      const segEnd = Math.min(tEnd, wEnd);
      if (segEnd > segStart) {
        segments.push([segStart, segEnd]);
      }
    }
    return segments;
  }

  _getClosedSegments(maxTime, openStart, openEnd) {
    const activeLength = openEnd - openStart;
    if (activeLength <= 0 || activeLength >= 1440 || maxTime <= 0) {
      return [];
    }
    const raw = [];
    const maxDay = Math.floor(maxTime / 1440);
    for (let day = 0; day <= maxDay; day++) {
      const dayStart = day * 1440;
      const dayEnd = (day + 1) * 1440;
      const wStart = dayStart + openStart;
      const wEnd = dayStart + openEnd;
      if (openStart > 0) {
        const s1 = Math.max(0, dayStart);
        const e1 = Math.min(maxTime, wStart);
        if (e1 > s1) raw.push([s1, e1]);
      }
      if (openEnd < 1440) {
        const s2 = Math.max(0, wEnd);
        const e2 = Math.min(maxTime, dayEnd);
        if (e2 > s2) raw.push([s2, e2]);
      }
    }
    const merged = [];
    for (const [s, e] of raw) {
      if (merged.length > 0 && merged[merged.length - 1][1] >= s) {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
      } else {
        merged.push([s, e]);
      }
    }
    return merged;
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

  _buildRows() {
    const rows = [];
    (this.postes || []).forEach(poste => {
      const bounds = this._getPosteOpeningBounds(poste.id);
      const configuredMaxSlot = Math.max(0, (parseInt(poste.emplacements, 10) || 1) - 1);
      const maxSlot = Math.max(
        configuredMaxSlot,
        ...(this.tasks || []).filter(t => t.posteId === poste.id).map(t => t.slotIdx)
      );
      const resName = (poste.ressourcePartagee && String(poste.ressourcePartagee).trim()) || null;
      for (let s = 0; s <= maxSlot; s++) {
        rows.push({
          posteId: poste.id,
          posteNom: poste.nom,
          slot: s,
          openStart: bounds.openStart,
          openEnd: bounds.openEnd,
          ressourcePartagee: resName,
          label: s === 0 ? (resName ? `${poste.nom} (👤 ${resName})` : poste.nom) : `↳ Emplac. ${s + 1}`
        });
      }
    });
    return rows;
  }

  _draw(label) {
    if (this.container) this.container.innerHTML = '';
    const HEADER_HEIGHT = 54;
    const ROW_HEIGHT = 38;
    const LABEL_WIDTH = 160;
    const MIN_DURATION_WIDTH = 2;

    // Calculer les lignes (poste × slot)
    const rows = this._buildRows();

    if (rows.length === 0) {
      this.container.innerHTML = '<div class="gantt-empty">Aucune tâche à afficher</div>';
      return;
    }

    const hasOpeningHours = rows.some(r => r.openStart > 0 || r.openEnd < 1440) || this.makespan >= 360;
    const horizonMax = (hasOpeningHours && this.makespan <= 1275)
      ? Math.max(this.makespan, 1275)
      : Math.max(this.makespan, 1);

    const totalWidth = this.container.clientWidth || 800;
    const contentWidth = (totalWidth - LABEL_WIDTH - 16) * this.zoom;
    const svgWidth = Math.max(totalWidth, LABEL_WIDTH + contentWidth + 16);
    const svgHeight = HEADER_HEIGHT + rows.length * ROW_HEIGHT + 20;
    const timeScale = contentWidth / Math.max(horizonMax, 1);

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', svgWidth);
    svg.setAttribute('height', svgHeight);
    svg.style.cssText = 'display:block; overflow:visible; user-select:none;';

    // Motifs SVG (blocage machine + fermeture poste)
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.innerHTML = `
      <pattern id="gantt-blocking-pattern" width="10" height="10" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
        <rect width="10" height="10" fill="rgba(220, 38, 38, 0.45)" />
        <line x1="0" y1="0" x2="0" y2="10" stroke="rgba(239, 68, 68, 0.85)" stroke-width="4" />
      </pattern>
      <pattern id="gantt-closed-pattern" width="8" height="8" patternTransform="rotate(-45 0 0)" patternUnits="userSpaceOnUse">
        <rect width="8" height="8" fill="rgba(2, 6, 23, 0.45)" />
        <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(15, 23, 42, 0.65)" stroke-width="3" />
      </pattern>
    `;
    svg.appendChild(defs);

    // Fond
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('width', svgWidth); bg.setAttribute('height', svgHeight);
    bg.setAttribute('fill', 'rgba(15,23,42,0.6)'); bg.setAttribute('rx', '12');
    svg.appendChild(bg);

    if (label) {
      const lbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      lbl.setAttribute('x', LABEL_WIDTH + 8); lbl.setAttribute('y', 16);
      lbl.setAttribute('fill', 'rgba(248,166,64,0.85)'); lbl.setAttribute('font-size', '11');
      lbl.setAttribute('font-weight', '600');
      lbl.setAttribute('font-family', 'Inter, sans-serif');
      lbl.textContent = label;
      svg.appendChild(lbl);
    }

    // Lignes de rangées et zones de fermeture par poste
    rows.forEach((row, i) => {
      const y = HEADER_HEIGHT + i * ROW_HEIGHT;
      const isFirst = i === 0 || rows[i - 1].posteId !== row.posteId;
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', 0); rect.setAttribute('y', y);
      rect.setAttribute('width', svgWidth); rect.setAttribute('height', ROW_HEIGHT);
      rect.setAttribute('fill', i % 2 === 0 ? 'rgba(30,41,59,0.4)' : 'rgba(15,23,42,0.3)');
      svg.appendChild(rect);

      // Plages de fermeture du poste (avant openStart et après openEnd chaque jour)
      const closedSegs = this._getClosedSegments(horizonMax, row.openStart, row.openEnd);
      closedSegs.forEach(([cStart, cEnd]) => {
        const cx = LABEL_WIDTH + cStart * timeScale;
        const cw = (cEnd - cStart) * timeScale;
        if (cw <= 0.5) return;
        const closedRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        closedRect.setAttribute('class', 'gantt-closed-hours');
        closedRect.setAttribute('x', cx);
        closedRect.setAttribute('y', y);
        closedRect.setAttribute('width', cw);
        closedRect.setAttribute('height', ROW_HEIGHT);
        closedRect.setAttribute('fill', 'url(#gantt-closed-pattern)');
        closedRect.setAttribute('pointer-events', 'none');
        svg.appendChild(closedRect);
      });

      if (isFirst) {
        const sep = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        sep.setAttribute('x1', 0); sep.setAttribute('x2', svgWidth);
        sep.setAttribute('y1', y); sep.setAttribute('y2', y);
        sep.setAttribute('stroke', 'rgba(248,166,64,0.2)'); sep.setAttribute('stroke-width', '1');
        svg.appendChild(sep);
      }

      if (isFirst && row.ressourcePartagee) {
        const lbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        lbl.setAttribute('x', 10); lbl.setAttribute('y', y + ROW_HEIGHT / 2 - 2);
        lbl.setAttribute('fill', '#cbd5e1');
        lbl.setAttribute('font-size', '11');
        lbl.setAttribute('font-weight', '600');
        lbl.setAttribute('font-family', 'Inter, sans-serif');
        lbl.textContent = row.posteNom.length > 18 ? row.posteNom.slice(0, 17) + '…' : row.posteNom;
        svg.appendChild(lbl);

        const resLbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        resLbl.setAttribute('x', 10); resLbl.setAttribute('y', y + ROW_HEIGHT / 2 + 11);
        resLbl.setAttribute('fill', '#38bdf8');
        resLbl.setAttribute('font-size', '9.5');
        resLbl.setAttribute('font-weight', '500');
        resLbl.setAttribute('font-family', 'Inter, sans-serif');
        const resText = `👤 ${row.ressourcePartagee}`;
        resLbl.textContent = resText.length > 22 ? resText.slice(0, 21) + '…' : resText;
        svg.appendChild(resLbl);
      } else {
        const lbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        lbl.setAttribute('x', 10); lbl.setAttribute('y', y + ROW_HEIGHT / 2 + 4);
        lbl.setAttribute('fill', isFirst ? '#cbd5e1' : '#64748b');
        lbl.setAttribute('font-size', isFirst ? '12' : '10');
        lbl.setAttribute('font-weight', isFirst ? '600' : '400');
        lbl.setAttribute('font-family', 'Inter, sans-serif');
        lbl.textContent = row.label.length > 18 ? row.label.slice(0, 17) + '…' : row.label;
        svg.appendChild(lbl);
      }
    });

    // Grille temporelle : horaires clés 06:00, 13:15, 21:15 chaque jour (ou pas réguliers si cycle court 24/7)
    const gridG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    if (hasOpeningHours) {
      const keyMinutesSet = new Set([360, 795, 1275]); // 06:00, 13:15, 21:15
      rows.forEach(r => {
        if (r.openStart > 0 && r.openStart < 1440) keyMinutesSet.add(r.openStart);
        if (r.openEnd > 0 && r.openEnd < 1440) keyMinutesSet.add(r.openEnd);
      });
      const sortedKeyMinutes = Array.from(keyMinutesSet).sort((a, b) => a - b);
      const maxDay = Math.floor(horizonMax / 1440);
      const isMultiDay = horizonMax > 1440;

      // Séparateurs de changement de jour (00:00)
      for (let day = 1; day <= maxDay; day++) {
        const dayX = LABEL_WIDTH + day * 1440 * timeScale;
        const dayLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        dayLine.setAttribute('x1', dayX); dayLine.setAttribute('x2', dayX);
        dayLine.setAttribute('y1', HEADER_HEIGHT - 14); dayLine.setAttribute('y2', svgHeight);
        dayLine.setAttribute('stroke', 'rgba(248, 166, 64, 0.25)');
        dayLine.setAttribute('stroke-width', '1');
        dayLine.setAttribute('stroke-dasharray', '4,4');
        gridG.appendChild(dayLine);
      }

      const ticks = [];
      for (let day = 0; day <= maxDay; day++) {
        for (const m of sortedKeyMinutes) {
          const t = day * 1440 + m;
          if (t <= horizonMax) {
            const hh = String(Math.floor(m / 60)).padStart(2, '0');
            const mm = String(m % 60).padStart(2, '0');
            const hhmm = `${hh}:${mm}`;
            ticks.push({
              t,
              x: LABEL_WIDTH + t * timeScale,
              day: day + 1,
              hhmm,
              text: isMultiDay ? `J${day + 1} ${hhmm}` : hhmm
            });
          }
        }
      }

      // Déterminer si l'espacement horizontal nécessite un décalage sur 2 niveaux pour éviter tout chevauchement
      let minDx = Infinity;
      for (let i = 1; i < ticks.length; i++) {
        minDx = Math.min(minDx, ticks[i].x - ticks[i - 1].x);
      }
      const staggerLabels = minDx < 52;

      ticks.forEach((tick, idx) => {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', tick.x); line.setAttribute('x2', tick.x);
        line.setAttribute('y1', HEADER_HEIGHT); line.setAttribute('y2', svgHeight);
        line.setAttribute('stroke', tick.hhmm === '06:00' ? 'rgba(56, 189, 248, 0.28)' : 'rgba(148, 163, 184, 0.22)');
        line.setAttribute('stroke-width', '1');
        if (tick.hhmm !== '06:00') {
          line.setAttribute('stroke-dasharray', '3,3');
        }
        gridG.appendChild(line);

        const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        const yPos = staggerLabels
          ? (idx % 2 === 0 ? HEADER_HEIGHT - 17 : HEADER_HEIGHT - 5)
          : HEADER_HEIGHT - 7;
        txt.setAttribute('x', tick.x + 3);
        txt.setAttribute('y', yPos);
        txt.setAttribute('fill', tick.hhmm === '06:00' ? '#7dd3fc' : '#cbd5e1');
        txt.setAttribute('font-size', staggerLabels ? '9.5' : '10');
        txt.setAttribute('font-weight', tick.hhmm === '06:00' ? '600' : '500');
        txt.setAttribute('font-family', 'Inter, sans-serif');
        txt.textContent = tick.text;
        gridG.appendChild(txt);
      });
    } else {
      const step = this._niceStep(horizonMax);
      for (let t = 0; t <= horizonMax; t += step) {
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
        txt.textContent = `${t} min`;
        gridG.appendChild(txt);
      }
    }
    svg.appendChild(gridG);

    // Tâches
    this.tasks.forEach(task => {
      const rowIdx = rows.findIndex(r => r.posteId === task.posteId && r.slot === task.slotIdx);
      if (rowIdx < 0) return;

      const row = rows[rowIdx];
      const openStart = typeof task.openStart === 'number' ? task.openStart : row.openStart;
      const openEnd = typeof task.openEnd === 'number' ? task.openEnd : row.openEnd;

      const y = HEADER_HEIGHT + rowIdx * ROW_HEIGHT + 4;
      const h = ROW_HEIGHT - 8;
      const xStart = LABEL_WIDTH + task.start * timeScale;

      // Barre de déplacement (délai) si applicable
      if (task.delai > 0) {
        const delaiW = task.delai * timeScale;
        const delaiX = xStart - delaiW;
        const delaiRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        delaiRect.setAttribute('x', Math.max(LABEL_WIDTH, delaiX));
        delaiRect.setAttribute('y', y + h * 0.25);
        delaiRect.setAttribute('width', Math.max(0, Math.min(delaiW, xStart - LABEL_WIDTH)));
        delaiRect.setAttribute('height', h * 0.5);
        delaiRect.setAttribute('rx', '3');
        delaiRect.setAttribute('fill', 'rgba(139,92,246,0.25)');
        delaiRect.setAttribute('stroke', 'rgba(139,92,246,0.5)');
        delaiRect.setAttribute('stroke-width', '1');
        delaiRect.setAttribute('stroke-dasharray', '3,2');
        delaiRect.setAttribute('pointer-events', 'none');
        svg.appendChild(delaiRect);
      }

      // Découpage de la barre d'usinage sur les segments de travail exacts ou les plages d'ouverture
      let workSegments = (Array.isArray(task.workSegments) && task.workSegments.length > 0)
        ? task.workSegments
        : this._getActiveSegments(task.start, task.end, openStart, openEnd);
      if (workSegments.length === 0 && task.duree > 0) {
        workSegments = [[task.start, task.start + task.duree]];
      }

      workSegments.forEach(([segStart, segEnd]) => {
        const segX = LABEL_WIDTH + segStart * timeScale;
        const segW = Math.max(MIN_DURATION_WIDTH, (segEnd - segStart) * timeScale);

        const barRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        barRect.setAttribute('x', segX); barRect.setAttribute('y', y);
        barRect.setAttribute('width', segW); barRect.setAttribute('height', h);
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

        const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        txt.setAttribute('x', segX + Math.min(6, segW / 2)); txt.setAttribute('y', y + h / 2 + 4);
        txt.setAttribute('fill', '#fff'); txt.setAttribute('font-size', '10');
        txt.setAttribute('font-family', 'Inter, sans-serif');
        txt.setAttribute('pointer-events', 'none');
        txt.textContent = segW > 40 ? (task.essieuxNom.length > 10 ? task.essieuxNom.slice(0, 9) + '…' : task.essieuxNom) : '';

        const tooltipData = task;
        barRect.addEventListener('mouseenter', (e) => {
          barRect.setAttribute('opacity', '1');
          barRect.setAttribute('stroke', '#fff'); barRect.setAttribute('stroke-width', '2');
          this._showTooltip(e, tooltipData);
        });
        barRect.addEventListener('mousemove', (e) => this._moveTooltip(e));
        barRect.addEventListener('mouseleave', () => {
          barRect.setAttribute('opacity', task.isPreload ? '0.45' : '0.85');
          if (!task.isPreload) barRect.removeAttribute('stroke');
          this._hideTooltip();
        });

        svg.appendChild(barRect);
        svg.appendChild(txt);
      });

      // Barre de blocage machine (tampon aval saturé) : UNIQUEMENT pendant les heures d'ouverture du poste !
      if (task.blocage > 0 && task.departure > task.end) {
        const blockSegments = Array.isArray(task.blocageSegments) && task.blocageSegments.length > 0
          ? task.blocageSegments
          : this._getActiveSegments(task.end, task.departure, openStart, openEnd);

        blockSegments.forEach(([bStart, bEnd]) => {
          const segMinutes = bEnd - bStart;
          if (segMinutes <= 0) return;
          const blockX = LABEL_WIDTH + bStart * timeScale;
          const blockW = Math.max(MIN_DURATION_WIDTH, segMinutes * timeScale);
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
            blockTxt.textContent = blockW > 55 ? `⛔ ${segMinutes}m` : '⛔';
            svg.appendChild(blockTxt);
          }
        });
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
    makeLabel.setAttribute('x', Math.max(LABEL_WIDTH + 60, makespanX - 4));
    makeLabel.setAttribute('y', 16);
    makeLabel.setAttribute('fill', '#f59e0b'); makeLabel.setAttribute('font-size', '11');
    makeLabel.setAttribute('font-weight', '600');
    makeLabel.setAttribute('font-family', 'Inter, sans-serif'); makeLabel.setAttribute('text-anchor', 'end');
    if (hasOpeningHours) {
      const mDay = Math.floor(this.makespan / 1440) + 1;
      const mRem = this.makespan % 1440;
      const mH = String(Math.floor(mRem / 60)).padStart(2, '0');
      const mM = String(mRem % 60).padStart(2, '0');
      makeLabel.textContent = `Fin : J${mDay} ${mH}:${mM} (${this.makespan} min)`;
    } else {
      makeLabel.textContent = `Fin : ${this.makespan} min`;
    }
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

    const ressourceLine = task.ressourcePartagee
      ? `<div>👤 <b>Personne :</b> ${this._escapeHtml(task.ressourcePartagee)}</div>`
      : '';

    this.tooltip.innerHTML = `
      <div style="font-weight:700;color:${this._escapeHtml(task.consistanceCouleur)};margin-bottom:4px;">
        ${this._escapeHtml(task.essieuxNom)}
      </div>
      <div><b>Opération :</b> ${this._escapeHtml(task.operationNom)}</div>
      <div><b>Poste :</b> ${this._escapeHtml(task.posteNom)}</div>
      ${ressourceLine}
      <div><b>Consistance :</b> ${this._escapeHtml(task.consistanceNom)}</div>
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

if (typeof window !== 'undefined') {
  window.GanttRenderer = GanttRenderer;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { GanttRenderer };
}
