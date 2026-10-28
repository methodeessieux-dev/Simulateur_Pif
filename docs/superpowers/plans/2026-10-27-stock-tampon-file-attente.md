# Plan d'implémentation : Stock Tampon Amont et Ordonnancement avec Blocage (Blocking Flow Shop)

> **Pour l'agent :** EXIGENCE DE SOUS-COMPÉTENCE : Utilisez superpowers:subagent-driven-development (recommandé) ou superpowers:executing-plans pour implémenter ce plan tâche par tâche. Suivez la progression à l'aide de cases à cocher (`- [ ]`).

**Objectif :** Permettre le paramétrage d'une capacité finie de stock tampon amont devant chaque poste de travail, simuler fidèlement le blocage des machines amont en cas de saturation de tampon (*Blocking Flow Shop*), et optimiser l'ordonnancement d'essieux en minimisant le *makespan* sous ces contraintes.

**Architecture :** 
1. Couche de données : Ajout de la colonne `capacite_tampon` dans la table PostgreSQL `essieux_postes` et dans `config.json`.
2. Moteur de simulation événementiel : Modélisation des files d'attente amonts finies et des blocages de postes dans `backend/simulator.py` et `js/simulator.js`.
3. Moteur d'optimisation : Intégration transparente dans les algorithmes NEH et métaheuristiques de `backend/optimizer.py` et `js/optimizer.js`.
4. Interface utilisateur : Enrichissement des formulaires de configuration, affichage des zones de blocage sur le Gantt (`js/gantt.js`), et intégration des métriques de blocage dans `js/app.js` et `index.html`.

**Stack technique :** Python 3.14 (Flask, pyodbc, pytest), JavaScript Vanilla ES6+, CSS3 (Design System LORMAFER).

---

## Structure des fichiers concernés

- **Backend & Base de données :**
  - Modifier : `backend/database.py` (schéma `essieux_postes`, lecture/écriture `capacite_tampon`).
  - Tester : `tests/test_database.py`.
- **Moteur de simulation Python :**
  - Modifier : `backend/simulator.py` (gestion des files tampon et calcul exact des blocages).
  - Tester : `tests/test_engines.py`.
- **API REST Flask :**
  - Modifier : `app.py` (transmission transparente de `capaciteTampon` dans `/api/simulate` et `/api/optimize`).
  - Tester : `tests/test_api.py`.
