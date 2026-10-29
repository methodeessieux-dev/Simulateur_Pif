# Plan d'implémentation : Mix Idéal en Régime Stabilisé (Lot Quotidien 24h)

> **Pour l'agent d'exécution :** SOUS-COMPÉTENCE REQUISE : Utiliser l'exécution par sous-agents (`subagent-driven-development`) pour dérouler ce plan tâche par tâche. Les étapes utilisent la syntaxe de cases à cocher (`- [ ]`) pour le suivi.

**Objectif :** Dimensionner automatiquement la taille et le mix du lot quotidien d'essieux arrivant chaque matin sur une rotation de 24h, maximisant le taux de charge sur chaque opération sans bloquer les tampons, lisser le flux via un séquencement Heijunka, et valider la stabilité en régime permanent sur 5 jours.

**Architecture :** Double implémentation standardisée LORMAFER (Mode A : 100% autonome dans le navigateur en JavaScript, Mode B : solveur et simulation en Python Flask). Solveur hybride combinant programmation linéaire entière pour le mix optimal de charge globale et calibrage rapide par simulation événementielle pour la faisabilité physique des tampons.

**Stack technique :** Python 3.14 (Flask, Pytest), JavaScript ES6+ vanilla (DOM natif, Canvas/Gantt sans framework), HTML5/CSS3 (Charte LORMAFER).

**Spécification :** `docs/superpowers/specs/2026-10-29-mix-ideal-regime-stabilise-design.md`

## Contraintes globales

- Mode A : Aucun appel réseau obligatoire ; calcul 100% disponible dans le navigateur via `js/idealmix.js`.
- Mode B : Route API `POST /api/idealmix/steadystate` disponible dans `app.py` et motorisée par `backend/idealmix.py`.
- Stabilité 24h : La somme du temps de traitement sur chaque poste ne doit pas dépasser sa capacité d'ouverture quotidienne.
- Protection des tampons : Les essieux IS2 doivent être espacés régulièrement par entrelacement Bresenham pour éviter de saturer le tampon de la grenailleuse (capacité 4).
- Stabilité 5 jours : Le critère d'évaluation vérifie la conservation de flux ($\text{Sorties}_J = N$ pour $J \ge 2$) sans coupure artificielle à 7200 min.

## Points d'attention pour la revue (Review Focus)

1. **Saturation de postes spécialisés :** En l'absence de contrainte imposée, le solveur doit obligatoirement inclure des essieux IS2 pour faire monter la charge des postes spécifiques (Grenaillage, Décalage, etc.).
2. **Respect des limites tampons et décalages horaires :** La taille $N$ du lot quotidien doit être bornée par la simulation événementielle pour ne pas bloquer les postes dont les horaires ferment plus tôt (Remontage à 13:15).
3. **Maintien de l'entrelacement Heijunka :** Aucun algorithme NEH global ne doit réordonner le lot de manière à regrouper les IS2 entre eux.
4. **Transition fluide entre onglets :** Le clic sur `▶️ Simuler en Régime Stabilisé (5 Jours)` dans l'onglet Mix Idéal doit pré-remplir l'onglet Régime Stabilisé et basculer automatiquement la vue vers l'onglet 4.
5. **Pré-remplissage depuis l'onglet Régime Stabilisé :** Le bouton `🎯 Calculer le Lot Idéal` dans l'onglet Régime Stabilisé doit injecter immédiatement le lot optimal calculé sans quitter la vue.

---

### Tâche 1 : Moteur de calcul Backend (MILP de saturation totale + Calibrage Simulation dans `backend/idealmix.py`)

**Fichiers :**
- Modifier : `backend/idealmix.py`
- Créer : `tests/test_idealmix_steadystate.py`

**Interfaces :**
- Produit : `IdealMixPlanner.compute_steady_state_mix(self, consistances: list, postes: list, constraints: dict | None = None, target_ratios: dict | None = None, batch_arrival_time: str = "06:00") -> dict`
- Retourne un dictionnaire :
  `{"success": True, "total": N, "mix": {cid: qty}, "rates": {pid: percent}, "averageLoad": float, "bottleneckPosteId": str, "sequence": list, "stable": bool}`

- [ ] **Étape 1 : Écrire les tests unitaires pour le solveur de régime stabilisé**
Dans `tests/test_idealmix_steadystate.py`, tester :
  - `test_steady_state_mix_unconstrained_maximizes_all_operations` : Vérifie que le mix calculé sur 24h sans contrainte contient à la fois IS1 et IS2 pour activer la grenailleuse.
  - `test_steady_state_mix_respects_24h_capacity` : Vérifie que pour tous les postes, le temps consommé par le lot quotidien reste inférieur ou égal à la capacité d'ouverture 24h.
  - `test_steady_state_mix_with_target_ratios` : Vérifie qu'avec un ratio imposé (ex: 50% IS1, 50% IS2), les proportions sont respectées.
  - `test_steady_state_mix_respects_buffer_limits` : Vérifie que la taille $N$ issue du calibrage par simulation ne provoque aucun blocage d'encours infini.

