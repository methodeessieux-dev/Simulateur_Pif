"""
tests/test_idealmix_steadystate.py — Tests unitaires pour le solveur de mix idéal
en régime stabilisé (lot quotidien 24h) avec saturation globale et calibrage par simulation.
"""

import json
import copy
import pytest
from backend.idealmix import IdealMixPlanner
from backend.simulator import simulator
from backend.steadystate import steady_state_planner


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


def test_steady_state_mix_achieves_high_bottleneck_saturation(workshop_config):
    """
    Vérifie que sur la configuration atelier réelle par défaut sans contraintes,
    le lot quotidien calculé atteint un volume N >= 24 essieux/jour
    et une saturation du poste goulot (Reprofilage) >= 90%.
    """
    planner = IdealMixPlanner()
    postes = workshop_config["postes"]
    consistances = workshop_config["consistances"]

    res = planner.compute_steady_state_mix(consistances, postes)

    assert res["success"] is True
    assert res["total"] >= 24, f"Le volume quotidien {res['total']} doit être >= 24 essieux/jour"
    assert res["stable"] is True, "Le régime permanent doit être validé stable"

    bn_id = res["bottleneckPosteId"]
    assert bn_id is not None
    bn_poste = next((p for p in postes if p["id"] == bn_id), None)
    assert bn_poste is not None
    assert "Reprofilage" in bn_poste["nom"], f"Le poste goulot attendu est le Reprofilage, obtenu : {bn_poste['nom']}"

    bn_load = res["rates"][bn_id]
    assert bn_load >= 90.0, f"Le taux de charge du poste goulot ({bn_load}%) doit être >= 90%"
    assert bn_load <= 100.0, f"Le poste goulot ne doit pas dépasser 100% ({bn_load}%)"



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

    # Vérification en régime continu sur multi-jours amorcé que le flux reste stable sans dérive d'encours
    multi_res = steady_state_planner.simulate_multi_day(res["mix"], 24, postes_tight_buffers, consistances, sim_days=3)
    assert multi_res["isStable"] is True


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


def test_heijunka_interleaving_spaces_is2(workshop_config):
    """
    Vérifie que le séquencement Heijunka (Bresenham) espace les essieux IS2 de façon régulière,
    interdit les regroupements consécutifs d'IS2 lorsque le ratio le permet,
    et injecte tous les attributs requis pour le simulateur.
    """
    planner = IdealMixPlanner()
    consistances = workshop_config["consistances"]
    is1_id = consistances[0]["id"]
    is2_id = consistances[1]["id"]

    # Cas 1 : 12 IS1 et 4 IS2 (Total 16, ratio 3:1)
    mix_12_4 = {is1_id: 12, is2_id: 4}
    seq_12_4 = planner.build_heijunka_sequence(mix_12_4, consistances)
    assert len(seq_12_4) == 16

    # Vérification des attributs de chaque essieu
    for i, ax in enumerate(seq_12_4):
        assert "id" in ax and ax["id"]
        assert "nom" in ax and ax["nom"]
        assert ax["consistanceId"] in (is1_id, is2_id)
        assert "arrivalTime" in ax

    is2_idx_12_4 = [i for i, ax in enumerate(seq_12_4) if ax["consistanceId"] == is2_id]
    assert len(is2_idx_12_4) == 4

    # Pas d'IS2 consécutifs
    for k in range(len(is2_idx_12_4) - 1):
        assert is2_idx_12_4[k + 1] - is2_idx_12_4[k] > 1, "Les essieux IS2 ne doivent pas être consécutifs"

    # Espacement strictement régulier (pas de 4 dans un lot de 16 avec 4 IS2)
    spacings_12_4 = [is2_idx_12_4[k + 1] - is2_idx_12_4[k] for k in range(len(is2_idx_12_4) - 1)]
    assert all(s == 4 for s in spacings_12_4), f"Espacements non uniformes : {spacings_12_4}"

    # Cas 2 : 11 IS1 et 5 IS2 (Total 16, ratio 2.2:1)
    mix_11_5 = {is1_id: 11, is2_id: 5}
    seq_11_5 = planner.build_heijunka_sequence(mix_11_5, consistances)
    assert len(seq_11_5) == 16
    is2_idx_11_5 = [i for i, ax in enumerate(seq_11_5) if ax["consistanceId"] == is2_id]
    assert len(is2_idx_11_5) == 5

    # Aucun IS2 consécutif : intervalle minimum >= 3 (au moins 2 IS1 intercalés)
    for k in range(len(is2_idx_11_5) - 1):
        diff = is2_idx_11_5[k + 1] - is2_idx_11_5[k]
        assert diff >= 3, f"IS2 trop rapprochés (diff={diff})"
        assert diff <= 4, f"IS2 trop espacés (diff={diff})"


