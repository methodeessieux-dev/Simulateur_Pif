# Spécification Technique & Conception : Mix Produit Idéal selon la Configuration des Postes
**Date :** 28 Octobre 2026  
**Application :** Simulateur AtEs (Atelier Maintenance Essieux Wagons LORMAFER)  
**Auteur :** Équipe d'Ingénierie & Pair Programming IA  
**Statut :** Validé / Prêt pour Planification  

---

## 1. Contexte & Problématique Métier

Dans l'atelier de maintenance d'essieux de wagons de fret LORMAFER, chaque essieu est traité selon une *consistance* spécifique (ex : révision légère IS1, révision générale IS2, révision intermédiaire...).  
Chaque consistance se décompose en une gamme d'opérations successives (démontage, décalage, grenaillage, mesures automatisées, reprofilage sur tour, recalage, peinture/finition, remontage, contrôle final).

La configuration physique de l'atelier impose des limites strictes sur les postes de travail :
1. **Plages horaires d'ouverture** : certains postes opèrent en journée complète (ex : 06:00 à 21:15), tandis que d'autres ferment plus tôt (ex : Remontage et Contrôle final à 13:15).
2. **Nombre d'emplacements / machines en parallèle** : certains postes disposent de plusieurs machines (ex : 2 tours de reprofilage, 4 emplacements séchage), d'autres d'une seule machine.
3. **Capacités des stocks tampons amont** : limitation du nombre d'essieux pouvant stationner avant chaque poste.

**Objectif de la fonctionnalité :**  
Ajouter un nouvel onglet dédié permettant aux responsables d'atelier et ordonnanceurs de répondre immédiatement à la question :  
> *« Compte tenu des horaires d'ouverture et du nombre de machines de chaque poste de travail, quel est le mix produit (quantités de chaque consistance) qui maximise le débit global journalier de l'atelier sans saturer les postes ni bloquer les flux ? »*

---

## 2. Exigences Fonctionnelles (UI / UX)

### 2.1 Navigation & Intégration
- Ajout d'un 5ᵉ bouton dans la barre de navigation du header :
  - **Label :** `🎯 Mix Idéal`
  - **Identifiant :** `id="nav-ideal-mix"`
  - **Onglet cible :** `id="tab-ideal-mix"`
- Positionnement cohérent : placé à la suite de l'onglet « Régime Stabilisé » pour compléter la suite d'outils analytiques.

### 2.2 Composants de l'Onglet `tab-ideal-mix`
L'onglet est organisé en trois panneaux réactifs (`glass-card` conformes à la charte graphique LORMAFER) :

