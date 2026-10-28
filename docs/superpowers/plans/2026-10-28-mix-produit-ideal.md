# Plan d'implémentation : Mix Produit Idéal selon la Configuration des Postes

> **Pour l'agent :** EXIGENCE DE SOUS-COMPÉTENCE : Utilisez superpowers:subagent-driven-development (recommandé) ou superpowers:executing-plans pour implémenter ce plan tâche par tâche. Suivez la progression à l'aide de cases à cocher (`- [ ]`).

**Objectif :** Intégrer un nouvel onglet « Mix Idéal » permettant de déterminer et visualiser le mix produit journalier maximisant le débit selon les capacités et horaires des postes d'atelier, avec identification des goulots d'étranglement et injection directe dans la simulation Gantt.

**Architecture :** Double solveur isomorphe (Branch & Bound MILP en Python backend et en Vanilla JS frontend) pour garantir le fonctionnement en Mode A (autonome sans serveur) et en Mode B (micro-serveur Flask / PostgreSQL). Interface modulaire en 3 panneaux réactifs avec synchronisation de l'état d'atelier.

**Stack technique :** Python 3.14, Flask, Pytest, Vanilla JavaScript (ES6+), HTML5, CSS3 Tokens LORMAFER.

---

### Structure des fichiers

- **Créer :** `backend/idealmix.py` — Moteur de calcul du mix optimal en Python.
- **Créer :** `tests/test_idealmix.py` — Tests unitaires Pytest pour le moteur et l'API Flask.
- **Modifier :** `app.py` — Déclaration de la route REST `POST /api/idealmix`.
- **Créer :** `js/idealmix.js` — Moteur de calcul Vanilla JS client et rendu de l'onglet.
- **Modifier :** `index.html` — Bouton de navigation `🎯 Mix Idéal` et balisage du panneau `#tab-ideal-mix`.
- **Modifier :** `js/app.js` — Gestion des événements d'onglet, actualisation réactive et action « Appliquer & Simuler ».

---

### Tâche 1 : Moteur Backend `backend/idealmix.py` (TDD)

**Fichiers concernés :**
- Créer : `tests/test_idealmix.py`
- Créer : `backend/idealmix.py`

- [x] **Étape 1 : Écrire les tests unitaires qui échouent dans `tests/test_idealmix.py`**

```python
import pytest
from backend.idealmix import IdealMixPlanner


def test_ideal_mix_basic():
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "10:00"},  # 120 min
        {"id": "p2", "nom": "Poste 2", "emplacements": 2, "openStart": "08:00", "openEnd": "10:00"},  # 240 min
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "IS1",
            "operations": [
                {"posteId": "p1", "duree": 10},
                {"posteId": "p2", "duree": 10},
            ],
        },
        {
            "id": "c2",
            "nom": "IS2",
            "operations": [
                {"posteId": "p1", "duree": 30},
                {"posteId": "p2", "duree": 20},
            ],
        },
    ]
    # Sans contrainte min, c1 (10 min sur p1) permet de faire 12 essieux max (120/10), alors que c2 n'en ferait que 4 (120/30).
    res = planner.compute_ideal_mix(consistances, postes, {})
    assert res["success"] is True
    assert res["total"] == 12
    assert res["mix"]["c1"] == 12
    assert res["mix"].get("c2", 0) == 0
    assert res["bottleneckPosteId"] == "p1"
    assert res["postesLoad"]["p1"]["percent"] == 100.0


def test_ideal_mix_with_min_constraints():
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "10:00"},  # 120 min
    ]
    consistances = [
        {"id": "c1", "nom": "IS1", "operations": [{"posteId": "p1", "duree": 10}]},
        {"id": "c2", "nom": "IS2", "operations": [{"posteId": "p1", "duree": 30}]},
    ]
    constraints = {"c2": {"min": 2}}
    # 2 c2 consomment 60 min sur p1. Reste 60 min -> 6 c1. Total = 8 essieux.
    res = planner.compute_ideal_mix(consistances, postes, constraints)
    assert res["success"] is True
    assert res["total"] == 8
    assert res["mix"]["c2"] == 2
    assert res["mix"]["c1"] == 6


def test_ideal_mix_infeasible():
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "09:00"},  # 60 min
    ]
    consistances = [
        {"id": "c1", "nom": "IS1", "operations": [{"posteId": "p1", "duree": 40}]},
    ]
    constraints = {"c1": {"min": 2}}  # Nécessite 80 min > 60 min
    res = planner.compute_ideal_mix(consistances, postes, constraints)
    assert res["success"] is False
    assert "dépasse" in res["error"]
```