- [ ] **Étape 2 : Exécuter le test pour vérifier son échec**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -v`
Résultat attendu : FAIL (AttributeError: 'IdealMixPlanner' object has no attribute 'compute_steady_state_mix').

- [ ] **Étape 3 : Implémenter `compute_steady_state_mix` dans `backend/idealmix.py`**
  - Calcul des capacités 24h par poste : $(\text{openEnd} - \text{openStart}) \times \text{emplacements}$.
  - Résolution MILP ou recherche de Pareto maximisant $\sum_{p} \frac{\text{TempsUtilisé}_p}{\text{Capacité}_{24h, p}}$ sous contraintes de capacités 24h et quotas min/max / ratios.
  - Boucle de validation/calibrage par simulation avec `simulator.simulate` pour déceler d'éventuels engorgements dus aux tampons finis et aux horaires asynchrones, ajustant $N$ au maximum physiquement absorbable.

- [ ] **Étape 4 : Exécuter les tests pour vérifier qu'ils passent**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -v`
Résultat attendu : PASS.

- [ ] **Étape 5 : Effectuer le commit**
```bash
git add backend/idealmix.py tests/test_idealmix_steadystate.py
git commit -m "feat(backend): solveur de mix ideal en regime stabilise avec saturation globale"
```

---

### Tâche 2 : Séquencement Heijunka (Espacement Régulier) & Diagnostic de Stabilité 5 Jours

**Fichiers :**
- Modifier : `backend/idealmix.py`
- Modifier : `backend/steadystate.py`
- Tester : `tests/test_idealmix_steadystate.py`

**Interfaces :**
- Produit : `IdealMixPlanner.build_heijunka_sequence(self, mix: dict, consistances: list, postes: list) -> list`
- Modifie : `SteadyStatePlanner.simulate_multi_day(...)` pour valider la stabilité de flux continu ($\text{Sorties}_J = N$ pour $J \ge 2$) et éliminer les faux positifs d'instabilité liés à $t > 7200$.

- [ ] **Étape 1 : Écrire les tests unitaires pour l'entrelacement Heijunka et la stabilité 5 jours**
Dans `tests/test_idealmix_steadystate.py` :
  - `test_heijunka_interleaving_spaces_is2` : Vérifie que les essieux IS2 ne sont jamais consécutifs lorsque le ratio le permet (espacement régulier de type Bresenham).
  - `test_simulate_multi_day_continuous_pipeline_stability` : Vérifie qu'un lot quotidien équilibré sur 5 jours est bien marqué comme STABLE même si les tâches du jour 5 se terminent naturellement après 7200 min.

- [ ] **Étape 2 : Exécuter le test pour vérifier son échec**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -k "heijunka or stability" -v`
Résultat attendu : FAIL.

- [ ] **Étape 3 : Implémenter l'algorithme Heijunka et mettre à niveau `simulate_multi_day`**
  - Dans `backend/idealmix.py` : implémenter `build_heijunka_sequence` avec l'algorithme de Bresenham / Golden-Ratio garantissant un espacement uniforme des types de révisions.
  - Dans `backend/steadystate.py` : refactoriser la boucle de diagnostic dans `simulate_multi_day` pour évaluer la stabilité sur la base du débit permanent ($J \ge 2$) et de la finitude de l'encours résiduel journalier.

- [ ] **Étape 4 : Exécuter les tests pour vérifier qu'ils passent**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -v`
Résultat attendu : PASS.

- [ ] **Étape 5 : Effectuer le commit**
```bash
git add backend/idealmix.py backend/steadystate.py tests/test_idealmix_steadystate.py
git commit -m "feat(backend): sequencement heijunka et critere de stabilite 5 jours en flux continu"
```

---

### Tâche 3 : Route API REST Flask (`POST /api/idealmix/steadystate`)

**Fichiers :**
- Modifier : `app.py`
- Tester : `tests/test_idealmix_steadystate.py`

**Interfaces :**
- Route : `POST /api/idealmix/steadystate`
- Payload JSON : `{"consistances": [...], "postes": [...], "constraints": {...}, "targetRatios": {...}, "batchArrivalTime": "06:00"}`
- Réponse JSON : `{"success": true, "total": N, "mix": {...}, "rates": {...}, "averageLoad": float, "bottleneckPosteId": str, "sequence": [...], "stable": true}`

- [ ] **Étape 1 : Écrire le test d'intégration de la route API**
Dans `tests/test_idealmix_steadystate.py` :
  - `test_api_steady_state_mix_endpoint` : Teste le client Flask de test sur `POST /api/idealmix/steadystate` avec un payload valide et vérifie les codes HTTP 200, la présence de `total`, `mix`, `rates` et `sequence`.