def test_simulate_multi_day_continuous_pipeline_stability(workshop_config):
    """
    Vérifie qu'un lot quotidien équilibré sur 5 jours en flux continu est diagnostiqué
    STABLE par simulate_multi_day même si les dernières opérations du Jour 5 se terminent
    naturellement après 7200 min (traîne normale d'atelier en flux continu).
    """
    postes = workshop_config["postes"]
    consistances = workshop_config["consistances"]
    is1_id = consistances[0]["id"]
    is2_id = consistances[1]["id"]

    # Lot quotidien équilibré de 22 essieux (16 IS1 + 6 IS2)
    # Les postes sont tous sous 100% de saturation (Reprofilage ~75%, Contrôle final ~36%)
    # Mais le Contrôle final fermant à 13:15 le Jour 5, les dernières opérations se terminent le matin du Jour 6 (t > 7200 min).
    target_obj = {is1_id: 16, is2_id: 6}
    res = steady_state_planner.simulate_multi_day(target_obj, 24, postes, consistances, sim_days=5, auto_preload=False)

    assert res["totalAxlesSimulated"] == 110
    tasks = res["tasks"]

    # 1. Vérifier que la traîne naturelle dépasse bien 7200 min (condition du test de flux continu)
    has_tasks_after_7200 = any(t["end"] > 7200 for t in tasks)
    assert has_tasks_after_7200 is True, "Le test requiert que des tâches s'étalent au-delà de 7200 min"

    # 2. Critère de stabilité : le diagnostic global doit être STABLE (pas de faux positif)
    assert res["isStable"] is True, "Le régime stabilisé doit être STABLE malgré les tâches achevées après 7200 min"

    # 3. Chaque poste doit être validé stable car aucune charge ne dépasse 100%
    for pid, pinfo in res["saturationByPoste"].items():
        assert pinfo["saturationRate"] <= 100, f"Le poste {pinfo['nom']} est saturé à {pinfo['saturationRate']}% > 100%"
        assert pinfo["isStable"] is True, f"Le poste {pinfo['nom']} ne doit pas être invalidé par la traîne de fin de période"


def test_api_steady_state_mix_endpoint(workshop_config):
    """Vérifie l'intégration de la route POST /api/idealmix/steadystate."""
    from app import app
    client = app.test_client()

    payload = {
        "consistances": workshop_config["consistances"],
        "postes": workshop_config["postes"],
        "constraints": {},
        "targetRatios": {},
        "batchArrivalTime": "06:00",
    }

    resp = client.post("/api/idealmix/steadystate", json=payload)
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["success"] is True
    assert data["total"] > 0
    assert isinstance(data["mix"], dict)
    assert isinstance(data["rates"], dict)
    assert data["averageLoad"] > 0
    assert data["bottleneckPosteId"] is not None
    assert isinstance(data["sequence"], list)
    assert len(data["sequence"]) == data["total"]
    assert data["stable"] is True


