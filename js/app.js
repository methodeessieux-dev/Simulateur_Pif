/**
 * app.js — Orchestrateur principal de l'application
 */

class App {
  constructor() {
    this.cfg = window.configManager;
    this.sim = window.simulator;
    this.opt = window.optimizer;

    this.essieux = Array.isArray(this.cfg?.initialSample?.essieux) ? [...this.cfg.initialSample.essieux] : [];
    this.preloads = this.cfg?.initialSample?.preloads ? JSON.parse(JSON.stringify(this.cfg.initialSample.preloads)) : {};
    this.simResultOpt  = null;

    this.ganttOpt  = new GanttRenderer('gantt-optimized');
    this.animOpt   = new WorkshopAnimator('anim-optimized');
    this.ganttSS   = new GanttRenderer('gantt-steady-state');

    this.activeTab = 'config';
    this.selectedConsistance = null;
    this.dragSrcIdx = null;

    this._init();
  }

  _persistSample() {
    if (this.cfg && typeof this.cfg.saveSample === 'function') {
      this.cfg.saveSample(this.essieux, this.preloads);
    }
  }

  _init() {
    document.body.classList.add('config-active'); // onglet config actif par défaut
    this._setupNavigation();
    this._initHeartbeat();
    this._initWindowCloseHandlers();
    this._initQuitButton();
    this._renderConfigTab();
    this._renderSampleTab();
    this._renderSimulationTab();
  }

  // ── CYCLE DE VIE : HEARTBEAT & FERMETURE PROPRE (LORMAFER STANDARD) ────────

  _initHeartbeat() {
    const sendPing = () => {
      fetch("/api/heartbeat", { method: "POST" }).catch(() => {});
    };
    sendPing();
    setInterval(sendPing, 2500); // Battement régulier toutes les 2.5s tant que l'onglet est ouvert
  }

  _initWindowCloseHandlers() {
    const shutdownBeacon = () => {
      try {
        if (navigator.sendBeacon) {
          navigator.sendBeacon("/api/shutdown");
        } else {
          fetch("/api/shutdown", { method: "POST", keepalive: true }).catch(() => {});
        }
      } catch (e) {}
    };

    // Fermeture immédiate lors du déchargement de page ou fermeture de l'onglet
    window.addEventListener("pagehide", shutdownBeacon);
    window.addEventListener("beforeunload", shutdownBeacon);
  }

  _initQuitButton() {
    const btnQuitter = document.getElementById('btn-quitter-app');
    if (!btnQuitter) return;

    btnQuitter.addEventListener('click', async () => {
      if (!confirm("Voulez-vous quitter le Simulateur Révision Pièces Frein et arrêter le serveur ?")) {
        return;
      }
      try {
        if (navigator.sendBeacon) {
          navigator.sendBeacon("/api/shutdown?immediate=1");
        } else {
          await fetch("/api/shutdown?immediate=1", { method: "POST" });
        }
      } catch (e) {}

      document.body.innerHTML = `
        <div style="height: 100vh; width: 100vw; display: flex; flex-direction: column; align-items: center; justify-content: center; background: #f8fafc; color: #1e293b; gap: 14px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
          <div style="background: #1e3a8a; color: white; font-weight: 800; font-size: 14px; padding: 6px 12px; border-radius: 6px; letter-spacing: 1px;">LF LORMAFER</div>
          <div style="font-size: 24px; font-weight: 800; color: #0284c7;">Simulateur Révision Pièces Frein arrêté</div>
          <div style="font-size: 14px; color: #64748b;">Le serveur local a été arrêté avec succès. Vous pouvez fermer cet onglet en toute sécurité.</div>
          <button onclick="window.close()" style="margin-top: 10px; padding: 8px 18px; border-radius: 6px; background: #0284c7; color: white; border: none; font-weight: 600; cursor: pointer;">Fermer la fenêtre</button>
        </div>
      `;
      setTimeout(() => {
        window.close();
        try { window.open('', '_self').close(); } catch (e) {}
      }, 350);
    });
  }

  // ── NAVIGATION ─────────────────────────────────────────────────────────────