- [x] **Étape 2 : Exécuter le test pour vérifier son échec**

Exécuter : `python -m pytest tests/test_idealmix.py -v`  
Attendu : ÉCHEC avec `ModuleNotFoundError: No module named 'backend.idealmix'`

- [x] **Étape 3 : Créer `backend/idealmix.py` avec l'implémentation complète**

```python
"""
backend/idealmix.py — Solveur d'optimisation du Mix Produit Idéal
selon la configuration des postes de travail d'atelier.
"""

from backend.simulator import parse_time_to_minutes


class IdealMixPlanner:
    """Calcul du mix produit maximisant le débit selon les capacités des postes."""

    def compute_capacities(self, postes: list) -> dict:
        """Calcule la capacité totale disponible en minutes-machine pour chaque poste."""
        capacities = {}
        for p in postes:
            p_id = p["id"]
            start = parse_time_to_minutes(p.get("openStart", "06:00"))
            end = parse_time_to_minutes(p.get("openEnd", "21:15"))
            duration = max(0, end - start)
            emplacements = max(1, int(p.get("emplacements", 1) or 1))
            capacities[p_id] = {
                "id": p_id,
                "nom": p.get("nom", p_id),
                "duration": duration,
                "emplacements": emplacements,
                "total_minutes": duration * emplacements,
            }
        return capacities

    def compute_consistance_loads(self, consistances: list) -> dict:
        """Calcule la durée totale consommée par chaque consistance sur chaque poste."""
        loads = {}
        for c in consistances:
            c_id = c["id"]
            loads[c_id] = {}
            for op in c.get("operations", []):
                p_id = op["posteId"]
                duree = float(op.get("duree", 0) or 0)
                loads[c_id][p_id] = loads[c_id].get(p_id, 0.0) + duree
        return loads

    def compute_ideal_mix(self, consistances: list, postes: list, constraints: dict | None = None) -> dict:
        """
        Détermine le mix d'essieux maximisant le débit total journalier.
        Résout le problème d'optimisation sous contraintes de capacité et bornes min/max.
        """
        if not consistances or not postes:
            return {"success": False, "error": "Aucune consistance ou poste fourni.", "mix": {}, "total": 0}

        constraints = constraints or {}
        capacities = self.compute_capacities(postes)
        loads = self.compute_consistance_loads(consistances)

        cons_ids = [c["id"] for c in consistances]
        min_bounds = {cid: int(constraints.get(cid, {}).get("min", 0) or 0) for cid in cons_ids}
        max_bounds = {
            cid: int(constraints[cid]["max"])
            if (cid in constraints and constraints[cid].get("max") is not None and str(constraints[cid]["max"]).strip() != "")
            else None
            for cid in cons_ids
        }

        # 1. Vérification de faisabilité des contraintes minimales
        initial_usage = {pid: 0.0 for pid in capacities}
        for cid, min_qty in min_bounds.items():
            for pid, dur in loads.get(cid, {}).items():
                if pid in initial_usage:
                    initial_usage[pid] += min_qty * dur

        for pid, used in initial_usage.items():
            cap = capacities[pid]["total_minutes"]
            if used > cap:
                diff = used - cap
                poste_nom = capacities[pid]["nom"]
                return {
                    "success": False,
                    "error": f"Les quotas minimaux dépassent la capacité du poste « {poste_nom} » de {diff:.0f} minutes.",
                    "mix": {},
                    "total": 0,
                    "infeasiblePosteId": pid,
                }

        # 2. Recherche par Branch & Bound / Glouton amélioré
        # Comme le nombre de consistances est typiquement <= 10, nous explorons l'espace pour maximiser le total
        best_mix = {cid: min_bounds[cid] for cid in cons_ids}
        best_total = sum(best_mix.values())

        # Calculer la borne supérieure d'essieux possibles
        upper_limits = {}
        for cid in cons_ids:
            limit = 999
            if max_bounds[cid] is not None:
                limit = min(limit, max_bounds[cid])
            for pid, dur in loads.get(cid, {}).items():
                if dur > 0 and pid in capacities:
                    rem_cap = capacities[pid]["total_minutes"] - initial_usage[pid]
                    limit = min(limit, min_bounds[cid] + int(rem_cap // dur))
            upper_limits[cid] = max(min_bounds[cid], limit)

        # Exploration récursive bornée (Branch and Bound)
        def solve(idx, current_mix, current_usage, current_total):
            nonlocal best_mix, best_total

            if idx == len(cons_ids):
                if current_total > best_total:
                    best_total = current_total
                    best_mix = dict(current_mix)
                return

            cid = cons_ids[idx]
            min_q = min_bounds[cid]
            max_q = upper_limits[cid]

            # Calcul du max atteignable avec l'usage actuel
            for pid, dur in loads.get(cid, {}).items():
                if dur > 0 and pid in capacities:
                    avail = capacities[pid]["total_minutes"] - current_usage[pid]
                    max_q = min(max_q, current_mix.get(cid, min_q) + int(avail // dur))

            # Trier par ordre décroissant pour trouver rapidement le maximum
            for q in range(max_q, min_q - 1, -1):
                added_q = q - min_q
                feasible = True
                new_usage = dict(current_usage)
                for pid, dur in loads.get(cid, {}).items():
                    if pid in new_usage:
                        new_usage[pid] += added_q * dur
                        if new_usage[pid] > capacities[pid]["total_minutes"] + 1e-6:
                            feasible = False
                            break
                if feasible:
                    current_mix[cid] = q
                    # Élagage si même en prenant le max sur le reste on ne dépasse pas best_total
                    potential = current_total + added_q + sum(upper_limits[c] - min_bounds[c] for c in cons_ids[idx + 1:])
                    if potential >= best_total:
                        solve(idx + 1, current_mix, new_usage, current_total + added_q)

        start_usage = {pid: initial_usage[pid] for pid in capacities}
        solve(0, {cid: min_bounds[cid] for cid in cons_ids}, start_usage, sum(min_bounds.values()))

        # 3. Calcul des statistiques finales, taux de charge et identification du poste goulot
        final_usage = {pid: 0.0 for pid in capacities}
        for cid, qty in best_mix.items():
            for pid, dur in loads.get(cid, {}).items():
                if pid in final_usage:
                    final_usage[pid] += qty * dur

        postes_load = {}
        bottleneck_id = None
        max_load_pct = -1.0

        for pid, cap_info in capacities.items():
            used = final_usage.get(pid, 0.0)
            cap = cap_info["total_minutes"]
            pct = round((used / cap * 100.0) if cap > 0 else 0.0, 1)
            postes_load[pid] = {
                "nom": cap_info["nom"],
                "usedMinutes": round(used, 1),
                "capacityMinutes": cap,
                "percent": pct,
                "emplacements": cap_info["emplacements"],
            }
            if pct > max_load_pct:
                max_load_pct = pct
                bottleneck_id = pid

        return {
            "success": True,
            "total": sum(best_mix.values()),
            "mix": best_mix,
            "postesLoad": postes_load,
            "bottleneckPosteId": bottleneck_id,
            "bottleneckNom": capacities[bottleneck_id]["nom"] if bottleneck_id else "",
            "bottleneckPercent": max_load_pct,
        }


ideal_mix_planner = IdealMixPlanner()
```