def test_api_steady_state_mix_infeasible(workshop_config):
    """Vérifie le traitement d'erreur gracieuse pour POST /api/idealmix/steadystate."""
    from app import app
    client = app.test_client()

    consistances = workshop_config["consistances"]
    is1_id = consistances[0]["id"]

    # 1. Quota impossible (100 IS1)
    payload_infeasible = {
        "consistances": consistances,
        "postes": workshop_config["postes"],
        "constraints": {is1_id: {"min": 100}},
    }
    resp_inf = client.post("/api/idealmix/steadystate", json=payload_infeasible)
    assert resp_inf.status_code == 400
    data_inf = resp_inf.get_json()
    assert data_inf["success"] is False
    assert "error" in data_inf

    # 2. Entrées vides
    resp_empty = client.post("/api/idealmix/steadystate", json={"consistances": [], "postes": []})
    assert resp_empty.status_code == 400
    data_empty = resp_empty.get_json()
    assert data_empty["success"] is False
    assert "error" in data_empty


def test_steady_state_cycle_gantt_has_immediate_downstream_activity(workshop_config):
    """
    Vérifie que lors du calcul des heures et tâches idéales en régime permanent avec target_obj,
    l'extraction du cycle du Jour 3 comporte des tâches actives dès t=0 (06:00) sur les postes aval
    (ex: Reprofilage, Grenaillage, Remontage) grâce aux encours de la veille.
    """
    postes = workshop_config["postes"]
    consistances = workshop_config["consistances"]

    planner = IdealMixPlanner()
    mix_res = planner.compute_steady_state_mix(consistances, postes)
    assert mix_res["success"] is True
    target_obj = mix_res["mix"]
    daily_sequence = mix_res["sequence"]

    hours_res = steady_state_planner.calculate_ideal_hours(
        daily_sequence,
        postes,
        consistances,
        start_hour_str="06:00",
        freeze_start_hour=True,
        auto_preload=False,
        target_obj=target_obj,
        steady_state_day=3,
    )

    assert hours_res is not None
    assert hours_res.get("day") == 3, "Le cycle extrait doit indiquer le Jour 3 (régime permanent)"
    tasks = hours_res.get("tasks", [])
    assert len(tasks) > 0, "Le cycle du Jour 3 doit comporter des tâches"

    # Toutes les tâches doivent se situer dans la fenêtre horloge [360, 1800[ (06:00 -> 06:00)
    pmap = {p["id"]: p for p in postes}
    for t in tasks:
        assert 360 <= t["start"] < 1800, f"Task start hors fenêtre journalière: {t['start']}"
        assert 360 < t["end"] <= 1800, f"Task end hors fenêtre journalière: {t['end']}"
        assert t["start"] <= t["end"]
        p = pmap[t["posteId"]]
        oh, om = map(int, p["openStart"].split(":"))
        eh, em = map(int, p["openEnd"].split(":"))
        assert t.get("openStart") == oh * 60 + om, f"openStart réel du poste attendu: {t.get('openStart')}"
        assert t.get("openEnd") == eh * 60 + em, f"openEnd réel du poste attendu: {t.get('openEnd')}"
        # Fins de poste respectées : aucune tâche ne démarre après la fermeture du poste
        if t["openEnd"] < 1440:
            assert not (t["openEnd"] <= t["start"] < 1440), (
                f"Tâche démarrée après fin de poste {p['nom']}: {t['start']} >= {t['openEnd']}"
            )
        for bs, be in t.get("blocageSegments", []):
            assert 360 <= bs < be <= 1800, f"Segment de blocage hors limites: [{bs}, {be}]"

    # Postes aval clés qui doivent être immédiatement actifs dès l'ouverture à 06:00 (t=360)
    # grâce aux encours laissés dans les tampons à la fermeture du Jour 2
    downstream_keywords = ["Remontage", "Reprofilage", "Contrôle final"]
    immediate_tasks = [
        t for t in tasks
        if t["start"] == 360 and any(kw in t["posteNom"] for kw in downstream_keywords)
    ]

    assert len(immediate_tasks) > 0, (
        "En régime permanent établi (Jour 3), les postes aval doivent traiter les encours "
        "de la veille dès l'ouverture à 06:00 (t=0 min)."
    )

    # Vérification que le dictionnaire des heures recommandées est valide
    postes_hours = hours_res.get("postesHours", {})
    assert len(postes_hours) > 0
    for p in postes:
        assert p["id"] in postes_hours
        ph = postes_hours[p["id"]]
        assert "active" in ph
        assert "openStart" in ph
        assert "openEnd" in ph


