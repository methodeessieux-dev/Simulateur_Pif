# Intégration Globale des Essieux Préchargés — Plan d'Implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Faire poursuivre chaque essieu préchargé (`preloads`) sur toutes les opérations restantes de sa consistance et l'intégrer aux statistiques globales de simulation en Python et JavaScript.

**Architecture:** Remplacer la boucle séquentielle essieu-par-essieu dans `Simulator.simulate()` par un moteur chronologique discret par événements (`FINISH_WORK`, `ARRIVE_AT_POSTE`) gérant explicitement l'état des slots (`IDLE`, `WORKING`, `BLOCKED`), le tampon amont (`buffer`) et les files d'attente bloquées (`waiting_outside`). Maintenir une parité exacte entre `backend/simulator.py` et `js/simulator.js`, et autoriser le lancement UI lorsqu'au moins un préchargement est saisi même si `essieux` est vide.

**Tech Stack:** Python 3, Flask, pytest, JavaScript (Node + navigateur).

**Spec:** [2026-11-13-preloads-simulation-globale-design.md](file:///c:/Users/L12705/Desktop/Simulateur%20AtEs/.claude/worktrees/caveman-d62a2e/docs/superpowers/specs/2026-11-13-preloads-simulation-globale-design.md)

## Global Constraints

- Parité stricte Python / JavaScript : `backend/simulator.py` et `js/simulator.js` doivent produire exactement les mêmes tâches, `start`, `end`, `departure`, `attenteTampon`, `blocage`, `blocageSegments`, `makespan` et `stats`.
- Rétrocompatibilité totale sans préchargement : lorsque `preloads` est vide (`{}`), tous les résultats existants (tampon illimité, tampon `0`, tampon fini `N`, horaires d'ouverture, `delai > 0`) doivent rester identiques.
- Simulation avec `essieux` vide : si `essieux` est vide mais `preloads` contient au moins un essieu valide, la simulation doit s'exécuter normalement.
- Statistiques globales unifiées : tous les essieux simulés (préchargés inclus) comptent dans `nbEssieux`, `avgWait`, `totalBlocage`, `avgBlocage`, `occupationByPoste` et `makespan`, tout en conservant `isPreload: true` sur leurs tâches.

## Review Focus

- **Conflit à `t = 0` entre préchargés aval et amont / lot** : les préchargés déjà plus en aval doivent passer avant les préchargés amont et avant le lot `essieux` lors des tie-breaks initiaux. (Testé dans Task 1 & Task 2)
- **Lot `essieux` vide avec `preloads` non vide** : `simulate([], postes, consistances, preloads)` doit simuler le parcours aval complet et renseigner `nbEssieux`, `makespan` et `stats`. (Testé dans Task 1, Task 2 & Task 3)
- **Préchargés multiples sur poste à tampon fini ou nul (`0`)** : pas de deadlock ni de dépassement de `capaciteTampon` ; le 1er démarre à `t = 0`, les suivants attendent leur tour (`attenteTampon = 0` si `capaciteTampon == 0`, sinon `attenteTampon > 0` en tampon). (Testé dans Task 1 & Task 2)
- **Fermeture nocturne (`openStart` / `openEnd`) sur parcours aval d'un préchargé** : les nuits ne comptent ni dans `duree`, ni dans `attenteTampon`, ni dans `blocage`. (Testé dans Task 1 & Task 2)
- **Parité Python ↔ JavaScript avec flux convergents, blocages en chaîne et `delai > 0`** : résultats bit-à-bit identiques entre `Simulator` Python et `Simulator` JS. (Testé dans Task 2)

---

### Task 1: Moteur événementiel Python et stats unifiées

**Files:**
- Modify: `backend/simulator.py:125-416`
- Test: `tests/test_engines.py`

**Interfaces:**
- Consumes: `parse_time_to_minutes`, `add_active_minutes`, `get_active_minutes_between`, `get_active_intervals_between`, `get_active_opening_minutes` dans `backend/simulator.py:8-123`
- Produces: `Simulator.simulate(self, essieux: list, postes: list, consistances: list, preloads: dict | None = None) -> dict` et `Simulator._compute_stats(self, tasks: list, postes: list, makespan: int, nb_essieux: int) -> dict` dans `backend/simulator.py`

- [ ] **Step 1: Écrire les tests échouants dans `tests/test_engines.py`**

Mettre à jour `test_simulator_with_preloads` et ajouter les tests couvrant le parcours aval complet, le `Review Focus` et les stats unifiées :

```python
def test_simulator_with_preloads():
    essieux = [
        {"id": "e1", "nom": "IS1-01", "consistanceId": "c1"},
        {"id": "e2", "nom": "IS2-01", "consistanceId": "c2"},
    ]
    preloads = {"p1": {"c1": 1}}
    res = simulator.simulate(essieux, SAMPLE_POSTES, SAMPLE_CONSISTANCES, preloads)
    assert res["makespan"] > 0
    # 1 preload c1 sur p1 poursuit sur p2 (2 tâches) + 2 essieux * 2 opérations = 6 tâches
    assert len(res["tasks"]) == 6
    preload_tasks = [t for t in res["tasks"] if t.get("isPreload")]
    assert len(preload_tasks) == 2
    assert [t["posteId"] for t in preload_tasks] == ["p1", "p2"]
    assert preload_tasks[0]["essieuxId"] == preload_tasks[1]["essieuxId"]
    assert preload_tasks[1]["start"] >= preload_tasks[0]["end"] + 5  # delai=5 sur op2
    assert res["stats"]["nbEssieux"] == 3


def test_simulator_preloads_empty_essieux():
    preloads = {"p1": {"c1": 1}}
    res = simulator.simulate([], SAMPLE_POSTES, SAMPLE_CONSISTANCES, preloads)
    assert len(res["tasks"]) == 2
    assert [t["posteId"] for t in res["tasks"]] == ["p1", "p2"]
    assert res["makespan"] == 405  # 06:00 (360) + 10 + 5 + 30
    assert res["stats"]["nbEssieux"] == 1


def test_simulator_preloads_downstream_blocking_and_priority():
    postes = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p3", "nom": "P3", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 30, "delai": 0},
                {"id": "o3", "posteId": "p3", "nom": "O3", "duree": 20, "delai": 0},
            ],
        }
    ]
    # 1 preload déjà en p2, 1 preload en p1, 1 essieu normal en p1
    preloads = {"p2": {"c1": 1}, "p1": {"c1": 1}}
    essieux = [{"id": "e1", "nom": "E1", "consistanceId": "c1"}]
    res = simulator.simulate(essieux, postes, consistances, preloads)

    p2_pre_tasks = [t for t in res["tasks"] if t["essieuxId"].startswith("preload_p2_")]
    p1_pre_tasks = [t for t in res["tasks"] if t["essieuxId"].startswith("preload_p1_")]
    e1_tasks = [t for t in res["tasks"] if t["essieuxId"] == "e1"]

    assert [t["posteId"] for t in p2_pre_tasks] == ["p2", "p3"]
    assert p2_pre_tasks[0]["start"] == 0 and p2_pre_tasks[0]["end"] == 30
    assert p2_pre_tasks[1]["start"] == 30 and p2_pre_tasks[1]["end"] == 50

    # Le preload sur p1 termine p1 à 10, bloqué jusqu'à libération de p2 à 30 (blocage=20)
    assert p1_pre_tasks[0]["end"] == 10
    assert p1_pre_tasks[0]["departure"] == 30
    assert p1_pre_tasks[0]["blocage"] == 20
    assert p1_pre_tasks[1]["start"] == 30 and p1_pre_tasks[1]["end"] == 60
    assert p1_pre_tasks[2]["start"] == 60 and p1_pre_tasks[2]["end"] == 80

    # E1 entre sur p1 à 30 après déblocage du preload de p1
    assert e1_tasks[0]["start"] == 30 and e1_tasks[0]["end"] == 40
    assert e1_tasks[0]["blocage"] == 20
    assert res["stats"]["nbEssieux"] == 3
    assert res["stats"]["totalBlocage"] == 40
    assert res["stats"]["avgBlocage"] == round(40 / 3)


def test_simulator_multiple_preloads_finite_and_zero_buffer():
    postes_zero = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    postes_buf = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 2, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 2, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 15, "delai": 0},
            ],
        }
    ]
    preloads = {"p1": {"c1": 3}}
    res_zero = simulator.simulate([], postes_zero, consistances, preloads)
    assert len(res_zero["tasks"]) == 6
    p1_zero = sorted([t for t in res_zero["tasks"] if t["posteId"] == "p1"], key=lambda t: t["start"])
    assert [t["attenteTampon"] for t in p1_zero] == [0, 0, 0]

    res_buf = simulator.simulate([], postes_buf, consistances, preloads)
    p1_buf = sorted([t for t in res_buf["tasks"] if t["posteId"] == "p1"], key=lambda t: t["start"])
    assert [t["attenteTampon"] for t in p1_buf] == [0, 10, 20]
    assert res_buf["stats"]["avgWait"] > 0


def test_simulator_preloads_night_closing_hours():
    postes = [
        {"id": "p1", "nom": "Démontage", "emplacements": 1, "capaciteTampon": 0, "openStart": "06:00", "openEnd": "21:15"},
        {"id": "p2", "nom": "Remontage", "emplacements": 1, "capaciteTampon": 0, "openStart": "06:00", "openEnd": "13:15"},
    ]
    consistances = [
        {
            "id": "c_long",
            "nom": "Long",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 15, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 480, "delai": 0},
            ],
        },
        {
            "id": "c_short",
            "nom": "Short",
            "operations": [
                {"id": "o3", "posteId": "p1", "nom": "O1", "duree": 60, "delai": 0},
                {"id": "o4", "posteId": "p2", "nom": "O2", "duree": 30, "delai": 0},
            ],
        },
    ]
    # Preload long déjà en p2 à 06:00 (prend 420 min J1 + 60 min J2 -> fin 1860)
    # Essieu normal arrive sur p1 à 840 (14:00), finit à 900, bloqué sur p1 jusqu'à 1860 -> 435 min actifs
    res = simulator.simulate(
        [{"id": "e1", "nom": "E1", "consistanceId": "c_short", "arrivalTime": 840}],
        postes,
        consistances,
        {"p2": {"c_long": 1}},
    )
    e1_p1 = next(t for t in res["tasks"] if t["essieuxId"] == "e1" and t["posteId"] == "p1")
    assert e1_p1["departure"] == 1860
    assert e1_p1["blocage"] == 435
    assert e1_p1["blocageSegments"] == [[900, 1275], [1800, 1860]]
```

- [ ] **Step 2: Lancer les tests pour vérifier l'échec**

Run: `pytest tests/test_engines.py -k "preload" -v`
Expected: FAIL (assert `len(res["tasks"]) == 6` échoue avec `5` ; `test_simulator_preloads_empty_essieux` retourne `[]`).

- [ ] **Step 3: Implémenter le moteur chronologique événementiel et les stats unifiées dans `backend/simulator.py`**

Dans `backend/simulator.py`:
- Remplacer la boucle séquentielle et `_find_earliest_acceptance_time` par un moteur à file de priorité `heapq` gérant deux types d'événements :
  - `FINISH_WORK` (priorité `0` à timestamp égal) sur `(poste_id, slot_idx)`
  - `ARRIVE_AT_POSTE` (priorité `1` à timestamp égal, puis `tier` `0` pour préchargés ordonnés aval->amont selon index de poste décroissant puis `1` pour `essieux` dans l'ordre d'entrée, puis `seq` croissant)
- Construire chaque essieu préchargé à partir de la première opération `k` sur son poste de départ (`duree > 0`, `ops[k:]` filtrées sur `poste_map`, `delai=0` sur sa 1ère op, `isPreload=True`).
- Gérer sur chaque poste `slots` (`IDLE`/`WORKING`/`BLOCKED`), `buffer` (`collections.deque`, borné par `capaciteTampon` si non `None`) et `waiting_outside` (`collections.deque` des slots `BLOCKED` en amont ou arrivées externes `op_idx == 0`).
- Gérer les fermetures de poste (`add_active_minutes`, `get_active_minutes_between`, `get_active_intervals_between`) et `delai > 0` sans retour arrière temporel (si `capaciteTampon is None`, libère slot à `t` et planifie `ARRIVE_AT_POSTE(t + delai)` ; si fini et plein à `t`, reste `BLOCKED` jusqu'à libération à `t_free`, puis libère à `t_free` et planifie `ARRIVE_AT_POSTE(t_free + delai)`).
- Dans `_compute_stats`, inclure toutes les tâches (sans filtrer `isPreload`) dans `wait_by_essieu`, `total_blocage`, `avg_blocage`, et passer `total_axles` (lot + préchargés valides) comme `nb_essieux`.

- [ ] **Step 4: Exécuter les tests Python complets**

Run: `pytest tests/test_engines.py -v`
Expected: PASS (tous les tests existants et nouveaux verts).

- [ ] **Step 5: Commit**

```bash
git add backend/simulator.py tests/test_engines.py
git commit -m "feat(simulator): integre essieux precharges dans flux et stats python"
```

---

### Task 2: Moteur événementiel JavaScript miroir et tests de parité

**Files:**
- Modify: `js/simulator.js:124-453`
- Test: `tests/test_js_simulator.js`

**Interfaces:**
- Consumes: `parseTimeToMinutes`, `addActiveMinutes`, `getActiveMinutesBetween`, `getActiveIntervalsBetween`, `getActiveOpeningMinutes` dans `js/simulator.js:15-122`
- Produces: `Simulator.simulate(essieux, postes, consistances, preloads = {})` et `Simulator._computeStats(tasks, postes, makespan, nbEssieux)` dans `js/simulator.js` (contrat strictement identique à `backend/simulator.py`)

- [ ] **Step 1: Ajouter les tests JS échouants dans `tests/test_js_simulator.js`**

Ajouter à la fin de `tests/test_js_simulator.js` (avant `ALL JS TESTS PASSED SUCCESSFULLY !`) les tests miroirs :
- `TEST 10: test_preloads_continue_downstream_and_empty_essieux` : préchargé `c1` sur `p1` continue sur `p2`, `essieux = []` simulé (`nbEssieux === 1`, `tasks.length === 2`), puis combiné avec 2 essieux (`nbEssieux === 3`, `tasks.length === 6`).
- `TEST 11: test_preloads_downstream_blocking_and_priority` : même scénario que Python `test_simulator_preloads_downstream_blocking_and_priority` (`nbEssieux === 3`, `totalBlocage === 40`, `avgBlocage === 13`, blocages `20` et `20`).
- `TEST 12: test_multiple_preloads_finite_and_zero_buffer` : 3 préchargés sur `p1` avec `capaciteTampon: 0` (`attenteTampon = [0, 0, 0]`) puis `capaciteTampon: 2` (`attenteTampon = [0, 10, 20]`).
- `TEST 13: test_preloads_night_closing_hours` : même scénario nocturne que Python (`departure === 1860`, `blocage === 435`, `blocageSegments === [[900, 1275], [1800, 1860]]`).

- [ ] **Step 2: Lancer les tests JS pour vérifier l'échec**

Run: `node tests/test_js_simulator.js`
Expected: FAIL sur `TEST 10`.

- [ ] **Step 3: Implémenter le moteur événementiel et stats unifiées dans `js/simulator.js`**

Porter exactement la logique de `backend/simulator.py` dans `js/simulator.js` (file de priorité par insertion triée ou min-heap, états `IDLE`/`WORKING`/`BLOCKED`, `buffer`, `waitingOutside`, gestion `delai` et horaires d'ouverture, `_computeStats` unifié).

- [ ] **Step 4: Lancer les tests JS et vérifier la parité Python ↔ JavaScript**

Run:
- `node tests/test_js_simulator.js`
- `node tests/test_js_idealmix_steadystate.js`
- Script one-liner `python` vs `node` comparant `makespan`, `stats`, et liste triée des tâches sur le scénario mixte avec préchargés multi-postes + lot + `capaciteTampon` + `delai > 0` + horaires d'ouverture.
Expected: PASS sur les 3 vérifications, sortie JSON Python == sortie JSON JS.

- [ ] **Step 5: Commit**

```bash
git add js/simulator.js tests/test_js_simulator.js
git commit -m "feat(simulator-js): miroir moteur evenementiel et stats precharges"
```

---

### Task 3: Autoriser le lancement UI/API quand seuls des préchargés sont saisis

**Files:**
- Modify: `js/app.js:839-875`
- Test: `tests/test_api.py`

**Interfaces:**
- Consumes: `this.preloads` dans `js/app.js`, route `/api/optimize` et `/api/simulate` dans `app.py:197-241`
- Produces: `_hasPreloads()` (ou calcul booléen) dans `js/app.js` débloquant `btn-run-opt` et `_runOptimization()` quand `this.essieux.length > 0 || hasPreloads`

- [ ] **Step 1: Écrire le test API échouant dans `tests/test_api.py`**

Ajouter `test_api_simulate_and_optimize_with_only_preloads(client)` vérifiant que `/api/simulate` et `/api/optimize` avec `essieux: []` et `preloads: {"p1": {"c1": 1}}` retournent HTTP 200 avec `makespan > 0`, `tasks` complètes sur tous les postes de `c1`, et `stats.nbEssieux == 1`.

- [ ] **Step 2: Lancer le test API pour vérifier l'échec**

Run: `pytest tests/test_api.py -k "only_preloads" -v`
Expected: Vérifie le comportement côté Flask (`app.py:229-239`) et échoue si `makespan` / `tasks` incomplets avant Task 1, ou passe après Task 1.

- [ ] **Step 3: Mettre à jour `js/app.js` pour autoriser le lancement si `preloads` > 0**

Dans `js/app.js:840-870` :
- Calculer `hasPreloads = Object.values(this.preloads || {}).some(consMap => Object.values(consMap || {}).some(n => (parseInt(n, 10) || 0) > 0))`.
- Dans `_renderSimulationTab()` : `const canRun = this.essieux.length > 0 || hasPreloads;`.
- Dans `_runOptimization()` : bloquer uniquement si `this.essieux.length === 0 && !hasPreloads`.

- [ ] **Step 4: Vérifier `test_api.py` et syntaxe JS de `js/app.js`**

Run:
- `pytest tests/test_api.py -v`
- `node --check js/app.js`
Expected: PASS sans erreur de syntaxe.

- [ ] **Step 5: Commit**

```bash
git add js/app.js tests/test_api.py
git commit -m "feat(ui): autorise simulation et optimisation avec precharges seuls"
```

---

### Task 4: Vérification globale de non-régression

**Files:**
- Verify: `tests/` (toute la suite Python et Node)

- [ ] **Step 1: Lancer toute la suite Python (hors tests DB si PostgreSQL absent, puis avec marqueur documenté)**

Run: `pytest -m "not db" -v` (ou `pytest -v` pour vérifier tous les tests unitaires, API, engines, idealmix, steadystate).
Expected: 100% PASS sur tous les tests moteurs/API/idealmix/steadystate.

- [ ] **Step 2: Lancer toute la suite JS**

Run:
- `node tests/test_js_simulator.js`
- `node tests/test_js_idealmix_steadystate.js`
Expected: PASS sur tous les tests JS.

