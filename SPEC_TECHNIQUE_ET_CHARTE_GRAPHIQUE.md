# Spécifications Techniques & Charte Graphique Standard
## Socle pour Applications Web Autonomes LORMAFER

> **Document de Référence & Guide de Fork**  
> **Version :** 1.0.0 — Octobre 2026  
> **Cible :** Développeurs, concepteurs et agents IA pour la création, le fork et l'unification de toutes les applications web industrielles LORMAFER.  
> **Périmètre :** Applications atelier, logistique, magasin, suivi d'avaries, contrôle qualité, VATs et compléments d'opérations.

---

## 1. Vision et Objectifs de l'Unification

Ce document formalise le **socle standard LORMAFER** pour concevoir des applications web métiers autonomes.
L'objectif est d'assurer une **cohérence absolue** entre toutes les futures applications issues d'un fork :
1. **Unité visuelle et ergonomique :** Même charte graphique, même densité d'information, mêmes composants (header, filtres, badges, tableaux, modales). Un opérateur ou gestionnaire passant d'une application à l'autre ne doit constater aucune rupture ergonomique.
2. **Autonomie et zéro friction de déploiement :** Fonctionnement garanti sur les postes de travail d'atelier, les PC de bureau et les sessions virtualisées (Citrix, TSE, RDS) sans nécessiter de droits administrateur ni d'installation de composants tiers sur les postes clients.
3. **Résilience et fonctionnement hors-ligne (Offline First / Fallback Mock) :** Capacité à opérer en mode déconnecté avec des données mock intégrées ou des fichiers d'échange CSV, tout en exploitant les bases AS400 (DB2) et PostgreSQL dès que le réseau est disponible.

---

## 2. Deux Modes d'Architecture Standardisés

Lors d'un fork, deux modes d'implémentation sont homologués selon le niveau d'autonomie requis :

```
                               ┌──────────────────────────────────────────────────┐
                               │       SOCLE COMMUN CHARTE LORMAFER (UI/UX)       │
                               │  (Tokens CSS, Header LF, Filtres, Grilles, Print)│
                               └────────────────────────┬─────────────────────────┘
                                                        │
                         ┌──────────────────────────────┴──────────────────────────────┐
                         ▼                                                             ▼
           ┌───────────────────────────┐                                 ┌───────────────────────────┐
           │          MODE A           │                                 │          MODE B           │
           │  Monofichier HTML Pur     │                                 │  Micro-Serveur Portable   │
           │     100% Autonome         │                                 │     (FastAPI + Executable)│
           ├───────────────────────────┤                                 ├───────────────────────────┤
           │ • 1 seul fichier .html    │                                 │ • Backend Python/FastAPI  │
           │ • 0 serveur, 0 dépendance │                                 │ • Frontend HTML/Tailwind  │
           │ • Double-clic file:///    │                                 │ • Connecté AS400 & PG     │
           │ • Export/Import CSV local │                                 │ • Port dynamique multi-TSE│
           │ • Rendu instantané        │                                 │ • Exécutable autonome .exe│
           └───────────────────────────┘                                 └───────────────────────────┘
```

---

### 2.1 Mode A : Monofichier HTML Pur (Zero-Installation, 100% Autonome)

Ce mode est illustré par `ateliers_autonome.html`.

- **Fichier unique :** Contient en un seul fichier le balisage HTML5, les styles CSS natifs (variables `:root`) et la logique JavaScript Vanilla.
- **Protocole d'exécution :** Double-clic direct dans l'explorateur Windows (`file:///C:/.../mon_app.html`).
- **Dépendances externes :** **0** (aucun appel CDN externe requis, polices système locales, icônes SVG inline).
- **Persistance des données :**
  - Données de référence embarquées dans le code JS (`DONNEES_INITIALES = [...]`).
  - Importation par glisser-déposer de fichiers CSV (séparateurs `;` ou `,`).
  - Exportation CSV Excel instantanée (`text/csv;charset=utf-8;` avec BOM `\uFEFF`).
  - Stockage local optionnel dans `localStorage` ou `IndexedDB` pour conserver les saisies entre deux rafraîchissements.
- **Cas d'usage cibles :** Tablettes d'atelier isolées, postes de saisie sans accès réseau direct aux serveurs de bases de données, outils de consultation d'urgence, exports autonomes pour sous-traitants.

---

### 2.2 Mode B : Micro-Serveur Portable (FastAPI + Frontend Découplé + Exécutable Standalone)

Ce mode est illustré par l'architecture `backend/` + `frontend/` + `run_web.py` + `ateliers_web.exe`.