1. **Panneau 1 : Paramètres & Quotas par Consistance**
   - Liste interactive de toutes les consistances configurées dans l'atelier (IS1, IS2...).
   - Pour chaque consistance :
     - Pastille avec la couleur configurée de la consistance.
     - Champ de saisie numérique : **Minimum requis** (défaut : 0, empêche le solveur d'éliminer complètement une révision longue requise par le carnet de commandes).
     - Champ de saisie numérique : **Maximum autorisé** (optionnel, vide = illimité).
   - Bouton d'action principal : `⚡ Calculer le Mix Idéal`.

2. **Panneau 2 : Synthèse du Mix Idéal & Passerelle Simulation**
   - Grande carte récapitulative mettant en avant le **volume total journalier atteignable** (ex: *18 essieux / jour*).
   - Tableau / liste de répartition du mix :
     - Nombre d'essieux recommandés par consistance.
     - Pourcentage du mix total (ex : 14 essieux IS1 (78%), 4 essieux IS2 (22%)).
   - Bouton d'action direct : `▶️ Appliquer & Simuler dans le Gantt`.
     - Génère la liste d'essieux individualisés correspondante (ex: `IS1-01`, `IS1-02`, `IS2-01`...).
     - Injecte cet échantillon dans l'état global.
     - Bascule vers l'onglet *Simulation*.
     - Lance automatiquement l'algorithme d'ordonnancement (NEH) et affiche le diagramme de Gantt réel.

3. **Panneau 3 : Diagnostic d'Atelier & Analyse des Goulots**
   - Alerte visuelle identifiant le **Poste Goulot d'étranglement principal** (poste limitant avec taux de charge le plus élevé, proche de 100%).
   - Tableau de bord des taux de charge de tous les postes de l'atelier :
     - Barre de progression avec code couleur :
       - Vert (< 70%) : sous-chargé / réserve de capacité.
       - Ambre (70% - 85%) : charge équilibrée.
       - Rouge (> 85%) : poste critique / goulot d'étranglement.
     - Temps consommé (en minutes) vs capacité totale disponible (plage d'ouverture × emplacements).

---

## 3. Modélisation Mathématique (MILP)

### 3.1 Variables & Paramètres
- Soit $C$ l'ensemble des consistances $c \in \{1, \dots, K\}$.
- Soit $P$ l'ensemble des postes de travail $p \in \{1, \dots, M\}$.
- Pour chaque poste $p$ :
  - $D_p$ : durée d'ouverture en minutes : $\text{HeureFin}_p - \text{HeureDébut}_p$.
  - $E_p$ : nombre d'emplacements / machines en parallèle.
  - $\text{Capacité}_p = D_p \times E_p$ (minutes-machine disponibles).
- Pour chaque consistance $c$ sur le poste $p$ :
  - $T_{c,p} = \sum_{\text{op} \in c, \text{poste}(op) = p} \text{op.duree}$ (temps total passé au poste $p$).
- Variables de décision :
  - $x_c \in \mathbb{N}$ : nombre entier d'essieux de la consistance $c$ à réaliser par jour.

### 3.2 Formulation de l'Optimisation
$$\max_{x_1, \dots, x_K} \quad Z = \sum_{c \in C} x_c$$
Sous les contraintes :
1. **Capacité des postes :**
   $$\sum_{c \in C} x_c \cdot T_{c,p} \le \text{Capacité}_p \quad \forall p \in P$$
2. **Quotas minimaux :**
   $$x_c \ge \text{Min}_c \quad \forall c \in C \quad (\text{Min}_c \ge 0)$$
3. **Plafonds maximaux :**
   $$x_c \le \text{Max}_c \quad \forall c \in C \quad (\text{si spécifié})$$
4. **Intégrité :**
   $$x_c \in \{0, 1, 2, \dots\}$$

### 3.3 Diagnostic des Taux de Charge & Goulot
Pour le vecteur optimal $x^*$ :
- $\text{TempsUtilisé}_p = \sum_{c \in C} x^*_c \cdot T_{c,p}$
- $\text{TauxCharge}_p = \frac{\text{TempsUtilisé}_p}{\text{Capacité}_p} \times 100\%$
- Poste Goulot : $p^* = \arg\max_{p \in P} (\text{TauxCharge}_p)$

---

## 4. Architecture Logicielle & Double Implémentation

Pour respecter strictement la charte et les deux modes standardisés LORMAFER (Mode A : 100% autonome sans serveur, Mode B : micro-serveur Flask / Postgres / exe) :

```
┌──────────────────────────────────────────────────────────────────────────┐
│                             FRONTEND (UI)                                │
│    index.html  (Bouton nav-ideal-mix, Conteneur tab-ideal-mix)           │
│    js/idealmix.js (Solveur MILP JS + Rendu UI + Passerelle Simulation)   │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │ (Mode B : fallback ou calcul distant)
                                ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                             BACKEND PYTHON                               │
│    backend/idealmix.py (Solveur Python avec Scipy / Branch & Bound)      │
│    app.py (Route POST /api/idealmix)                                     │
└──────────────────────────────────────────────────────────────────────────┘
```

### 4.1 Frontend (`js/idealmix.js`)
- Classe `IdealMixOptimizer` :
  - `calculate(consistances, postes, constraints)` : résout le problème d'optimisation en mémoire.
  - `generateSampleFromMix(mixResult, consistances)` : instancie les essieux individuels.
  - `renderUI()` : met à jour dynamiquement les formulaires de quotas, les cartes récapitulatives et les jauges de charge.

### 4.2 Backend (`backend/idealmix.py` & `app.py`)
- Classe `IdealMixPlanner` :
  - `compute_ideal_mix(consistances, postes, constraints)`
- Route API REST :
  - `POST /api/idealmix`
  - Payload : `{ consistances: [...], postes: [...], constraints: { cons_id: { min: X, max: Y } } }`
  - Réponse : `{ success: true, total: N, mix: { cons_id: qty }, postesLoad: { p_id: { used, capacity, percent } }, bottleneckPosteId: p_id }`

---

## 5. Gestion des Erreurs & Cas Limites

1. **Quotas irréalisables (Infeasible Constraints) :**  
   Si les minima $\text{Min}_c$ imposés par l'utilisateur consomment plus de minutes qu'un poste n'en possède, le solveur détecte l'infaisabilité et renvoie une explication claire :  
   *« Les quotas minimaux demandés dépassent la capacité du poste [Nom]. Il manque [X] minutes d'ouverture pour les satisfaire. »*
2. **Poste à horaire d'ouverture nul ou inversé :**  
   Capacité calculée à 0 min, alerte prévenant l'utilisateur de vérifier les horaires dans l'onglet Configuration.
3. **Aucune consistance ou aucun poste configuré :**  
   Affichage d'un panneau d'état vide invitant à charger ou saisir une configuration initiale.

---

## 6. Stratégie de Test & Critères d'Acceptation

### 6.1 Tests Automatisés (Pytest)
Fichier de test dédié : `tests/test_idealmix.py` :
- `test_ideal_mix_basic` : vérification d'un atelier à 2 postes et 2 consistances où le poste goulot limite la consistance dominante.
- `test_ideal_mix_with_min_constraints` : vérification que le minimum requis est strictement honoré.
- `test_ideal_mix_bottleneck_detection` : confirmation que le poste ayant le plus haut taux d'utilisation est correctement labellisé comme goulot.
- `test_ideal_mix_infeasible` : gestion gracieuse et descriptive d'un cas où les minima dépassent la capacité.
- `test_api_idealmix_endpoint` : validation de la route Flask `POST /api/idealmix`.

### 6.2 Critères d'Acceptation Visuelle & Utilisateur
1. L'onglet `🎯 Mix Idéal` est accessible directement dans la barre supérieure.
2. Le calcul s'exécute instantanément (< 50 ms) dès la modification des contraintes ou le clic sur Calculer.
3. Le poste goulot est immédiatement visible en rouge avec son pourcentage de charge.
4. Le clic sur « Appliquer & Simuler dans le Gantt » bascule sur la simulation et affiche le planning sans erreur de console.