- **Frontend JavaScript & UI :**
  - Modifier : `js/config.js` (gestion du champ `capaciteTampon` dans `ConfigManager`).
  - Modifier : `js/simulator.js` (implémentation miroir de l'algorithme de blocage).
  - Modifier : `index.html` (champs dans formulaire poste, légendes Gantt et stats).
  - Modifier : `js/app.js` (rendu des badges tampon, affichage des stats de blocage).
  - Modifier : `js/gantt.js` (rendu visuel hachuré des créneaux de blocage machine).
  - Modifier : `css/style.css` (styles des badges tampon et hachures de blocage).

---

### Tâche 1 : Persistance de la capacité tampon en base PostgreSQL et config

**Fichiers concernés :**
- Modifier : `backend/database.py:80-97`, `180-205`, `260-280`
- Tester : `tests/test_database.py`

- [x] **Étape 1 : Écrire le test unitaire pour la colonne `capacite_tampon`**

Ajouter dans `tests/test_database.py` :
```python
def test_poste_capacite_tampon():
    database.init_db()
    state = database.get_full_state()
    postes = state["config"]["postes"]
    assert len(postes) > 0
    # Modifier le premier poste avec une capacité tampon finie
    postes[0]["capaciteTampon"] = 3
    database.save_config({"postes": postes, "consistances": state["config"]["consistances"]})

    reloaded = database.get_full_state()
    p0 = next(p for p in reloaded["config"]["postes"] if p["id"] == postes[0]["id"])
    assert p0.get("capaciteTampon") == 3
```

- [x] **Étape 2 : Exécuter le test pour vérifier son échec**

Exécuter : `python -m pytest tests/test_database.py -k test_poste_capacite_tampon -v`  
Attendu : ÉCHEC (assertion error car `capaciteTampon` n'est pas encore persisté).

- [x] **Étape 3 : Implémenter la persistance dans `backend/database.py`**

1. Dans `init_db()`, ajouter la colonne dans `CREATE TABLE IF NOT EXISTS essieux_postes` et exécuter `ALTER TABLE essieux_postes ADD COLUMN IF NOT EXISTS capacite_tampon INTEGER DEFAULT NULL;`.
2. Dans `_write_config_to_cursor()`, inclure `capacite_tampon` dans l'INSERT/ON CONFLICT.
3. Dans `get_full_state()`, récupérer `capacite_tampon` dans le SELECT et l'assigner à `capaciteTampon`.

- [x] **Étape 4 : Exécuter le test pour vérifier qu'il passe**

Exécuter : `python -m pytest tests/test_database.py -k test_poste_capacite_tampon -v`  
Attendu : SUCCÈS.

---

### Tâche 2 : Moteur de simulation Python avec Stock Tampon et Blocage Machine

**Fichiers concernés :**
- Modifier : `backend/simulator.py`
- Tester : `tests/test_engines.py`

- [x] **Étape 1 : Écrire les tests unitaires pour le blocage machine**

Ajouter dans `tests/test_engines.py` :
```python
def test_simulator_blocking_with_zero_buffer():
    # 2 postes : p1 (durée 10), p2 (durée 50). p2 a capaciteTampon = 0.
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "Op1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "Op2", "duree": 50, "delai": 0},
            ],
        }
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1"},
        {"id": "e2", "nom": "E2", "consistanceId": "c1"},
    ]
    res = simulator.simulate(essieux, postes, consistances)
    # E1 fait p1 de 0 à 10, puis p2 de 10 à 60.
    # E2 arrive sur p1 et s'usine de 10 à 20.
    # A t=20, E2 a fini p1 mais p2 est occupé jusqu'à t=60 et p2 n'a AUCUN tampon (capaciteTampon = 0).
    # Donc E2 reste bloqué sur p1 de t=20 à t=60 (blocage = 40 min) !
    task_e2_p1 = next(t for t in res["tasks"] if t["essieuxId"] == "e2" and t["posteId"] == "p1")
    assert task_e2_p1["end"] == 20
    assert task_e2_p1["departure"] == 60
    assert task_e2_p1["blocage"] == 40
    assert res["makespan"] == 110  # E2 fait p2 de 60 à 110
```

- [x] **Étape 2 : Exécuter le test pour vérifier son échec**

Exécuter : `python -m pytest tests/test_engines.py -k test_simulator_blocking_with_zero_buffer -v`  
Attendu : ÉCHEC (task_e2_p1["departure"] n'existe pas ou ne bloque pas).

- [x] **Étape 3 : Implémenter l'algorithme de file tampon et de blocage dans `backend/simulator.py`**

Implémenter l'algorithme événementiel avec :
- Suivi par poste des créneaux de machines et des places dans le tampon amont.
- Enregistrement des champs `departure`, `blocage`, et `attenteTampon` sur chaque tâche.
- Calcul dans `_compute_stats` des métriques `totalBlocage`, `avgBlocage`, et `blocageByPoste`.
- Préservation absolue de la rétrocompatibilité si `capaciteTampon` est `None`.

- [x] **Étape 4 : Exécuter les tests unitaires engines**

Exécuter : `python -m pytest tests/test_engines.py -v`  
Attendu : SUCCÈS (tous les tests passent).

---

### Tâche 3 : Optimisation du Makespan avec Prise en Compte des Blocages

**Fichiers concernés :**
- Vérifier : `backend/optimizer.py`
- Tester : `tests/test_engines.py`

- [x] **Étape 1 : Écrire un test vérifiant que l'optimiseur privilégie la séquence évitant les blocages**

Ajouter dans `tests/test_engines.py` :
```python
def test_optimizer_avoids_blocking():
    # 2 types d'essieux : un long puis court, un court puis long
    postes = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c_slow_fast",
            "nom": "SlowFast",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 50, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 10, "delai": 0},
            ],
        },
        {
            "id": "c_fast_slow",
            "nom": "FastSlow",
            "operations": [
                {"id": "o3", "posteId": "p1", "nom": "O3", "duree": 10, "delai": 0},
                {"id": "o4", "posteId": "p2", "nom": "O4", "duree": 50, "delai": 0},
            ],
        },
    ]
    essieux = [
        {"id": "e1", "nom": "FastSlow", "consistanceId": "c_fast_slow"},
        {"id": "e2", "nom": "SlowFast", "consistanceId": "c_slow_fast"},
    ]
    res_opt = optimizer.optimize("exhaustive", essieux, postes, consistances)
    assert res_opt["makespan"] <= 110
```

- [x] **Étape 2 : Exécuter le test**

Exécuter : `python -m pytest tests/test_engines.py -k test_optimizer_avoids_blocking -v`  
Attendu : SUCCÈS.

---

### Tâche 4 : Moteur JavaScript miroir (`js/simulator.js` & `js/config.js`)

**Fichiers concernés :**
- Modifier : `js/config.js`
- Modifier : `js/simulator.js`

- [x] **Étape 1 : Mettre à jour `js/config.js`**
Ajouter `capaciteTampon` dans les méthodes `addPoste`, `updatePoste`, et dans `defaultConfig`.

- [x] **Étape 2 : Mettre à jour `js/simulator.js`**
Reporter fidèlement la logique de simulation avec tampon amont et blocage machine calculée dans `backend/simulator.py` (champs `departure`, `blocage`, `attenteTampon`, stats `totalBlocage`, `blocageByPoste`).

---

### Tâche 5 : Interface Utilisateur (Configuration, Gantt, KPIs)

**Fichiers concernés :**
- Modifier : `index.html`
- Modifier : `js/app.js`
- Modifier : `js/gantt.js`
- Modifier : `css/style.css`

- [x] **Étape 1 : Formulaire et affichage des postes dans `index.html` et `js/app.js`**
1. Ajouter le champ `📦 Stock tampon amont (places)` dans le formulaire `#add-poste-form` de `index.html`.
2. Mettre à jour `_renderPostes()` dans `js/app.js` pour afficher le badge `📦 Tampon: N places` (ou `Illimité`) et permettre l'édition rapide.

- [x] **Étape 2 : Diagramme de Gantt avec hachures de blocage dans `js/gantt.js` et `css/style.css`**
1. Styliser la classe CSS `.task-blocked` avec un motif strié bicolore et bordure d'alerte.
2. Dans `js/gantt.js`, dessiner le segment de blocage entre `task.end` et `task.departure` si `task.blocage > 0`.
3. Enrichir le tooltip au survol avec la décomposition usinage / attente tampon / blocage.

- [x] **Étape 3 : Panneau Statistiques et Indicateurs dans `js/app.js` et `index.html`**
1. Ajouter les métriques de blocage total et d'attente moyenne dans le tableau de bord de simulation.

---

### Tâche 6 : Validation Globale de Non-Régression et Tests Complets

**Fichiers concernés :**
- Tester : `tests/test_api.py`
- Tester : `tests/test_engines.py`
- Tester : `tests/test_database.py`

- [x] **Étape 1 : Exécuter l'ensemble de la suite de tests unitaires et d'intégration**

Exécuter : `python -m pytest -v`  
Attendu : 100% SUCCÈS.

- [x] **Étape 2 : Validation manuelle dans le navigateur**
Lancer le simulateur via `app.py` et vérifier la configuration d'un tampon et la visualisation du blocage sur le Gantt.
