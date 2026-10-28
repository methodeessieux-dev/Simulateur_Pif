# Spécification Technique — Fork Python & PostgreSQL du Simulateur AtEs

**Date :** 2026-10-19  
**Projet :** Simulateur AtEs (Atelier Maintenance Essieux Wagons)  
**Base de données cible :** PostgreSQL (`lormafer` sur `srv-dbpsql.lf-lormafer.local` via ODBC `DSN=PostgreSQL35W` / `.env`)

---

## 1. Objectif et Périmètre

Transformer l'application web purement cliente (HTML/CSS/JS avec stockage `localStorage` / `config.json`) en une application **Python Client-Serveur** connectée à la base de données PostgreSQL de Lormafer :
- **Interface utilisateur conservée à 100%** (`index.html`, `css/style.css`, composants visuels Gantt, animation et export PDF/PNG).
- **Backend Python** hébergeant :
  1. La persistance temps réel dans PostgreSQL (toutes les tables créées commencent par `essieux_`).
  2. Le moteur de simulation à événements discrets (`simulator.py`).
  3. Les algorithmes d'optimisation d'ordonnancement NEH, Génétique et Exhaustif (`optimizer.py`).
  4. Le planificateur et simulateur multi-jours en Régime Stabilisé (`steadystate.py`).
- **Sauvegarde de sécurité** de la version JS originale dans `Archive/version_js_originale/`.

---

## 2. Connexion PostgreSQL

La connexion utilise prioritairement `pyodbc` (déjà installé et fonctionnel sur le poste avec Python 3.14) et la configuration issue du fichier `.env` :
- `DB_DSN=PostgreSQL35W`
- Paramètres explicites de secours dans `.env` :
  - `DB_SERVER=srv-dbpsql.lf-lormafer.local`
  - `DB_DATABASE=lormafer`
  - `DB_UID=userdbaccess`
  - `DB_PWD=...`
  - `DB_DRIVER={PostgreSQL Unicode(x64)}`

---

## 3. Schéma des Tables PostgreSQL (`essieux_*`)

Toutes les tables sont créées automatiquement au démarrage du serveur (`CREATE TABLE IF NOT EXISTS`) dans le schéma `public`, sans conflit avec les tables `essieux_*` existantes dans `lormafer` :

### 3.1. `essieux_postes`
Stocke les postes de travail de l'atelier et leurs horaires d'ouverture.
| Colonne | Type SQL | Contraintes | Description |
|---|---|---|---|
| `id` | `VARCHAR(64)` | `PRIMARY KEY` | Identifiant unique du poste (ex: `p1`) |
| `nom` | `VARCHAR(255)` | `NOT NULL` | Nom du poste (ex: `Démontage`) |
| `emplacements` | `INTEGER` | `NOT NULL DEFAULT 1` | Nombre de slots parallèles (1 à 20) |
| `open_start` | `VARCHAR(10)` | `NOT NULL DEFAULT '00:00'` | Heure d'ouverture (`HH:MM`) |
| `open_end` | `VARCHAR(10)` | `NOT NULL DEFAULT '23:59'` | Heure de fermeture (`HH:MM`) |
| `ordre` | `INTEGER` | `NOT NULL DEFAULT 0` | Ordre d'affichage dans l'atelier |

### 3.2. `essieux_consistances`
Stocke les types de maintenance (ex: `IS1`, `IS2`).
| Colonne | Type SQL | Contraintes | Description |
|---|---|---|---|
| `id` | `VARCHAR(64)` | `PRIMARY KEY` | Identifiant unique de la consistance |
| `nom` | `VARCHAR(255)` | `NOT NULL` | Nom de la consistance |
| `couleur` | `VARCHAR(32)` | `NOT NULL DEFAULT '#3b82f6'` | Code couleur hexadécimal |
| `ordre` | `INTEGER` | `NOT NULL DEFAULT 0` | Ordre d'affichage |

### 3.3. `essieux_operations`
Stocke la gamme séquentielle d'opérations pour chaque consistance.
| Colonne | Type SQL | Contraintes | Description |
|---|---|---|---|
| `id` | `VARCHAR(64)` | `PRIMARY KEY` | Identifiant unique de l'opération |
| `consistance_id` | `VARCHAR(64)` | `NOT NULL REFERENCES essieux_consistances(id) ON DELETE CASCADE` | Consistance parente |
| `poste_id` | `VARCHAR(64)` | `NOT NULL REFERENCES essieux_postes(id) ON DELETE RESTRICT` | Poste de travail associé |
| `nom` | `VARCHAR(255)` | `NOT NULL` | Nom de l'opération |
| `duree` | `INTEGER` | `NOT NULL` | Durée en minutes (> 0) |
| `delai` | `INTEGER` | `NOT NULL DEFAULT 0` | Temps de déplacement/convoyage avant opération (min) |
| `ordre` | `INTEGER` | `NOT NULL DEFAULT 0` | Rang dans la séquence de la consistance |

### 3.4. `essieux_echantillon`
Stocke la liste ordonnée des essieux présents dans l'échantillon à simuler.
| Colonne | Type SQL | Contraintes | Description |
|---|---|---|---|
| `id` | `VARCHAR(64)` | `PRIMARY KEY` | Identifiant de l'essieu dans l'échantillon |
| `nom` | `VARCHAR(255)` | `NOT NULL` | Code/Nom de l'essieu (ex: `IS1-01`) |
| `consistance_id` | `VARCHAR(64)` | `NOT NULL REFERENCES essieux_consistances(id) ON DELETE CASCADE` | Consistance attribuée |
| `ordre` | `INTEGER` | `NOT NULL DEFAULT 0` | Position dans la séquence initiale |

