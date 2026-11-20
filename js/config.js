/**
 * config.js — Gestion de la configuration et persistance PostgreSQL (tables frein_*)
 *
 * Priorité de chargement :
 *   1. Base de données PostgreSQL via l'API Python (/api/state)
 *   2. Fichier config.json lié via File System Access API (fallback)
 *   3. localStorage (cache local synchrone)
 *   4. Configuration par défaut
 *
 * Sauvegarde :
 *   - PostgreSQL : automatique via PUT /api/config et PUT /api/sample
 *   - localStorage : toujours (cache immédiat)
 */

const CONFIG_KEY = 'frein_simulator_config';
const DB_NAME    = 'frein_db';
const DB_STORE   = 'handles';
const HANDLE_KEY = 'config_file_handle';

const defaultConfig = {
  postes: [
    { id: 'p1', nom: 'Démontage',           emplacements: 2, capaciteTampon: null, openStart: '00:00', openEnd: '23:59' },
    { id: 'p2', nom: 'Contrôle / CND',      emplacements: 1, capaciteTampon: null, openStart: '00:00', openEnd: '23:59' },
    { id: 'p3', nom: 'Remontage',           emplacements: 2, capaciteTampon: null, openStart: '00:00', openEnd: '23:59' },
    { id: 'p4', nom: 'Peinture / Finition', emplacements: 1, capaciteTampon: null, openStart: '00:00', openEnd: '23:59' },
  ],
  consistances: [
    {
      id: 'c1', nom: 'Révision Légère', couleur: '#3b82f6',
      operations: [
        { id: 'op1',  posteId: 'p1', nom: 'Dépose roulement',  duree: 30, delai: 0 },
        { id: 'op2',  posteId: 'p2', nom: 'Contrôle visuel',   duree: 20, delai: 5 },
        { id: 'op3',  posteId: 'p3', nom: 'Repose roulement',  duree: 25, delai: 5 },
      ]
    },
    {
      id: 'c2', nom: 'Révision Complète', couleur: '#f59e0b',
      operations: [
        { id: 'op4',  posteId: 'p1', nom: 'Démontage complet',       duree: 60, delai: 0 },
        { id: 'op5',  posteId: 'p2', nom: 'Contrôle CND + mesures',  duree: 45, delai: 10 },
        { id: 'op6',  posteId: 'p3', nom: 'Remontage complet',       duree: 55, delai: 10 },
        { id: 'op7',  posteId: 'p4', nom: 'Peinture & marquage',     duree: 30, delai: 10 },
      ]
    },
    {
      id: 'c3', nom: 'Urgence', couleur: '#ef4444',
      operations: [
        { id: 'op8',  posteId: 'p1', nom: 'Dépose rapide',     duree: 20, delai: 0 },
        { id: 'op9',  posteId: 'p2', nom: 'Contrôle critique', duree: 15, delai: 5 },
        { id: 'op10', posteId: 'p3', nom: 'Repose rapide',     duree: 20, delai: 5 },
      ]
    }
  ]
};

class ConfigManager {
  constructor() {
    this._fileHandle    = null;
    this._fileLinked    = false;
    this._pendingHandle = null;
    this._db            = null;

    this._pgConnected   = false;
    this._pgDatabase    = 'lormafer';
    this._pgServer      = '';
    this.initialSample  = { essieux: [], preloads: {} };

    // Chargement synchrone initial depuis localStorage en attendant la réponse PostgreSQL
    this.data = this._loadLS();

    // Synchronisation initiale avec PostgreSQL via le serveur Python
    this._initAsync();
  }

  // ── Synchronisation PostgreSQL (API Python) ───────────────────────────────

  async _initAsync() {
    const ok = await this.syncFromPostgres(false);
    if (!ok) {
      // Fallback File System Access API si exécuté hors serveur Python
      await this._initFallbackFSA();
    }
  }

