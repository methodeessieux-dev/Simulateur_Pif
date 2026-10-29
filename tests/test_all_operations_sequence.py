"""
tests/test_all_operations_sequence.py — Validation de la séquentialité de TOUTES les opérations
pour l'ensemble des consistances et des essieux simulés.
"""

import json
from collections import defaultdict
from backend.simulator import Simulator


def test_consistances_gammes_order():
    """Vérifie que pour toutes les consistances, Expertise précède le Reprofilage."""
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    for c in cfg["consistances"]:
        ops = c["operations"]
        exp_idx = next((i for i, op in enumerate(ops) if "Expertise" in op["nom"]), None)
        rep_idx = next((i for i, op in enumerate(ops) if "Reprofilage" in op["nom"]), None)
        if exp_idx is not None and rep_idx is not None:
            assert exp_idx < rep_idx, (
                f"Dans la consistance '{c['nom']}', Expertise (étape {exp_idx+1}) "
                f"doit impérativement être avant Reprofilage (étape {rep_idx+1}) !"
            )


def test_simulation_all_operations_no_overlap():
    """Vérifie que pour 100% des opérations de 100% des essieux, aucune opération ne débute avant la fin de la précédente."""
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    postes = cfg["postes"]
    consistances = cfg["consistances"]

    # Créer un échantillon mixte d'essieux
    essieux = []
    for c in consistances:
        for i in range(10):
            essieux.append({
                "id": f"{c['nom']}_{i+1}",
                "nom": f"{c['nom']}-{i+1}",
                "consistanceId": c["id"],
                "arrivalTime": i * 10,
            })

    sim = Simulator()
    res = sim.simulate(essieux, postes, consistances, {})
    tasks = res["tasks"]

    # 1. Par essieu : vérification de la stricte séquentialité
    by_essieu = defaultdict(list)
    for t in tasks:
        by_essieu[t["essieuxNom"]].append(t)

    for ename, etasks in by_essieu.items():
        for i in range(1, len(etasks)):
            prev_op = etasks[i - 1]
            curr_op = etasks[i]

            # Début de l'opération courante >= Fin d'usinage de la précédente
            assert curr_op["start"] >= prev_op["end"], (
                f"Essieu {ename} : {curr_op['operationNom']} débute à {curr_op['start']} "
                f"alors que {prev_op['operationNom']} n'est pas terminée (fin={prev_op['end']}) !"
            )

            # Début de l'opération courante >= Départ effectif de la précédente (blocage éventuel)
            assert curr_op["start"] >= prev_op["departure"], (
                f"Essieu {ename} : {curr_op['operationNom']} débute à {curr_op['start']} "
                f"alors que {prev_op['operationNom']} bloque encore son poste (départ={prev_op['departure']}) !"
            )

    # 2. Par emplacement machine : non-chevauchement
    by_poste_slot = defaultdict(list)
    for t in tasks:
        by_poste_slot[(t["posteId"], t["slotIdx"])].append(t)

    for (pid, slot), stasks in by_poste_slot.items():
        stasks.sort(key=lambda x: x["start"])
        for i in range(1, len(stasks)):
            t_prev = stasks[i - 1]
            t_curr = stasks[i]
            assert t_curr["start"] >= t_prev["departure"], (
                f"Poste {t_curr['posteNom']} (slot {slot}) : collision entre {t_curr['essieuxNom']} "
                f"(début={t_curr['start']}) et {t_prev['essieuxNom']} (départ={t_prev['departure']}) !"
            )