- [x] **Étape 4 : Exécuter les tests pour vérifier le succès**

Exécuter : `python -m pytest tests/test_idealmix.py -v`  
Attendu : 3 passed

---

### Tâche 2 : Endpoint API REST Flask dans `app.py` (TDD)

**Fichiers concernés :**
- Modifier : `tests/test_idealmix.py`
- Modifier : `app.py`

- [x] **Étape 1 : Ajouter le test de l'API REST dans `tests/test_idealmix.py`**

```python
def test_api_idealmix_endpoint():
    from app import app
    client = app.test_client()

    payload = {
        "consistances": [
            {"id": "c1", "nom": "IS1", "operations": [{"posteId": "p1", "duree": 10}]},
            {"id": "c2", "nom": "IS2", "operations": [{"posteId": "p1", "duree": 30}]},
        ],
        "postes": [
            {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "10:00"},
        ],
        "constraints": {"c2": {"min": 1}},
    }

    resp = client.post("/api/idealmix", json=payload)
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["success"] is True
    assert data["total"] > 0
    assert data["mix"]["c2"] >= 1
    assert "postesLoad" in data
```

- [x] **Étape 2 : Exécuter le test pour vérifier son échec (404)**

Exécuter : `python -m pytest tests/test_idealmix.py::test_api_idealmix_endpoint -v`  
Attendu : ÉCHEC 404 Not Found

