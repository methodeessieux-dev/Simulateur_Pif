# Spécification Technique — Intégration Globale des Essieux Préchargés en Simulation

**Date :** 2026-11-13  
**Projet :** Simulateur AtEs (LORMAFER)  
**Statut :** En attente de validation (Approche A : simulation chronologique par événements)

---

## 1. Objectif et Périmètre

Les essieux préchargés saisis en file d'attente initiale sur les postes (`preloads = { posteId: { consistanceId: nb } }`) doivent poursuivre leur parcours sur l'ensemble des opérations suivantes de leur consistance, au lieu de disparaître après la première opération sur leur poste de départ.

Ils sont pleinement intégrés à la simulation globale et à toutes les statistiques (`nbEssieux`, `avgWait`, `totalBlocage`, `avgBlocage`, `occupationByPoste`, `makespan`).

### Hors périmètre
- Aucune modification du format de persistance PostgreSQL (`essieux_preloads`) ni de la structure JSON de `preloads`.
- Aucune modification des algorithmes d'optimisation (`backend/optimizer.py`, `js/optimizer.js`) : ils s'appuient déjà sur `simulator.simulate(...)`.
- Aucun traitement spécial dans `steadystate.py` / `steadystate.js` : le mode `autoPreload` bénéficie directement du nouveau comportement du simulateur.

---

## 2. Contraintes