def test_steady_state_shared_resource_saturation_unstable():
    """Lot quotidien donnant 60% sur p1 et 60% sur p2 sous OpA -> saturationByRessource['OpA']==120 et isStable==False."""
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "07:00", "openEnd": "17:00", "ressourcePartagee": "OpA"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "openStart": "07:00", "openEnd": "17:00", "ressourcePartagee": "OpA"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "IS1",
            "operations": [
                {"posteId": "p1", "duree": 60, "nom": "Op 1"},
                {"posteId": "p2", "duree": 60, "nom": "Op 2"},
            ],
        }
    ]
    res = steady_state_planner.simulate_multi_day({"c1": 6}, 24, postes, consistances, sim_days=3)
    assert res["saturationByPoste"]["p1"]["saturationRate"] == 60
    assert res["saturationByPoste"]["p2"]["saturationRate"] == 60
    assert res["saturationByPoste"]["p1"]["isStable"] is True
    assert res["saturationByPoste"]["p2"]["isStable"] is True
    assert "saturationByRessource" in res
    assert "OpA" in res["saturationByRessource"]
    assert res["saturationByRessource"]["OpA"]["saturationRate"] == 120
    assert res["saturationByRessource"]["OpA"]["isStable"] is False
    assert res["isStable"] is False


def test_steady_state_mix_shared_resource_caps_and_bottleneck():
    """compute_steady_state_mix plafonne par la ressource partagée, détecte le goulot et remplit ressourcesLoad."""
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "07:00", "openEnd": "13:00", "ressourcePartagee": "OpA"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "openStart": "07:00", "openEnd": "13:00", "ressourcePartagee": "OpA"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "IS1",
            "operations": [
                {"posteId": "p1", "duree": 30, "nom": "Op 1"},
                {"posteId": "p2", "duree": 30, "nom": "Op 2"},
            ],
        }
    ]
    res = planner.compute_steady_state_mix(consistances, postes)
    assert res["success"] is True
    assert res["total"] == 6
    assert res["stable"] is True
    assert "ressourcesLoad" in res
    assert "OpA" in res["ressourcesLoad"]
    assert res["ressourcesLoad"]["OpA"]["percent"] == 100.0
    assert res["bottleneckPosteId"] == "OpA"
    assert res["bottleneckNom"] == "OpA (Poste 1 + Poste 2)"
    assert res["bottleneckPercent"] == 100.0

    # Quota minimal dépassant OpA mais inférieur à chaque poste individuel
    res_inf = planner.compute_steady_state_mix(consistances, postes, constraints={"c1": {"min": 7}})
    assert res_inf["success"] is False
    assert "dépassent la capacité journalière" in res_inf["error"]
    assert "OpA" in res_inf["error"]


def test_steady_state_mix_shared_resource_with_target_ratios():
    """Vérifie target_ratios avec ressource partagée dans compute_steady_state_mix."""
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "07:00", "openEnd": "13:00", "ressourcePartagee": "OpA"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "openStart": "07:00", "openEnd": "13:00", "ressourcePartagee": "OpA"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "IS1",
            "operations": [
                {"posteId": "p1", "duree": 20, "nom": "Op 1"},
                {"posteId": "p2", "duree": 20, "nom": "Op 2"},
            ],
        },
        {
            "id": "c2",
            "nom": "IS2",
            "operations": [
                {"posteId": "p1", "duree": 40, "nom": "Op 1"},
                {"posteId": "p2", "duree": 40, "nom": "Op 2"},
            ],
        },
    ]
    res = planner.compute_steady_state_mix(consistances, postes, target_ratios={"c1": 0.5, "c2": 0.5})
    assert res["success"] is True
    assert res["stable"] is True
    assert res["ressourcesLoad"]["OpA"]["usedMinutes"] <= 360.0
    assert res["ressourcesLoad"]["OpA"]["percent"] <= 100.0
    assert abs(res["mix"]["c1"] - res["mix"]["c2"]) <= 1