- [x] **Étape 3 : Ajouter la route dans `app.py`**

```python
from backend.idealmix import ideal_mix_planner

@app.route("/api/idealmix", methods=["POST"])
def api_idealmix():
    try:
        payload = request.get_json(force=True) or {}
        consistances = payload.get("consistances", [])
        postes = payload.get("postes", [])
        constraints = payload.get("constraints", {})
        result = ideal_mix_planner.compute_ideal_mix(consistances, postes, constraints)
        return jsonify(result), (200 if result.get("success") else 400)
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 400
```

- [x] **Étape 4 : Exécuter les tests pour vérifier le succès**

Exécuter : `python -m pytest tests/test_idealmix.py -v`  
Attendu : 4 passed

---

### Tâche 3 : Moteur Frontend Isomorphe `js/idealmix.js`

**Fichiers concernés :**
- Créer : `js/idealmix.js`

- [x] **Étape 1 : Implémenter le solveur en Vanilla JavaScript pur dans `js/idealmix.js`**

```javascript
/**
 * js/idealmix.js — Solveur d'optimisation et Gestionnaire de l'onglet « Mix Idéal »
 * Conforme au standard LORMAFER (Mode A autonome & Mode B connecté)
 */

class IdealMixOptimizer {
  constructor() {
    this.constraints = {}; // { [consId]: { min: 0, max: null } }
  }

  parseTimeToMinutes(str) {
    if (!str) return 0;
    const parts = str.split(':');
    return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
  }

  computeCapacities(postes) {
    const capacities = {};
    postes.forEach(p => {
      const start = this.parseTimeToMinutes(p.openStart || '06:00');
      const end = this.parseTimeToMinutes(p.openEnd || '21:15');
      const duration = Math.max(0, end - start);
      const empl = Math.max(1, parseInt(p.emplacements, 10) || 1);
      capacities[p.id] = {
        id: p.id,
        nom: p.nom || p.id,
        duration: duration,
        emplacements: empl,
        totalMinutes: duration * empl
      };
    });
    return capacities;
  }

  computeLoads(consistances) {
    const loads = {};
    consistances.forEach(c => {
      loads[c.id] = {};
      (c.operations || []).forEach(op => {
        const pId = op.posteId;
        const dur = parseFloat(op.duree || 0);
        loads[c.id][pId] = (loads[c.id][pId] || 0) + dur;
      });
    });
    return loads;
  }

  calculate(consistances, postes, constraints = {}) {
    if (!consistances || consistances.length === 0 || !postes || postes.length === 0) {
      return { success: false, error: "Configuration incomplète.", mix: {}, total: 0 };
    }

    const capacities = this.computeCapacities(postes);
    const loads = this.computeLoads(consistances);
    const consIds = consistances.map(c => c.id);

    const minBounds = {};
    const maxBounds = {};
    consIds.forEach(cId => {
      const cConf = constraints[cId] || {};
      minBounds[cId] = Math.max(0, parseInt(cConf.min, 10) || 0);
      maxBounds[cId] = (cConf.max !== undefined && cConf.max !== null && String(cConf.max).trim() !== '')
        ? Math.max(minBounds[cId], parseInt(cConf.max, 10))
        : null;
    });

    // 1. Vérification de faisabilité des minima
    const initialUsage = {};
    Object.keys(capacities).forEach(pId => { initialUsage[pId] = 0; });

    for (const cId of consIds) {
      const minQty = minBounds[cId];
      for (const [pId, dur] of Object.entries(loads[cId] || {})) {
        if (initialUsage[pId] !== undefined) {
          initialUsage[pId] += minQty * dur;
        }
      }
    }

    for (const [pId, used] of Object.entries(initialUsage)) {
      const cap = capacities[pId].totalMinutes;
      if (used > cap) {
        return {
          success: false,
          error: `Les quotas minimaux dépassent la capacité du poste « ${capacities[pId].nom} » de ${(used - cap).toFixed(0)} minutes.`,
          mix: {},
          total: 0
        };
      }
    }

    // 2. Branch and Bound
    let bestMix = { ...minBounds };
    let bestTotal = Object.values(bestMix).reduce((a, b) => a + b, 0);

    const upperLimits = {};
    consIds.forEach(cId => {
      let limit = 999;
      if (maxBounds[cId] !== null) limit = Math.min(limit, maxBounds[cId]);
      for (const [pId, dur] of Object.entries(loads[cId] || {})) {
        if (dur > 0 && capacities[pId]) {
          const rem = capacities[pId].totalMinutes - initialUsage[pId];
          limit = Math.min(limit, minBounds[cId] + Math.floor(rem / dur));
        }
      }
      upperLimits[cId] = Math.max(minBounds[cId], limit);
    });

    const solve = (idx, currentMix, currentUsage, currentTotal) => {
      if (idx === consIds.length) {
        if (currentTotal > bestTotal) {
          bestTotal = currentTotal;
          bestMix = { ...currentMix };
        }
        return;
      }

      const cId = consIds[idx];
      const minQ = minBounds[cId];
      let maxQ = upperLimits[cId];

      for (const [pId, dur] of Object.entries(loads[cId] || {})) {
        if (dur > 0 && capacities[pId]) {
          const avail = capacities[pId].totalMinutes - currentUsage[pId];
          maxQ = Math.min(maxQ, (currentMix[cId] || minQ) + Math.floor(avail / dur));
        }
      }

      for (let q = maxQ; q >= minQ; q--) {
        const addedQ = q - minQ;
        let feasible = true;
        const newUsage = { ...currentUsage };
        for (const [pId, dur] of Object.entries(loads[cId] || {})) {
          if (newUsage[pId] !== undefined) {
            newUsage[pId] += addedQ * dur;
            if (newUsage[pId] > capacities[pId].totalMinutes + 1e-4) {
              feasible = false;
              break;
            }
          }
        }
        if (feasible) {
          currentMix[cId] = q;
          let potential = currentTotal + addedQ;
          for (let rem = idx + 1; rem < consIds.length; rem++) {
            potential += (upperLimits[consIds[rem]] - minBounds[consIds[rem]]);
          }
          if (potential >= bestTotal) {
            solve(idx + 1, currentMix, newUsage, currentTotal + addedQ);
          }
        }
      }
    };

    solve(0, { ...minBounds }, { ...initialUsage }, bestTotal);

    // 3. Taux de charge et diagnostic goulot
    const finalUsage = {};
    Object.keys(capacities).forEach(pId => { finalUsage[pId] = 0; });
    for (const [cId, qty] of Object.entries(bestMix)) {
      for (const [pId, dur] of Object.entries(loads[cId] || {})) {
        if (finalUsage[pId] !== undefined) finalUsage[pId] += qty * dur;
      }
    }

    const postesLoad = {};
    let bottleneckId = null;
    let maxPct = -1;

    Object.keys(capacities).forEach(pId => {
      const used = finalUsage[pId] || 0;
      const cap = capacities[pId].totalMinutes;
      const pct = cap > 0 ? parseFloat(((used / cap) * 100).toFixed(1)) : 0;
      postesLoad[pId] = {
        nom: capacities[pId].nom,
        usedMinutes: parseFloat(used.toFixed(1)),
        capacityMinutes: cap,
        percent: pct,
        emplacements: capacities[pId].emplacements
      };
      if (pct > maxPct) {
        maxPct = pct;
        bottleneckId = pId;
      }
    });

    return {
      success: true,
      total: Object.values(bestMix).reduce((a, b) => a + b, 0),
      mix: bestMix,
      postesLoad: postesLoad,
      bottleneckPosteId: bottleneckId,
      bottleneckNom: bottleneckId ? capacities[bottleneckId].nom : "",
      bottleneckPercent: maxPct
    };
  }

  generateSampleFromMix(mix, consistances) {
    const essieux = [];
    const ts = Date.now();
    let globalCounter = 1;

    consistances.forEach(cons => {
      const qty = mix[cons.id] || 0;
      const prefix = (cons.nom || "ESS").slice(0, 3).toUpperCase();
      for (let i = 1; i <= qty; i++) {
        essieux.push({
          id: `ess_mix_${cons.id}_${i}_${ts}`,
          nom: `${prefix}-${String(i).padStart(2, '0')}`,
          consistanceId: cons.id
        });
        globalCounter++;
      }
    });
    return essieux;
  }
}

window.idealMixOptimizer = new IdealMixOptimizer();
```