- [ ] **Étape 2 : Exécuter le test pour vérifier son échec**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -k "test_api_steady_state_mix_endpoint" -v`
Résultat attendu : FAIL (404 Not Found).

- [ ] **Étape 3 : Implémenter la route dans `app.py`**
Ajouter `@app.route("/api/idealmix/steadystate", methods=["POST"])` appelant `IdealMixPlanner.compute_steady_state_mix`.

- [ ] **Étape 4 : Exécuter le test pour vérifier qu'il passe**
Commande : `python -m pytest tests/test_idealmix_steadystate.py -k "test_api_steady_state_mix_endpoint" -v`
Résultat attendu : PASS.

- [ ] **Étape 5 : Effectuer le commit**
```bash
git add app.py tests/test_idealmix_steadystate.py
git commit -m "feat(api): route POST /api/idealmix/steadystate"
```

---

### Tâche 4 : Implémentation Frontend JS miroir (Mode A 100% Autonome dans le Navigateur)

**Fichiers :**
- Modifier : `js/idealmix.js`
- Modifier : `js/steadystate.js`

**Interfaces :**
- Produit dans `js/idealmix.js` :
  - `computeSteadyStateMix(consistances, postes, constraints, targetRatios, batchArrivalTime)`
  - `buildHeijunkaSequence(mix, consistances, postes)`
- Produit dans `js/steadystate.js` :
  - Refonte du diagnostic de stabilité dans `simulateMultiDay` (même logique de flux continu que la Tâche 2).

- [ ] **Étape 1 : Implémenter `computeSteadyStateMix` et `buildHeijunkaSequence` dans `js/idealmix.js`**
Porter l'algorithme hybride MILP + validation simulation et l'entrelacement Bresenham en JavaScript vanilla strict sans dépendance externe.

- [ ] **Étape 2 : Mettre à niveau `simulateMultiDay` dans `js/steadystate.js`**
Remplacer le critère `ends_after_period = any(t.end > 7200)` par la vérification de flux continu stabilisé ($\text{Sorties}_J = N$ pour $J \ge 2$).

- [ ] **Étape 3 : Effectuer le commit**
```bash
git add js/idealmix.js js/steadystate.js
git commit -m "feat(js): solveur miroir de mix ideal en regime stabilise et sequencement heijunka"
```

---

### Tâche 5 : Interface Utilisateur (IHM) & Câblage Événementiel

**Fichiers :**
- Modifier : `index.html`
- Modifier : `js/idealmix.js`
- Modifier : `js/steadystate.js`
- Modifier : `js/app.js`

**Interfaces :**
- IHM `tab-ideal-mix` :
  - Sélecteur de mode à 2 options : `🏭 Horizon Fixé (Atelier Fermé)` vs `🔄 Régime Stabilisé (Lot Quotidien 24h)`.
  - Contrôle d'heure d'arrivée du lot (défaut : `06:00`).
  - Ruban visuel de la séquence Heijunka avec pastilles colorées d'essieux ordonnancés.
  - Bouton `▶️ Simuler en Régime Stabilisé (5 Jours)` basculant sur l'onglet 4 avec simulation lancée.
- IHM `tab-steady-state` :
  - Bouton `🎯 Calculer le Lot Idéal` au-dessus des inputs d'objectifs journaliers.

- [ ] **Étape 1 : Mettre à jour `index.html` avec les éléments visuels du mode Régime Stabilisé**
Ajouter le sélecteur de mode sous forme de boutons d'onglets secondaires dans la barre de titre de `tab-ideal-mix`, le conteneur du ruban Heijunka, et le bouton d'importation dans `tab-steady-state`.

- [ ] **Étape 2 : Câbler les événements et le rendu dynamique dans `js/idealmix.js`**
  - Bascule d'affichage selon le mode actif.
  - Affichage de la synthèse du lot ($N$ essieux/jour, taux de charge moyen, goulot).
  - Rendu du ruban d'entrelacement Heijunka.
  - Action du bouton `▶️ Simuler en Régime Stabilisé (5 Jours)` : injection des quantités dans l'état de l'onglet Régime Stabilisé, bascule vers l'onglet 4 via `switchTab('steady-state')` et déclenchement de la simulation.

- [ ] **Étape 3 : Câbler le bouton `🎯 Calculer le Lot Idéal` dans `js/steadystate.js`**
Au clic, appeler `computeSteadyStateMix`, pré-remplir les champs d'objectifs journaliers avec les valeurs calculées et lancer directement la planification.

- [ ] **Étape 4 : Exécuter la suite complète de tests de non-régression**
Commande : `python -m pytest tests/test_idealmix_steadystate.py tests/test_engines.py tests/test_database.py -v`
Résultat attendu : PASS sur l'ensemble des suites.

- [ ] **Étape 5 : Effectuer le commit final**
```bash
git add index.html js/idealmix.js js/steadystate.js js/app.js
git commit -m "feat(ui): integration complete du mix ideal en regime stabilise et passerelle vers simulation"
```