def test_steady_state_shared_resource_day3_work_segments():
    """Jour 3 (steady_state_day=3) normalise workSegments et duree dans [base, base+1440], y compris à cheval sur J2/J3 et J3/J4."""
    # Cas 1 : Fenêtre 00:00 -> 24:00 (base=0) avec tâche coupée à minuit à cheval sur J2/J3 et tâche à cheval sur J3/J4
    postes_boundary = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "22:00", "openEnd": "24:00", "ressourcePartagee": "OpA"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "openStart": "00:00", "openEnd": "23:50", "ressourcePartagee": "OpA"},
    ]
    cons_boundary = [
        {
            "id": "c1",
            "nom": "IS1",
            "operations": [
                {"posteId": "p1", "duree": 90, "nom": "Op 1"},
                {"posteId": "p2", "duree": 60, "nom": "Op 2"},
            ],
        }
    ]
    res_b = steady_state_planner.calculate_ideal_hours(
        [], postes_boundary, cons_boundary,
        start_hour_str="00:00", freeze_start_hour=True, auto_preload=False,
        target_obj={"c1": 1}, steady_state_day=3,
    )
    assert res_b["day"] == 3
    assert len(res_b["tasks"]) == 3
    for t in res_b["tasks"]:
        assert 0 <= t["start"] < t["end"] <= 1440
        assert isinstance(t.get("workSegments"), list) and len(t["workSegments"]) > 0
        for ws, we in t["workSegments"]:
            assert 0 <= ws < we <= 1440, f"workSegment hors [0, 1440]: [{ws}, {we}]"
            assert t["start"] <= ws and we <= t["end"], f"workSegment [{ws}, {we}] hors [{t['start']}, {t['end']}]"
        assert t["duree"] == sum(we - ws for ws, we in t["workSegments"])

    # La tâche p2 héritée de J2 (segments [2850, 2870] sur J2 et [2880, 2920] sur J3) -> [0, 40] avec duree=40
    t_j2_j3 = next(t for t in res_b["tasks"] if t["posteId"] == "p2" and t["start"] == 0)
    assert t_j2_j3["end"] == 40
    assert t_j2_j3["workSegments"] == [[0, 40]]
    assert t_j2_j3["duree"] == 40

    # La tâche p2 à cheval sur J3/J4 ([4290, 4310] sur J3 et [4320, 4360] sur J4) -> [1410, 1430] avec duree=20
    t_j3_j4 = next(t for t in res_b["tasks"] if t["posteId"] == "p2" and t["start"] == 1410)
    assert t_j3_j4["end"] == 1440
    assert t_j3_j4["workSegments"] == [[1410, 1430]]
    assert t_j3_j4["duree"] == 20

    # Cas 2 : Fenêtre 06:00 -> 06:00 (base=360) avec ressource partagée active en Jour 3
    postes_std = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "06:00", "openEnd": "14:00", "ressourcePartagee": "OpA"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "openStart": "06:00", "openEnd": "18:00", "ressourcePartagee": "OpA"},
    ]
    cons_std = [
        {
            "id": "c1",
            "nom": "IS1",
            "operations": [
                {"posteId": "p1", "duree": 30, "nom": "Op 1"},
                {"posteId": "p2", "duree": 45, "nom": "Op 2"},
            ],
        }
    ]
    res_std = steady_state_planner.calculate_ideal_hours(
        [], postes_std, cons_std,
        start_hour_str="06:00", freeze_start_hour=True, auto_preload=False,
        target_obj={"c1": 4}, steady_state_day=3,
    )
    assert res_std["day"] == 3
    assert len(res_std["tasks"]) > 0
    for t in res_std["tasks"]:
        assert 360 <= t["start"] < t["end"] <= 1800
        assert isinstance(t.get("workSegments"), list) and len(t["workSegments"]) > 0
        for ws, we in t["workSegments"]:
            assert 360 <= ws < we <= 1800, f"workSegment hors [360, 1800]: [{ws}, {we}]"
            assert t["start"] <= ws and we <= t["end"]
        assert t["duree"] == sum(we - ws for ws, we in t["workSegments"])






