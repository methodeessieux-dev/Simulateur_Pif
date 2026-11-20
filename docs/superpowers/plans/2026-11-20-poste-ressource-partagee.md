# Plan d'implémentation : Poste de travail en ressource partagée

> **Pour l'agent d'exécution :** SOUS-COMPÉTENCE REQUISE : Utiliser l'exécution par sous-agents (`subagent-driven-development`) pour dérouler ce plan tâche par tâche. Les étapes utilisent la syntaxe de cases à cocher (`- [ ]`) pour le suivi.

**Objectif :** Permettre d'affecter un ou plusieurs postes de travail à une même personne (`ressourcePartagee`), avec verrou d'exécution exclusif par groupe, bascule horaire vers les postes ouverts, arbitrage « priorité poste qui débloque l'aval », statistiques par ressource et prise en compte dans les solveurs de mix idéal et régime stabilisé.

**Architecture :** Ajouter l'attribut `ressourcePartagee` (normalisé `str | None`) sur les postes (SQL `frein_postes.ressource_partagee`, JSON, UI), puis séparer dans les simulateurs Python/JS l'admission physique sur `emplacements` (`WAITING_OPERATOR`) du verrou opérateur partagé piloté par segments d'ouverture (`STEP_WORK` / `CHECK_OPERATOR`). Propager le calcul de capacité cumulée par union des plages horaires du groupe dans `idealmix` et `steadystate`, et adapter le rendu Gantt/Animation aux tâches segmentées (`workSegments`).

**Stack technique :** Python 3, Flask, pyodbc/PostgreSQL, pytest, JavaScript ES6/CommonJS (Node + navigateur).