- **Architecture :**
  - `backend/database.py` : Couche d'accès centralisée aux bases AS400 (`pyodbc` IBM i Access) et PostgreSQL (`srv-dbpsql`), avec fonction de fallback automatique sur données mockées en mémoire si les serveurs distants sont hors-ligne.
  - `backend/api.py` : API REST (FastAPI) exposant les endpoints de recherche, mise à jour, contrôles de doublons et servant les fichiers statiques du dossier `frontend/`.
  - `frontend/index.html` + `frontend/app.js` : Interface réactive client utilisant Tailwind CSS et JavaScript Vanilla asynchrone (`fetch`).
  - `run_web.py` : Lanceur intelligent.
- **Gestion dynamique des ports (Multi-utilisateurs TSE/Citrix) :**
  ```python
  def find_free_port(start_port=8000, max_port=8250) -> int:
      for port in range(start_port, max_port):
          with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
              try:
                  s.bind(('127.0.0.1', port))
                  return port
              except OSError:
                  continue
      with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
          s.bind(('127.0.0.1', 0))
          return s.getsockname()[1]
  ```
  *Avantage :* Permet à plusieurs opérateurs sur le même serveur Windows (RDS / Citrix / TSE) de lancer leur propre instance sans conflit de port.
- **Packaging :** Compilable en un unique fichier `.exe` via PyInstaller (`pyinstaller run_web.spec`), embarquant l'interpréteur Python, FastAPI et le dossier `frontend`.
- **Cas d'usage cibles :** Applications de production connectées au SI LORMAFER, avec écriture directe dans PostgreSQL et synchronisation AS400.

---

## 3. Charte Graphique & Design System LORMAFER

### 3.1 Design Tokens (Variables CSS Standard)

Toute application forquée doit obligatoirement réutiliser les variables CSS fondamentales suivantes définies dans `:root` :

```css
:root {
  /* Nuances Principales LORMAFER */
  --lf-blue-primary: #0284c7;        /* Bleu d'action et éléments clés (Sky-600) */
  --lf-blue-dark: #0369a1;           /* Bleu hover et contrastes (Sky-700) */
  --lf-blue-brand: #1e3a8a;          /* Bleu profond LORMAFER (Logo & en-têtes majeurs) */
  
  /* Nuances Pastels (Boutons actifs, sélections, pills) */
  --lf-blue-pastel: #dbeafe;         /* Fond pastel bleu (Blue-100) */
  --lf-blue-pastel-border: #bfdbfe;  /* Bordure pastel bleu (Blue-200) */
  --lf-blue-text: #1d4ed8;           /* Texte sur fond pastel (Blue-700) */

  /* Neutres, Arrière-plans & Textes */
  --lf-bg: #f8fafc;                  /* Fond de page général (Slate-50) */
  --lf-card: #ffffff;                /* Fond des conteneurs, cartes et tables */
  --lf-border: #e2e8f0;              /* Bordures légères de séparation (Slate-200) */
  --lf-border-input: #cbd5e1;        /* Bordures de champs de saisie (Slate-300) */
  --lf-text: #1e293b;                /* Texte principal à haut contraste (Slate-800) */
  --lf-text-muted: #64748b;          /* Texte secondaire, labels d'aide (Slate-500) */

  /* Sémantique Métier & Statuts */
  --lf-success: #16a34a;             /* Vert statut OK, présent sur site OUI */
  --lf-success-bg: #dcfce7;          /* Fond vert doux (Green-100) */
  --lf-danger: #dc2626;              /* Rouge alerte, absent sur site NON, avarie */
  --lf-danger-bg: #fee2e2;           /* Fond rouge doux (Red-100) */
  --lf-warning: #d97706;             /* Orange alerte doublon, en cours (Amber-600) */
  --lf-warning-bg: #fef3c7;          /* Fond orange doux (Amber-100) */
  --lf-as400-yellow: #fefce8;        /* Jaune pastel ligne avec saisie atelier active */
  --lf-as400-yellow-hover: #fef9c3;  /* Survol ligne avec saisie */
}
```

---

### 3.2 Typographie et Densité d'Information

- **Police de caractères :**
  ```css
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  ```
- **Échelle typographique :**
  - Titre principal de vue (`h1`) : `1.2rem` à `1.3rem` (19-21px), `font-weight: 700`.
  - Titres de sections / onglets (`h2`, `h3`) : `0.95rem` à `1.05rem` (15-17px), `font-weight: 600`.
  - Texte standard & cellules de tableau : `12.5px` à `13px`, `line-height: 1.45`.
  - Données techniques (numéros de wagons, affaires, codes lots, quantités) : police monospace (`font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;`) avec `font-weight: 600` ou `700`.
  - Badges, aides contextuelles et statuts : `11px`, `font-weight: 600`.
