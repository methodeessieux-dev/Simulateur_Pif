# Plan d'implémentation : Fork Python & PostgreSQL du Simulateur AtEs

> **Pour l'agent :** EXIGENCE DE SOUS-COMPÉTENCE : Utilisez superpowers:subagent-driven-development (recommandé) ou superpowers:executing-plans pour implémenter ce plan tâche par tâche. Suivez la progression à l'aide de cases à cocher (`- [ ]`).

**Objectif :** Transformer le Simulateur AtEs en une application Python Client-Serveur connectée à PostgreSQL (`lormafer` via `DSN=PostgreSQL35W`), où toutes les tables créées commencent par `essieux_` et où les moteurs de simulation, d'optimisation et de régime stabilisé s'exécutent en Python.

**Architecture :** Un serveur web Python (`app.py` propulsé par Starlette/Uvicorn ou Flask) sert l'interface existante et expose une API REST (`/api/status`, `/api/state`, `/api/config`, `/api/sample`, `/api/simulate`, `/api/optimize`, `/api/steadystate`). Le module `backend/database.py` gère la connexion ODBC PostgreSQL (`pyodbc`) et synchronise les 5 tables `essieux_postes`, `essieux_consistances`, `essieux_operations`, `essieux_echantillon` et `essieux_preloads`. Les moteurs algorithmiques sont portés dans `backend/simulator.py`, `backend/optimizer.py` et `backend/steadystate.py`.

**Stack technique :** Python 3.14, `pyodbc`, `python-dotenv`, `Flask` / `uvicorn`, `pytest`, PostgreSQL (`DSN=PostgreSQL35W`).

---

### Tâche 1 : Configuration `.env` et Module Base de Données PostgreSQL (`essieux_*`)

**Fichiers concernés :**
- Créer : `.env`
- Créer : `backend/__init__.py`
- Créer : `backend/database.py`
- Tester : `tests/test_database.py`

- [x] **Étape 1 : Créer le fichier `.env` avec la chaîne ODBC PostgreSQL**
- [x] **Étape 2 : Implémenter `backend/database.py` (création des 5 tables `essieux_*`, seed `config.json`, CRUD complet)**
- [x] **Étape 3 : Écrire et exécuter les tests `tests/test_database.py` sur PostgreSQL**

---

### Tâche 2 : Moteurs Python de Simulation, d'Optimisation et de Régime Stabilisé

**Fichiers concernés :**
- Créer : `backend/simulator.py`
- Créer : `backend/optimizer.py`
- Créer : `backend/steadystate.py`
- Tester : `tests/test_engines.py`

- [x] **Étape 1 : Implémenter `backend/simulator.py` (événements discrets, slots parallèles, plages d'ouverture, preloads, statistiques)**
- [x] **Étape 2 : Implémenter `backend/optimizer.py` (algorithmes NEH, Génétique, Exhaustif)**
- [x] **Étape 3 : Implémenter `backend/steadystate.py` (mix journalier, horaires idéaux, simulation 5 jours)**
- [x] **Étape 4 : Écrire et exécuter les tests unitaires `tests/test_engines.py`**

---

### Tâche 3 : Serveur API Python (`app.py`) et Script de Lancement

**Fichiers concernés :**
- Créer : `app.py`
- Créer : `requirements.txt`
- Créer : `lancer_simulateur.bat`
- Tester : `tests/test_api.py`

- [x] **Étape 1 : Implémenter `app.py` avec toutes les routes REST et le service des fichiers statiques**
- [x] **Étape 2 : Tester toutes les routes API avec `tests/test_api.py`**
- [x] **Étape 3 : Créer `requirements.txt` et `lancer_simulateur.bat`**

---

### Tâche 4 : Connexion du Frontend (`index.html`, `js/config.js`, `js/app.js`) au Backend Python & PostgreSQL

**Fichiers concernés :**
- Modifier : `index.html`
- Modifier : `js/config.js`
- Modifier : `js/app.js`

- [x] **Étape 1 : Mettre à jour `js/config.js` pour charger et sauvegarder automatiquement dans PostgreSQL via `/api/state` et `/api/config`**
- [x] **Étape 2 : Mettre à jour `js/app.js` pour persister l'échantillon et les preloads via `/api/sample` et exécuter les simulations/optimisations/régime stabilisé via `/api/simulate`, `/api/optimize`, `/api/steadystate`**
- [x] **Étape 3 : Mettre à jour le badge d'état dans `index.html` pour afficher la connexion PostgreSQL active**