**Spécification :** [2026-11-20-poste-ressource-partagee-design.md](file:///c:/Users/L12705/Desktop/Simulateur%20Pif/docs/superpowers/specs/2026-11-20-poste-ressource-partagee-design.md)

## Contraintes globales

- **Parité stricte Python / JavaScript :** `backend/simulator.py` ↔ `js/simulator.js`, `backend/idealmix.py` ↔ `js/idealmix.js`, `backend/steadystate.py` ↔ `js/steadystate.js` doivent produire des tâches (`start`, `end`, `departure`, `workSegments`, `blocage`), `makespan` et statistiques identiques.
- **Rétrocompatibilité totale :** si tous les postes ont `ressourcePartagee = None` / `null` / `""`, les résultats existants restent strictement inchangés.
- **Normalisation :** `ressourcePartagee` est nettoyé par `.strip()` (`trim()`) ; toute chaîne vide devient `None` / `null`.
- **1 personne par groupe :** la capacité d'un groupe `G` est l'union quotidienne de ses plages `[openStart, openEnd]` multipliée par `1` (jamais par `emplacements`).
- **Tests autonomes :** les nouveaux tests unitaires utilisent leurs propres configurations locales sans dépendre du contenu courant de `config.json`.

## Points d'attention pour la revue (Review Focus)

1. **Un seul poste à `emplacements > 1` sous ressource partagée :** deux pièces peuvent occuper les deux emplacements en parallèle (`WAITING_OPERATOR`), mais une seule tâche tourne à la fois (Tâches 2 & 3).
2. **Bascule horaire sans perte de travail :** si un poste ferme avant la fin d'une opération en cours, l'opérateur est libéré à `w_end`, sert un autre poste ouvert du groupe, puis reprend le solde `remaining` à la réouverture du poste mis en pause avec `workSegments` exacts et `task.duree` conservé (Tâches 2, 3 & 5).
3. **Opérateur jamais réservé par un poste fermé :** si un poste fermé a une pièce en attente et qu'une pièce arrive sur un poste ouvert du même groupe, l'opérateur démarre immédiatement sur le poste ouvert (Tâches 2 & 3).
4. **Arbitrage déterministe à `t` égal :** priorité `unblocks_upstream > feeds_idle_downstream > poste_order_desc > (t_ready, slot_idx)` évaluée via `CHECK_OPERATOR` (priorité `2`) après tous les `FINISH_WORK`/`STEP_WORK` et `ARRIVE_AT_POSTE` du même instant `t` (Tâches 2 & 3).
5. **Goulot humain invisible par poste individuel :** deux postes à 55 % chacun partageant 1 personne doivent déclencher un goulot à 110 % (> 100 % → `isStable = False` dans `steadystate`, plafonnement dans `idealmix`) (Tâche 4).

---

### Tâche 1 : Persistance et Modèle de Configuration (`database.py`, `config.js`)

**Fichiers :**
- Modifier : `backend/database.py:125-140,223-256,318-334`
- Modifier : `js/config.js:480-520`
- Tester : `tests/test_database.py`, `tests/test_js_simulator.js`

**Interfaces :**
- Produit : champ `ressourcePartagee: str | None` dans `get_full_state()["config"]["postes"]`, colonne `frein_postes.ressource_partagee`, méthodes `ConfigManager.addPoste(nom, emplacements, openStart, openEnd, capaciteTampon, ressourcePartagee)` et `ConfigManager.updatePoste(id, nom, emplacements, openStart, openEnd, capaciteTampon, ressourcePartagee)`.

- [ ] **Étape 1 : Écrire les tests qui échouent dans `tests/test_database.py` et `tests/test_js_simulator.js`**

Dans `tests/test_database.py`, ajouter `test_poste_ressource_partagee()` :
```python
def test_poste_ressource_partagee():
    database.init_db()
    state = database.get_full_state()
    postes = state["config"]["postes"]
    assert len(postes) > 0
    original_res = postes[0].get("ressourcePartagee")
    try:
        postes[0]["ressourcePartagee"] = "  Opérateur Test  "
        database.save_config({"postes": postes, "consistances": state["config"]["consistances"]})
        reloaded = database.get_full_state()
        p0 = next(p for p in reloaded["config"]["postes"] if p["id"] == postes[0]["id"])
        assert p0.get("ressourcePartagee") == "Opérateur Test"

        postes[0]["ressourcePartagee"] = "   "
        database.save_config({"postes": postes, "consistances": state["config"]["consistances"]})
        reloaded2 = database.get_full_state()
        p0_empty = next(p for p in reloaded2["config"]["postes"] if p["id"] == postes[0]["id"])
        assert p0_empty.get("ressourcePartagee") is None
    finally:
        postes[0]["ressourcePartagee"] = original_res
        database.save_config({"postes": postes, "consistances": state["config"]["consistances"]})
```

Dans `tests/test_js_simulator.js` (dans `TEST 1`), vérifier `addPoste` et `updatePoste` avec `ressourcePartagee` (`'  Op1  '` -> `'Op1'`, `''` -> `null`).

- [ ] **Étape 2 : Exécuter les tests ciblés pour vérifier l'échec**

Commande : `pytest tests/test_database.py::test_poste_ressource_partagee -v`
Résultat attendu : FAIL (`p0.get("ressourcePartagee")` vaut `None` car non persisté).

- [ ] **Étape 3 : Mettre à jour `backend/database.py` et `js/config.js`**

- Dans `backend/database.py` :
  - Ajouter `ressource_partagee VARCHAR(100) DEFAULT NULL` dans `CREATE TABLE IF NOT EXISTS frein_postes` et `ALTER TABLE frein_postes ADD COLUMN IF NOT EXISTS ressource_partagee VARCHAR(100) DEFAULT NULL;` dans `init_db()`.
  - Dans `_write_config_to_cursor`, normaliser `raw_res = p.get("ressourcePartagee") if "ressourcePartagee" in p else p.get("ressource_partagee")` par `str(raw_res).strip() or None` (et `None` si `raw_res is None`), puis l'inclure dans l'UPSERT `frein_postes`.
  - Dans `get_full_state`, sélectionner `ressource_partagee` et retourner `"ressourcePartagee": row[6]`.
- Dans `js/config.js` :
  - Ajouter un helper `_normalizeRessource(val)` retournant `val && String(val).trim() ? String(val).trim() : null`.
  - Étendre `addPoste(..., ressourcePartagee = null)` et `updatePoste(..., ressourcePartagee)`.

- [ ] **Étape 4 : Exécuter les tests pour vérifier qu'ils passent**

Commande : `pytest tests/test_database.py -v`
Résultat attendu : PASS sur tous les tests de `test_database.py`.

- [ ] **Étape 5 : Effectuer le commit**

```powershell
git add backend/database.py js/config.js tests/test_database.py tests/test_js_simulator.js; if ($LASTEXITCODE -eq 0) { git commit -m "feat(config): persistance ressourcePartagee sur postes" }
```

---

### Tâche 2 : Moteur événementiel Python avec ressource partagée (`backend/simulator.py`)

**Fichiers :**
- Modifier : `backend/simulator.py:88-522`
- Tester : `tests/test_engines.py`

**Interfaces :**
- Consomme : `poste["ressourcePartagee"]` (optionnel, `str | None`).
- Produit :
  - Helper exporté `get_union_active_minutes(makespan: int, postes_group: list) -> int` et `compute_daily_union_minutes(postes_group: list) -> int` dans `backend/simulator.py` (réutilisable par `idealmix.py` et `steadystate.py`).
  - Tâches enrichies (si `ressourcePartagee` présent) avec `workSegments: list[list[int]]` et `ressourcePartagee: str | None`.
  - `stats["occupationByRessource"]`: `{ [groupName]: { "nom", "postes", "dureeUsinage", "capaciteMinutes", "taux" } }`.

- [ ] **Étape 1 : Écrire les tests qui échouent dans `tests/test_engines.py`**

Ajouter 5 tests autonomes dans `tests/test_engines.py` couvrant tous les points du *Review Focus* :
1. `test_shared_resource_two_postes_no_overlap` : 2 postes `p1` (`10 min`) et `p2` (`15 min`) avec `ressourcePartagee="Op1"`, 2 essieux -> aucun chevauchement temporel entre les tâches de `p1` et `p2`, `occupationByRessource["Op1"]["taux"] == 100`.
2. `test_shared_resource_single_poste_multi_slots` : 1 poste à `emplacements=2` avec `ressourcePartagee="Op1"`, 2 essieux à `t=0` (`duree=20`) -> `slotIdx` 0 et 1 occupés physiquement, mais tâche 2 démarre à `t=20` et finit à `t=40`, `makespan == 40`.
3. `test_shared_resource_different_hours_switch_and_resume` : `p1` (`06:00-06:20`), `p2` (`06:20-07:00`), `ressourcePartagee="Op1"`. Opération sur `p1` (`duree=30`) démarre à `06:00` (`360`), pause à `06:20` (`380`, `remaining=10`). À `06:20`, un essieu sur `p2` (`duree=20`) s'exécute immédiatement `[380, 400]` sans être bloqué par `p1` fermé. L'essieu sur `p1` reprend le lendemain `J2 06:00` (`1800-1810`), avec `workSegments == [[360, 380], [1800, 1810]]` et `duree == 30`.
4. `test_shared_resource_closed_poste_does_not_block_open_poste` : `p1` (`08:00-12:00`) a une pièce en attente dès `t=360` (`06:00`, fermé) ; une pièce arrive sur `p2` (`06:00-12:00`, ouvert) à `t=360` -> `p2` démarre immédiatement à `t=360` (non bloqué par `p1`).
5. `test_shared_resource_arbitration_unblocks_downstream` : à `t=10`, `Op1` devient libre ; `p1` (amont) et `p3` (aval, avec un poste `p2` `BLOCKED` en attente devant `p3` ou `p4` `IDLE` derrière `p3`) sont tous deux prêts -> l'arbitre choisit `p3` avant `p1` selon les 4 niveaux de priorité (`unblocks_upstream > feeds_idle_downstream > poste_order_desc > (t_ready, slot_idx)`).

- [ ] **Étape 2 : Exécuter les tests ciblés pour vérifier leur échec**

Commande : `pytest tests/test_engines.py -k "shared_resource" -v`
Résultat attendu : FAIL (`occupationByRessource` absent, tâches exécutées en parallèle sans verrou).

- [ ] **Étape 3 : Implémenter le support ressource partagée dans `backend/simulator.py`**

- Ajouter `compute_daily_union_minutes(postes_group: list) -> int` et `get_union_active_minutes(makespan: int, postes_group: list) -> int` par fusion d'intervalles triés `[openStart, openEnd]`.
- Ajouter helpers horaires : `_is_open_at(t, open_start, open_end)` et `_current_window_end(t, open_start, open_end)`.
- Dans `Simulator.simulate`:
  - Indexer l'ordre des postes (`poste_order[p_id] = idx`) et regrouper les postes ayant `ressourcePartagee` non nul dans `op_groups[G]`.
  - Pour un poste sans `ressourcePartagee`, conserver strictement le flux actuel (`START_WORK` -> `FINISH_WORK`).
  - Pour un poste avec `ressourcePartagee = G` :
    - L'admission sur un slot `IDLE` place le slot en état `"WAITING_OPERATOR"` et programme `CHECK_OPERATOR(G)` à `t` (priorité `2`, dédupliqué via un set `(t, G)`).
    - Sur `CHECK_OPERATOR(G)` à `t` : si `op_groups[G]["busy"]` est faux, filtrer les slots `WAITING_OPERATOR` dont le poste est ouvert à `t`. Si vide mais des slots attendent sur des postes fermés, programmer `CHECK_OPERATOR(G)` au prochain `add_active_minutes(t, 0, openStart, openEnd)`. Sinon, élire le slot maximal selon `(unblocks_upstream, feeds_idle_downstream, poste_order, -t_ready, -slot_idx)` (attention au signe pour `t_ready` et `slot_idx` : plus petit `t_ready` et plus petit `slot_idx` gagnent), passer `busy=True`, `slot["state"]="WORKING"`, calculer `seg_end = min(t + remaining, w_end)` (ou `t + remaining` si 24h/24), et pousser `STEP_WORK` (priorité `0`) à `seg_end`.
    - Sur `STEP_WORK` à `t` : ajouter `[seg_start, t]` à `task["workSegments"]`, mettre à jour `task["end"] = t`, libérer `op_groups[G]["busy"] = False`. Si `remaining_after > 0`, remettre le slot en `WAITING_OPERATOR` et programmer `CHECK_OPERATOR(G)` à `t` (pour bascule immédiate vers autre poste ouvert) et au prochain `openStart` du poste courant. Si `remaining_after == 0`, exécuter la fin d'opération standard (`FINISH_WORK` logic) et programmer `CHECK_OPERATOR(G)` à `t`.
- Dans `_compute_stats`: ajouter `ressourcePartagee` sur `occupationByPoste[pid]` et calculer `occupationByRessource` via `get_union_active_minutes`.

- [ ] **Étape 4 : Exécuter les tests pour vérifier qu'ils passent sans régression**

Commande : `pytest tests/test_engines.py -v`
Résultat attendu : tous les tests existants de `test_engines.py` (hors `test_external_arrival_waiting_outside_no_double_delai` s'il était déjà en échec préexistant, ou vérifier le delta exact) + les 5 nouveaux tests `shared_resource` PASS.

- [ ] **Étape 5 : Effectuer le commit**

```powershell
git add backend/simulator.py tests/test_engines.py; if ($LASTEXITCODE -eq 0) { git commit -m "feat(simulator): support ressource partagee et arbitrage aval en Python" }
```

---

### Tâche 3 : Parité Moteur JavaScript (`js/simulator.js`)

**Fichiers :**
- Modifier : `js/simulator.js:125-678`
- Tester : `tests/test_js_simulator.js`

**Interfaces :**
- Consomme : logique et contrat exacts de la Tâche 2.
- Produit : `computeDailyUnionMinutes(postesGroup)`, `getUnionActiveMinutes(makespan, postesGroup)` exportés avec `Simulator`, résultats bit-à-bit identiques à `backend/simulator.py`.

- [ ] **Étape 1 : Écrire les tests JS qui échouent dans `tests/test_js_simulator.js`**

Ajouter une fonction de tests dédiés (et exécutés avant le test dépendant de `config.json` ou en section indépendante afin de pouvoir vérifier tous les scénarios partagés) couvrant :
- 2 postes partageant `Op1` (pas de chevauchement + `occupationByRessource`).
- 1 poste `emplacements: 2` avec `Op1`.
- Bascule horaire + reprise `workSegments`.
- Poste fermé ne bloquant pas un poste ouvert.
- Arbitrage « débloque aval ».
- Test de parité Python ↔ JS via `child_process.execSync('python -c ...')` comparant `tasks` (`start`, `end`, `departure`, `workSegments`, `blocage`), `makespan` et `stats.occupationByRessource`.

- [ ] **Étape 2 : Exécuter les tests JS pour vérifier leur échec**

Commande : `node tests/test_js_simulator.js`
Résultat attendu : FAIL sur les nouveaux tests ressource partagée.

- [ ] **Étape 3 : Implémenter le miroir exact dans `js/simulator.js`**

- Porter `computeDailyUnionMinutes` et `getUnionActiveMinutes` (exportés via `module.exports` en environnement Node).
- Porter la gestion `opGroups`, `WAITING_OPERATOR`, `STEP_WORK`, `CHECK_OPERATOR` (adapter `MinHeap._compare` si nécessaire pour supporter priorité `2 = CHECK_OPERATOR`), la règle d'arbitrage à 4 critères et `occupationByRessource` dans `_computeStats`.

- [ ] **Étape 4 : Exécuter les tests JS pour vérifier qu'ils passent**

Commande : `node -e "const { Simulator } = require('./js/simulator'); ..."` / `node tests/test_js_simulator.js` (vérifier les nouveaux tests et la parité Python ↔ JS).

- [ ] **Étape 5 : Effectuer le commit**

```powershell
git add js/simulator.js tests/test_js_simulator.js; if ($LASTEXITCODE -eq 0) { git commit -m "feat(simulator-js): parite ressource partagee avec Python" }
```

---

### Tâche 4 : Planification Mix Idéal & Régime Stabilisé (`idealmix`, `steadystate`)

**Fichiers :**
- Modifier : `backend/idealmix.py:17-530,605-796`
- Modifier : `js/idealmix.js:54-577,640-960`
- Modifier : `backend/steadystate.py:295-384`
- Modifier : `js/steadystate.js:365-476`
- Tester : `tests/test_idealmix.py`, `tests/test_idealmix_steadystate.py`, `tests/test_js_idealmix_steadystate.js`

**Interfaces :**
- Consomme : `compute_daily_union_minutes` (`backend/simulator.py`) et `computeDailyUnionMinutes` (`js/simulator.js`).
- Produit :
  - `IdealMixPlanner.compute_shared_capacities(postes, horizon_days)` / `computeSharedCapacities(postes, horizonDays)` retournant `{ [groupName]: { nom, postesIds, postesNoms, daily_minutes, total_minutes } }`.
  - `ressourcesLoad` dans les retours `compute_ideal_mix` et `compute_steady_state_mix` (Python & JS) ; intégration au calcul `bottleneck` et aux plafonds de capacité.
  - `saturationByRessource` dans `SteadyStatePlanner.simulate_multi_day` / `simulateMultiDay`, imposant `isStable = False` si une ressource partagée dépasse `100 %`.

- [ ] **Étape 1 : Écrire les tests qui échouent dans `tests/test_idealmix.py`, `tests/test_idealmix_steadystate.py`, `tests/test_js_idealmix_steadystate.js`**

Créer des tests autonomes (avec postes locaux, sans lire `config.json`) :
- `test_ideal_mix_shared_resource_caps_total_and_flags_bottleneck` : 2 postes `p1` (`07:00-13:00` = 360 min) et `p2` (`07:00-13:00` = 360 min) avec `ressourcePartagee="OpA"`. Consistance unique avec `op1=30 min` sur `p1` et `op2=30 min` sur `p2` (total 60 min/essieu sur `OpA`). Sur 1 jour, le max théorique sans ressource partagée serait `12` essieux (360/30), mais avec `OpA` partagée il est plafonné à `<= 6` essieux (`360/60`) et `bottleneckNom` signale `OpA`.
- `test_steady_state_shared_resource_saturation_unstable` : lot quotidien donnant 60 % sur `p1` et 60 % sur `p2` (tous deux sous `OpA`) -> `saturationByRessource["OpA"]["saturationRate"] == 120` et `isStable == False`.
- Tests équivalents dans `tests/test_js_idealmix_steadystate.js` + vérification de parité Python ↔ JS.

- [ ] **Étape 2 : Exécuter les tests ciblés pour vérifier l'échec**

Commande : `pytest tests/test_idealmix.py -k "shared_resource" -v`
Résultat attendu : FAIL (`total > 6` ou `saturationByRessource` absent).

- [ ] **Étape 3 : Implémenter `idealmix` et `steadystate` en Python et JS**

- Dans `backend/idealmix.py` & `js/idealmix.js` :
  - Ajouter `compute_shared_capacities` / `computeSharedCapacities` via `compute_daily_union_minutes`.
  - Dans `compute_ideal_mix` et `compute_steady_state_mix` : ajouter les contraintes linéaires par groupe `G` dans la vérification des bornes minimales, l'estimation de `q_max` / `max_n`, le filtrage des candidats, l'évaluation du ratio goulot (si un groupe partagé a un ratio supérieur au poste le plus chargé, `bottleneckNom` prend `"{G} ({noms_postes})"` et `bottleneckPercent` prend son `%`), et retourner `ressourcesLoad`.
- Dans `backend/steadystate.py` & `js/steadystate.js` :
  - Dans `simulate_multi_day` / `simulateMultiDay` : calculer `saturationByRessource` pour chaque groupe `G` (`totalWorkTime / (dailyUnionMinutes * simDays) * 100`), l'inclure dans le retour et exiger `saturationRate <= 100` pour `isStable`.

- [ ] **Étape 4 : Exécuter les tests pour vérifier qu'ils passent**

Commande : `pytest tests/test_idealmix.py tests/test_idealmix_steadystate.py -k "shared_resource" -v`
Résultat attendu : PASS.

- [ ] **Étape 5 : Effectuer le commit**

```powershell
git add backend/idealmix.py js/idealmix.js backend/steadystate.py js/steadystate.js tests/test_idealmix.py tests/test_idealmix_steadystate.py tests/test_js_idealmix_steadystate.js; if ($LASTEXITCODE -eq 0) { git commit -m "feat(planning): contraintes et stabilite des ressources partagees (Python/JS)" }
```

---

### Tâche 5 : UI Configuration, Statistiques, Gantt et Animation

**Fichiers :**
- Modifier : `index.html:102-125`
- Modifier : `js/app.js:137-260,418-450,961-1028` (plus `_refreshRessourcesDatalist()`)
- Modifier : `js/gantt.js:138-159,392-439,475-520`
- Modifier : `js/animation.js:82-112,185-233`
- Modifier : `css/style.css` (classes légères `.poste-ressource-wrap`, `.badge-ressource`, `.anim-poste-operator`)
- Tester : `tests/test_js_animation.js`

**Interfaces :**
- Consomme : `poste.ressourcePartagee`, `task.workSegments`, `task.ressourcePartagee`, `stats.occupationByRessource`.
- Produit : saisie/édition inline des groupes avec autocomplétion `<datalist>`, affichage `occupationByRessource` dans les résultats, segments exacts dans Gantt, état « Attente opérateur » et badge opérateur actif dans l'animation.

- [ ] **Étape 1 : Écrire le test qui échoue dans `tests/test_js_animation.js`**

Ajouter un test dans `tests/test_js_animation.js` vérifiant :
- Une tâche avec `start: 0, end: 50, duree: 20, workSegments: [[0, 10], [40, 50]], ressourcePartagee: "Op1"` :
  - à `t = 20` (entre deux segments alors que le poste est ouvert) -> l'état affiché indique `Attente opérateur` (et non 100 % ou usinage actif) et la progression est `50%` (`10 / 20`).
  - à `t = 45` -> l'opérateur `"Op1"` est affiché actif sur le poste.

- [ ] **Étape 2 : Exécuter le test pour vérifier son échec**

Commande : `node tests/test_js_animation.js`
Résultat attendu : FAIL (`Attente opérateur` non géré).

- [ ] **Étape 3 : Mettre à jour `index.html`, `js/app.js`, `js/gantt.js`, `js/animation.js`, `css/style.css`**

- `index.html` : ajouter `<div class="form-group">` avec `<input type="text" id="poste-ressource" list="ressources-datalist" placeholder="Dédié">` et `<datalist id="ressources-datalist"></datalist>` dans `#add-poste-form`.
- `js/app.js` :
  - Ajouter `_refreshRessourcesDatalist()` alimentant `#ressources-datalist` à partir des valeurs non nulles de `ressourcePartagee` sur les postes.
  - Dans `_renderPostes()`, ajouter `.poste-inline-ressource` (`list="ressources-datalist"`) et un badge `.badge-ressource` si défini, avec sauvegarde `change` via `this.cfg.updatePoste(..., input.value)` puis re-render pour rafraîchir datalist et compteurs de groupe.
  - Dans `#add-poste-form` `onsubmit`, lire `#poste-ressource` et le passer à `this.cfg.addPoste(...)`.
  - Dans `_updateStatsPanel()`, si `s.occupationByRessource` a au moins 1 clé, afficher une section **« Ressources partagées »** avec barres de charge par groupe.
- `js/gantt.js` :
  - Dans `_buildRows()`, inclure `ressourcePartagee: poste.ressourcePartagee || null` et afficher `👤 <nom>` sur l'étiquette de ligne du premier slot si défini.
  - Dans `_draw()`, si `Array.isArray(task.workSegments) && task.workSegments.length > 0`, utiliser directement `task.workSegments` au lieu de `_getActiveSegments(task.start, task.end, ...)`.
  - Dans `_showTooltip()`, afficher `Personne : <ressourcePartagee>` si présent.
- `js/animation.js` :
  - Dans `_updateFrame()`, si `Array.isArray(task.workSegments) && task.workSegments.length > 0`, calculer `elapsedActive` comme la somme de `max(0, min(t, e) - s)` sur `task.workSegments`, et détecter si `t` est à l'intérieur d'un segment (`inSegment`). Si `!isBlocked && !inSegment && t < task.end`, afficher badge `⏳ Attente opérateur`. Si `inSegment && task.ressourcePartagee`, marquer le poste avec badge actif `👤 ${task.ressourcePartagee}`.
- `css/style.css` : styles sobres cohérents avec la charte existante pour `.badge-ressource` et `.anim-poste-operator`.

- [ ] **Étape 4 : Exécuter les tests et vérifier l'ensemble**

Commande : `node tests/test_js_animation.js`
Résultat attendu : PASS.

- [ ] **Étape 5 : Effectuer le commit**

```powershell
git add index.html js/app.js js/gantt.js js/animation.js css/style.css tests/test_js_animation.js; if ($LASTEXITCODE -eq 0) { git commit -m "feat(ui): configuration, stats, gantt et animation ressources partagees" }
```

---

## Auto-évaluation du plan (Self-Review)

- **Couverture de la spec :**
  - Persistance & UI config (§3) -> Tâches 1 & 5.
  - Moteur événementiel Python & JS, pause à fermeture, non-réservation par poste fermé, arbitrage 4 niveaux (§4) -> Tâches 2 & 3.
  - `occupationByRessource`, `idealmix`, `steadystate` (§5) -> Tâches 2, 3, 4 & 5.
  - `gantt.js` & `animation.js` (§6) -> Tâche 5.
- **Cohérence des noms :** `ressourcePartagee`, `ressource_partagee`, `occupationByRessource`, `saturationByRessource`, `ressourcesLoad`, `workSegments`, `compute_daily_union_minutes` / `computeDailyUnionMinutes`, `compute_shared_capacities` / `computeSharedCapacities` sont alignés entre toutes les tâches.
- **Proportionnalité :** aucune transcription superflue de corps de fonctions entiers ; chaque tâche spécifie interfaces, tests précis et invariants.