- **Densité industrielle :** Les écrans d'atelier doivent afficher un maximum d'informations exploitables sans défilement excessif. Les espacements (`padding`) des tableaux restent resserrés (entre `6px` et `9px`).

---

### 3.3 Composants d'Interface Homologués

#### A. Le Header LORMAFER Standard
Fixe en haut d'écran (`position: sticky; top: 0; z-index: 100;`), d'une hauteur normalisée de **52px à 56px**, composé de 3 sections :

1. **Gauche (Branding & Navigation principale) :**
   - Badge carré ou rectangulaire bleu profond avec lettres blanches `LF`.
   - Nom d'entreprise `LORMAFER` en gras suivi du module (ex: `Ateliers`, `Magasin`, `VATs`).
   - Barre de navigation à pastilles (pills) avec états actif (`--lf-blue-pastel`) et inactif.
2. **Droite (Environnement, Statut réseau, Profil, Bouton Quitter) :**
   - Badge d'environnement : `Environnement: prod` (pastille verte animée).
   - Pastille de statut réseau : Dynamique selon disponibilité de l'AS400 / PostgreSQL.
   - Profil utilisateur : `Lormafer Lormafer`.
   - Bouton `Quitter` (sur les versions exécutables Mode B) : arrêt propre du serveur HTTP local.

*Snippet HTML Standard du Header :*
```html
<header>
  <div class="header-left">
    <div class="brand" onclick="window.location.reload()">
      <span class="brand-logo">LF</span>
      <span class="brand-title">LORMAFER</span>
      <span class="brand-subtitle">Ateliers</span>
    </div>
    <nav>
      <button class="nav-btn active">Atelier ▾</button>
      <button class="nav-btn">Magasin ▾</button>
      <button class="nav-btn">Paramètres ▾</button>
    </nav>
  </div>
  <div class="header-right">
    <span class="badge-env">
      <span class="pulse-dot"></span> Environnement: prod
    </span>
    <div class="user-pill">
      <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
      <span>Lormafer</span>
    </div>
  </div>
</header>
```

---

#### B. La Zone de Filtres et de Recherche (Responsive Grid)
Les filtres sont regroupés dans une carte (`filter-card`) avec une grille responsive auto-adaptative :

```css
.filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 0.85rem;
  align-items: flex-end;
}
```

**Règles de comportement des filtres :**
- Chaque champ a un label clair, compact (`11.5px`) et placé au-dessus de l'input.
- Les champs wagon et dossier intègrent un menu d'autocomplétion immédiat (`debounce` de 150-250ms).
- La bascule booléenne "Sur site" est représentée par un composant à 3 boutons segmentés : `[Tous] [Oui] [Non]`.
- Le bloc d'actions contient toujours 3 boutons standardisés :
  1. `Actualiser (🔄)` : Recharge les données depuis la source sans vider les champs.
  2. `Réinitialiser` : Efface tous les filtres et réaffiche la vue par défaut.
  3. `Filtrer` ou `Rechercher` : Déclenche l'application stricte des critères.

---

#### C. La Barre d'Onglets Fonctionnels (Tab Bar)
Permet de naviguer entre sous-modules au sein du même écran sans recharger la page :

```css
.tab-bar {
  display: flex;
  gap: 1.5rem;
  border-bottom: 2px solid var(--lf-border);
  margin-top: 0.5rem;
}
.tab-button {
  padding: 8px 4px;
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -2px;
  font-weight: 500;
  font-size: 13px;
  color: var(--lf-text-muted);
  cursor: pointer;
  transition: all 0.15s;
}
.tab-button.active {
  color: var(--lf-blue-primary);
  border-bottom-color: var(--lf-blue-primary);
  font-weight: 700;
}
```

---

#### D. Le Tableau de Données Haute Lisibilité (Data Table)
Le tableau est enveloppé dans un conteneur à coins arrondis (`border-radius: 8px`) avec scroll horizontal automatique (`overflow-x: auto`) :

- **Ligne d'en-tête (`thead`) :**
  - Fond gris clair (`#f8fafc`).
  - Texte semi-gras (`font-weight: 600`), couleur ardoise (`#475569`).
  - En-têtes triables cliquables avec flèche d'indication de direction (`▲` / `▼`).
