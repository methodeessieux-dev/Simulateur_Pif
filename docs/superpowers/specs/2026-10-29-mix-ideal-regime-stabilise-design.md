# Spécification Technique & Conception : Mix Idéal en Régime Stabilisé (Lot Quotidien 24h)

**Date :** 29 Octobre 2026  
**Application :** Simulateur AtEs (Atelier Maintenance Essieux Wagons LORMAFER)  
**Auteur :** Équipe d'Ingénierie & Pair Programming IA  
**Statut :** Validé après Builder Check — Prêt pour Approbation  

---

## 1. Contexte & Intention Générale (Le "Pourquoi")

L'atelier de maintenance d'essieux de wagons de fret LORMAFER opère selon un modèle industriel répétitif : chaque jour ouvrable, un train d'essieux ou un lot de maintenance arrive le matin pour alimenter les lignes de révision.

Aujourd'hui, le simulateur comporte deux fonctionnalités complémentaires mais disjointes :
1. **L'onglet « Mix Idéal » (existant) :** Calcule un volume d'essieux pour un atelier qui démarre vide et dont l'ensemble des pièces doit impérativement être terminé avant l'horaire de fermeture du jour ou d'un horizon fixe. Il ne modélise pas la répétition cyclique d'un jour sur l'autre.
2. **L'onglet « Régime Stabilisé » (existant) :** Sait simuler le comportement multi-jours (sur 5 jours) d'un flux récurrent avec arrivées de lots, mais il exige que l'utilisateur saisisse manuellement ses quotas cibles (ex: 12 IS1 et 4 IS2) sans aide au dimensionnement.

**Objectif du nouveau mode :**  
Créer un **second moteur de Mix Idéal dédié au Régime Stabilisé** capable de :
1. Calculer automatiquement la **taille idéale du lot quotidien ($N$ essieux)** et sa **composition optimale ($x_{\text{IS1}}, x_{\text{IS2}}, \dots$)** arrivant chaque matin, basée sur une rotation continue de 24 heures.
2. Respecter les ratios ou contraintes paramétrées si l'utilisateur en fournit, ou, en l'absence de contrainte, **trouver la répartition idéale qui maximise le taux de charge sur chaque opération** (faire tourner un maximum de machines, y compris les postes spécifiques comme le grenaillage pour l'IS2).
3. Séquencer ce lot de manière équilibrée (**lissage Heijunka**) pour fluidifier le passage dans les stocks tampons sans blocage machine.
4. Simuler directement l'exécution de ce lot répété en **régime stabilisé sur 5 jours**, confirmant l'absence de dérive d'encours d'un jour sur l'autre.

---

## 2. Objectifs, Hors-Périmètre & Anti-Objectifs

### 2.1 Objectifs (Goals)
- **Dimensionnement automatique sur 24h :** Calculer la taille de lot maximale absorbable par l'atelier sur un cycle récurrent de 24h, compte tenu des plages d'ouverture et du nombre de machines de chaque poste.
- **Maximisation de la charge par opération :** Déterminer la ventilation qui sollicite au maximum l'ensemble des postes de travail, évitant de laisser des équipements spécialisés à l'arrêt.
- **Prise en compte des contraintes utilisateur :** Permettre de figer des proportions cibles (ex: 70% IS1 / 30% IS2) ou des quotas min/max si souhaité.
- **Séquencement régulier (Heijunka) :** Générer une séquence quotidienne entrelacée optimale (IS1 / IS2) avec maintien strict d'un espacement régulier entre essieux IS2 pour ne jamais saturer le tampon de la grenailleuse.
- **Simulation et validation 5 jours :** Visualiser le comportement en régime établi (Gantt cyclique quotidien, tableau de saturation des postes sur 5 jours et suivi des encours).
- **Double compatibilité logicielle :** Fonctionnement 100 % autonome côté client (JavaScript) et via l'API REST Flask côté serveur (Python).

### 2.2 Hors-Périmètre (Non-Goals)
- Pas de modification de la structure du fichier de configuration `config.json` (les postes et consistances existants sont conservés tels quels).
- Pas de modélisation de pannes aléatoires ou d'aléas stochastiques (le modèle reste un simulateur d'ordonnancement à événements discrets déterministe).