  async syncFromPostgres(showToast = true) {
    try {
      const [statusRes, stateRes] = await Promise.all([
        fetch('/api/status'),
        fetch('/api/state')
      ]);

      if (statusRes.ok && stateRes.ok) {
        const status = await statusRes.json();
        const state  = await stateRes.json();

        this._pgConnected = Boolean(status.connected);
        this._pgDatabase  = status.database || 'lormafer';
        this._pgServer    = status.server || '';

        if (state.config && state.config.postes && state.config.consistances) {
          this.data = state.config;
          localStorage.setItem(CONFIG_KEY, JSON.stringify(this.data));
        }

        this.initialSample = {
          essieux: Array.isArray(state.essieux) ? state.essieux : [],
          preloads: state.preloads || {}
        };

        this._refreshUI();

        if (typeof window !== 'undefined' && window.app) {
          window.app.essieux  = this.initialSample.essieux;
          window.app.preloads = this.initialSample.preloads;
          window.app._renderConfigTab();
          window.app._renderSampleTab();
          window.app._renderSimulationTab();
          if (window.app.activeTab === 'steady-state') {
            window.app._renderSteadyStateTab();
          }
          if (showToast) {
            window.app._toast(`🐘 Synchronisé avec PostgreSQL (${this._pgDatabase})`, 'success');
          }
        }
        return true;
      }
    } catch (e) {
      console.warn('[Config] Serveur Python / PostgreSQL non disponible :', e);
    }

    this._pgConnected = false;
    this._refreshUI();
    return false;
  }

  async _saveConfigToPostgres() {
    // Si la page est ouverte en protocole file:///, aucun serveur HTTP n'est présent
    if (typeof window !== 'undefined' && window.location && window.location.protocol === 'file:') {
      this._pgConnected = false;
      this._refreshUI();
      return false;
    }

    // Une seule requête en vol : les modifications faites pendant l'envoi
    // sont regroupées et envoyées ensuite (dernier état gagnant).
    if (this._saving) {
      this._savePending = true;
      return this._savePromise;
    }
    this._saving = true;
    this._savePromise = (async () => {
      let ok;
      do {
        this._savePending = false;
        ok = await this._putConfig();
      } while (this._savePending && ok);
      this._saving = false;
      return ok;
    })();
    return this._savePromise;
  }

