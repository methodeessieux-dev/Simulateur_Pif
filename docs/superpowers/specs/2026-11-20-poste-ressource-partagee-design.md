# Spécification Technique — Poste de Travail en Ressource Partagée

**Date :** 2026-11-20  
**Projet :** Simulateur Révision Pièces Frein (LORMAFER)  
**Statut :** En attente de validation (Approche 1 : attribut `ressourcePartagee` sur poste + verrou opérateur)

---

## 1. Objectif et Périmètre

Permettre de regrouper un ou plusieurs postes de travail sous une **même ressource partagée** (une seule personne physique).

### Comportement métier attendu
- **1 personne par groupe :** plusieurs groupes indépendants peuvent exister (ex. `"Opérateur A"` sur Démontage + Peinture, `"Opérateur B"` sur Contrôle). Un seul poste (avec N emplacements) peut aussi porter une ressource partagée (1 personne pour ses N emplacements).
- **Spécialisation poste :** la personne exécute uniquement les opérations des postes de son groupe, une seule opération à la fois sur l'ensemble du groupe.
- **Horaires différents :** chaque poste conserve ses propres horaires `[openStart, openEnd]`. La personne travaille sur tout poste **ouvert** de son groupe. Si un poste ferme pendant une opération, l'opération est mise en pause à la fermeture du poste et la personne devient disponible pour les autres postes ouverts du groupe.
- **Arbitrage en direct :** lorsqu'une personne se libère et que plusieurs postes ouverts de son groupe ont une pièce prête, la priorité va au poste qui **débloque l'aval** afin de maximiser le taux de charge global de l'atelier.