### 2.3 Anti-Objectifs (Ce qui constituerait un échec)
- Proposer une taille de lot qui dépasse la capacité utile de 24h d'un poste quelconque ou engorge les tampons, ce qui provoquerait une accumulation infinie d'encours au fil des jours.
- Négliger les révisions lourdes (IS2) sous prétexte qu'elles consomment plus de temps, car l'exigence métier explicite est de saturer au mieux toutes les opérations.

---

## 3. Modélisation Mathématique & Algorithme

### 3.1 Variables & Paramètres
- Soit $P$ l'ensemble des postes de travail $p \in \{1, \dots, M\}$.
- Soit $C$ l'ensemble des consistances $c \in \{1, \dots, K\}$ (ex : IS1, IS2).
- Pour chaque poste $p$ :
  - $O_p = \text{HeureFin}_p - \text{HeureDébut}_p$ : durée d'ouverture quotidienne (minutes).
  - $E_p$ : nombre d'emplacements ou machines en parallèle.
  - $\text{Capacité}_{24h, p} = O_p \times E_p$ : capacité journalière disponible sur la rotation de 24 heures.
- Pour chaque consistance $c$ sur le poste $p$ :
  - $T_{c, p} = \sum_{\text{op} \in c, \text{poste}(op) = p} \text{op.duree}$ : temps machine total consommé au poste $p$.
- Variables de décision :
  - $x_c \in \mathbb{N}$ : nombre entier d'essieux de consistance $c$ dans le lot quotidien récurrent.
  - Taille totale du lot : $N = \sum_{c \in C} x_c$.

### 3.2 Formulation Hybride : MILP de Répartition + Calibrage par Simulation

Le calcul s'exécute en **deux étapes indissociables** :

#### Étape 1 : MILP pour trouver la répartition optimale (Mix & Ratios)
L'objectif est de maximiser la somme des taux de charge de tous les postes opérationnels, avec un terme secondaire de débit :
$$\max_{x_1, \dots, x_K} \quad \Phi(x) = \sum_{p \in P, \text{Capacité}_p > 0} \frac{\sum_{c \in C} x_c \cdot T_{c, p}}{\text{Capacité}_{24h, p}} + \epsilon \sum_{c \in C} x_c$$
*(avec $\epsilon = 10^{-4}$ pour départager les solutions à charge égale).*

**Sous les contraintes :**
1. **Capacité journalière théorique par poste :**
   $$\sum_{c \in C} x_c \cdot T_{c, p} \le \text{Capacité}_{24h, p} \quad \forall p \in P$$
2. **Quotas minimaux et maximaux configurés :**
   $$x_c \ge \text{Min}_c \quad \text{et} \quad x_c \le \text{Max}_c \quad \forall c \in C$$
