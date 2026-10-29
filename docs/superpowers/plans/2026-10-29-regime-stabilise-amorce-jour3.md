# Plan d'implémentation : Régime Stabilisé Amorcé & Saturation Goulot (Jour 3)

> **Pour l'agent d'exécution :** SOUS-COMPÉTENCE REQUISE : Utiliser l'exécution par sous-agents (`subagent-driven-development`) pour dérouler ce plan tâche par tâche. Les étapes utilisent la syntaxe de cases à cocher (`- [ ]`) pour le suivi.

**Objectif :** Supprimer le bridage artificiel à froid pour dimensionner le lot quotidien à pleine capacité du goulot (~28-30 essieux/jour avec saturation $\ge 90\%$), et afficher sur le Gantt du cycle quotidien une journée type en régime permanent (Jour 3) active dès 06:00 sur tous les postes.

**Architecture :** Calibrage du mix en régime multi-jours amorcé via `SteadyStatePlanner.simulate_multi_day` (3 jours), et extraction/normalisation de la tranche temporelle Jour 3 pour le rendu du Gantt de cycle, avec miroir 100% autonome JavaScript et recompilation de l'exécutable.

**Stack technique :** Python 3.14 (Flask, Pytest, PyInstaller), JavaScript ES6 vanilla, HTML5/CSS3.

**Spécification :** `docs/superpowers/specs/2026-10-29-mix-ideal-regime-stabilise-design.md`

## Contraintes globales

- Saturation réelle du goulot : Le taux de charge du poste goulot (ex: Reprofilage) en mode non contraint doit dépasser 90% (contre 55% auparavant).
- Continuité visuelle du flux : Le Gantt du cycle quotidien ne doit plus être une diagonale vide démarrant à froid : les postes aval doivent présenter des barres actives dès 06:00 grâce aux encours de la veille.
- Double implémentation standard LORMAFER : Parité exacte entre Python et JavaScript autonome dans le navigateur.
- Exécutable autonome : Recompilation finale de `simulateur_ates.exe` via PyInstaller.

## Points d'attention pour la revue (Review Focus)