### Hors périmètre
- Plusieurs personnes dans un même groupe (effectif fixe = 1 personne par groupe).
- Temps de déplacement / changement de poste (considéré nul : 0 min).
- Horaire propre à l'opérateur indépendant des postes (l'horaire effectif de la personne est l'union des plages ouvertes des postes de son groupe).
- Préemption en cours d'ouverture : une opération commencée sur un poste ouvert n'est jamais interrompue par l'arrivée d'une pièce sur un autre poste (seule la fermeture horaire du poste met l'opération en pause).

---

## 2. Contraintes Techniques

1. **Parité stricte Python / JavaScript :** `backend/simulator.py` et `js/simulator.js`, ainsi que `backend/idealmix.py` / `js/idealmix.js` et `backend/steadystate.py` / `js/steadystate.js`, doivent produire des résultats identiques à 100%.
2. **Rétrocompatibilité totale :** lorsque `ressourcePartagee` est `null` / vide sur tous les postes, les résultats (tâches, `makespan`, statistiques, mix idéal, régime stabilisé) doivent rester strictement identiques à l'existant.
3. **Persistance double :** support complet dans PostgreSQL (`frein_postes.ressource_partagee`), `config.json`, `localStorage`, et l'API `/api/state` / `/api/config`.

---

## 3. Modèle de Données et Configuration

### 3.1. Schéma Poste
Ajout d'un champ optionnel sur chaque poste :
- JSON / JS : `ressourcePartagee: string | null` (défaut `null`).
- PostgreSQL (`backend/database.py`) : colonne `ressource_partagee VARCHAR(100) DEFAULT NULL` ajoutée dans `CREATE TABLE IF NOT EXISTS frein_postes` et via `ALTER TABLE frein_postes ADD COLUMN IF NOT EXISTS ressource_partagee VARCHAR(100) DEFAULT NULL;` dans `init_db()`.

**Règle de normalisation :** toute valeur saisie est nettoyée par `.strip()` (`trim()`). Une chaîne vide devient `null`. Deux postes appartiennent à la même personne s'ils ont exactement la même chaîne non nulle.

### 3.2. Interface Utilisateur (`index.html`, `js/app.js`, `js/config.js`)
- Formulaire d'ajout de poste (`#add-poste-form`) : ajout d'un champ texte `👤 Ressource partagée` (`#poste-ressource`, placeholder `"Dédié"`, relié à `<datalist id="ressources-datalist">`).
- Liste des postes (`_renderPostes()`) : ajout d'un champ inline `.poste-inline-ressource` (également lié au `<datalist>` dynamique des groupes existants) et d'un badge visuel lorsqu'un groupe est renseigné (affichant le nom du groupe et le nombre de postes liés si > 1).
- `ConfigManager.addPoste(...)` et `ConfigManager.updatePoste(...)` (`js/config.js`) : acceptent `ressourcePartagee` en paramètre optionnel en fin de signature (rétrocompatible avec tous les appels existants).

---

## 4. Spécification du Moteur de Simulation (`simulator.py` & `simulator.js`)

### 4.1. Séparation Emplacement physique vs Opérateur partagé
- Un poste conserve ses `emplacements` (`slots`), son `buffer` amont (`capaciteTampon`), son `waiting_outside` et ses horaires `[openStart, openEnd]`.
- Les postes dédiés (`ressourcePartagee == null`) fonctionnent exactement comme aujourd'hui.
- Pour chaque groupe `G` (`ressourcePartagee` non nul), le moteur maintient un état d'opérateur :
  - `busy: bool` (`false` au départ)
  - `active_poste_id: str | null`, `active_slot_idx: int | null`
  - `waiting_slots`: liste des `(poste_id, slot_idx)` actuellement en état `WAITING_OPERATOR` dans les postes de `G`.

### 4.2. Cycle de vie d'un emplacement sur poste partagé
1. **Admission physique (`ARRIVE_AT_POSTE` ou déblocage `waiting_outside`) :**
   - Si un slot est `IDLE` : l'essieu occupe physiquement ce slot qui passe en état `WAITING_OPERATOR` (avec `t_ready = t`, `remaining = op.duree`, `t_arr_buffer`, `workSegments = []`, `task = null`).
   - Sinon l'essieu va dans `buffer` (si place libre) ou `waiting_outside`, sans changement par rapport au moteur actuel.
   - À `t`, le moteur appelle `_dispatch_operator(G, t)`.
2. **Démarrage / reprise d'un segment actif par l'opérateur (`_dispatch_operator(G, t)`) :**
   - Si `op_groups[G].busy` est vrai, ne rien faire.
   - Filtrer `waiting_slots` pour ne garder que les candidats dont le poste est **ouvert à `t`** (`is_open_at(t, p.openStart, p.openEnd)`).
   - **Si aucun candidat ouvert à `t` :**
     - Si `waiting_slots` contient des slots sur des postes actuellement fermés, calculer `t_next = min(next_open_time(p, t))` et planifier un événement `CHECK_OPERATOR(G)` à `t_next` (si non déjà planifié pour ce temps). L'opérateur reste libre jusqu'à `t_next` et pourra servir immédiatement tout autre poste du groupe qui ouvrirait ou recevrait une pièce entre-temps.
   - **Si au moins un candidat ouvert à `t` :**
     - Sélectionner le meilleur candidat selon la règle d'arbitrage (§ 4.3).
     - Passer `op_groups[G].busy = True` et le slot en `WORKING`.
     - Si `slot.task is None` (premier démarrage de l'opération) : créer l'objet `task` avec `start = t` et `attenteTampon = get_active_minutes_between(t_arr_buffer, t, p.openStart, p.openEnd)` (si venu du buffer, sinon `0`).
     - Calculer la fin de la fenêtre d'ouverture courante du poste : `w_end = current_window_end(t, p.openStart, p.openEnd)`.
     - Si `remaining <= w_end - t` (ou poste 24h/24) :
       - `seg_end = t + remaining`, `remaining_after = 0`, événement `STEP_WORK` à `seg_end` avec `finishes_op = True`.
     - Sinon (le poste ferme avant la fin de l'opération) :
       - `seg_end = w_end`, `remaining_after = remaining - (w_end - t)`, événement `STEP_WORK` à `seg_end` avec `finishes_op = False`.
3. **Fin de segment (`STEP_WORK` à `t`) :**
   - Ajouter le segment `[seg_start, t]` à `task.workSegments` et mettre à jour `task.end = t`.
   - Libérer l'opérateur (`op_groups[G].busy = False`).
   - Si `finishes_op == True` (`remaining == 0`) :
     - Déclencher exactement la même logique de fin d'opération que `FINISH_WORK` actuel (passage vers poste aval, gestion blocage / `BLOCKED`, `on_slot_freed`).
   - Si `finishes_op == False` (`remaining > 0`, fermeture horaire du poste) :
     - Le slot repasse en `WAITING_OPERATOR` avec `remaining = remaining_after` et `t_ready = t` (il garde son `task` en cours).
     - Appeler `_dispatch_operator(G, t)` pour que l'opérateur bascule immédiatement sur un autre poste encore ouvert du groupe s'il y a du travail, et programmer le réveil au prochain horaire d'ouverture du poste mis en pause.

*Note sur `attente` lors de la pause nocturne / changement de poste :* `task.duree` reste strictement égal à la durée opératoire (`op.duree = sum(seg_end - seg_start)`). `task.attenteTampon` (et `task.attente`) continue de mesurer l'attente en tampon avant prise en charge initiale sur le slot (compatible avec les stats existantes).

### 4.3. Règle d'arbitrage à l'instant `t` (« priorité poste qui débloque aval »)
Parmi tous les candidats `(p_st, slot_idx)` actuellement ouverts à `t` dans le groupe `G`, choisir le maximum lexicographique selon le quadruplet :
1. **`unblocks_upstream` (`1` ou `0`) :** `1` si `p_st.waiting_outside` contient au moins un essieu provenant d'un slot amont actuellement `BLOCKED` (`prev_poste_id is not None`), sinon `0`. *(Débloquer immédiatement une machine amont bloquée libère sa capacité.)*
2. **`feeds_idle_downstream` (`1` ou `0`) :** `1` si l'opération suivante de l'essieu (`op_idx + 1`) existe et cible un poste aval qui a actuellement au moins un slot `IDLE` et un `buffer` vide (ou `waiting_slots` vide), sinon `0`. *(Éviter la famine d'un poste aval disponible augmente la charge globale.)*
3. **`poste_order` (entier décroissant -> index du poste dans `postes`) :** à besoin égal, privilégier le poste le plus en aval dans la gamme (`p_index` le plus élevé) pour évacuer l'encours vers la sortie et prévenir la congestion aval.
4. **Tie-break FIFO :** `t_ready` le plus ancien (plus petit), puis `slot_idx` le plus petit.

### 4.4. Priorité des événements à `t` égal
Ordre dans la file de priorité à timestamp `t` identique :
`0 = FINISH_WORK / STEP_WORK` → `1 = ARRIVE_AT_POSTE` → `2 = CHECK_OPERATOR`.  
Ainsi, à `t` donné, toutes les fins d'opérations et arrivées à `t` sont d'abord enregistrées avant le réveil différé d'opérateur. De plus, lorsqu'un `STEP_WORK` libère l'opérateur à `t`, il peut dépiler `waiting_slots` à `t` immédiatement après traitement ou via `CHECK_OPERATOR` à `t` (de préférence après que les `FINISH_WORK` à `t` aient libéré d'éventuels slots aval, en déclenchant `_dispatch_operator` via un `CHECK_OPERATOR` de priorité `2` à `t` pour une vision exacte de l'état à `t` !).  
*Point clé :* déclencher `_dispatch_operator` via un événement `(t, prio=2, "CHECK_OPERATOR", G)` (dédupliqué si déjà présent pour `(t, G)`) garantit que si deux opérations (ou une arrivée à `t` et une fin à `t`) arrivent exactement à la même minute `t`, l'arbitre voit **tous** les candidats prêts à `t` avant de choisir.

---

## 5. Statistiques, Capacités et Planification

### 5.1. Statistiques de simulation (`_compute_stats`)
- `occupationByPoste` et `totalOccupation` conservent exactement leur calcul actuel (permettant de comparer la charge par machine/poste). Chaque entrée de `occupationByPoste` inclut en plus `ressourcePartagee: p.ressourcePartagee || null`.
- Ajout de `stats.occupationByRessource` (dictionnaire indexé par nom de groupe `G`, vide `{}` si aucun poste n'a de ressource partagée) :
  - `nom`: `G`
  - `postes`: liste des noms des postes du groupe
  - `dureeUsinage`: somme des `duree` des tâches effectuées sur les postes de `G`
  - `capaciteMinutes`: minutes actives comprises dans `[0, makespan]` sur **l'union quotidienne** des plages `[openStart, openEnd]` des postes de `G` (multipliée par `1` personne, jamais par `emplacements`).
  - `taux`: `round((dureeUsinage / capaciteMinutes) * 100)` si `capaciteMinutes > 0` else `0`.
- UI (`js/app.js` `_updateStatsPanel`) : si `occupationByRessource` est non vide, afficher sous `occupationByPoste` une sous-section dédiée **« Ressources partagées »** avec barre de charge et taux d'occupation réel de chaque personne.

### 5.2. Mix Idéal (`backend/idealmix.py` & `js/idealmix.js`)
- Nouvelle méthode utilitaire `compute_shared_capacities(postes, horizon_days)` calculant pour chaque groupe `G` :
  - L'union quotidienne des intervalles `[openStart, openEnd]` des postes du groupe (ex. `[07:00-13:15]` ∪ `[08:00-15:00]` = `07:00-15:00` = `480 min/j`).
  - `total_minutes = union_daily_minutes * horizon_days`.
- Prise en compte dans les solveurs (`solve` et `solve_steady_state`) :
  - Vérification des bornes linéaires et des candidats : la somme des charges des postes du groupe `G` (`sum(q_c * load[c][pid] for pid in G)`) doit être `<= shared_caps[G]["total_minutes"]`.
  - Calcul de `bottleneck` et des ratios : le ratio de charge d'un groupe partagé (`used_G / cap_G`) participe à la détection du goulot et à l'affichage des charges (`ressourcesLoad` ajouté au retour, rétrocompatible). Si une ressource partagée est plus chargée que tous les postes individuels, elle est signalée comme goulot (ex. `"Opérateur A (Poste 1 + Poste 2)"`).

### 5.3. Régime Stabilisé (`backend/steadystate.py` & `js/steadystate.js`)
- `simulate_multi_day` : appelle déjà `simulator.simulate(...)` ; hérite automatiquement des contraintes d'opérateur partagé.
- Calcul de stabilité (`isStable`) : ajout de `saturationByRessource` sur la base de `union_daily_minutes(G) * sim_days`. Si une ressource partagée dépasse `100%` de saturation, `isStable = False`.

### 5.4. Optimiseur (`backend/optimizer.py` & `js/optimizer.js`)
- Appelle `simulator.simulate(...)` directement : aucune modification algorithmique requise.

---

## 6. Visualisation (`js/gantt.js` & `js/animation.js`)

- **`js/gantt.js` :**
  - Si `task.workSegments` est présent et non vide, dessiner les barres d'usinage directement à partir de `task.workSegments` (au lieu de découper `[task.start, task.end]` sur `[openStart, openEnd]`), afin de refléter exactement les pauses lorsqu'une personne bascule vers un autre poste à la fermeture horaire.
  - Afficher l'étiquette groupe sur le libellé de ligne du poste si `ressourcePartagee` est défini (ex. badge discret `👤 G`) et dans l'infobulle de la tâche.
- **`js/animation.js` :**
  - Pour un poste avec `ressourcePartagee`, si l'heure courante `t` est avant `task.workSegments[0][0]` (ou entre deux segments alors que la pièce est sur le slot), afficher l'état visuel « Attente opérateur » (au lieu de laisser croire que l'usinage tourne). Afficher un badge `👤 G` sur le poste où la personne est active à l'instant `t`.

---

## 7. Plan de Vérification

- **Tests Python (`pytest`) :**
  - Migration SQLite/PostgreSQL mockée (`tests/test_database.py`, `tests/test_api.py`) : sauvegarde/lecture de `ressourcePartagee`.
  - Moteur (`tests/test_engines.py`) :
    - 1 personne partagée entre 2 postes (aucun chevauchement temporel des tâches du groupe).
    - 1 poste à 2 emplacements avec 1 ressource partagée (2 pièces peuvent poser sur les emplacements, 1 seule usinée à la fois).
    - Horaires différents avec bascule à la fermeture : poste A ferme pendant opération, personne continue sur poste B ouvert, puis reprend poste A à la réouverture.
    - Arbitrage « débloque aval » : lorsque A et B attendent la personne, choix du poste qui débloque l'amont `BLOCKED` / alimente l'aval `IDLE` / plus en aval.
    - Rétrocompatibilité : `ressourcePartagee = null` donne des résultats inchangés.
  - Mix idéal & Steady-state (`tests/test_idealmix.py`, `tests/test_idealmix_steadystate.py`) : plafond et goulot dictés par la ressource partagée.
- **Tests JS (Node) :**
  - `tests/test_js_simulator.js`, `tests/test_js_idealmix_steadystate.js`, `tests/test_js_animation.js` : tests de parité exacte Python vs JS sur tous les nouveaux scénarios partagés.