  async _putConfig() {
    // Erreur réseau / 503 = vraie déconnexion ; autre statut = erreur de données (le serveur répond).
    let unreachable = false;
    try {
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: this.data })
      });
      if (res.ok) {
        this._pgConnected = true;
        this._refreshUI();
        return true;
      }
      const errData = await res.json().catch(() => ({}));
      unreachable = res.status === 503;
      const err = new Error(errData.error || `Erreur HTTP ${res.status}`);
      err.unreachable = unreachable;
      throw err;
    } catch (e) {
      console.warn('[Config] Échec sauvegarde PostgreSQL :', e);
      const wasConnected = this._pgConnected;
      const dbDown = e.unreachable === true || e instanceof TypeError;
      if (dbDown) this._pgConnected = false;
      this._refreshUI();
      if (typeof window !== 'undefined' && window.app) {
        let msg, level;
        if (!dbDown) {
          msg = `⚠️ Sauvegarde refusée par le serveur : ${e.message}`;
          level = 'error';
        } else if (wasConnected) {
          msg = `⚠️ Serveur PostgreSQL déconnecté : ${e.message}`;
          level = 'error';
        } else {
          msg = `⚠️ Serveur Python non démarré. Lancez lancer_simulateur.bat pour synchroniser PostgreSQL.`;
          level = 'warning';
        }
        window.app._toast(msg, level);
      }
      return false;
    }
  }

  async saveSample(essieux, preloads) {
    this.initialSample = { essieux, preloads };
    if (typeof window !== 'undefined' && window.location && window.location.protocol === 'file:') {
      return false;
    }
    try {
      const res = await fetch('/api/sample', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ essieux, preloads })
      });
      if (res.ok) {
        this._pgConnected = true;
        this._refreshUI();
        return true;
      }
    } catch (e) {
      console.warn('[Config] Échec sauvegarde échantillon PostgreSQL :', e);
      this._pgConnected = false;
      this._refreshUI();
    }
    return false;
  }

  // ── Fallback File System Access API ───────────────────────────────────────

  async _initFallbackFSA() {
    if (!this._fsaSupported()) return;
    try {
      this._db = await this._openDB();
      const handle = await this._getHandleFromDB();
      if (!handle) return;

      const perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm === 'granted') {
        this._fileHandle = handle;
        this._fileLinked = true;
        await this._readFile();
        this._refreshUI();
        if (typeof window !== 'undefined' && window.app) {
          window.app._renderConfigTab();
          window.app._renderSampleTab();
        }
      } else {
        this._pendingHandle = handle;
        this._refreshUI();
      }
    } catch (e) {
      console.warn('[Config] _initFallbackFSA:', e);
    }
  }

  _fsaSupported() {
    return typeof window !== 'undefined' && 'showOpenFilePicker' in window;
  }

  async _openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = e => e.target.result.createObjectStore(DB_STORE);
      req.onsuccess  = e => resolve(e.target.result);
      req.onerror    = e => reject(e.target.error);
    });
  }

  async _getHandleFromDB() {
    if (!this._db) return null;
    return new Promise(resolve => {
      const req = this._db.transaction(DB_STORE, 'readonly')
                          .objectStore(DB_STORE).get(HANDLE_KEY);
      req.onsuccess = e => resolve(e.target.result || null);
      req.onerror   = ()  => resolve(null);
    });
  }

  async _saveHandleToDB(handle) {
    if (!this._db) return;
    return new Promise(resolve => {
      const tx = this._db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).put(handle, HANDLE_KEY);
      tx.oncomplete = resolve;
      tx.onerror    = resolve;
    });
  }

  async _readFile() {
    if (!this._fileHandle) return false;
    try {
      const file   = await this._fileHandle.getFile();
      const text   = await file.text();
      const parsed = JSON.parse(text);
      if (parsed.postes && parsed.consistances) {
        this.data = parsed;
        localStorage.setItem(CONFIG_KEY, JSON.stringify(this.data));
        return true;
      }
    } catch (e) {
      console.warn('[Config] _readFile:', e);
    }
    return false;
  }

  async _writeFile() {
    if (!this._fileHandle || !this._fileLinked) return;
    try {
      let perm = await this._fileHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        perm = await this._fileHandle.requestPermission({ mode: 'readwrite' });
      }
      if (perm !== 'granted') return;
      const writable = await this._fileHandle.createWritable();
      await writable.write(JSON.stringify(this.data, null, 2));
      await writable.close();
    } catch (e) {
      console.warn('[Config] _writeFile:', e);
    }
  }

  async linkFile() {
    if (!this._fsaSupported()) {
      alert('File System Access API non disponible.');
      return false;
    }
    try {
      const [handle] = await window.showOpenFilePicker({
        id: 'frein-config',
        types: [{
          description: 'Configuration JSON',
          accept: { 'application/json': ['.json'] }
        }],
        multiple: false,
      });

      if (!this._db) this._db = await this._openDB();
      await this._saveHandleToDB(handle);

      this._fileHandle    = handle;
      this._fileLinked    = true;
      this._pendingHandle = null;

      await this._writeFile();
      this._refreshUI();

      if (typeof window !== 'undefined' && window.app) {
        window.app._toast(`💾 Config sauvegardée dans « ${handle.name} »`, 'success');
      }
      return true;
    } catch (e) {
      if (e.name !== 'AbortError') console.error('[Config] linkFile:', e);
      return false;
    }
  }

  async reconnectFile() {
    if (!this._pendingHandle) return false;
    try {
      const perm = await this._pendingHandle.requestPermission({ mode: 'readwrite' });
      if (perm === 'granted') {
        this._fileHandle    = this._pendingHandle;
        this._fileLinked    = true;
        this._pendingHandle = null;
        await this._readFile();
        this._refreshUI();
        if (typeof window !== 'undefined' && window.app) {
          window.app._renderConfigTab();
          window.app._renderSampleTab();
          window.app._toast(`✅ Reconnecté à « ${this._fileHandle.name} »`, 'success');
        }
        return true;
      }
    } catch (e) { console.warn('[Config] reconnectFile:', e); }
    return false;
  }

  // ── Mise à jour de l'indicateur UI ────────────────────────────────────────

  _refreshUI() {
    if (typeof document === 'undefined') return;
    const statusEl  = document.getElementById('file-status');
    const linkBtn   = document.getElementById('btn-link-file');
    const reconnBtn = document.getElementById('btn-reconnect-file');
    const syncBtn   = document.getElementById('btn-sync-pg');

    if (this._pgConnected) {
      if (statusEl) {
        statusEl.textContent = `🐘 PostgreSQL (${this._pgDatabase} · frein_*)`;
        statusEl.className   = 'file-status file-status--ok';
        statusEl.title       = `Connecté à ${this._pgServer || 'PostgreSQL'} — Sauvegarde automatique dans les tables frein_*`;
      }
      if (syncBtn)   syncBtn.style.display   = '';
      if (linkBtn)   linkBtn.style.display   = 'none';
      if (reconnBtn) reconnBtn.style.display = 'none';
    } else if (this._fileLinked) {
      if (statusEl) {
        statusEl.textContent = `💾 ${this._fileHandle?.name || 'config.json'}`;
        statusEl.className   = 'file-status file-status--ok';
        statusEl.title       = 'Sauvegarde automatique dans ce fichier';
      }
      if (linkBtn)   linkBtn.style.display   = 'none';
      if (reconnBtn) reconnBtn.style.display = 'none';
    } else if (this._pendingHandle) {
      if (statusEl) {
        statusEl.textContent = `🔓 ${this._pendingHandle.name} — autorisation requise`;
        statusEl.className   = 'file-status file-status--pending';
        statusEl.title       = 'Cliquez sur « Reconnecter » pour autoriser l\'accès';
      }
      if (linkBtn)   linkBtn.style.display   = 'none';
      if (reconnBtn) reconnBtn.style.display = '';
    } else {
      if (statusEl) {
        statusEl.textContent = '⚠️ PostgreSQL hors-ligne (localStorage)';
        statusEl.className   = 'file-status file-status--none';
        statusEl.title       = 'Lancez app.py pour activer la sauvegarde PostgreSQL';
      }
      if (linkBtn)   linkBtn.style.display   = '';
      if (reconnBtn) reconnBtn.style.display = 'none';
    }
  }

  // ── localStorage (fallback) ────────────────────────────────────────────────

  _loadLS() {
    try {
      const stored = localStorage.getItem(CONFIG_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.postes && parsed.consistances) return parsed;
      }
    } catch (e) {
      console.warn('Config corrompue, reset par défaut', e);
    }
    return JSON.parse(JSON.stringify(defaultConfig));
  }

  // ── API publique ───────────────────────────────────────────────────────────

  load() { return this._loadLS(); }

  save() {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(this.data));
    this._saveConfigToPostgres();
    if (this._fileLinked) {
      this._writeFile().catch(e => console.warn('[Config] save →', e));
    }
  }

  async resetToDefault() {
    try {
      const res = await fetch('/api/config/reset', { method: 'POST' });
      if (res.ok) {
        const state = await res.json();
        if (state.config) {
          this.data = state.config;
          localStorage.setItem(CONFIG_KEY, JSON.stringify(this.data));
          return;
        }
      }
    } catch (e) {
      console.warn('[Config] reset via API échoué, fallback local :', e);
    }
    this.data = JSON.parse(JSON.stringify(defaultConfig));
    this.save();
  }

  generateId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
  }

  isFileBound() { return this._fileLinked || this._pgConnected; }

  // ── POSTES ──────────────────────────────────────────────────────────────────

  getPostes() { return this.data.postes; }

  _normalizeRessource(val) {
    return val && String(val).trim() ? String(val).trim() : null;
  }

  addPoste(nom, emplacements = 1, openStart = '00:00', openEnd = '23:59', capaciteTampon = null, ressourcePartagee = null) {
    if (!nom || nom.trim() === '') throw new Error('Nom de poste requis');
    if (emplacements < 1 || emplacements > 20) throw new Error('Emplacements entre 1 et 20');
    let cap = null;
    if (capaciteTampon !== null && capaciteTampon !== undefined && String(capaciteTampon).trim() !== '') {
      const val = parseInt(capaciteTampon, 10);
      if (!isNaN(val) && val >= 0) {
        cap = val;
      }
    }
    const poste = {
      id: this.generateId('p'),
      nom: nom.trim(),
      emplacements: parseInt(emplacements, 10),
      capaciteTampon: cap,
      openStart: openStart || '00:00',
      openEnd: openEnd || '23:59',
      ressourcePartagee: this._normalizeRessource(ressourcePartagee)
    };
    this.data.postes.push(poste);
    this.save();
    return poste;
  }

  updatePoste(id, nom, emplacements, openStart, openEnd, capaciteTampon, ressourcePartagee) {
    const poste = this.data.postes.find(p => p.id === id);
    if (!poste) throw new Error('Poste introuvable');
    if (nom !== undefined) poste.nom = nom.trim();
    if (emplacements !== undefined) poste.emplacements = parseInt(emplacements, 10);
    if (openStart !== undefined) poste.openStart = openStart;
    if (openEnd !== undefined) poste.openEnd = openEnd;
    if (capaciteTampon !== undefined) {
      if (capaciteTampon === null || String(capaciteTampon).trim() === '') {
        poste.capaciteTampon = null;
      } else {
        const val = parseInt(capaciteTampon, 10);
        poste.capaciteTampon = !isNaN(val) && val >= 0 ? val : null;
      }
    }
    if (ressourcePartagee !== undefined) {
      poste.ressourcePartagee = this._normalizeRessource(ressourcePartagee);
    }
    this.save();
    return poste;
  }

  deletePoste(id) {
    for (const c of this.data.consistances) {
      if (c.operations.some(op => op.posteId === id)) {
        throw new Error(`Le poste est utilisé par la consistance "${c.nom}"`);
      }
    }
    this.data.postes = this.data.postes.filter(p => p.id !== id);
    this.save();
  }

  movePoste(id, direction) {
    const idx = this.data.postes.findIndex(p => p.id === id);
    if (idx === -1) return;
    if (direction === 'up' && idx > 0) {
      [this.data.postes[idx - 1], this.data.postes[idx]] =
        [this.data.postes[idx], this.data.postes[idx - 1]];
    } else if (direction === 'down' && idx < this.data.postes.length - 1) {
      [this.data.postes[idx], this.data.postes[idx + 1]] =
        [this.data.postes[idx + 1], this.data.postes[idx]];
    }
    this.save();
  }

  // ── CONSISTANCES ─────────────────────────────────────────────────────────────

  getConsistances() { return this.data.consistances; }

  addConsistance(nom, couleur = '#6366f1') {
    if (!nom || nom.trim() === '') throw new Error('Nom de consistance requis');
    const consistance = { id: this.generateId('c'), nom: nom.trim(), couleur, operations: [] };
    this.data.consistances.push(consistance);
    this.save();
    return consistance;
  }

  updateConsistance(id, nom, couleur) {
    const c = this.data.consistances.find(c => c.id === id);
    if (!c) throw new Error('Consistance introuvable');
    if (nom !== undefined) c.nom = nom.trim();
    if (couleur !== undefined) c.couleur = couleur;
    this.save();
    return c;
  }

  deleteConsistance(id) {
    this.data.consistances = this.data.consistances.filter(c => c.id !== id);
    this.save();
  }

  // ── OPÉRATIONS ───────────────────────────────────────────────────────────────

  addOperation(consistanceId, posteId, nom, duree, delai = 0) {
    const c = this.data.consistances.find(c => c.id === consistanceId);
    if (!c) throw new Error('Consistance introuvable');
    if (!this.data.postes.find(p => p.id === posteId)) throw new Error('Poste introuvable');
    if (!nom || nom.trim() === '') throw new Error('Nom d\'opération requis');
    if (duree <= 0) throw new Error('Durée doit être positive');
    const op = { id: this.generateId('op'), posteId, nom: nom.trim(), duree: parseInt(duree), delai: Math.max(0, parseInt(delai) || 0) };
    c.operations.push(op);
    this.save();
    return op;
  }

  updateOperation(consistanceId, opId, posteId, nom, duree, delai) {
    const c = this.data.consistances.find(c => c.id === consistanceId);
    if (!c) throw new Error('Consistance introuvable');
    const op = c.operations.find(o => o.id === opId);
    if (!op) throw new Error('Opération introuvable');
    if (posteId !== undefined) op.posteId = posteId;
    if (nom !== undefined) op.nom = nom.trim();
    if (duree !== undefined) op.duree = parseInt(duree);
    if (delai !== undefined) op.delai = Math.max(0, parseInt(delai) || 0);
    this.save();
    return op;
  }

  deleteOperation(consistanceId, opId) {
    const c = this.data.consistances.find(c => c.id === consistanceId);
    if (!c) throw new Error('Consistance introuvable');
    c.operations = c.operations.filter(o => o.id !== opId);
    this.save();
  }

  moveOperation(consistanceId, opId, direction) {
    const c = this.data.consistances.find(c => c.id === consistanceId);
    if (!c) return;
    const idx = c.operations.findIndex(o => o.id === opId);
    if (direction === 'up' && idx > 0) {
      [c.operations[idx - 1], c.operations[idx]] = [c.operations[idx], c.operations[idx - 1]];
    } else if (direction === 'down' && idx < c.operations.length - 1) {
      [c.operations[idx], c.operations[idx + 1]] = [c.operations[idx + 1], c.operations[idx]];
    }
    this.save();
  }

  // ── Utilitaires ───────────────────────────────────────────────────────────────

  getPosteName(id) {
    const p = this.data.postes.find(p => p.id === id);
    return p ? p.nom : '?';
  }

  getConsistanceName(id) {
    const c = this.data.consistances.find(c => c.id === id);
    return c ? c.nom : '?';
  }

  getConsistanceCouleur(id) {
    const c = this.data.consistances.find(c => c.id === id);
    return c ? c.couleur : '#888';
  }

  getConsistanceById(id) {
    return this.data.consistances.find(c => c.id === id) || null;
  }

  getTotalDuree(consistanceId) {
    const c = this.getConsistanceById(consistanceId);
    if (!c) return 0;
    return c.operations.reduce((sum, op) => sum + op.duree + (op.delai || 0), 0);
  }
}

if (typeof window !== 'undefined') {
  window.configManager = new ConfigManager();
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ConfigManager, defaultConfig };
}