1. **Absence de débordement de tampons en continu :** Le dimensionnement accru à ~28 essieux ne doit pas faire déborder les tampons amont (tampon grenailleuse = 4 places).
2. **Normalisation temporelle du Jour 3 :** Les tâches du Jour 3 doivent être calées sur la fenêtre horaire journalière $[0, 1440[$ min (avec $t=0$ correspondant à 06:00 du matin).
3. **Maintien des tests existants :** Les 41 tests Pytest et les 10 tests JS doivent rester au vert.
4. **Fluidité du recalcul JS :** La validation par simulation multi-jours dans le navigateur doit s'exécuter en moins de 50 ms.
5. **Intégrité de l'exécutable :** `dist/simulateur_ates.exe` et la racine `simulateur_ates.exe` doivent être recompilés sans erreur.

---

### Tâche 1 : Backend - Calibrage du Lot en Flux Continu Amorcé (`backend/idealmix.py`)

**Fichiers :**
- Modifier : `backend/idealmix.py`
- Modifier : `tests/test_idealmix_steadystate.py`

**Interfaces :**
- Modifie : `IdealMixPlanner.compute_steady_state_mix`
- Remplace le filtre de faisabilité sur lot unique à froid (`ms <= arrival + 1440`) par la validation de stabilité en flux continu multi-jours amorcé (`simulate_multi_day(cand, 24, postes, consistances, sim_days=3)`).
- Produit un taux de charge au goulot $\ge 90\%$ et un volume $N \ge 24$ essieux/jour sur la configuration atelier par défaut.

- [ ] **Étape 1 : Écrire les tests unitaires pour le calibrage de saturation en flux continu**
Dans `tests/test_idealmix_steadystate.py` :
  - `test_steady_state_mix_achieves_high_bottleneck_saturation` : Vérifie que sur la configuration `config.json` réelle, le lot calculé sans contraintes atteint un volume $N \ge 24$ essieux/jour et une charge du poste goulot $\ge 90\%$.

- [ ] **Étape 2 : Exécuter le test pour vérifier son échec**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -k "high_bottleneck" -v`
Résultat attendu : FAIL (volume à 16 essieux et Reprofilage à 55.2%).

- [ ] **Étape 3 : Mettre à niveau `compute_steady_state_mix` dans `backend/idealmix.py`**
  - Permettre l'exploration des candidats jusqu'à saturation des capacités 24h (q1, q2 jusqu'aux limites de capacité goulot).
  - Remplacer le test sur lot unique isolé par l'évaluation en flux multi-jours amorcé (via `simulate_multi_day` sur 3 jours).
  - Retenir le candidat qui maximise la charge globale de toutes les opérations tout en garantissant la stabilité du flux (`isStable == True`).

- [ ] **Étape 4 : Exécuter les tests pour vérifier qu'ils passent**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -v`
Résultat attendu : PASS.

- [ ] **Étape 5 : Effectuer le commit**
```bash
git add backend/idealmix.py tests/test_idealmix_steadystate.py
git commit -m "feat(backend): calibrage du mix en regime permanent amorce avec goulot sature >= 90%"
```

---

### Tâche 2 : Backend - Extraction du Cycle Quotidien Stabilisé (Jour 3) (`backend/steadystate.py`)

**Fichiers :**
- Modifier : `backend/steadystate.py`
- Tester : `tests/test_idealmix_steadystate.py`

**Interfaces :**
- Modifie : `SteadyStatePlanner.calculate_ideal_hours`
- Ajoute la capacité d'extraire la tranche de tâches correspondant au Jour 3 (régime permanent) normalisée de 06:00 à 06:00 le lendemain, avec encours aval actifs dès 06:00.

- [ ] **Étape 1 : Écrire le test unitaire pour l'extraction du cycle en régime permanent**
Dans `tests/test_idealmix_steadystate.py` :
  - `test_steady_state_cycle_gantt_has_immediate_downstream_activity` : Vérifie que les tâches du cycle quotidien en régime permanent contiennent des opérations actives dès le début de vacation (06:00) sur les postes aval.

- [ ] **Étape 2 : Exécuter le test pour vérifier son échec**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -k "immediate_downstream" -v`
Résultat attendu : FAIL.

- [ ] **Étape 3 : Implémenter l'extraction de la journée stabilisée dans `backend/steadystate.py`**
  - Dans `calculate_ideal_hours`, simuler 3 jours d'arrivées récurrentes (ou récupérer la simulation multi-jours).
  - Filtrer et normaliser les tâches tombant dans la fenêtre du Jour 3 ($t \in [2 \times 1440, 3 \times 1440[$ décalée de l'heure d'ouverture).
  - Renvoyer ces tâches pour le Gantt du cycle quotidien idéal.

- [ ] **Étape 4 : Exécuter les tests pour vérifier qu'ils passent**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -v`
Résultat attendu : PASS.

- [ ] **Étape 5 : Effectuer le commit**
```bash
git add backend/steadystate.py tests/test_idealmix_steadystate.py
git commit -m "feat(backend): extraction du gantt de cycle quotidien en regime permanent jour 3"
```

---

### Tâche 3 : Frontend JS Miroir (Mode A 100% Autonome) (`js/idealmix.js` & `js/steadystate.js`)

**Fichiers :**
- Modifier : `js/idealmix.js`
- Modifier : `js/steadystate.js`
- Tester : `tests/test_js_idealmix_steadystate.js`

**Interfaces :**
- `IdealMixOptimizer.computeSteadyStateMix` : calibration du lot en flux continu amorcé.
- `SteadyStatePlanner.calculateIdealHours` : extraction des tâches Jour 3 stabilisées pour le Gantt du cycle.

- [ ] **Étape 1 : Mettre à niveau `js/idealmix.js` et `js/steadystate.js`**
  - Dans `js/idealmix.js` : ajuster `computeSteadyStateMix` pour tester la stabilité sur flux continu 3 jours et autoriser la saturation du goulot jusqu'à 95-100%.
  - Dans `js/steadystate.js` : adapter l'extraction des tâches du Gantt pour afficher le Jour 3 en régime établi.

- [ ] **Étape 2 : Mettre à jour et exécuter la suite de tests Node.js**
Commande : `node tests/test_js_idealmix_steadystate.js`
Résultat attendu : 100% PASS (taux goulot >= 90%, activités aval dès 06:00, syntaxe validée).

- [ ] **Étape 3 : Effectuer le commit**
```bash
git add js/idealmix.js js/steadystate.js tests/test_js_idealmix_steadystate.js
git commit -m "feat(js): calibrage du mix et rendu du gantt jour 3 en regime permanent autonome"
```

---

### Tâche 4 : Recompilation de l'Exécutable Autonome & Validation Globale

**Fichiers :**
- Modifier : `simulateur_ates.exe` et `dist/simulateur_ates.exe`

- [ ] **Étape 1 : Exécuter la suite complète de tests Pytest**
Commande : `python -m pytest tests/ -v`
Résultat attendu : 100% PASS.

- [ ] **Étape 2 : Recompiler l'exécutable autonome avec PyInstaller**
Commande : `python -m PyInstaller simulateur_ates.spec --noconfirm`
Copie du livrable mis à jour vers la racine `simulateur_ates.exe`.

- [ ] **Étape 3 : Effectuer le commit final de validation**
```bash
git status
```
