"""
tests/test_idealmix_steadystate.py — Tests unitaires pour le solveur de mix idéal
en régime stabilisé (lot quotidien 24h) avec saturation globale et calibrage par simulation.
"""

import json
import copy
import pytest
from backend.idealmix import IdealMixPlanner
from backend.simulator import simulator


@pytest.fixture
def workshop_config():
    with open("config.json", "r", encoding="utf-8") as f:
        return json.load(f)


def test_steady_state_mix_unconstrained_maximizes_all_operations(workshop_config):
    """Vérifie que le mix calculé sur 24h sans contrainte contient à la fois IS1 et IS2 pour activer la grenailleuse."""
    planner = IdealMixPlanner()
    postes = workshop_config["postes"]
    consistances = workshop_config["consistances"]

    res = planner.compute_steady_state_mix(consistances, postes)

    assert res["success"] is True
    assert res["total"] > 0
    assert isinstance(res["mix"], dict)

    is1_id = consistances[0]["id"]
    is2_id = consistances[1]["id"]

    # Le mix doit contenir à la fois IS1 et IS2 pour solliciter toutes les opérations
    assert res["mix"].get(is1_id, 0) > 0, "Le mix doit inclure des essieux IS1"
    assert res["mix"].get(is2_id, 0) > 0, "Le mix doit inclure des essieux IS2 pour la grenailleuse"

    # Trouver le poste Grenaillage
    gren_poste = next((p for p in postes if "Grenaillage" in p["nom"]), None)
    assert gren_poste is not None
    assert res["rates"][gren_poste["id"]] > 0, "Le taux d'utilisation de la grenailleuse doit être > 0%"

    assert res["averageLoad"] > 0
    assert res["bottleneckPosteId"] is not None
    assert res["stable"] is True
    assert len(res["sequence"]) == res["total"]


def test_steady_state_mix_respects_24h_capacity(workshop_config):
    """Vérifie que pour tous les postes, le temps consommé par le lot quotidien reste inférieur ou égal à la capacité d'ouverture 24h."""
    planner = IdealMixPlanner()
    postes = workshop_config["postes"]
    consistances = workshop_config["consistances"]

    # 1. Test sans contrainte
    res = planner.compute_steady_state_mix(consistances, postes)
    assert res["success"] is True
    for pid, rate in res["rates"].items():
        assert rate <= 100.0, f"Le poste {pid} dépasse 100% de charge sur 24h ({rate}%)"

    # 2. Test avec contraintes minimales imposées
    is1_id = consistances[0]["id"]
    is2_id = consistances[1]["id"]
    constraints = {is1_id: {"min": 6}, is2_id: {"min": 4}}
    res_constrained = planner.compute_steady_state_mix(consistances, postes, constraints=constraints)
    assert res_constrained["success"] is True
    assert res_constrained["mix"][is1_id] >= 6
    assert res_constrained["mix"][is2_id] >= 4
    for pid, rate in res_constrained["rates"].items():
        assert rate <= 100.0, f"Le poste {pid} dépasse 100% de charge sur 24h ({rate}%)"


def test_steady_state_mix_with_target_ratios(workshop_config):
    """Vérifie qu'avec un ratio imposé (ex: 50% IS1, 50% IS2), les proportions sont respectées."""
    planner = IdealMixPlanner()
    postes = workshop_config["postes"]
    consistances = workshop_config["consistances"]
    is1_id = consistances[0]["id"]
    is2_id = consistances[1]["id"]

    # Cas 50% / 50%
    target_ratios = {is1_id: 0.5, is2_id: 0.5}
    res = planner.compute_steady_state_mix(consistances, postes, target_ratios=target_ratios)

    assert res["success"] is True
    q1 = res["mix"][is1_id]
    q2 = res["mix"][is2_id]
    assert q1 > 0 and q2 > 0
    # À 50/50, la différence entre les deux quantités ne doit pas excéder 1 essieu
    assert abs(q1 - q2) <= 1, f"Les quantités IS1 ({q1}) et IS2 ({q2}) doivent respecter le ratio 50/50"
    assert res["total"] == q1 + q2

    # Cas 70% IS1 / 30% IS2
    ratios_70_30 = {is1_id: 0.7, is2_id: 0.3}
    res_70_30 = planner.compute_steady_state_mix(consistances, postes, target_ratios=ratios_70_30)
    assert res_70_30["success"] is True
    q1_70 = res_70_30["mix"][is1_id]
    q2_30 = res_70_30["mix"][is2_id]
    assert q1_70 > q2_30, f"IS1 ({q1_70}) doit être supérieur à IS2 ({q2_30})"
    ratio_is1 = q1_70 / (q1_70 + q2_30)
    assert 0.60 <= ratio_is1 <= 0.80, f"Le ratio IS1 ({ratio_is1:.2f}) doit être proche de 70%"


def test_steady_state_mix_respects_buffer_limits(workshop_config):
    """Vérifie que la taille N issue du calibrage par simulation ne provoque aucun blocage d'encours infini."""
    planner = IdealMixPlanner()
    consistances = workshop_config["consistances"]

    # Configuration contraignante avec tampons réduits à 1 place sur postes critiques
    postes_tight_buffers = copy.deepcopy(workshop_config["postes"])
    for p in postes_tight_buffers:
        if "Grenaillage" in p["nom"] or "Décalage" in p["nom"] or "Remontage" in p["nom"]:
            p["capaciteTampon"] = 1

    res = planner.compute_steady_state_mix(consistances, postes_tight_buffers)
    assert res["success"] is True
    assert res["total"] > 0
    assert res["stable"] is True

    # Simuler la séquence générée avec le moteur de simulation événementielle
    sim_res = simulator.simulate(res["sequence"], postes_tight_buffers, consistances)
    total_blocage = sim_res["stats"].get("totalBlocage", 0)

    # La simulation ne doit pas présenter de blocage infini ni de congestion majeure
    assert total_blocage <= 20, f"Le blocage total ({total_blocage} min) doit rester maîtrisé malgré les tampons réduits"
    assert sim_res["makespan"] <= 1800, f"Le lot quotidien doit se terminer dans les limites de la rotation (makespan={sim_res['makespan']})"


def test_steady_state_mix_infeasible_constraints(workshop_config):
    """Vérifie qu'un quota minimal impossible retourne une erreur explicite."""
    planner = IdealMixPlanner()
    consistances = workshop_config["consistances"]
    postes = workshop_config["postes"]
    is1_id = consistances[0]["id"]

    # 100 IS1 nécessitent 1100 min d'Expertise (ou 3000 min de Reprofilage), dépassant la capacité 24h
    res = planner.compute_steady_state_mix(consistances, postes, constraints={is1_id: {"min": 100}})
    assert res["success"] is False
    assert "dépassent la capacité journalière" in res["error"]
    assert res["total"] == 0


def test_steady_state_mix_empty_inputs():
    """Vérifie la robustesse avec des listes vides."""
    planner = IdealMixPlanner()
    res = planner.compute_steady_state_mix([], [])
    assert res["success"] is False
    assert res["total"] == 0