1. **Parité Python / JavaScript** : `backend/simulator.py` et `js/simulator.js` doivent produire exactement les mêmes tâches, dates (`start`, `end`, `departure`), blocages et statistiques.
2. **Rétrocompatibilité sans préchargement** : lorsque `preloads` est vide (`{}`), les résultats sur tous les scénarios existants (tampon illimité, tampon `0`, tampon fini `N`, horaires d'ouverture, `delai > 0`) doivent rester strictement identiques.
3. **Simulation avec `essieux` vide** : si `essieux` est vide mais que `preloads` contient au moins un essieu valide, la simulation doit s'exécuter normalement au lieu de retourner vide.

---

## 3. Approches Considérées

1. **Approche A — Simulation chronologique par événements (retenue)** :
   - Chaque essieu préchargé devient un essieu complet exécutant le suffixe `[op_k .. fin]` de sa consistance dès `t = 0`.
   - Le moteur progresse chronologiquement par événements (`FINISH_WORK`, `ARRIVE_AT_POSTE`) avec état explicite des slots (`IDLE`, `WORKING`, `BLOCKED`), du tampon amont (`buffer`) et de la file bloquée en amont (`waiting_outside`).
   - *Avantage* : respecte l'ordre FIFO réel d'arrivée sur chaque poste aval lorsque plusieurs flux (préchargés sur différents postes + lot `essieux`) convergent, sans réservation anticipée erronée.
   - *Coût* : réécriture de la boucle principale de `simulate()` en Python et en JS (~120 lignes par moteur).
2. **Approche B — Boucle séquentielle simple (écartée)** :
   - Injecter les préchargés devant `essieux` dans la boucle actuelle « un essieu jusqu'au bout avant le suivant ».
   - *Défaut* : un préchargé lent parti d'un poste amont pré-réserverait les postes aval avant un essieu du lot qui y arrive pourtant plus tôt, faussant l'ordre de passage, les attentes et les blocages.

---

## 4. Spécification du Moteur (Approche A)

### 4.1. Construction des essieux préchargés
Pour chaque poste `p` (dans l'ordre inverse des postes lors du tie-break à `t = 0`, afin que les encours déjà plus en aval soient prioritaires sur l'amont en cas de conflit initial) et chaque `(consId, nb)` de `preloads[p.id]` :
- Trouver la première opération `k` de `cons.operations` telle que `op.posteId == p.id` avec `duree > 0`.
- Construire la liste des opérations restantes valides : `ops = [op for op in cons.operations[k:] if op.posteId in poste_map]`.
- L'essieu préchargé reçoit :
  - `id = "preload_{p.id}_{consId}_{idx}"`
  - `nom = "[Attente] {cons.nom}"`
  - `arrivalTime = 0`
  - `delai = 0` sur sa première opération `op_k` (déjà présent devant le poste à `t = 0`) ; le `delai` normal s'applique à partir de `op_{k+1}`.
  - `isPreload = True` (conservé sur ses tâches pour l'affichage Gantt atténué dans `js/gantt.js`).

### 4.2. Simulation événementielle chronologique
Chaque poste maintient :
- `slots` (taille `emplacements`) : état `IDLE`, `WORKING` (tâche en cours jusqu'à `end_time`), ou `BLOCKED` (tâche terminée à `end_time`, en attente d'admission sur le poste suivant).
- `buffer` : file FIFO des essieux admis dans le stock tampon amont (`(axle, op_idx, t_arr)`), bornée par `capaciteTampon` (ou illimitée si `None`).
- `waiting_outside` : file FIFO des essieux prêts à entrer mais refusés car tous les slots sont occupés et `buffer` est plein (`len(buffer) == capaciteTampon`), qu'il s'agisse d'un slot amont `BLOCKED` ou d'une arrivée externe (`op_idx == 0`).

Règles d'exécution à l'horloge `t` :
1. **Priorité des événements à `t` égal** : `FINISH_WORK` est traité avant `ARRIVE_AT_POSTE` (une machine qui termine à `t` libère immédiatement son slot/tampon à `t`). Pour `ARRIVE_AT_POSTE` à `t = 0`, les préchargés (aval vers amont) passent avant les essieux du lot `essieux` (dans leur ordre d'entrée).
2. **Entrée sur un poste** (`ARRIVE_AT_POSTE` ou déblocage) :
   - Si un slot est `IDLE` : l'essieu démarre dessus (`start_time = add_active_minutes(t, 0, openStart, openEnd)`, `end_time = add_active_minutes(start_time, duree, openStart, openEnd)`), `attenteTampon = 0`, slot passe `WORKING`, événement `FINISH_WORK(end_time)` programmé. (Note : si le poste est fermé à `t`, le slot reste réservé dès `t` jusqu'à `end_time`, à l'identique du moteur actuel).
   - Sinon si `capaciteTampon is None` ou `len(buffer) < capaciteTampon` : l'essieu entre dans `buffer` avec `t_arr = t`.
   - Sinon : l'essieu attend dans `waiting_outside` (sur son slot amont `BLOCKED` si `op_idx > 0`, ou en attente externe si `op_idx == 0`).
3. **Fin d'usinage (`FINISH_WORK` à `t`)** :
   - Si c'est la dernière opération de l'essieu (`op_idx == len(ops) - 1`), `departure = t` et le slot devient `IDLE`.
   - Sinon, soit `next_op = ops[op_idx + 1]` sur `next_poste` avec `delai = next_op.delai` :
     - Si `delai > 0` et `next_poste` a `capaciteTampon is None` (ou de la place libre immédiate) : l'essieu libère le slot à `departure = t` et planifie `ARRIVE_AT_POSTE(t + delai)` sur `next_poste`.
     - Si `delai == 0` : tentative d'admission immédiate sur `next_poste` à `t`. Si admis, `departure = t` et le slot courant est libéré ; sinon, le slot courant passe `BLOCKED` et est ajouté à `next_poste.waiting_outside`.
     - Si `delai > 0` et `next_poste` plein : le slot courant passe `BLOCKED` dans `next_poste.waiting_outside` ; dès qu'il est admis à `t_free`, `departure = t_free` et `ARRIVE_AT_POSTE(t_free + delai)` est planifié.
4. **Libération d'un slot (`IDLE`) ou d'une place dans `buffer`** :
   - Lorsqu'un slot passe `IDLE` à `t` et `buffer` n'est pas vide : le premier essieu de `buffer` (`t_arr`) démarre sur le slot à `start_time = add_active_minutes(t, 0, openStart, openEnd)`, avec `attenteTampon = get_active_minutes_between(t_arr, start_time, openStart, openEnd)`.
   - Dès qu'un slot est `IDLE` ou `len(buffer) < capaciteTampon` (ou `None`) et que `waiting_outside` n'est pas vide : le premier en attente est admis à `t` ; s'il s'agit d'un slot amont `BLOCKED`, son `departure = t`, son `blocage` et `blocageSegments` sont calculés sur `[end, t]` pendant les heures d'ouverture du poste amont, et la libération de ce slot amont est propagée en chaîne à `t`.

### 4.3. Statistiques et UI
- `_compute_stats` intègre **toutes** les tâches (préchargés inclus) dans `avgWait`, `totalBlocage`, `avgBlocage`, `occupationByPoste` et `makespan`.
- `nbEssieux` correspond au nombre total d'essieux simulés (`essieux` + essieux préchargés valides).
- Dans `js/app.js`, `_renderSimulationTab` et `_runOptimization` autorisent le lancement lorsque `this.essieux.length > 0` **ou** qu'au moins un préchargement (`preloads`) > 0 est saisi.

---

## 5. Fichiers Impactés et Vérification

- `backend/simulator.py` : implémentation du moteur événementiel + stats unifiées.
- `js/simulator.js` : implémentation miroir exacte en JavaScript.
- `js/app.js` : autoriser simulation/optimisation si `essieux` est vide mais `preloads` non vide.
- `tests/test_engines.py` & `tests/test_js_simulator.js` : mise à jour de `test_simulator_with_preloads`, ajout de tests de poursuite aval, blocage entre préchargés et lot, stats globales et `essieux` vide avec `preloads`.
- Exécution complète de `pytest` et des tests Node (`tests/test_js_simulator.js`, `tests/test_js_idealmix_steadystate.js`) pour vérifier la non-régression et la parité Python/JS.

