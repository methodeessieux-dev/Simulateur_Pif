# Spécification Technique — Stock Tampon Amont et Ordonnancement avec Blocage (Blocking Flow Shop)

**Date :** 2026-10-27  
**Projet :** Simulateur AtEs (Atelier Maintenance Essieux Wagons LORMAFER)  
**Auteur :** Antigravity AI & Ingénierie Méthodes LORMAFER  
**Statut :** Validé en brainstorming (Approche 1 : Modèle événementiel exact avec blocage machine)

---

## 1. Contexte et Objectifs

Dans l'atelier de maintenance d'essieux (AtEs), chaque poste de travail physique (Démontage, Mesures automatisées, Grenaillage, Reprofilage, Expertise, Peinture, Contrôle final) dispose d'une zone au sol ou d'un convoyeur d'attente à capacité limitée situé juste en amont du poste (file d'attente / stock tampon amont).

Jusqu'à présent, le simulateur considérait des stocks tampons illimités : un essieu ayant terminé son usinage sur un poste A pouvait immédiatement libérer ce poste et attendre indéfiniment devant le poste B, même si la zone d'attente du poste B était encombrée.

### Objectifs de la fonctionnalité :
1. **Paramétrage du stock tampon amont** pour chaque poste de travail : capacité maximale finie ($C \ge 0$) ou illimitée.
2. **Prise en compte de la contrainte de blocage machine (*Blocking Flow Shop*)** : lorsqu'un essieu termine sur le poste $A$ mais que le stock tampon du poste suivant $B$ est saturé, l'essieu reste immobilisé sur le poste $A$. Le poste $A$ demeure bloqué et ne peut accueillir aucun autre essieu sur cet emplacement tant que l'essieu bloqué ne peut être transféré vers le tampon de $B$.
3. **Optimisation d'ordonnancement sous contrainte de blocage** : les moteurs d'optimisation (NEH, Algorithme Génétique, Recherche Exhaustive) intègrent directement ce calcul pour déterminer la séquence d'essieux minimisant le *makespan* tout en évitant les congestions d'atelier.
4. **Visualisation et KPIs LORMAFER** : visualisation sur le diagramme de Gantt des périodes d'usinage et des périodes de blocage machine, et calcul des métriques de temps de blocage par poste.

---

## 2. Modèle de Données & Persistance

### 2.1. Base de données PostgreSQL (`essieux_postes`)

La colonne `capacite_tampon` est ajoutée à la table `essieux_postes` :
```sql
ALTER TABLE essieux_postes ADD COLUMN IF NOT EXISTS capacite_tampon INTEGER DEFAULT NULL;
```
- `capacite_tampon IS NULL` ou `< 0` : Stock tampon illimité (comportement historique, aucun blocage en amont).
- `capacite_tampon = 0` : Aucun stockage amont (l'essieu ne peut quitter le poste amont que si un emplacement d'usinage est immédiatement disponible sur le poste aval).
- `capacite_tampon = N` ($N > 0$) : Au maximum $N$ essieux peuvent patienter simultanément dans la file d'attente amont du poste.

### 2.2. Configuration JSON (`config.json` et `localStorage`)

Chaque objet poste est enrichi de la propriété optionnelle `capaciteTampon` :
```json
{
  "id": "p_1781079461731_dxw3q",
  "nom": "Reprofilage",
  "emplacements": 2,
  "capaciteTampon": 2,
  "openStart": "06:00",
  "openEnd": "13:15"
}
```

---

## 3. Moteur de Simulation Événementielle (Python & JavaScript)

Le simulateur (`backend/simulator.py` et `js/simulator.js`) est mis à jour pour implémenter le modèle exact de file d'attente finie et de blocage machine.

### 3.1. Définitions et Variables d'État

Pour chaque poste de travail $p$ :
- `emplacements` : nombre de machines/slots parallèles traitant les essieux.
- `capaciteTampon` : capacité maximale de la file d'attente amont (ou `null` pour illimitée).
- `slots` : tableau de taille `emplacements` mémorisant l'instant de disponibilité de chaque emplacement.
- `bufferEvents` : historique des créneaux d'occupation de la file d'attente amont.

### 3.2. Cycle de Vie d'une Opération avec Tampon et Blocage

Pour un essieu $E$ réalisant une opération $k$ sur le poste $P_k$ :

1. **Arrivée à la porte du poste $P_k$** :
   - L'essieu est prêt à entrer au poste $P_k$ à l'heure $T_{arrivee} = T_{fin\_op\_precedente} + \text{delai}$.
   - Il entre dans le stock tampon amont de $P_k$ à $T_{arrivee}$.

2. **Entrée en usinage sur un slot libre de $P_k$** :
   - Le slot se libère à $T_{slot\_libre}$.
   - Début effectif d'usinage : $T_{debut} = \max(T_{arrivee}, T_{slot\_libre})$, ajusté selon les plages horaires d'ouverture du poste (`add_active_minutes`).
   - L'entrée en usinage à $T_{debut}$ **libère immédiatement une place** dans le stock tampon amont de $P_k$.
   - Temps d'attente en tampon amont : $\text{attenteTampon} = T_{debut} - T_{arrivee}$.

3. **Fin d'usinage** :
   - L'usinage s'achève à $T_{fin} = \text{add_active_minutes}(T_{debut}, \text{duree})$.