- **Lignes de données (`tbody tr`) :**
  - Alternance ou fond blanc avec effet hover bleu ciel très doux (`#f0f9ff`).
  - Lignes modifiées ou saisies surlignées en jaune atelier (`#fefce8`).
  - Colonnes d'identifiants (Wagon, Affaire, Dossier) en typographie monospace.
  - Colonnes numériques alignées à droite.
- **Barre d'information sous le tableau :**
  - Affiche le total de lignes filtrées vs total général.
  - Résumé des quantités ou montants totaux.

---

#### E. Badges et Indicateurs de Statut

| Type de Badge | Classe / Style CSS | Rendu Visuel | Signification Métier |
| :--- | :--- | :--- | :--- |
| **Sur site : OUI** | `.badge-oui` | Vert sur fond vert pâle | Wagon ou pièce physiquement présent |
| **Sur site : NON** | `.badge-non` | Rouge sur fond rouge pâle | Wagon sorti d'atelier / clôturé |
| **Doublon détecté** | `.badge-warning` | Orange vif | Matière déjà exportée dans PostgreSQL |
| **Statut neutre** | `.badge-status` | Gris ardoise arrondi | Clôture dossier, En atelier, Révision |
| **Quantité / Code** | `.badge-code` | Bleu pastel monospace | Référence matière, code lot composant |

---

#### F. Modales et Fenêtres de Confirmation
- Fond d'occultation semi-transparent (`backdrop-filter: blur(2px); background: rgba(15, 23, 42, 0.45);`).
- Boîte modale centrée, largeur max 500px à 800px selon contenu.
- En-tête avec titre en gras et bouton de fermeture `✕`.
- Pied de modale alignant l'action d'annulation à gauche ou neutre et l'action principale à droite.

---

#### G. Feuilles de Style pour l'Impression (`@media print`)
Chaque application doit obligatoirement inclure les directives d'impression pour permettre d'imprimer des fiches suiveuses ou récapitulatifs d'atelier nets :

```css
@media print {
  /* Masquer tous les éléments d'interface non pertinents */
  header, 
  .filter-card, 
  .btn-group, 
  .tab-bar, 
  .notice-box,
  .no-print { 
    display: none !important; 
  }
  
  body { 
    background: white !important; 
    font-size: 11px; 
    color: black; 
  }
  
  .table-card { 
    border: none !important; 
    box-shadow: none !important; 
  }
  
  th, td { 
    padding: 4px 6px !important; 
    border: 1px solid #cbd5e1 !important; 
    font-size: 10.5px !important; 
  }
}
```

---

## 4. Guide Pas à Pas pour le Fork d'une Nouvelle Application

Pour créer une nouvelle application basée sur ce standard, suivre scrupuleusement la procédure ci-dessous :

```
Étape 1 : Choix du Mode (Mode A Monofichier ou Mode B Client-Serveur)
   │
   ├─► Étape 2 : Duplication et Structure des Dossiers
   │
   ├─► Étape 3 : Personnalisation de l'Identité (Header, Titre, Menu actif)
   │
   ├─► Étape 4 : Définition du Modèle de Données et Schéma SQL / Mock
   │
   ├─► Étape 5 : Configuration des Filtres Métiers
   │
   ├─► Étape 6 : Adaptation du Tableau de Données et des Formulaires
   │
   ├─► Étape 7 : Paramétrage de l'Export & Import CSV
   │
   └─► Étape 8 : Recette, Vérification Ergonomique et Compilation
```

### Étape 1 : Choisir le Mode d'Exécution
- Si l'application doit tourner **sans aucun serveur** et être distribuable par simple fichier HTML : choisir **Mode A** (partir de `ateliers_autonome.html`).
- Si l'application doit communiquer directement avec **AS400 DB2** et **PostgreSQL** de manière centralisée : choisir **Mode B** (partir de `backend/`, `frontend/`, `run_web.py`).

### Étape 2 : Structurer le Nouveau Répertoire
Créer l'arborescence standard :
```text
nom_nouvelle_application/
│
├── frontend/                     # (Ou fichier unique index.html si Mode A)
│   ├── index.html                # Balisage avec Header, Filtres, Grilles
│   └── app.js                    # Logique dynamique et autocomplétion
│
├── backend/                      # (Uniquement Mode B)
│   ├── __init__.py
│   ├── database.py               # Requêtes SQL AS400 / PG + Données Mock
│   └── api.py                    # Routes FastAPI et distribution statique
│
├── tests/
│   ├── test_api.py               # Tests des routes REST
│   └── test_database.py          # Tests des fallbacks et requêtes
│
├── run_web.py                    # Lanceur 1-clic avec recherche de port libre
├── requirements.txt              # fastapi, uvicorn, pyodbc, pytest
└── build_exe.bat                 # Script PyInstaller pour livrable .exe
```