---

### Tâche 4 : Interface Utilisateur & Intégration dans `index.html`

**Fichiers concernés :**
- Modifier : `index.html`

- [x] **Étape 1 : Ajouter le bouton de navigation `🎯 Mix Idéal` dans `<header>`**

Dans `<nav class="app-nav">` :
```html
<button class="nav-btn" data-tab="ideal-mix" id="nav-ideal-mix">
  <span class="nav-icon">🎯</span>
  <span>Mix Idéal</span>
</button>
```

- [x] **Étape 2 : Ajouter la section de contenu `#tab-ideal-mix`**

```html
<!-- ═══════════════════════════════════════════════════════════════════
     ONGLET 5 : MIX PRODUIT IDÉAL
═══════════════════════════════════════════════════════════════════ -->
<div class="tab-content" id="tab-ideal-mix">
  <div class="section-toolbar" style="margin-bottom:16px; display:flex; justify-content:space-between; align-items:center;">
    <div>
      <h2 style="font-size:1.25rem; font-weight:700; color:var(--text-primary); margin-bottom:4px;">🎯 Mix Produit Idéal selon la Configuration des Postes</h2>
      <p style="font-size:0.85rem; color:var(--text-secondary);">Détermine la combinaison d'essieux maximisant le débit journalier en fonction des horaires et machines des postes.</p>
    </div>
    <div style="display:flex; gap:10px;">
      <button class="btn btn-primary" id="btn-calculate-ideal-mix">⚡ Recalculer le Mix</button>
    </div>
  </div>

  <div class="config-grid" style="grid-template-columns: 1fr 1fr 1.2fr; gap:16px;">
    <!-- Panneau 1 : Quotas et Contraintes -->
    <div class="glass-card">
      <div class="section-header">
        <div class="section-title"><div class="section-icon">📋</div> Quotas par Consistance</div>
      </div>
      <p style="font-size:0.8rem; color:var(--text-muted); margin-bottom:12px;">Définissez les quotas minimaux obligatoires (carnet de commandes) ou plafonds maximaux :</p>
      <div id="ideal-mix-constraints-list" class="config-list"></div>
    </div>

    <!-- Panneau 2 : Synthèse du Mix Idéal -->
    <div class="glass-card" style="display:flex; flex-direction:column;">
      <div class="section-header">
        <div class="section-title"><div class="section-icon">🏆</div> Mix Idéal Recommandé</div>
      </div>
      
      <div id="ideal-mix-kpi-card" style="text-align:center; padding:16px; background:rgba(34,197,94,0.08); border:1px solid rgba(34,197,94,0.25); border-radius:var(--radius-md); margin-bottom:16px;">
        <div style="font-size:2.2rem; font-weight:800; color:var(--success);" id="ideal-mix-total-qty">0</div>
        <div style="font-size:0.85rem; color:var(--text-secondary); font-weight:600;">essieux / jour au débit maximal</div>
      </div>

      <div id="ideal-mix-breakdown-list" style="flex:1; display:flex; flex-direction:column; gap:8px; margin-bottom:16px;"></div>

      <button class="btn btn-success" id="btn-apply-and-simulate-mix" style="width:100%; justify-content:center; padding:10px 16px; font-weight:700;">
        ▶️ Appliquer & Simuler dans le Gantt
      </button>
    </div>

    <!-- Panneau 3 : Diagnostic Postes & Goulot -->
    <div class="glass-card">
      <div class="section-header">
        <div class="section-title"><div class="section-icon">🏭</div> Taux de Charge & Goulot</div>
      </div>
      <div id="ideal-mix-bottleneck-alert" style="margin-bottom:14px;"></div>
      <div id="ideal-mix-postes-load-list" style="display:flex; flex-direction:column; gap:10px;"></div>
    </div>
  </div>
</div>
```