4. **Évacuation vers le poste suivant $P_{k+1}$ ou blocage sur le slot de $P_k$** :
   - Si $k$ est la dernière opération de la gamme :
     - L'essieu quitte immédiatement l'atelier : $T_{depart} = T_{fin}$.
     - Blocage = 0.
   - Si $k$ est suivi d'une opération sur le poste $P_{k+1}$ ayant une capacité de tampon finie $C$ :
     - On vérifie le nombre d'essieux présents dans le tampon de $P_{k+1}$ à l'instant $T_{fin} + \text{delai}$.
     - **Cas fluide (Tampon amont aval disponible)** :
       Si l'effectif en tampon à cet instant est $< C$, l'essieu peut être transféré.
       $T_{depart} = T_{fin}$.
       $\text{blocage} = 0$.
     - **Cas bloqué (Tampon amont aval saturé)** :
       Si le tampon de $P_{k+1}$ contient déjà $C$ essieux, l'essieu **reste immobilisé sur le slot de $P_k$**.
       Le créneau de libération $T_{depart}$ correspond au plus tôt à l'instant où un essieu en attente dans le tampon de $P_{k+1}$ commence son usinage (ce qui libère une place dans le tampon).
       $\text{blocage} = T_{depart} - T_{fin}$.
   - **Mise à jour du slot de $P_k$** :
     L'emplacement de $P_k$ est indisponible pour tout autre essieu jusqu'à $T_{depart}$.
     `slot_disponible = T_depart`.

### 3.3. Structure enrichie d'une Tâche simulée

Chaque tâche retournée par le simulateur contient désormais :
```javascript
{
  essieuxId: "essieu_01",
  posteId: "p1",
  operationNom: "Démontage",
  slotIdx: 0,
  start: 420,          // Début usinage (minutes depuis J0 00:00)
  end: 450,            // Fin d'usinage
  departure: 465,      // Sortie effective du poste après blocage
  duree: 30,           // Durée utile d'usinage (end - start)
  blocage: 15,         // Durée de blocage machine (departure - end)
  attenteTampon: 10,   // Durée d'attente dans le stock tampon amont
  delai: 0
}
```

---

## 4. Algorithmes d'Optimisation (NEH & Métaheuristiques)

L'optimiseur (`backend/optimizer.py` et `js/optimizer.js`) évalue chaque séquence candidate avec `simulator.simulate(sequence, postes, consistances, preloads)`.
- **Fonction objectif** : Minimiser le `makespan` global ($T_{makespan} = \max(T_{departure})$ de toutes les tâches).
- Grâce à l'intégration du blocage dans le simulateur, l'algorithme NEH et l'algorithme génétique pénalisent naturellement les séquences qui engorgent les tampons amonts des postes lents et favorisent l'écoulement fluide des essieux.

---

## 5. Interface Utilisateur & Expérience Graphique (Charte LORMAFER)

### 5.1. Onglet Configuration
1. **Formulaire "Ajouter un poste"** :
   - Ajout d'un champ numérique : `Stock tampon amont (places)` avec valeur par défaut vide (illimité) et placeholder `Illimité`.
2. **Liste des postes configurés** :
   - Badge visuel sur chaque carte de poste : `📦 Tampon : 2 places` (ou `📦 Tampon : Illimité`).
   - Possibilité d'éditer la capacité du tampon en ligne (champ direct ou bouton éditer).

### 5.2. Diagramme de Gantt
1. **Représentation visuelle d'une tâche** :
   - Bloc principal plein (couleur de la consistance) : durée d'usinage utile ($[T_{start}, T_{end}]$).
   - Zone hachurée ou biseautée orange/rouge ($[T_{end}, T_{departure}]$) : période de blocage sur machine avec motif CSS strié et liseré rouge d'alerte.
2. **Infobulle interactive (Tooltip)** :
   - Affiche clairement :
     - ⏱ Usinage : $X$ min
     - 📦 Attente tampon amont : $Y$ min
     - ⛔ Blocage machine : $Z$ min (avec motif explicatif : "Tampon aval saturé")

### 5.3. Panneau de Statistiques & Indicateurs
1. **Nouveaux indicateurs globaux** :
   - **Temps de blocage cumulé** (en minutes et heures).
   - **Taux de blocage atelier** (% du temps où des machines sont à l'arrêt en attente d'évacuation).
2. **Statistiques par poste** :
   - Décomposition du temps d'occupation entre **Temps d'usinage actif** et **Temps de blocage machine**.

---

## 6. Plan de Validation & Stratégie de Test

1. **Tests unitaires Python (`pytest`)** :
   - `test_tampon_illimite_retrocompatibilite` : vérifie que si `capaciteTampon` est `None`, le comportement reste strictement identique à la version actuelle.
   - `test_blocage_tampon_zero` : teste le blocage immédiat lorsqu'un poste aval sans tampon est occupé.
   - `test_tampon_capacite_finie` : vérifie qu'avec un tampon de taille 1 ou 2, l'essieu entre dans le tampon sans bloquer le poste amont, mais bloque dès que la capacité est atteinte.
   - `test_optimizer_avec_tampons` : vérifie que NEH ordonnance correctement avec les contraintes de tampons sans régression de performance.
2. **Tests d'intégration API (`test_api.py`)** :
   - Sauvegarde et relecture de la configuration avec `capaciteTampon`.
   - Simulation et optimisation via les endpoints `/api/simulate` et `/api/optimize`.
3. **Validation visuelle Frontend** :
   - Rendu des badges dans l'onglet Configuration.
   - Visualisation des hachures de blocage sur le Gantt.