  _setupNavigation() {
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        this._switchTab(tab);
      });
    });
  }

  _switchTab(tab) {
    this.activeTab = tab;
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    document.getElementById(`tab-${tab}`)?.classList.add('active');
    document.querySelector(`.nav-btn[data-tab="${tab}"]`)?.classList.add('active');
    document.body.classList.toggle('config-active', tab === 'config');

    if (tab === 'simulation') this._renderSimulationTab();
    if (tab === 'sample') this._renderSampleTab();
    if (tab === 'steady-state') this._renderSteadyStateTab();
    if (tab === 'ideal-mix') this._renderIdealMixTab();
  }

  switchTab(tab) {
    this._switchTab(tab);
  }

  // ── ONGLET CONFIGURATION ───────────────────────────────────────────────────

  _renderConfigTab() {
    this._renderPostes();
    this._renderConsistances();
    this._bindConfigEvents();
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

  _refreshRessourcesDatalist() {
    const dl = document.getElementById('ressources-datalist');
    if (!dl) return;
    const names = [...new Set(
      this.cfg.getPostes()
        .map(p => p.ressourcePartagee)
        .filter(v => v && String(v).trim() !== '')
        .map(v => String(v).trim())
    )];
    dl.innerHTML = '';
    names.forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      dl.appendChild(opt);
    });
  }

  _renderPostes() {
    this._refreshRessourcesDatalist();
    const list = document.getElementById('postes-list');
    if (!list) return;
    const postes = this.cfg.getPostes();
    if (postes.length === 0) {
      list.innerHTML = '<div class="empty-state">Aucun poste configuré</div>';
      return;
    }
    const groupCounts = {};
    const normRes = p => (p.ressourcePartagee && String(p.ressourcePartagee).trim()) || null;
    postes.forEach(p => {
      const res = normRes(p);
      if (res) {
        groupCounts[res] = (groupCounts[res] || 0) + 1;
      }
    });
    list.innerHTML = postes.map((p, i) => {
      const res = normRes(p);
      return `
      <div class="config-item poste-item" data-id="${p.id}">
        <div class="config-item-icon poste-icon">${i + 1}</div>
        <div class="poste-inline-fields" style="flex-wrap:wrap">
          <input class="poste-inline-nom" data-id="${p.id}" type="text"
            value="${this._escapeHtml(p.nom)}" placeholder="Nom du poste" title="Nom du poste" style="flex:2; min-width:120px">
          <div class="poste-empl-wrap">
            <label class="poste-empl-label">Empl.</label>
            <input class="poste-inline-empl" data-id="${p.id}" type="number"
              value="${p.emplacements}" min="1" max="20" title="Nombre d'emplacements">
          </div>
          <div class="poste-tampon-wrap">
            <label class="poste-tampon-label">Tampon</label>
            <input class="poste-inline-tampon" data-id="${p.id}" type="number"
              value="${p.capaciteTampon !== null && p.capaciteTampon !== undefined ? p.capaciteTampon : ''}"
              min="0" max="99" placeholder="∞" title="Capacité maximale du stock tampon amont (vide = illimité)">
          </div>
          <div class="poste-hours-wrap">
            <label class="poste-hours-label">Heures</label>
            <input class="poste-inline-open" data-id="${p.id}" type="time"
              value="${p.openStart || '00:00'}" title="Heure d'ouverture">
            <span style="font-size:0.75rem;color:var(--text-muted)">à</span>
            <input class="poste-inline-close" data-id="${p.id}" type="time"
              value="${p.openEnd || '23:59'}" title="Heure de fermeture">
          </div>
          <div class="poste-ressource-wrap">
            <label class="poste-ressource-label">👤</label>
            <input class="poste-inline-ressource" data-id="${p.id}" type="text"
              list="ressources-datalist" maxlength="100"
              value="${this._escapeHtml(res || '')}"
              placeholder="Dédié" title="Personne ou groupe de ressource partagée (laisser vide = dédié)">
          </div>
          <span class="badge-tampon" data-id="${p.id}" title="Cliquer pour modifier la capacité tampon">
            📦 Tampon: ${p.capaciteTampon !== null && p.capaciteTampon !== undefined ? p.capaciteTampon : 'Illimité'}
          </span>
          ${res ? `<span class="badge-ressource" title="Ressource partagée entre ${groupCounts[res]} poste(s)">👤 ${this._escapeHtml(res)} (${groupCounts[res]})</span>` : ''}
        </div>
        <div class="config-item-actions">
          <button class="btn-icon poste-up" data-id="${p.id}" title="Monter" ${i === 0 ? 'disabled' : ''}>▲</button>
          <button class="btn-icon poste-down" data-id="${p.id}" title="Descendre" ${i === postes.length - 1 ? 'disabled' : ''}>▼</button>
          <button class="btn-icon danger delete-poste" data-id="${p.id}" title="Supprimer">🗑️</button>
        </div>
      </div>
    `;
    }).join('');

    // Sauvegarde inline à la perte de focus ou changement
    list.querySelectorAll('.poste-inline-nom').forEach(input => {
      input.addEventListener('change', () => {
        try {
          this.cfg.updatePoste(input.dataset.id, input.value.trim(), undefined);
          this._renderPostes(); // re-render pour mettre à jour les selects d'opérations
        } catch (err) { this._toast(err.message, 'error'); input.value = this.cfg.getPostes().find(p => p.id === input.dataset.id)?.nom || ''; }
      });
    });

    list.querySelectorAll('.poste-inline-empl').forEach(input => {
      input.addEventListener('change', () => {
        const val = parseInt(input.value);
        if (isNaN(val) || val < 1) { input.value = 1; return; }
        try {
          this.cfg.updatePoste(input.dataset.id, undefined, val);
          this._toast('Emplacements mis à jour', 'success');
        } catch (err) { this._toast(err.message, 'error'); }
      });
    });

    list.querySelectorAll('.poste-inline-open').forEach(input => {
      input.addEventListener('change', () => {
        try {
          this.cfg.updatePoste(input.dataset.id, undefined, undefined, input.value, undefined);
          this._toast('Heure d\'ouverture mise à jour', 'success');
        } catch (err) { this._toast(err.message, 'error'); }
      });
    });

    list.querySelectorAll('.poste-inline-close').forEach(input => {
      input.addEventListener('change', () => {
        try {
          this.cfg.updatePoste(input.dataset.id, undefined, undefined, undefined, input.value);
          this._toast('Heure de fermeture mise à jour', 'success');
        } catch (err) { this._toast(err.message, 'error'); }
      });
    });

    list.querySelectorAll('.poste-inline-tampon').forEach(input => {
      input.addEventListener('change', () => {
        const valStr = input.value.trim();
        const val = valStr === '' ? null : parseInt(valStr, 10);
        if (val !== null && (isNaN(val) || val < 0)) {
          input.value = '';
          return;
        }
        try {
          this.cfg.updatePoste(input.dataset.id, undefined, undefined, undefined, undefined, val);
          this._renderPostes();
          this._toast('Stock tampon mis à jour', 'success');
        } catch (err) { this._toast(err.message, 'error'); }
      });
    });

    list.querySelectorAll('.badge-tampon').forEach(badge => {
      badge.addEventListener('click', () => {
        this._editPoste(badge.dataset.id);
      });
    });

    list.querySelectorAll('.poste-inline-ressource').forEach(input => {
      input.addEventListener('change', () => {
        try {
          this.cfg.updatePoste(input.dataset.id, undefined, undefined, undefined, undefined, undefined, input.value);
          this._renderPostes();
          this._toast('Ressource partagée mise à jour', 'success');
        } catch (err) { this._toast(err.message, 'error'); }
      });
    });

    // Boutons réordonnancement
    list.querySelectorAll('.poste-up').forEach(btn => {
      btn.addEventListener('click', () => {
        this.cfg.movePoste(btn.dataset.id, 'up');
        this._renderPostes();
      });
    });
    list.querySelectorAll('.poste-down').forEach(btn => {
      btn.addEventListener('click', () => {
        this.cfg.movePoste(btn.dataset.id, 'down');
        this._renderPostes();
      });
    });

    list.querySelectorAll('.delete-poste').forEach(btn => {
      btn.addEventListener('click', () => this._deletePoste(btn.dataset.id));
    });
  }

  _renderConsistances() {
    const list = document.getElementById('consistances-list');
    if (!list) return;
    const consistances = this.cfg.getConsistances();
    if (consistances.length === 0) {
      list.innerHTML = '<div class="empty-state">Aucune consistance configurée</div>';
      this._clearOperations();
      return;
    }
    list.innerHTML = consistances.map(c => `
      <div class="config-item consistance-item ${this.selectedConsistance === c.id ? 'selected' : ''}"
           data-id="${c.id}" style="--badge-color:${c.couleur}">
        <div class="config-item-main">
          <div class="color-dot" style="background:${c.couleur}"></div>
          <div class="config-item-info">
            <span class="config-item-name">${c.nom}</span>
            <span class="config-item-sub">${c.operations.length} opération${c.operations.length > 1 ? 's' : ''} · ${this.cfg.getTotalDuree(c.id)} min</span>
          </div>
        </div>
        <div class="config-item-actions">
          <button class="btn-icon edit-consistance" data-id="${c.id}" title="Modifier">✏️</button>
          <button class="btn-icon danger delete-consistance" data-id="${c.id}" title="Supprimer">🗑️</button>
        </div>
      </div>
    `).join('');

    list.querySelectorAll('.consistance-item').forEach(item => {
      item.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        this.selectedConsistance = item.dataset.id;
        this._renderConsistances();
        this._renderOperations(item.dataset.id);
      });
    });
    list.querySelectorAll('.edit-consistance').forEach(btn => {
      btn.addEventListener('click', () => this._editConsistance(btn.dataset.id));
    });
    list.querySelectorAll('.delete-consistance').forEach(btn => {
      btn.addEventListener('click', () => this._deleteConsistance(btn.dataset.id));
    });

    if (this.selectedConsistance) {
      this._renderOperations(this.selectedConsistance);
    } else {
      this._clearOperations();
    }
  }

  _renderOperations(consistanceId) {
    const panel = document.getElementById('operations-panel');
    if (!panel) return;
    const c = this.cfg.getConsistanceById(consistanceId);
    if (!c) return;

    const title = panel.querySelector('.ops-title');
    if (title) title.textContent = `Opérations — ${c.nom}`;

    const list = document.getElementById('operations-list');
    if (!list) return;
    const postes = this.cfg.getPostes();

    if (c.operations.length === 0) {
      list.innerHTML = '<div class="empty-state">Aucune opération — ajoutez-en une ci-dessous</div>';
    } else {
      list.innerHTML = c.operations.map((op, i) => `
        <div class="op-item" data-id="${op.id}">
          <div class="op-order">${i + 1}</div>
          <div class="op-main">
            <div class="op-name">${op.nom}</div>
            <div class="op-meta">
              <span class="op-poste">${this.cfg.getPosteName(op.posteId)}</span>
              <span class="op-duration">⏱ ${op.duree} min</span>
              ${(op.delai || 0) > 0 ? `<span class="op-delai">🚚 +${op.delai} min dépl.</span>` : ''}
            </div>
          </div>
          <div class="op-actions">
            <button class="btn-icon op-up" data-id="${op.id}" ${i === 0 ? 'disabled' : ''}>▲</button>
            <button class="btn-icon op-down" data-id="${op.id}" ${i === c.operations.length - 1 ? 'disabled' : ''}>▼</button>
            <button class="btn-icon edit-op" data-id="${op.id}">✏️</button>
            <button class="btn-icon danger delete-op" data-id="${op.id}">🗑️</button>
          </div>
        </div>
      `).join('');
    }

    // Bind
    list.querySelectorAll('.op-up').forEach(btn => {
      btn.addEventListener('click', () => { this.cfg.moveOperation(consistanceId, btn.dataset.id, 'up'); this._renderOperations(consistanceId); this._renderConsistances(); });
    });
    list.querySelectorAll('.op-down').forEach(btn => {
      btn.addEventListener('click', () => { this.cfg.moveOperation(consistanceId, btn.dataset.id, 'down'); this._renderOperations(consistanceId); this._renderConsistances(); });
    });
    list.querySelectorAll('.edit-op').forEach(btn => {
      btn.addEventListener('click', () => this._editOperation(consistanceId, btn.dataset.id));
    });
    list.querySelectorAll('.delete-op').forEach(btn => {
      btn.addEventListener('click', () => { this.cfg.deleteOperation(consistanceId, btn.dataset.id); this._renderOperations(consistanceId); this._renderConsistances(); });
    });

    // Formulaire ajout opération
    const form = document.getElementById('add-op-form');
    if (form) {
      const posteSelect = form.querySelector('#op-poste-select');
      const opNomInput  = form.querySelector('#op-nom');
      if (posteSelect) {
        posteSelect.innerHTML = postes.map(p => `<option value="${p.id}">${p.nom}</option>`).join('');
        // Initialiser le nom avec le 1er poste si le champ est vide
        if (opNomInput && opNomInput.value === '') {
          const firstPoste = postes[0];
          if (firstPoste) opNomInput.placeholder = firstPoste.nom;
        }
        // Quand le poste change, pré-remplir le nom si pas encore modifié manuellement
        posteSelect.onchange = () => {
          const selectedPoste = postes.find(p => p.id === posteSelect.value);
          if (!selectedPoste) return;
          const currentVal = opNomInput?.value || '';
          // On remplit seulement si vide OU si la valeur correspond à un nom de poste (auto-rempli)
          const isAutoValue = postes.some(p => p.nom === currentVal) || currentVal === '';
          if (opNomInput && isAutoValue) {
            opNomInput.value = selectedPoste.nom;
          }
          if (opNomInput) opNomInput.placeholder = selectedPoste.nom;
        };
        // Pré-remplir immédiatement avec le premier poste sélectionné
        if (opNomInput && opNomInput.value === '' && postes.length > 0) {
          opNomInput.value = postes.find(p => p.id === posteSelect.value)?.nom || '';
        }
      }
      form.onsubmit = (e) => {
        e.preventDefault();
        const posteId = form.querySelector('#op-poste-select').value;
        const nom = opNomInput?.value.trim() || this.cfg.getPosteName(posteId);
        const duree = parseInt(form.querySelector('#op-duree').value);
        const delai = parseInt(form.querySelector('#op-delai').value) || 0;
        try {
          this.cfg.addOperation(consistanceId, posteId, nom, duree, delai);
          form.reset();
          // Après reset, ré-initialiser le placeholder et la valeur
          const firstSel = posteSelect?.value;
          if (opNomInput && firstSel) opNomInput.value = this.cfg.getPosteName(firstSel);
          this._renderOperations(consistanceId);
          this._renderConsistances();
        } catch (err) { this._toast(err.message, 'error'); }
      };
    }

    panel.style.display = 'block';
  }

  _clearOperations() {
    const panel = document.getElementById('operations-panel');
    if (panel) panel.style.display = 'none';
  }

  _bindConfigEvents() {
    // Formulaire ajout poste
    const addPosteForm = document.getElementById('add-poste-form');
    if (addPosteForm) {
      addPosteForm.onsubmit = (e) => {
        e.preventDefault();
        const nom = document.getElementById('poste-nom').value;
        const emp = document.getElementById('poste-emplacements').value;
        const openStart = document.getElementById('poste-open')?.value || '00:00';
        const openEnd = document.getElementById('poste-close')?.value || '23:59';
        const tamponRaw = document.getElementById('poste-tampon')?.value;
        let tamponVal = null;
        if (tamponRaw !== undefined && tamponRaw !== null && tamponRaw.trim() !== '') {
          const parsed = parseInt(tamponRaw.trim(), 10);
          if (!isNaN(parsed) && parsed >= 0) {
            tamponVal = parsed;
          }
        }
        const ressourceRaw = document.getElementById('poste-ressource')?.value || '';
        const ressourceVal = ressourceRaw.trim() ? ressourceRaw.trim() : null;
        try {
          this.cfg.addPoste(nom, emp, openStart, openEnd, tamponVal, ressourceVal);
          addPosteForm.reset();
          // Restaurer les valeurs par défaut
          const openEl = document.getElementById('poste-open');
          const closeEl = document.getElementById('poste-close');
          const tamponEl = document.getElementById('poste-tampon');
          const ressourceEl = document.getElementById('poste-ressource');
          if (openEl) openEl.value = '00:00';
          if (closeEl) closeEl.value = '23:59';
          if (tamponEl) tamponEl.value = '';
          if (ressourceEl) ressourceEl.value = '';
          this._renderPostes();
          this._toast('Poste ajouté', 'success');
        } catch (err) { this._toast(err.message, 'error'); }
      };
    }

    // Appliquer la plage horaire globale à tous les postes
    const applyGlobalHoursBtn = document.getElementById('btn-apply-global-hours');
    if (applyGlobalHoursBtn) {
      applyGlobalHoursBtn.onclick = () => {
        const openStart = document.getElementById('global-open')?.value || '00:00';
        const openEnd = document.getElementById('global-close')?.value || '23:59';
        // Ping immédiat avant la modale bloquante confirm
        fetch('/api/heartbeat', { method: 'POST' }).catch(() => {});
        if (confirm(`Appliquer la plage horaire ${openStart} à ${openEnd} à tous les postes ?`)) {
          try {
            // Ping immédiat après sortie du confirm
            fetch('/api/heartbeat', { method: 'POST' }).catch(() => {});
            const postes = this.cfg.getPostes();
            postes.forEach(p => {
              p.openStart = openStart;
              p.openEnd = openEnd;
            });
            // Une seule sauvegarde globale groupée au lieu de N requêtes
            this.cfg.save();
            this._renderPostes();
            this._toast('Plage horaire appliquée à tous les postes', 'success');
          } catch (err) { this._toast(err.message, 'error'); }
        }
      };
    }

    // Formulaire ajout consistance
    const addConsForm = document.getElementById('add-consistance-form');
    if (addConsForm) {
      addConsForm.onsubmit = (e) => {
        e.preventDefault();
        const nom = document.getElementById('cons-nom').value;
        const couleur = document.getElementById('cons-couleur').value;
        try {
          const c = this.cfg.addConsistance(nom, couleur);
          addConsForm.reset();
          this.selectedConsistance = c.id;
          this._renderConsistances();
          this._toast('Consistance ajoutée', 'success');
        } catch (err) { this._toast(err.message, 'error'); }
      };
    }

    // Reset config
    const resetBtn = document.getElementById('btn-reset-config');
    if (resetBtn) {
      resetBtn.onclick = async () => {
        if (confirm('Réinitialiser la configuration aux valeurs par défaut ?')) {
          await this.cfg.resetToDefault();
          this.selectedConsistance = null;
          this._renderPostes();
          this._renderConsistances();
          this._toast('Configuration réinitialisée dans PostgreSQL', 'success');
        }
      };
    }

    // Synchroniser manuellement depuis PostgreSQL
    const syncBtn = document.getElementById('btn-sync-pg');
    if (syncBtn) {
      syncBtn.onclick = () => this.cfg.syncFromPostgres(true);
    }

    // Lier config.json (File System Access API)
    const linkBtn = document.getElementById('btn-link-file');
    if (linkBtn) {
      linkBtn.onclick = () => this.cfg.linkFile();
    }

    // Reconnecter le fichier de la session précédente
    const reconnBtn = document.getElementById('btn-reconnect-file');
    if (reconnBtn) {
      reconnBtn.onclick = () => this.cfg.reconnectFile();
    }
  }

  _editPoste(id) {
    const p = this.cfg.getPostes().find(x => x.id === id);
    if (!p) return;
    const currentTampon = (p.capaciteTampon !== null && p.capaciteTampon !== undefined) ? p.capaciteTampon : '';
    const input = prompt(`Capacité du stock tampon amont pour le poste "${p.nom}"\n(laisser vide pour illimité, ou entrer un nombre entier ≥ 0) :`, currentTampon);
    if (input === null) return;
    const valStr = input.trim();
    let val = null;
    if (valStr !== '') {
      const parsed = parseInt(valStr, 10);
      if (isNaN(parsed) || parsed < 0) {
        this._toast('Capacité de tampon invalide (entier ≥ 0 ou laisser vide pour illimité)', 'error');
        return;
      }
      val = parsed;
    }
    try {
      this.cfg.updatePoste(id, undefined, undefined, undefined, undefined, val);
      this._renderPostes();
      this._toast(`Tampon mis à jour pour ${p.nom} : ${val !== null ? val + ' places' : 'Illimité'}`, 'success');
    } catch (err) { this._toast(err.message, 'error'); }
  }

  _deletePoste(id) {
    try {
      this.cfg.deletePoste(id);
      this._renderPostes();
      this._toast('Poste supprimé', 'success');
    } catch (err) { this._toast(err.message, 'error'); }
  }

  _editConsistance(id) {
    const c = this.cfg.getConsistanceById(id);
    if (!c) return;
    const nom = prompt('Nom de la consistance :', c.nom);
    if (nom === null) return;
    const couleur = prompt('Couleur (hex) :', c.couleur);
    if (couleur === null) return;
    try {
      this.cfg.updateConsistance(id, nom, couleur);
      this._renderConsistances();
    } catch (err) { this._toast(err.message, 'error'); }
  }

  _deleteConsistance(id) {
    if (!confirm('Supprimer cette consistance et toutes ses opérations ?')) return;
    try {
      this.cfg.deleteConsistance(id);
      if (this.selectedConsistance === id) this.selectedConsistance = null;
      this._renderConsistances();
      this._toast('Consistance supprimée', 'success');
    } catch (err) { this._toast(err.message, 'error'); }
  }

  _editOperation(consistanceId, opId) {
    const c = this.cfg.getConsistanceById(consistanceId);
    if (!c) return;
    const op = c.operations.find(o => o.id === opId);
    if (!op) return;
    const nom = prompt('Nom de l\'opération :', op.nom);
    if (nom === null) return;
    const duree = prompt('Durée (min) :', op.duree);
    if (duree === null) return;
    const delaiStr = prompt('Temps de déplacement avant cette opération (min) :', op.delai ?? 0);
    if (delaiStr === null) return;
    try {
      this.cfg.updateOperation(consistanceId, opId, undefined, nom, parseInt(duree), parseInt(delaiStr) || 0);
      this._renderOperations(consistanceId);
      this._renderConsistances();
    } catch (err) { this._toast(err.message, 'error'); }
  }

  // ── ONGLET ÉCHANTILLON ─────────────────────────────────────────────────────

  _renderSampleTab() {
    this._validateState();
    const consistances = this.cfg.getConsistances();

    // Remplir le select de consistance
    const sel = document.getElementById('essieu-consistance');
    if (sel) {
      sel.innerHTML = consistances.map(c =>
        `<option value="${c.id}">${c.nom}</option>`
      ).join('');
    }

    this._renderEssieuxList();
    this._renderPreloadsSection();

    // Formulaire ajout essieu
    const form = document.getElementById('add-essieu-form');
    if (form) {
      form.onsubmit = (e) => {
        e.preventDefault();
        const nom = document.getElementById('essieu-nom').value || `E${this.essieux.length + 1}`;
        const consistanceId = document.getElementById('essieu-consistance').value;
        if (!consistanceId) { this._toast('Sélectionnez une consistance', 'error'); return; }
        this.essieux.push({ id: `ess_${Date.now()}`, nom: nom.trim(), consistanceId });
        this._persistSample();
        form.reset();
        // Restaurer le select
        if (sel && consistances.length > 0) sel.value = consistances[0].id;
        this._renderEssieuxList();
        this._toast('Essieu ajouté (sauvé en base)', 'success');
      };
    }

    // Ajout en lot
    const batchBtn = document.getElementById('btn-batch-add');
    if (batchBtn) {
      batchBtn.onclick = () => this._batchAddEssieux();
    }

    // Vider la liste
    const clearBtn = document.getElementById('btn-clear-essieux');
    if (clearBtn) {
      clearBtn.onclick = () => {
        if (this.essieux.length === 0) return;
        if (confirm('Vider la liste des essieux ?')) {
          this.essieux = [];
          this._persistSample();
          this._renderEssieuxList();
        }
      };
    }
  }

  _renderPreloadsSection() {
    const container = document.getElementById('preloads-section');
    if (!container) return;
    const postes = this.cfg.getPostes();
    const consistances = this.cfg.getConsistances();

    if (postes.length === 0 || consistances.length === 0) {
      container.innerHTML = '<div class="empty-state">Configurez des postes et des consistances d\'abord</div>';
      return;
    }

    // Construire l'UI : un bloc par poste, avec une ligne par consistance
    container.innerHTML = postes.map(p => {
      const postePreloads = this.preloads[p.id] || {};
      // Calculer le total d'essieux en attente sur ce poste (pour affichage)
      const total = Object.values(postePreloads).reduce((s, n) => s + n, 0);
      const rows = consistances.map(c => {
        const nb = postePreloads[c.id] || 0;
        // Trouver la durée de l'opération de cette consistance à ce poste
        const op = c.operations.find(o => o.posteId === p.id);
        const dureeInfo = op ? `<span class="preload-duree">${op.duree} min</span>` : `<span class="preload-duree preload-duree--na">—</span>`;
        const disabled = !op; // pas d'opération de cette consistance sur ce poste
        return `
          <div class="preload-cons-row ${disabled ? 'preload-cons-row--disabled' : ''}" data-poste="${p.id}" data-cons="${c.id}">
            <span class="preload-cons-dot" style="background:${c.couleur}"></span>
            <span class="preload-cons-name">${c.nom}</span>
            ${dureeInfo}
            <div class="preload-controls">
              <button class="btn-icon preload-dec" data-poste="${p.id}" data-cons="${c.id}" ${disabled ? 'disabled' : ''}>−</button>
              <span class="preload-value" id="preload-val-${p.id}-${c.id}">${nb}</span>
              <button class="btn-icon preload-inc" data-poste="${p.id}" data-cons="${c.id}" ${disabled ? 'disabled' : ''}>+</button>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="preload-poste-block">
          <div class="preload-poste-header">
            <span class="preload-poste-name">${p.nom}</span>
            <span class="preload-poste-total" id="preload-total-${p.id}">${total} essieu${total > 1 ? 'x' : ''} en attente</span>
          </div>
          <div class="preload-cons-list">${rows}</div>
        </div>
      `;
    }).join('');

    // Bind events
    container.querySelectorAll('.preload-inc').forEach(btn => {
      btn.addEventListener('click', () => {
        const { poste, cons } = btn.dataset;
        const currentTotal = Object.values(this.preloads[poste] || {}).reduce((s, n) => s + n, 0);
        if (currentTotal >= 99) return; // Limite raisonnable de file d'attente à 99 essieux

        if (!this.preloads[poste]) this.preloads[poste] = {};
        this.preloads[poste][cons] = (this.preloads[poste][cons] || 0) + 1;
        this._persistSample();
        this._updatePreloadDisplay(poste, cons);
      });
    });

    container.querySelectorAll('.preload-dec').forEach(btn => {
      btn.addEventListener('click', () => {
        const { poste, cons } = btn.dataset;
        if (!this.preloads[poste]) this.preloads[poste] = {};
        this.preloads[poste][cons] = Math.max((this.preloads[poste][cons] || 0) - 1, 0);
        this._persistSample();
        this._updatePreloadDisplay(poste, cons);
      });
    });
  }

  _updatePreloadDisplay(posteId, consId) {
    const nb = (this.preloads[posteId] || {})[consId] || 0;
    const valEl = document.getElementById(`preload-val-${posteId}-${consId}`);
    if (valEl) valEl.textContent = nb;

    // Mettre à jour le total du poste
    const total = Object.values(this.preloads[posteId] || {}).reduce((s, n) => s + n, 0);
    const totalEl = document.getElementById(`preload-total-${posteId}`);
    if (totalEl) {
      totalEl.textContent = `${total} essieu${total > 1 ? 'x' : ''} en attente`;
      totalEl.classList.toggle('preload-poste-total--active', total > 0);
    }

    // Désactiver les + si la file d'attente est pleine (limite à 99), en prenant en compte si la consistance a une opération sur ce poste
    const postes = this.cfg.getPostes();
    const consistances = this.cfg.getConsistances();
    const container = document.getElementById('preloads-section');
    if (container) {
      container.querySelectorAll(`.preload-inc[data-poste="${posteId}"]`).forEach(btn => {
        const consId = btn.dataset.cons;
        const consObj = consistances.find(c => c.id === consId);
        const hasOp = consObj?.operations.some(o => o.posteId === posteId);
        btn.disabled = !hasOp || total >= 99;
      });
    }
  }

  _renderEssieuxList() {
    const list = document.getElementById('essieux-list');
    const counter = document.getElementById('essieux-count');
    if (counter) counter.textContent = this.essieux.length;
    if (!list) return;

    if (this.essieux.length === 0) {
      list.innerHTML = '<div class="empty-state">Aucun essieu dans l\'échantillon</div>';
      return;
    }

    list.innerHTML = this.essieux.map((e, i) => {
      const c = this.cfg.getConsistanceById(e.consistanceId);
      return `
        <div class="essieu-item" data-idx="${i}" draggable="true">
          <div class="essieu-order">${i + 1}</div>
          <div class="essieu-dot" style="background:${c ? c.couleur : '#888'}"></div>
          <div class="essieu-info">
            <div class="essieu-name">${e.nom}</div>
            <div class="essieu-cons">${c ? c.nom : '?'} · ${this.cfg.getTotalDuree(e.consistanceId)} min</div>
          </div>
          <div class="essieu-actions">
            <button class="btn-icon danger remove-essieu" data-idx="${i}">🗑️</button>
          </div>
        </div>
      `;
    }).join('');

    // Drag & drop pour réordonner
    list.querySelectorAll('.essieu-item').forEach(item => {
      item.addEventListener('dragstart', (e) => {
        this.dragSrcIdx = parseInt(item.dataset.idx);
        item.classList.add('dragging');
      });
      item.addEventListener('dragend', () => item.classList.remove('dragging'));
      item.addEventListener('dragover', (e) => { e.preventDefault(); item.classList.add('drag-over'); });
      item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
      item.addEventListener('drop', (e) => {
        e.preventDefault();
        item.classList.remove('drag-over');
        const destIdx = parseInt(item.dataset.idx);
        if (this.dragSrcIdx !== null && this.dragSrcIdx !== destIdx) {
          const moved = this.essieux.splice(this.dragSrcIdx, 1)[0];
          this.essieux.splice(destIdx, 0, moved);
          this._persistSample();
          this._renderEssieuxList();
        }
      });
    });

    list.querySelectorAll('.remove-essieu').forEach(btn => {
      btn.addEventListener('click', () => {
        this.essieux.splice(parseInt(btn.dataset.idx), 1);
        this._persistSample();
        this._renderEssieuxList();
      });
    });
  }

  _batchAddEssieux() {
    const consistances = this.cfg.getConsistances();
    if (consistances.length === 0) { this._toast('Configurez des consistances d\'abord', 'error'); return; }

    const input = prompt(
      `Ajout en lot : entrez le nombre d'essieux par consistance.\n` +
      consistances.map((c, i) => `${i + 1}. ${c.nom}`).join('\n') +
      `\n\nFormat : "3,2,1" (nb pour chaque consistance dans l'ordre)`,
      consistances.map(() => '1').join(',')
    );
    if (!input) return;

    const counts = input.split(',').map(s => parseInt(s.trim()) || 0);
    let added = 0;
    consistances.forEach((c, i) => {
      const n = counts[i] || 0;
      for (let j = 0; j < n; j++) {
        this.essieux.push({ id: `ess_${Date.now()}_${added}`, nom: `${c.nom.slice(0, 3)}-${String(this.essieux.length + 1).padStart(2, '0')}`, consistanceId: c.id });
        added++;
      }
    });
    this._persistSample();
    this._renderEssieuxList();
    this._toast(`${added} essieu(x) ajouté(s) (sauvés en base)`, 'success');
  }

  _hasPreloads() {
    return Object.values(this.preloads || {}).some(consMap =>
      Object.values(consMap || {}).some(n => (parseInt(n, 10) || 0) > 0)
    );
  }

  // ── ONGLET SIMULATION ──────────────────────────────────────────────────────

  _renderSimulationTab() {
    this._validateState();
    const canRun = this.essieux.length > 0 || this._hasPreloads();
    const btnOpt = document.getElementById('btn-run-opt');
    if (btnOpt) btnOpt.disabled = !canRun;

    if (btnOpt) {
      btnOpt.onclick = () => this._runOptimization();
    }

    // Contrôles animation
    this._bindAnimControls();

    // Export
    const btnExportPNG = document.getElementById('btn-export-png');
    const btnExportPDF = document.getElementById('btn-export-pdf');
    if (btnExportPNG) btnExportPNG.onclick = () => exportManager.exportPNG('results-export-area', 'gantt-frein.png');
    if (btnExportPDF) btnExportPDF.onclick = () => exportManager.exportPDF('results-export-area', 'rapport-frein.pdf', 'Simulateur Révision Pièces Frein — Rapport');
  }

  _bindAnimControls() {
    const anim = this.animOpt;
    const playBtn = document.getElementById('anim-play-opt');
    const pauseBtn = document.getElementById('anim-pause-opt');
    const resetBtn = document.getElementById('anim-reset-opt');
    const speedSel = document.getElementById('anim-speed-opt');

    if (playBtn) playBtn.onclick = () => anim.play();
    if (pauseBtn) pauseBtn.onclick = () => anim.pause();
    if (resetBtn) resetBtn.onclick = () => anim.reset();
    if (speedSel) {
      const initialSpeed = parseFloat(speedSel.value);
      if (Number.isFinite(initialSpeed) && initialSpeed > 0) {
        anim.setSpeed(initialSpeed);
      }
      speedSel.onchange = (e) => anim.setSpeed(parseFloat(e.target.value));
    }
  }

  async _runOptimization() {
    if (this.essieux.length === 0 && !this._hasPreloads()) { this._toast('Ajoutez des essieux dans l\'échantillon ou des préchargements', 'error'); return; }
    const method = document.getElementById('opt-method')?.value || 'neh';
    const { postes, consistances } = this.cfg.data;

    const btnOpt = document.getElementById('btn-run-opt');
    if (btnOpt) { btnOpt.disabled = true; btnOpt.textContent = '⏳ Optimisation Python…'; }

    await new Promise(resolve => setTimeout(resolve, 50));

    let result = null;
    let simResult = null;
    const popSize = parseInt(document.getElementById('opt-pop-size')?.value || '30');
    const generations = parseInt(document.getElementById('opt-generations')?.value || '200');

    try {
      const apiRes = await fetch('/api/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method,
          essieux: this.essieux,
          postes,
          consistances,
          preloads: this.preloads,
          options: { popSize, generations, preloads: this.preloads }
        })
      });

      if (apiRes.ok) {
        const data = await apiRes.json();
        result = { sequence: data.sequence, makespan: data.makespan, iterations: data.iterations };
        simResult = data.simResult;
      } else {
        throw new Error('Fallback local');
      }
    } catch (_) {
      try {
        result = this.opt.optimize(method, this.essieux, postes, consistances, {
          popSize, generations, preloads: this.preloads,
          onProgress: (p) => {
            const el = document.getElementById('opt-progress-text');
            if (el) el.textContent = `Génération ${p.gen}/${p.generations} — Makespan : ${p.bestMakespan} min`;
          }
        });
        simResult = this.sim.simulate(result.sequence, postes, consistances, this.preloads);
        simResult.sequence = result.sequence;
        simResult.iterations = result.iterations;
      } catch (err) {
        this._toast('Erreur optimisation : ' + err.message, 'error');
      }
    } finally {
      if (btnOpt) { btnOpt.disabled = false; btnOpt.textContent = '🚀 Optimiser'; }
    }

    if (!result || !simResult) return;

    this.simResultOpt = simResult;
    this._displayResult(this.simResultOpt, result.sequence);

    this._toast(`Optimisation Python terminée — Makespan : ${this.simResultOpt.makespan} min`, 'success');
    this._showResultPanel();
  }

  _displayResult(result, sequence) {
    const { postes, consistances } = this.cfg.data;
    const gantt = this.ganttOpt;
    const anim  = this.animOpt;
    const label = 'Séquence optimisée';

    gantt.render(result.tasks, postes, result.makespan, label);
    anim.init(result.tasks, sequence, postes, result.makespan);

    this._updateStatsPanel(result, sequence);
    this._renderSequenceList('optimized', sequence);
  }

  _updateStatsPanel(result, sequence) {
    const s = result.stats;
    if (!s) return;

    const el = document.getElementById('stats-opt');
    if (!el) return;

    const occupRows = s.occupationByPoste
      ? Object.values(s.occupationByPoste).map(p => {
        const blocageBadge = (p.dureeBlocage > 0)
          ? `<span style="font-size:0.75rem; color:var(--lf-danger, #dc2626); font-weight:600; margin-left:8px;" title="Durée de blocage : ${p.dureeBlocage} min (${p.tauxBlocage}% du temps)">⛔ ${p.dureeBlocage} min (${p.tauxBlocage}%)</span>`
          : '';
        return `
        <div class="stat-occupation-row" style="display:flex; align-items:center; justify-content:space-between; margin-bottom:6px;">
          <span style="font-weight:600; min-width:130px;">${p.nom}</span>
          <div class="stat-bar-wrap" style="flex:1; margin:0 12px; background:rgba(0,0,0,0.06); height:12px; border-radius:6px; overflow:hidden; display:flex;">
            <div class="stat-bar" style="width:${p.taux}%;background:${p.taux > 70 ? '#22c55e' : p.taux > 40 ? '#f59e0b' : '#3b82f6'}" title="Usinage actif: ${p.dureeUsinage || 0} min (${p.taux}%)"></div>
            ${p.tauxBlocage > 0 ? `<div class="stat-bar-blocking" style="width:${p.tauxBlocage}%;" title="Machine bloquée: ${p.dureeBlocage} min (${p.tauxBlocage}%)"></div>` : ''}
          </div>
          <div style="display:flex; align-items:center; min-width:160px; justify-content:flex-end; font-size:0.8rem;">
            <span title="Taux d'usinage actif">${p.taux}%</span>
            ${blocageBadge}
          </div>
        </div>`;
      }).join('') : '';

    const formatMakespan = (mins) => {
      if (!mins) return '—';
      if (mins > 1440) {
        const day = Math.floor(mins / 1440) + 1;
        const timePart = mins % 1440;
        const h = Math.floor(timePart / 60);
        const m = timePart % 60;
        return `J${day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} (${mins} min)`;
      }
      return `${mins} min`;
    };

    const totalBlocage = s.totalBlocage || 0;
    const avgBlocage = s.avgBlocage || 0;
    const formatDuration = (mins) => {
      if (!mins) return '0 min';
      if (mins >= 60) {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return `${h}h${m > 0 ? String(m).padStart(2, '0') : ''} (${mins} min)`;
      }
      return `${mins} min`;
    };

    const resEntries = s.occupationByRessource ? Object.values(s.occupationByRessource) : [];
    const resSection = resEntries.length > 0 ? `
      <div class="stat-ressources-section" style="margin-top:14px; padding-top:12px; border-top:1px dashed var(--lf-border, #e2e8f0);">
        <div style="font-size:0.82rem; font-weight:700; color:var(--text-secondary); margin-bottom:8px;">👤 Ressources partagées</div>
        ${resEntries.map(r => {
          const postesLabel = Array.isArray(r.postes) && r.postes.length > 0
            ? ` (${r.postes.map(n => this._escapeHtml(n)).join(' + ')})`
            : '';
          const barColor = r.taux > 90 ? '#ef4444' : r.taux > 70 ? '#22c55e' : r.taux > 40 ? '#f59e0b' : '#3b82f6';
          return `
        <div class="stat-occupation-row" style="display:flex; align-items:center; justify-content:space-between; margin-bottom:6px;">
          <span style="font-weight:600; min-width:130px;">👤 ${this._escapeHtml(r.nom)}<span style="font-size:0.75rem; font-weight:400; color:var(--text-muted);">${postesLabel}</span></span>
          <div class="stat-bar-wrap" style="flex:1; margin:0 12px; background:rgba(0,0,0,0.06); height:12px; border-radius:6px; overflow:hidden; display:flex;">
            <div class="stat-bar" style="width:${Math.min(100, r.taux)}%;background:${barColor}" title="Usinage actif: ${r.dureeUsinage || 0} / ${r.capaciteMinutes || 0} min (${r.taux}%)"></div>
          </div>
          <div style="display:flex; align-items:center; min-width:160px; justify-content:flex-end; font-size:0.8rem;">
            <span title="Taux d'occupation ressource partagée">${r.taux}%</span>
          </div>
        </div>`;
        }).join('')}
      </div>` : '';

    el.innerHTML = `
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-value" style="font-size:1.15rem">${formatMakespan(s.makespan)}</div><div class="stat-label">Makespan</div></div>
        <div class="stat-card"><div class="stat-value">${s.nbEssieux ?? '—'}</div><div class="stat-label">Essieux</div></div>
        <div class="stat-card"><div class="stat-value">${s.avgWait ?? '—'} min</div><div class="stat-label">Attente moy.</div></div>
        <div class="stat-card" id="kpi-blocage">
          <div class="stat-value" style="color:${totalBlocage > 0 ? 'var(--lf-danger, #dc2626)' : 'inherit'}">
            ${formatDuration(totalBlocage)}
          </div>
          <div class="stat-label">⛔ Blocage machine</div>
          ${avgBlocage > 0 ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">(moy. ${avgBlocage} min/essieu)</div>` : ''}
        </div>
        <div class="stat-card"><div class="stat-value">${s.totalOccupation ?? '—'}%</div><div class="stat-label">Occupation moy.</div></div>
      </div>
      <div class="stat-occupation-list" style="margin-top:14px;">${occupRows}</div>
      ${resSection}
    `;
  }

  _renderSequenceList(type, sequence) {
    const el = document.getElementById(`sequence-${type}`);
    if (!el) return;
    el.innerHTML = sequence.map((e, i) => {
      const c = this.cfg.getConsistanceById(e.consistanceId);
      return `<span class="seq-badge" style="border-color:${c ? c.couleur : '#888'}">
        <span class="seq-num">${i + 1}</span>${e.nom}
      </span>`;
    }).join('<span class="seq-arrow">→</span>');
  }

  _showResultPanel() {
    document.getElementById('results-section')?.classList.remove('hidden');
  }

  _validateState() {
    const consistances = this.cfg.getConsistances();
    const postes = this.cfg.getPostes();

    // Nettoyer les essieux dont la consistance n'existe plus
    this.essieux = this.essieux.filter(e => consistances.some(c => c.id === e.consistanceId));

    // Nettoyer les preloads de postes ou consistances qui n'existent plus
    for (const posteId of Object.keys(this.preloads)) {
      if (!postes.some(p => p.id === posteId)) {
        delete this.preloads[posteId];
        continue;
      }
      for (const consId of Object.keys(this.preloads[posteId])) {
        if (!consistances.some(c => c.id === consId)) {
          delete this.preloads[posteId][consId];
        }
      }
    }
  }

  // ── UTILITAIRES ────────────────────────────────────────────────────────────

  _toast(msg, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = msg;
    container.appendChild(toast);
    setTimeout(() => toast.classList.add('show'), 10);
    setTimeout(() => { toast.classList.remove('show'); setTimeout(() => toast.remove(), 300); }, 3000);
  }

  // ── ONGLET RÉGIME STABILISÉ ───────────────────────────────────────────────

  _renderSteadyStateTab() {
    this._validateState();
    const consistances = this.cfg.getConsistances();

    // Remplir dynamiquement les champs d'objectifs journaliers (en préservant les saisies existantes)
    const container = document.getElementById('ss-targets-inputs');
    if (container) {
      if (consistances.length === 0) {
        container.innerHTML = '<div class="empty-state">Configurez des consistances d\'abord</div>';
      } else {
        const existingValues = {};
        container.querySelectorAll('.ss-target-row-input').forEach(inp => {
          existingValues[inp.dataset.consId] = inp.value;
        });

        container.innerHTML = consistances.map(c => {
          const val = existingValues[c.id] !== undefined ? existingValues[c.id] : 0;
          return `
            <div class="ss-target-row">
              <span class="ss-target-row-dot" style="color:${c.couleur}; background:${c.couleur}"></span>
              <span class="ss-target-row-label">${c.nom}</span>
              <input type="number" class="ss-target-row-input" data-cons-id="${c.id}" value="${val}" min="0" max="100">
            </div>
          `;
        }).join('');
      }
    }

    // Câbler le bouton de calcul du lot idéal en régime stabilisé
    if (window.steadyStatePlanner && typeof window.steadyStatePlanner.bindUI === 'function') {
      window.steadyStatePlanner.bindUI();
    }

    // Bind du submit du formulaire
    const form = document.getElementById('steady-state-form');
    if (form) {
      form.onsubmit = (e) => {
        e.preventDefault();
        this._runSteadyStateAnalysis();
      };
    }
  }

  async _runSteadyStateAnalysis() {
    const consistances = this.cfg.getConsistances();
    const postes = this.cfg.getPostes();

    if (consistances.length === 0 || postes.length === 0) {
      this._toast('Configurez des postes et des consistances d\'abord', 'error');
      return;
    }

    // Récupérer les inputs
    const frequencyHours = parseInt(document.getElementById('ss-frequency').value) || 8;
    const startHourStr = document.getElementById('ss-start-hour').value || '07:00';
    const freezeStartHour = document.getElementById('ss-freeze-start')?.checked !== false;
    const autoPreload = document.getElementById('ss-preload-start')?.checked === true;

    const targets = {};
    let totalQty = 0;
    document.querySelectorAll('.ss-target-row-input').forEach(input => {
      const id = input.dataset.consId;
      const qty = parseInt(input.value) || 0;
      if (qty > 0) {
        targets[id] = qty;
        totalQty += qty;
      }
    });

    if (totalQty === 0) {
      this._toast('Saisissez au moins un objectif de production supérieur à 0.', 'error');
      return;
    }

    // Afficher un indicateur de chargement
    const btn = document.querySelector('#steady-state-form button[type="submit"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Planification en cours…';
    }

    await new Promise(resolve => setTimeout(resolve, 50)); // Laisser l'UI respirer

    try {
      let optResult, hoursResult, multiDayResult;
      try {
        const apiRes = await fetch('/api/steadystate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targets,
            frequencyHours,
            startHourStr,
            freezeStartHour,
            autoPreload,
            simDays: 5,
            postes,
            consistances
          })
        });
        if (!apiRes.ok) throw new Error('Fallback local');
        const ssData = await apiRes.json();
        optResult = ssData.optResult;
        hoursResult = ssData.hoursResult;
        multiDayResult = ssData.multiDayResult;
      } catch (_) {
        const dailyMix = window.steadyStatePlanner.generateDailyMix(targets, consistances);
        optResult = window.steadyStatePlanner.optimizeDailySequence(dailyMix, postes, consistances);
        hoursResult = window.steadyStatePlanner.calculateIdealHours(optResult.sequence, postes, consistances, startHourStr, freezeStartHour, autoPreload, targets);
        multiDayResult = window.steadyStatePlanner.simulateMultiDay(targets, frequencyHours, postes, consistances, 5, autoPreload);
      }

      // Rendre les résultats visibles
      document.getElementById('ss-results-section')?.classList.remove('hidden');

      // Remplir le grid des stats
      const statsGrid = document.getElementById('ss-stats-grid');
      if (statsGrid) {
        const avgBatchSize = (totalQty * frequencyHours) / 24;
        const totalBatches = Math.floor((5 * 24) / frequencyHours);
        const totalAxles5Days = totalQty * 5;
        
        // Déterminer la composition exacte des lots
        const baseSize = Math.floor(totalAxles5Days / totalBatches);
        const extraLotsCount = totalAxles5Days % totalBatches;
        const regularLotsCount = totalBatches - extraLotsCount;
        
        let batchCompositionText = '';
        if (extraLotsCount === 0) {
          batchCompositionText = `${baseSize} essieux/lot`;
        } else {
          batchCompositionText = `${extraLotsCount} lots de ${baseSize + 1} ess. et ${regularLotsCount} lots de ${baseSize} ess.`;
        }

        statsGrid.innerHTML = `
          <div class="stat-card">
            <div class="stat-value">${totalQty}</div>
            <div class="stat-label">Objectif quotidien</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">Toutes les ${frequencyHours}h</div>
            <div class="stat-label">Fréquence de lot</div>
          </div>
          <div class="stat-card">
            <div class="stat-value" style="font-size:1.15rem">${avgBatchSize.toFixed(2).replace(/\.00$/, '')} ess.</div>
            <div class="stat-label">Taille moyenne de lot</div>
          </div>
          <div class="stat-card">
            <div class="stat-value" style="font-size:0.95rem">${batchCompositionText}</div>
            <div class="stat-label">Composition des lots (5j)</div>
          </div>
        `;
      }

      // Afficher la séquence idéale
      this._renderSequenceListSS(optResult.sequence);

      // Afficher les plages horaires recommandées
      const hoursContainer = document.getElementById('ss-recommended-hours');
      if (hoursContainer) {
        hoursContainer.innerHTML = postes.map(p => {
          const hr = hoursResult.postesHours[p.id];
          if (!hr || !hr.active) {
            return `
              <div class="ss-hour-card">
                <span class="ss-hour-card-name">${p.nom}</span>
                <span class="ss-hour-card-time inactive">Inactif (non sollicité)</span>
              </div>
            `;
          }
          return `
            <div class="ss-hour-card">
              <span class="ss-hour-card-name">${p.nom}</span>
              <span class="ss-hour-card-time">${hr.openStart} à ${hr.openEnd} (${hr.duration} min)</span>
            </div>
          `;
        }).join('');
      }

      // Rendre le Gantt du cycle quotidien idéal
      this.ganttSS.render(hoursResult.tasks, postes, hoursResult.makespan, `Cycle quotidien idéal (Makespan : ${hoursResult.makespan} min)`);

      // Rendre le diagnostic de capacité
      const diagnosticContainer = document.getElementById('ss-diagnostic-alert');
      if (diagnosticContainer) {
        if (multiDayResult.isStable) {
          diagnosticContainer.innerHTML = `
            <div class="ss-alert ss-alert-stable" style="margin: 0; width: 100%;">
              <div class="ss-alert-title">✅ Flux de production stable</div>
              <div class="ss-alert-desc">
                La configuration horaire actuelle de l'atelier permet d'absorber l'objectif journalier de ${totalQty} essieux avec une fréquence de lots toutes les ${frequencyHours}h. Aucune file d'attente infinie ne se forme sur les 5 jours simulés.
              </div>
            </div>
          `;
        } else {
          // Identifier les goulots d'étranglement (saturation > 100% ou débordement)
          const posteBottlenecks = Object.values(multiDayResult.saturationByPoste || {})
            .filter(info => !info.isStable)
            .map(info => `<li><b>${this._escapeHtml(info.nom)}</b> (Saturation : ${info.saturationRate}%${info.endsAfterPeriod ? ', débordement de file d\'attente' : ''})</li>`);
          const resBottlenecks = Object.values(multiDayResult.saturationByRessource || {})
            .filter(info => !info.isStable)
            .map(info => {
              const postesStr = Array.isArray(info.postes) && info.postes.length > 0
                ? ` (${info.postes.map(n => this._escapeHtml(n)).join(' + ')})`
                : '';
              return `<li><b>👤 ${this._escapeHtml(info.nom)}</b>${postesStr} (Saturation : ${info.saturationRate}%${info.endsAfterPeriod ? ', débordement de file d\'attente' : ''})</li>`;
            });
          const bottlenecks = [...posteBottlenecks, ...resBottlenecks].join('');

          diagnosticContainer.innerHTML = `
            <div class="ss-alert ss-alert-unstable" style="margin: 0; width: 100%;">
              <div class="ss-alert-title">⚠️ Risque de saturation de l'atelier</div>
              <div class="ss-alert-desc">
                Le flux de production est <b>instable</b>. La charge de travail dépasse la capacité d'ouverture actuelle de certains postes :
                <ul style="margin: 8px 0 8px 20px; font-size: 0.8rem">${bottlenecks}</ul>
                <b>Conseil :</b> Augmentez les horaires d'ouverture réels de ces postes dans l'onglet Configuration, ou ajustez-les pour suivre les plages recommandées.
              </div>
            </div>
          `;
        }
      }

      // Remplir le tableau des taux de saturation sur 5 jours
      const tbody = document.getElementById('ss-table-body');
      if (tbody) {
        const posteRows = postes.map(p => {
          const info = multiDayResult.saturationByPoste[p.id];
          if (!info) {
            return `
              <tr>
                <td>${this._escapeHtml(p.nom)}</td>
                <td>—</td>
                <td>—</td>
                <td>0%</td>
                <td><span class="ss-badge-status stable">Non sollicité</span></td>
              </tr>
            `;
          }

          const statusBadge = info.isStable
            ? `<span class="ss-badge-status stable">Stable</span>`
            : `<span class="ss-badge-status unstable">Saturé</span>`;

          return `
            <tr>
              <td><b>${this._escapeHtml(p.nom)}</b></td>
              <td>${info.totalCapacityMinutes} min</td>
              <td>${info.totalWorkTime} min</td>
              <td style="font-family: monospace; font-weight: 700; color:${info.saturationRate > 100 ? 'var(--red)' : info.saturationRate > 75 ? 'var(--accent)' : 'var(--green)'}">${info.saturationRate}%</td>
              <td>${statusBadge}</td>
            </tr>
          `;
        }).join('');

        const resEntries = Object.values(multiDayResult.saturationByRessource || {});
        const resRows = resEntries.map(info => {
          const statusBadge = info.isStable
            ? `<span class="ss-badge-status stable">Stable</span>`
            : `<span class="ss-badge-status unstable">Saturé</span>`;
          const postesNames = Array.isArray(info.postes) && info.postes.length > 0
            ? ` <span style="font-size:0.75rem; color:var(--text-muted); font-weight:normal;">(${info.postes.map(n => this._escapeHtml(n)).join(' + ')})</span>`
            : '';
          return `
            <tr class="ss-ressource-row">
              <td><b>👤 ${this._escapeHtml(info.nom)}</b>${postesNames}</td>
              <td>${info.totalCapacityMinutes} min</td>
              <td>${info.totalWorkTime} min</td>
              <td style="font-family: monospace; font-weight: 700; color:${info.saturationRate > 100 ? 'var(--red)' : info.saturationRate > 75 ? 'var(--accent)' : 'var(--green)'}">${info.saturationRate}%</td>
              <td>${statusBadge}</td>
            </tr>
          `;
        }).join('');

        tbody.innerHTML = posteRows + resRows;
      }

      this._toast('Planification terminée avec succès', 'success');

    } catch (err) {
      console.error(err);
      this._toast('Erreur durant la planification : ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '📊 Planifier & Analyser';
      }
    }
  }

  _renderSequenceListSS(sequence) {
    const el = document.getElementById('ss-sequence-display');
    if (!el) return;
    if (sequence.length === 0) {
      el.innerHTML = '<div class="empty-state">Aucun essieu</div>';
      return;
    }
    el.innerHTML = sequence.map((e, i) => {
      const c = this.cfg.getConsistanceById(e.consistanceId);
      return `<span class="seq-badge" style="border-color:${c ? c.couleur : '#888'}">
        <span class="seq-num">${i + 1}</span>${e.nom}
      </span>`;
    }).join('<span class="seq-arrow">→</span>');
  }

  // ── ONGLET MIX IDÉAL ───────────────────────────────────────────────────────

  renderIdealMixTab() {
    this._renderIdealMixTab();
  }

  _renderIdealMixTab() {
    this._validateState();
    const consistances = this.cfg.getConsistances();
    this.idealMixConstraints = this.idealMixConstraints || {};

    const container = document.getElementById('ideal-mix-constraints-list');
    if (container) {
      if (consistances.length === 0) {
        container.innerHTML = '<div class="empty-state">Configurez des consistances d\'abord</div>';
      } else {
        container.innerHTML = consistances.map(c => {
          const currentMin = this.idealMixConstraints[c.id]?.min ?? 0;
          const currentMax = (this.idealMixConstraints[c.id]?.max !== undefined && this.idealMixConstraints[c.id]?.max !== null)
            ? this.idealMixConstraints[c.id].max
            : '';
          return `
            <div class="config-item" style="padding: 10px 14px; display:flex; align-items:center; justify-content:space-between; gap:10px;">
              <div style="display:flex; align-items:center; gap:8px; flex:1; min-width:120px;">
                <span style="display:inline-block; width:12px; height:12px; border-radius:50%; background:${c.couleur};"></span>
                <span style="font-weight:600; color:var(--text-primary); font-size:0.9rem;">${c.nom}</span>
              </div>
              <div style="display:flex; align-items:center; gap:10px;">
                <div style="display:flex; align-items:center; gap:4px;">
                  <label style="font-size:0.75rem; color:var(--text-muted); font-weight:600;">Min</label>
                  <input type="number" class="ideal-mix-min-input" data-cons-id="${c.id}" value="${currentMin}" min="0" max="999" style="width:65px; padding:4px 8px; font-size:0.85rem; border:1px solid var(--lf-border-input, #cbd5e1); border-radius:var(--radius-sm, 4px);">
                </div>
                <div style="display:flex; align-items:center; gap:4px;">
                  <label style="font-size:0.75rem; color:var(--text-muted); font-weight:600;">Max</label>
                  <input type="number" class="ideal-mix-max-input" data-cons-id="${c.id}" value="${currentMax}" min="0" max="999" placeholder="∞" style="width:65px; padding:4px 8px; font-size:0.85rem; border:1px solid var(--lf-border-input, #cbd5e1); border-radius:var(--radius-sm, 4px);">
                </div>
              </div>
            </div>
          `;
        }).join('');

        // Écouteurs de changement de valeurs pour mise à jour réactive
        container.querySelectorAll('.ideal-mix-min-input, .ideal-mix-max-input').forEach(input => {
          input.addEventListener('change', () => {
            const cid = input.dataset.consId;
            const minEl = container.querySelector(`.ideal-mix-min-input[data-cons-id="${cid}"]`);
            const maxEl = container.querySelector(`.ideal-mix-max-input[data-cons-id="${cid}"]`);
            const minV = Math.max(0, parseInt(minEl?.value, 10) || 0);
            const maxStr = maxEl?.value?.trim() ?? '';
            const maxV = maxStr !== '' ? Math.max(minV, parseInt(maxStr, 10)) : null;

            this.idealMixConstraints[cid] = { min: minV, max: maxV };
            if (minEl) minEl.value = minV;
            if (maxEl && maxV !== null) maxEl.value = maxV;

            this._calculateAndDisplayIdealMix();
          });
        });
      }
    }

    // Écouteur pour le sélecteur d'horizon temporel
    const horizonSelect = document.getElementById('ideal-mix-horizon');
    if (horizonSelect && !horizonSelect._hasIdealMixListener) {
      horizonSelect._hasIdealMixListener = true;
      horizonSelect.addEventListener('change', () => {
        this.idealMixHorizon = horizonSelect.value;
        this._calculateAndDisplayIdealMix();
      });
    }

    // Écouteur pour le bouton Recalculer
    const calcBtn = document.getElementById('btn-calculate-ideal-mix');
    if (calcBtn && !calcBtn._hasIdealMixListener) {
      calcBtn._hasIdealMixListener = true;
      calcBtn.addEventListener('click', () => this._calculateAndDisplayIdealMix());
    }

    // Écouteur pour le bouton Appliquer & Simuler dans le Gantt
    const applyBtn = document.getElementById('btn-apply-and-simulate-mix');
    if (applyBtn && !applyBtn._hasIdealMixListener) {
      applyBtn._hasIdealMixListener = true;
      applyBtn.addEventListener('click', () => this._applyMixAndSimulate());
    }

    // Câbler les contrôles du sélecteur de mode et de régime stabilisé
    if (window.idealMixOptimizer && typeof window.idealMixOptimizer.bindUI === 'function') {
      window.idealMixOptimizer.bindUI();
    }

    // Premier calcul automatique à l'ouverture de l'onglet
    this._calculateAndDisplayIdealMix();
  }

  async _calculateAndDisplayIdealMix() {
    const consistances = this.cfg.getConsistances();
    const postes = this.cfg.getPostes();

    if (consistances.length === 0 || postes.length === 0) {
      const totalEl = document.getElementById('ideal-mix-total-qty');
      if (totalEl) totalEl.textContent = '0';
      const breakdownEl = document.getElementById('ideal-mix-breakdown-list');
      if (breakdownEl) breakdownEl.innerHTML = '<div class="empty-state">Configurez des postes et des consistances d\'abord</div>';
      const alertEl = document.getElementById('ideal-mix-bottleneck-alert');
      if (alertEl) alertEl.innerHTML = '';
      const loadListEl = document.getElementById('ideal-mix-postes-load-list');
      if (loadListEl) loadListEl.innerHTML = '';
      return;
    }

    // Récupérer les contraintes actuelles
    const constraints = {};
    consistances.forEach(c => {
      const minEl = document.querySelector(`.ideal-mix-min-input[data-cons-id="${c.id}"]`);
      const maxEl = document.querySelector(`.ideal-mix-max-input[data-cons-id="${c.id}"]`);
      const minVal = minEl ? Math.max(0, parseInt(minEl.value, 10) || 0) : (this.idealMixConstraints?.[c.id]?.min || 0);
      const maxStr = maxEl ? maxEl.value.trim() : (this.idealMixConstraints?.[c.id]?.max ?? '');
      const maxVal = (maxStr !== '' && maxStr !== null && maxStr !== undefined) ? parseInt(maxStr, 10) : null;
      constraints[c.id] = { min: minVal, max: maxVal };
    });
    this.idealMixConstraints = constraints;

    const isSteadyState = window.idealMixOptimizer && window.idealMixOptimizer.mode === 'steadystate';

    let mixResult;
    if (isSteadyState) {
      const arrivalEl = document.getElementById('ideal-mix-ss-arrival');
      const batchArrivalTime = arrivalEl ? arrivalEl.value : '06:00';
      const stratEl = document.getElementById('ideal-mix-ss-strategy');
      const strat = stratEl ? stratEl.value : 'max_load';

      let targetRatios = null;
      if (strat === 'target_ratios') {
        targetRatios = {};
        for (const [cid, b] of Object.entries(constraints)) {
          if (b.min > 0) targetRatios[cid] = b.min;
        }
        if (Object.keys(targetRatios).length === 0) targetRatios = null;
      }

      try {
        const resp = await fetch('/api/idealmix/steadystate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            consistances,
            postes,
            constraints,
            targetRatios,
            batchArrivalTime
          })
        });
        if (!resp.ok) throw new Error('API steady-state error');
        mixResult = await resp.json();
      } catch (_) {
        mixResult = window.idealMixOptimizer.computeSteadyStateMix(
          consistances,
          postes,
          constraints,
          targetRatios,
          batchArrivalTime
        );
      }
      if (window.appState) {
        window.appState.steadyStateIdealMix = mixResult;
      }
    } else {
      const horizonEl = document.getElementById('ideal-mix-horizon');
      const horizonDays = horizonEl ? horizonEl.value : (this.idealMixHorizon || 'auto');
      this.idealMixHorizon = horizonDays;

      try {
        const resp = await fetch('/api/idealmix', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ consistances, postes, constraints, horizonDays })
        });
        mixResult = await resp.json();
      } catch (_) {
        mixResult = window.idealMixOptimizer.calculate(consistances, postes, constraints, horizonDays);
      }
    }

    this._lastMixResult = mixResult;
    this._renderIdealMixResults(mixResult, consistances, postes);
  }

  _renderIdealMixResults(mixResult, consistances, postes) {
    const isSteadyState = window.idealMixOptimizer && window.idealMixOptimizer.mode === 'steadystate';
    const totalEl = document.getElementById('ideal-mix-total-qty');
    const subtitleEl = document.getElementById('ideal-mix-total-sub');
    const periodBadgeEl = document.getElementById('ideal-mix-period-badge');
    const endtimeBadgeEl = document.getElementById('ideal-mix-endtime-badge');
    const endtimeTextEl = document.getElementById('ideal-mix-endtime-text');
    const breakdownEl = document.getElementById('ideal-mix-breakdown-list');
    const alertEl = document.getElementById('ideal-mix-bottleneck-alert');
    const loadListEl = document.getElementById('ideal-mix-postes-load-list');
    const applyBtn = document.getElementById('btn-apply-and-simulate-mix');
    const applySSBtn = document.getElementById('btn-apply-steadystate-mix');
    const heijunkaContainer = document.getElementById('ideal-mix-heijunka-container');

    if (!mixResult || !mixResult.success) {
      if (totalEl) totalEl.textContent = '0';
      if (subtitleEl) subtitleEl.textContent = isSteadyState ? '0 essieu / lot quotidien' : 'essieux terminés dans la journée';
      if (periodBadgeEl) periodBadgeEl.style.display = 'none';
      if (endtimeBadgeEl) endtimeBadgeEl.style.display = 'none';
      if (applyBtn) applyBtn.disabled = true;
      if (applySSBtn) applySSBtn.disabled = true;

      if (breakdownEl) {
        breakdownEl.innerHTML = `
          <div style="padding:14px; background:var(--lf-danger-bg, #fee2e2); border:1px solid rgba(220,38,38,0.25); border-radius:var(--radius-sm, 6px); color:var(--lf-danger, #dc2626); font-size:0.85rem; line-height:1.4;">
            ⚠️ <b>Contraintes irréalisables :</b><br>${this._escapeHtml(mixResult?.error || 'Les capacités des postes ou des stocks tampons sont dépassées.')}
          </div>
        `;
      }
      if (alertEl) {
        alertEl.innerHTML = `
          <div style="padding:10px 14px; background:var(--lf-danger-bg, #fee2e2); border:1px solid rgba(220,38,38,0.25); border-radius:var(--radius-sm, 6px); font-size:0.85rem; color:var(--lf-danger, #dc2626);">
            Capacité insuffisante sur le poste goulot pour honorer les contraintes en flux continu.
          </div>
        `;
      }
      if (loadListEl) loadListEl.innerHTML = '';
      if (heijunkaContainer) heijunkaContainer.style.display = 'none';
      return;
    }

    if (totalEl) totalEl.textContent = mixResult.total;

    if (isSteadyState) {
      if (applyBtn) applyBtn.style.display = 'none';
      if (applySSBtn) {
        applySSBtn.style.display = 'flex';
        applySSBtn.disabled = (mixResult.total === 0);
      }

      if (subtitleEl) {
        subtitleEl.innerHTML = `
          <div style="font-size:1.05rem; font-weight:700; color:var(--text-primary); margin-bottom:2px;">
            🔄 ${mixResult.total} essieux / lot quotidien (24h)
          </div>
          <div style="font-size:0.85rem; color:var(--lf-blue-primary, #0284c7); font-weight:700;">
            ⚡ Charge moyenne atelier : ${mixResult.averageLoad || 0}%
          </div>
        `;
      }

      const arrivalEl = document.getElementById('ideal-mix-ss-arrival');
      const arrStr = arrivalEl ? arrivalEl.value : '06:00';
      if (endtimeBadgeEl && endtimeTextEl) {
        endtimeBadgeEl.style.display = 'inline-flex';
        endtimeTextEl.textContent = `Injection quotidienne à ${arrStr} • Makespan : ${Math.round(mixResult.makespan || 0)} min`;
      }

      // Rendu du ruban Heijunka
      if (heijunkaContainer) {
        heijunkaContainer.style.display = 'block';
        if (window.idealMixOptimizer && typeof window.idealMixOptimizer.renderHeijunkaRibbon === 'function') {
          window.idealMixOptimizer.renderHeijunkaRibbon(mixResult.sequence, consistances);
        }
      }
    } else {
      if (applySSBtn) applySSBtn.style.display = 'none';
      if (applyBtn) {
        applyBtn.style.display = 'flex';
        applyBtn.disabled = (mixResult.total === 0);
      }
      if (heijunkaContainer) heijunkaContainer.style.display = 'none';

      // Affichage cadence journalière moyenne ET total sur la période
      if (subtitleEl) {
        if (mixResult.horizonDays && mixResult.horizonDays > 1) {
          subtitleEl.innerHTML = `
            <div style="font-size:1.05rem; font-weight:700; color:var(--text-primary); margin-bottom:2px;">
              ⚡ ${mixResult.dailyRateStr || (mixResult.total + ' essieux / jour')}
            </div>
            <div style="font-size:0.82rem; color:var(--text-secondary); font-weight:600;">
              ${mixResult.totalPeriodStr || (mixResult.total + ' essieux au total')}
            </div>
          `;
        } else {
          subtitleEl.textContent = `${mixResult.total} essieux terminés dans la journée`;
        }
      }

      if (endtimeBadgeEl && endtimeTextEl) {
        endtimeBadgeEl.style.display = 'inline-flex';
        endtimeTextEl.textContent = mixResult.executionDurationStr || `Tous les essieux terminés à ${mixResult.endTimeStr}`;
      }
    }

    // Liste détaillée des essieux par consistance
    if (breakdownEl) {
      breakdownEl.innerHTML = consistances.map(c => {
        const qty = mixResult.mix[c.id] || 0;
        const pct = mixResult.total > 0 ? Math.round((qty / mixResult.total) * 100) : 0;
        return `
          <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 12px; background:var(--lf-card, #ffffff); border:1px solid var(--lf-border, #e2e8f0); border-radius:var(--radius-sm, 6px);">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:${c.couleur};"></span>
              <span style="font-weight:600; font-size:0.88rem; color:var(--text-primary);">${c.nom}</span>
            </div>
            <div style="display:flex; align-items:baseline; gap:6px;">
              <span style="font-weight:800; font-size:1.15rem; color:var(--lf-blue-primary, #0284c7);">${qty}</span>
              <span style="font-size:0.75rem; color:var(--text-secondary);">essieux (${pct}%)</span>
            </div>
          </div>
        `;
      }).join('');
    }

    // Diagnostic goulot d'étranglement temporel et matériel
    if (alertEl) {
      if (isSteadyState) {
        const isRessourceBn = Boolean(
          mixResult.ressourcesLoad
          && mixResult.bottleneckPosteId
          && Object.prototype.hasOwnProperty.call(mixResult.ressourcesLoad, mixResult.bottleneckPosteId)
        );
        const bnPoste = isRessourceBn ? null : postes.find(p => p.id === mixResult.bottleneckPosteId);
        const bnNom = bnPoste ? bnPoste.nom : (mixResult.bottleneckNom || mixResult.bottleneckPosteId || 'Inconnu');
        const bnPct = (bnPoste && mixResult.rates && mixResult.bottleneckPosteId)
          ? mixResult.rates[mixResult.bottleneckPosteId]
          : (mixResult.bottleneckPercent ?? 0);

        let warningUnderload = '';
        const underloadedPostes = postes.filter(p => {
          const loadInfo = mixResult.postesLoad?.[p.id];
          return loadInfo && loadInfo.percent > 0 && loadInfo.percent < 30;
        });

        if (underloadedPostes.length > 0) {
          const names = underloadedPostes.map(p => this._escapeHtml(p.nom)).join(', ');
          warningUnderload = `
            <div style="margin-top:6px; font-size:0.78rem; color:var(--text-muted); border-top:1px dashed rgba(2,132,199,0.25); padding-top:4px;">
              💡 <i>Poste(s) à charge modérée (&lt;30%) : ${names}</i>
            </div>
          `;
        }

        alertEl.innerHTML = `
          <div style="padding:10px 14px; background:rgba(2,132,199,0.08); border:1px solid rgba(2,132,199,0.25); border-radius:var(--radius-sm, 6px); font-size:0.85rem; color:var(--lf-text, #1e293b);">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:1.15rem;">🎯</span>
              <div>
                <b>Poste Goulot d'Étranglement :</b> <span style="font-weight:700; color:var(--lf-blue-primary, #0284c7);">${this._escapeHtml(bnNom)}</span> (charge maximale à <b>${bnPct}%</b>)
              </div>
            </div>
            ${warningUnderload}
          </div>
        `;
      } else if (mixResult.temporalBottleneck) {
        alertEl.innerHTML = `
          <div style="padding:12px 14px; background:var(--lf-warning-bg, #fef3c7); border:1px solid rgba(217,119,6,0.35); border-radius:var(--radius-sm, 6px); font-size:0.85rem; color:var(--lf-text, #1e293b); display:flex; flex-direction:column; gap:6px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:1.2rem;">⏱️</span>
              <b style="color:var(--lf-warning, #d97706); font-size:0.9rem;">Goulot Temporel Critique : ${this._escapeHtml(mixResult.temporalBottleneck)}</b>
            </div>
            <div style="margin-left:26px; line-height:1.45; font-size:0.82rem; color:var(--text-secondary);">
              Les postes aval (Remontage et Contrôle final) ferment à <b>${this._escapeHtml(mixResult.criticalClosingStr || '13:15')}</b>.
              Tous les essieux du mix sont terminés à <b>${this._escapeHtml(mixResult.endTimeStr || '13:11')}</b>.
              Les essieux reprofilés l'après-midi ne pourraient pas être contrôlés ni remontés le jour même.
            </div>
          </div>
        `;
      } else if (mixResult.bottleneckNom) {
        alertEl.innerHTML = `
          <div style="padding:10px 14px; background:var(--lf-warning-bg, #fef3c7); border:1px solid rgba(217,119,6,0.3); border-radius:var(--radius-sm, 6px); font-size:0.85rem; color:var(--lf-text, #1e293b); display:flex; align-items:center; gap:8px;">
            <span style="font-size:1.15rem;">⚠️</span>
            <div>
              <b>Poste le plus chargé :</b> <span style="font-weight:700; color:var(--lf-warning, #d97706);">${this._escapeHtml(mixResult.bottleneckNom)}</span> à <b>${mixResult.bottleneckPercent}%</b> de sa capacité brute
              ${mixResult.bottleneckPercent < 90 ? `<div style="font-size:0.78rem; margin-top:4px; opacity:0.85;">Démarrage à vide : montée en charge et vidange du flux avant fermeture des postes aval limitent le lot. Pour saturer le goulot, utiliser le mode « Régime Stabilisé ».</div>` : ''}
            </div>
          </div>
        `;
      } else {
        alertEl.innerHTML = '';
      }
    }

    // Jauges de charge des postes
    if (loadListEl) {
      const postesHtml = postes.map(p => {
        const info = mixResult.postesLoad[p.id] || { percent: 0, usedMinutes: 0, capacityMinutes: 0, emplacements: p.emplacements || 1 };
        let barColor = 'var(--lf-success, #16a34a)';
        if (info.percent >= 90) {
          barColor = 'var(--lf-danger, #dc2626)';
        } else if (info.percent >= 75) {
          barColor = 'var(--lf-warning, #d97706)';
        }
        return `
          <div style="padding:8px 12px; background:var(--lf-card, #ffffff); border:1px solid var(--lf-border, #e2e8f0); border-radius:var(--radius-sm, 6px);">
            <div style="display:flex; justify-content:space-between; font-size:0.82rem; margin-bottom:5px;">
              <span style="font-weight:600; color:var(--text-primary);">${this._escapeHtml(p.nom)} <span style="font-size:0.75rem; color:var(--text-secondary); font-weight:normal;">(${info.emplacements} empl.)</span></span>
              <span style="font-weight:700; color:${barColor};">${info.percent}% <span style="font-size:0.75rem; color:var(--text-secondary); font-weight:normal;">(${info.usedMinutes}/${info.capacityMinutes} min)</span></span>
            </div>
            <div style="height:7px; background:rgba(0,0,0,0.06); border-radius:4px; overflow:hidden;">
              <div style="width:${Math.min(100, info.percent)}%; height:100%; background:${barColor}; border-radius:4px; transition:width 0.3s ease;"></div>
            </div>
          </div>
        `;
      }).join('');

      const resLoadEntries = mixResult.ressourcesLoad ? Object.values(mixResult.ressourcesLoad) : [];
      const resLoadHtml = resLoadEntries.length > 0
        ? `<div style="margin-top:6px; padding-top:8px; border-top:1px dashed var(--lf-border, #e2e8f0); font-size:0.78rem; font-weight:700; color:var(--text-secondary);">👤 Ressources partagées</div>` +
          resLoadEntries.map(r => {
            let barColor = 'var(--lf-success, #16a34a)';
            if (r.percent >= 90) {
              barColor = 'var(--lf-danger, #dc2626)';
            } else if (r.percent >= 75) {
              barColor = 'var(--lf-warning, #d97706)';
            }
            const postesStr = Array.isArray(r.postesNoms) && r.postesNoms.length > 0
              ? r.postesNoms.map(n => this._escapeHtml(n)).join(' + ')
              : '';
            return `
              <div style="padding:8px 12px; background:var(--lf-card, #ffffff); border:1px solid var(--lf-border, #e2e8f0); border-radius:var(--radius-sm, 6px);">
                <div style="display:flex; justify-content:space-between; font-size:0.82rem; margin-bottom:5px;">
                  <span style="font-weight:600; color:var(--text-primary);">👤 ${this._escapeHtml(r.nom)}${postesStr ? ` <span style="font-size:0.75rem; color:var(--text-secondary); font-weight:normal;">(${postesStr})</span>` : ''}</span>
                  <span style="font-weight:700; color:${barColor};">${r.percent}% <span style="font-size:0.75rem; color:var(--text-secondary); font-weight:normal;">(${r.usedMinutes}/${r.capacityMinutes} min)</span></span>
                </div>
                <div style="height:7px; background:rgba(0,0,0,0.06); border-radius:4px; overflow:hidden;">
                  <div style="width:${Math.min(100, r.percent)}%; height:100%; background:${barColor}; border-radius:4px; transition:width 0.3s ease;"></div>
                </div>
              </div>
            `;
          }).join('')
        : '';

      loadListEl.innerHTML = postesHtml + resLoadHtml;
    }
  }

  _applyMixAndSimulate() {
    if (!this._lastMixResult || !this._lastMixResult.success || this._lastMixResult.total === 0) {
      this._toast('Aucun mix valide à appliquer.', 'error');
      return;
    }

    const consistances = this.cfg.getConsistances();
    const postes = this.cfg.getPostes();
    const newEssieux = window.idealMixOptimizer.generateSampleFromMix(this._lastMixResult.mix, consistances, postes);
    this.essieux = newEssieux;
    this._persistSample();
    this._renderSampleTab();

    document.querySelectorAll('#essieux-count, #essieux-count-panel').forEach(b => b.textContent = this.essieux.length);
    this._toast(`Mix appliqué : ${newEssieux.length} essieux injectés dans l'échantillon !`, 'success');

    this._switchTab('simulation');

    // Immédiatement recalculer et afficher le Gantt avec le bon makespan
    const simRes = this._lastMixResult.simResult || this.sim.simulate(this.essieux, postes, consistances, this.preloads);
    this.simResultOpt = simRes;
    this._displayResult(this.simResultOpt, this.essieux);
    this._showResultPanel();

    setTimeout(() => {
      const optBtn = document.getElementById('btn-run-opt');
      if (optBtn) {
        optBtn.disabled = false;
      }
    }, 150);
  }
}

// Démarrer l'application
window.addEventListener('DOMContentLoaded', () => {
  window.app = new App();
  window.appState = {
    get consistances() { return window.app?.cfg?.getConsistances() || []; },
    get postes() { return window.app?.cfg?.getPostes() || []; },
    get essieux() { return window.app?.essieux || []; },
    set essieux(val) { if (window.app) window.app.essieux = val; },
    steadyStateIdealMix: null
  };
});

if (typeof window !== 'undefined') {
  window.switchTab = function(tab) {
    if (window.app && typeof window.app.switchTab === 'function') {
      window.app.switchTab(tab);
    }
  };
}