- [x] **Étape 3 : Inclure le script `<script src="js/idealmix.js"></script>`**

Ajouter avant `js/app.js` :
```html
<script src="js/idealmix.js"></script>
```

---

### Tâche 5 : Contrôleur Applicatif & Passerelle Simulation dans `js/app.js`

**Fichiers concernés :**
- Modifier : `js/app.js`

- [x] **Étape 1 : Ajouter la gestion du rendu et des interactions dans `js/app.js`**

Créer les fonctions :
- `renderIdealMixTab()` : lit `appState.consistances` et `appState.postes`, affiche la liste des contraintes, lance le calcul et affiche les 3 panneaux.
- Écouteurs d'événements pour le bouton `#btn-calculate-ideal-mix` et les modifications de quotas.
- Gestion du bouton `#btn-apply-and-simulate-mix` :
  1. Génère la liste d'essieux via `window.idealMixOptimizer.generateSampleFromMix(mixResult.mix, appState.consistances)`.
  2. Met à jour `appState.essieux = newEssieux`.
  3. Met à jour le compteur d'essieux dans le header.
  4. Sauvegarde l'échantillon si connecté à l'API (`saveSample`).
  5. Déclenche `switchTab('simulation')`.
  6. Lance automatiquement l'optimiseur (`btn-optimize`).

- [x] **Étape 2 : Brancher `renderIdealMixTab()` lors du clic sur l'onglet `ideal-mix` et lors des mises à jour de configuration**

Dans l'écouteur des boutons `nav-btn` :
```javascript
if (targetTab === 'ideal-mix') {
  renderIdealMixTab();
}
```
Et appeler `renderIdealMixTab()` dans `saveConfig()` ou lors de la modification des postes/consistances.

---

### Tâche 6 : Tests Globaux & Validation de Non-Régression

**Fichiers concernés :**
- `tests/test_idealmix.py`
- Tous les tests existants

- [x] **Étape 1 : Lancer l'intégralité des tests Pytest**

Exécuter : `python -m pytest -v`  
Attendu : 23 passed (19 existants + 4 nouveaux)

- [x] **Étape 2 : Vérification de syntaxe JS et vérification de l'interface**

S'assurer qu'aucun warning ni erreur de syntaxe n'est présent.