3. **Ratios configurés (si spécifiés par l'utilisateur) :**
   Exemple : $x_{c} \ge r_c \cdot N$.
4. **Intégrité :**
   $$x_c \in \mathbb{N}$$

#### Étape 2 : Calibrage dynamique de la taille du lot en régime permanent établi
Dans un atelier en flux continu, le lot quotidien de 06:00 n'arrive pas dans une usine vide : il entre au poste 1 (Démontage) pendant que les postes aval traitent simultanément les encours de la veille déjà présents dans leurs tampons.
Le calibrage de la taille maximale $N$ ne s'évalue donc pas sur un lot unique isolé démarré à froid (qui sous-estimerait la capacité à 16 essieux à cause du temps de traversée initial), mais sur la **continuité du flux multi-jours amorcé** :
1. Le solveur recherche le vecteur $(x_{\text{IS1}}, x_{\text{IS2}})$ qui sature la capacité 24h du poste goulot ($\ge 90\%$ à $100\%$, soit environ 28 à 30 essieux/jour sur la configuration standard).
2. La faisabilité physique (absence de saturation bloquante des tampons amont) est validée sur les cycles récurrents amorcés (Jours 2 et 3) avec conservation du flux de sortie quotidien ($\text{Sorties}_J = N$) et encours circulant stable.

### 3.3 Séquencement Cyclique Heijunka (Espacement Régulier Protégé)
Une fois le vecteur optimal $x^* = (x_1^*, \dots, x_K^*)$ obtenu :
1. **Entrelacement régulier (Bresenham / Golden Ratio) :**
   Les essieux IS2 sont espacés de manière strictement uniforme au sein du lot avec un intervalle garanti $I \ge \lfloor N / x_{\text{IS2}} \rfloor$. Cela empêche tout afflux groupé d'IS2 devant la grenailleuse et protège le tampon amont de 4 places.
2. **Optimisation locale conditionnelle :**
   L'ordonnancement n'applique pas de réarrangement global NEH (qui détruirait l'entrelacement), mais uniquement des ajustements de positions préservant l'espacement protecteur entre consistances distinctes.

### 3.4 Évaluation Réaliste de la Stabilité sur 5 Jours
Dans un flux continu d'atelier (pipeline de 12 postes étalé sur 15h), le lot injecté le Jour 5 au matin termine naturellement ses dernières étapes au Jour 6.  
La fonction de stabilité multi-jours évalue la **véritable stabilité de régime permanent** :
- **Critère 1 (Conservation de flux) :** Pour tout jour $J \in \{2, 3, 4, 5\}$, le débit sortant quotidien doit égaler le débit entrant ($\text{Sorties}_J = N$).
- **Critère 2 (Encours borné et périodique) :** Le volume d'essieux restant dans les tampons en fin de journée $J$ n'augmente pas d'un jour sur l'autre ($\text{Encours}_{J+1} \le \text{Encours}_J$).

### 3.5 Rendu du Gantt du Cycle Quotidien en Régime Établi (Jour 3)
Au lieu d'afficher le Jour 1 (qui est un démarrage à froid avec postes aval déserts le matin et atelier vide l'après-midi), le « Gantt du Cycle Quotidien » affiche une **journée type en régime permanent stabilisé (Jour 3)** :
- Tranche de 24 heures de 06:00 à 06:00 le lendemain (normalisée $t \in [0, 1440[$).
- Tous les postes démarrent à plein dès 06:00 grâce aux encours de la veille.
- Les barres de tâches occupent l'intégralité de la journée de travail sur chaque poste, reflétant visuellement la saturation réelle de l'atelier sans diagonale vide.

---

## 4. Spécifications Fonctionnelles & Interface Utilisateur (UX)

### 4.1 Sélecteur de Mode dans l'Onglet Mix Idéal
Dans l'en-tête de l'onglet `Mix Idéal`, un sélecteur à deux boutons permet de choisir le modèle :
- **Mode 1 : `🏭 Horizon Fixé (Atelier Fermé)`** *(mode actuel)*
  - Horizon en jours ou automatique, contrainte de fin stricte avant l'heure de fermeture du dernier jour.
- **Mode 2 : `🔄 Régime Stabilisé (Lot Quotidien 24h)`** *(nouveau mode)*
  - Horizon fixé sur une rotation de 24h.
  - Champ de saisie : **Heure d'arrivée du lot** (défaut : `06:00`, synchronisée avec l'ouverture du poste 1 Démontage).
  - Option de répartition : « Maximisation automatique de la charge de chaque opération » (défaut) OU « Proportions cibles / Quotas ».

### 4.2 Affichage des Résultats du Lot Quotidien
- **Carte KPI principale :**
  - Taille du lot quotidien : **$N$ essieux / jour**.
  - Taux de charge global moyen de l'atelier (ex : `84.2 %`).
  - Poste goulot identifié avec son taux de charge (ex : Reprofilage à `98 %`).
- **Composition du lot :**
  - Répartition par consistance avec jauges et pourcentages (ex : 11 IS1 [69 %], 5 IS2 [31 %]).
- **Séquencement quotidien Heijunka :**
  - Ruban visuel de passage ordonnancé pour le lot du matin (ex : `IS1` $\to$ `IS2` $\to$ `IS1` $\to$ `IS1` $\to$ `IS2` ...).
- **Actions disponibles :**
  - `▶️ Simuler en Régime Stabilisé (5 Jours)` : Transfère instantanément le lot calculé vers l'onglet 4 (Régime Stabilisé), commute l'affichage sur l'onglet 4 et lance la simulation multi-jours 5 jours complète avec affichage du tableau de saturation et du Gantt.

### 4.3 Passerelle depuis l'Onglet Régime Stabilisé
Dans l'onglet `Régime Stabilisé`, ajout d'un bouton d'action au-dessus des champs d'objectifs journaliers :
- **`🎯 Calculer le Lot Idéal (Charge Max)`** : Interroge le solveur de régime stabilisé et remplit automatiquement les inputs d'objectifs avec la taille et le mix optimaux.

---

## 5. Architecture Logicielle & Double Implémentation

Pour garantir le respect du Mode A (100 % autonome dans le navigateur sans serveur) et du Mode B (serveur Flask / PostgreSQL) :

```
┌───────────────────────────────────────────────────────────────────────────────┐
│                                   FRONTEND                                    │
│  index.html          : Sélecteur de mode Mix Idéal, ruban Heijunka            │
│  js/idealmix.js      : Méthode computeSteadyStateMix(consistances, postes)    │
│  js/steadystate.js   : Bouton d'importation "Calculer le Lot Idéal"           │
└──────────────────────────────────────┬────────────────────────────────────────┘
                                       │ (Appel API en Mode B)
                                       ▼
┌───────────────────────────────────────────────────────────────────────────────┐
│                                BACKEND PYTHON                                 │
│  backend/idealmix.py    : IdealMixPlanner.compute_steady_state_mix(...)        │
│  backend/steadystate.py : Refactorisation de la vérification de stabilité     │
│  app.py                 : Route POST /api/idealmix/steadystate                │
└───────────────────────────────────────────────────────────────────────────────┘
```

---

## 6. Choix Laissés à l'Appréciation du Constructeur

1. **Format exact du ruban de séquence Heijunka :** Utilisation des pastilles de couleur existantes des consistances avec numérotation de position ($1, 2, \dots, N$).
2. **Seuil d'alerte pour poste sous-chargé :** Affichage d'un avertissement visuel discret si un poste reste sous la barre des 30% d'utilisation malgré l'optimisation.
3. **Synchronisation d'état :** Stockage du dernier mix calculé dans `appState.steadyStateIdealMix` pour consultation immédiate entre onglets sans recalcul superflu.

---

## 7. Stratégie de Test & Critères d'Acceptation

### 7.1 Tests Automatisés (Pytest)
Fichier dédié `tests/test_idealmix_steadystate.py` :
1. `test_steady_state_mix_unconstrained_maximizes_all_operations` : Vérifie qu'en l'absence de contrainte, le solveur incorpore des essieux IS2 pour faire monter la charge des postes spécifiques (grenaillage).
2. `test_steady_state_mix_respects_24h_capacity` : Vérifie qu'aucun poste ne dépasse 100% de charge sur la rotation de 24h et que les tampons ne saturent pas.
3. `test_steady_state_mix_with_target_ratios` : Vérifie le respect des quotas ou ratios imposés par l'utilisateur.
4. `test_steady_state_heijunka_sequencing` : Vérifie que le séquencement produit espace régulièrement les IS2 sans les regrouper.
5. `test_api_steady_state_mix_endpoint` : Valide la route Flask `POST /api/idealmix/steadystate`.

### 7.2 Critères d'Acceptation Utilisateur
1. Dans l'onglet *Mix Idéal*, le basculement vers le mode *Régime Stabilisé (Lot Quotidien 24h)* est immédiat.
2. Le clic sur *Calculer le Mix* affiche en moins de 50 ms la taille du lot quotidien $N$, sa ventilation IS1/IS2 et l'ordre d'injection Heijunka.
3. Le bouton *Simuler en Régime Stabilisé (5 Jours)* bascule vers l'onglet Régime Stabilisé et affiche le comportement dynamique sans dérive d'encours.
4. Dans l'onglet *Régime Stabilisé*, le bouton *Calculer le Lot Idéal* pré-remplit les objectifs sans erreur.