### Étape 3 : Personnaliser l'Identité Visuelle
Dans l'en-tête du fichier HTML :
1. Mettre à jour la balise `<title>`.
2. Conserver le logo `LF` et le libellé principal `LORMAFER`.
3. Adapter le sous-titre et le badge de menu actif (ex: `Magasin`, `Réception Wagon`, `VATs`).

### Étape 4 : Définir le Modèle de Données
- Définir la structure des objets JS/JSON manipulés.
- **Règle absolue :** Toujours fournir un jeu de données mock cohérent (`mock_referentiel_data()`) pour que l'application reste exploitable et testable sans connexion aux serveurs de production.

### Étape 5 : Déclarer les Filtres Métiers
Adapter la grille de filtres `.filter-grid` :
- Conserver les identifiants standards pour les champs récurrents (`input-wagon`, `input-dossier`, `date-debut`, etc.).
- Conserver le composant 3-états pour tout critère binaire.

### Étape 6 : Paramétrer l'Import / Export CSV
- Respecter le format attendu par les utilisateurs LORMAFER :
  - Séparateur point-virgule (`;`).
  - Encodage UTF-8 avec BOM `\uFEFF` pour ouverture directe sans altération des accents sous Microsoft Excel France.
  - Dates au format `JJ/MM/AAAA` pour l'affichage et l'export utilisateur.

### Étape 7 : Gestion du Cycle de Vie et Fermeture Propre (Hors Absence de Timeout d'Inactivité)
La gestion de la fermeture de l'application cliente et de son serveur local associé respecte les trois règles impératives suivantes :

1. **Bouton Quitter :** 
   - Déclenche un appel immédiat de coupure propre au serveur local (`POST /api/shutdown`).
   - Affiche un écran de confirmation et ferme immédiatement la fenêtre/l'onglet (`window.close()`).
2. **Fermeture de l'onglet / navigateur :** 
   - Arrêt instantané du serveur via la balise réseau `navigator.sendBeacon('/api/shutdown')` attachée aux événements de cycle de vie (`pagehide` / `beforeunload`).
   - En cas de fermeture forcée du processus navigateur (ex: arrêt via gestionnaire des tâches Windows), le serveur en arrière-plan s'arrête automatiquement en quelques secondes suite à l'arrêt du signal de battement de cœur (`heartbeat` périodique toutes les 2.5s vers `/api/heartbeat`, coupure serveur après 6s sans signal).
3. **Aucun délai d'inactivité (Pas de timeout) :** 
   - L'application reste active indéfiniment tant que l'onglet demeure ouvert. Le heartbeat entretient la session active en continu sans jamais déconnecter l'opérateur en cours de poste.

---

## 5. Règle d'Or Technique & Checklist de Recette

Avant de valider et déployer une application forquée, vérifier les critères suivants :

- [ ] **Cohérence des couleurs :** Utilisation stricte des variables `--lf-*` sans couleurs arbitraires non répertoriées.
- [ ] **Préservation du Header :** Présence du logo LF, de l'environnement (`prod`), de la pastille de statut, du profil utilisateur et du bouton Quitter.
- [ ] **Cycle de vie & fermeture propre :** Arrêt immédiat du serveur au clic sur Quitter et via `sendBeacon` à la fermeture de l'onglet, surveillance heartbeat active sans timeout d'inactivité.
- [ ] **Mode Hors-Ligne vérifié :** L'application se charge et fonctionne même si le réseau local ou les bases AS400/Postgres sont déconnectées (présence de mocks de secours).
- [ ] **Multi-sessions vérifié (Mode B) :** Utilisation de `find_free_port()` évitant les erreurs de port déjà utilisé lors de connexions TSE simultanées.
- [ ] **Export CSV compatible Excel :** Présence du BOM `\uFEFF` et séparateur `;`.
- [ ] **Lisibilité de l'impression :** L'action d'impression (`Ctrl+P` ou bouton Imprimer) génère un document épuré sans navigation ni éléments de contrôle.
- [ ] **Responsive Design :** Testé sur grand écran d'atelier (1920x1080), écran d'ordinateur portable (1366x768) et tablette tactile d'intervention.

---

*Ce document est la référence officielle du socle applicatif LORMAFER. Toute modification des tokens globaux ou de la structure doit faire l'objet d'une révision versionnée de cette spécification.*