### 3.5. `essieux_preloads`
Stocke le nombre d'essieux déjà en attente devant chaque poste au début de la simulation.
| Colonne | Type SQL | Contraintes | Description |
|---|---|---|---|
| `poste_id` | `VARCHAR(64)` | `NOT NULL REFERENCES essieux_postes(id) ON DELETE CASCADE` | Poste concerné |
| `consistance_id` | `VARCHAR(64)` | `NOT NULL REFERENCES essieux_consistances(id) ON DELETE CASCADE` | Consistance des essieux en attente |
| `quantite` | `INTEGER` | `NOT NULL DEFAULT 0` | Nombre d'essieux en attente (0 à 99) |
| *Clé primaire* | | `PRIMARY KEY (poste_id, consistance_id)` | Couple unique poste / consistance |

### Initialisation (Seed)
Si `essieux_postes` et `essieux_consistances` sont vides au premier lancement, le serveur importe automatiquement les données de `config.json` (14 postes de Démontage à Contrôle final, et consistances `IS1` / `IS2`).

---

## 4. Architecture Logicielle et API REST Python

### Structure des fichiers
```text
Simulateur AtEs/
├── Archive/
│   └── version_js_originale/   # Copie de sauvegarde de la version 100% JS
├── backend/
│   ├── __init__.py
│   ├── database.py             # Connexion pyodbc PostgreSQL, init tables essieux_*, CRUD SQL
│   ├── simulator.py            # Moteur de simulation discrète en Python
│   ├── optimizer.py            # Algorithmes NEH, Génétique et Exhaustif en Python
│   └── steadystate.py          # Calculs Régime Stabilisé & Simulation 5 jours en Python
├── css/
│   └── style.css               # Styles inchangés (+ badge statut PostgreSQL)
├── js/
│   ├── config.js               # Synchronisation directe avec l'API Python / PostgreSQL
│   ├── simulator.js            # Appelle le moteur Python (avec fallback local)
│   ├── optimizer.js            # Appelle l'optimiseur Python
│   ├── steadystate.js          # Appelle le planificateur Python
│   ├── gantt.js                # Rendu Gantt
│   ├── animation.js            # Animation temps réel
│   ├── export.js               # Export PNG / PDF
│   └── app.js                  # Orchestrateur UI connecté à PostgreSQL
├── .env                        # Paramètres de connexion PostgreSQL (DSN=PostgreSQL35W)
├── config.json                 # Données initiales de référence (seed)
├── index.html                  # Interface web principale
├── app.py                      # Point d'entrée serveur Python (HTTP + API REST)
└── lancer_simulateur.bat       # Script de démarrage rapide (lance Python et ouvre le navigateur)
```

### Routes API REST (`app.py`)
- `GET /api/status` : Vérifie l'état de la connexion PostgreSQL et renvoie le nom de la base (`lormafer`).
- `GET /api/state` : Charge d'un coup toute la configuration (`postes`, `consistances`, `operations`) ainsi que l'échantillon (`essieux`) et les files d'attente (`preloads`) depuis les tables `essieux_*`.
- `PUT /api/config` : Sauvegarde complète ou mise à jour transactionnelle de la configuration (`essieux_postes`, `essieux_consistances`, `essieux_operations`).
- `POST /api/config/reset` : Réinitialise les tables `essieux_postes`, `essieux_consistances`, `essieux_operations` à partir de `config.json`.
- `PUT /api/sample` : Sauvegarde l'échantillon (`essieux_echantillon`) et les préchargements (`essieux_preloads`) dans PostgreSQL.
- `POST /api/simulate` : Exécute la simulation en Python (`backend/simulator.py`) et retourne `{ tasks, makespan, stats }`.
- `POST /api/optimize` : Exécute l'optimisation en Python (`backend/optimizer.py` : `neh`, `genetic`, `exhaustive`), lance la simulation optimale et retourne `{ sequence, makespan, iterations, simResult }`.
- `POST /api/steadystate` : Exécute l'analyse complète du régime stabilisé en Python (`backend/steadystate.py`) et retourne `{ dailyMix, optResult, hoursResult, multiDayResult }`.

---

## 5. Gestion des Erreurs et Stratégie de Test

- **Transactions SQL atomiques :** Toute écriture dans `essieux_*` est encapsulée dans une transaction avec `ROLLBACK` automatique en cas d'erreur de contrainte (ex: suppression d'un poste utilisé par une opération).
- **Indicateur visuel dans l'en-tête :** Remplacement de l'indicateur `📁 localStorage` par `🐘 PostgreSQL (lormafer)` en vert lorsque la base est connectée, ou `⚠️ PostgreSQL hors-ligne (mode local)` en cas de coupure réseau.
- **Tests de vérification :**
  1. Test de création des 5 tables `essieux_*` et du seed initial depuis `config.json`.
  2. Test de lecture/écriture CRUD (ajout/modification/suppression de poste, consistance, opération, échantillon, preload) directement vérifié en base `lormafer`.
  3. Test de parité mathématique entre les moteurs Python (`simulator.py`, `optimizer.py`, `steadystate.py`) et les résultats attendus.
