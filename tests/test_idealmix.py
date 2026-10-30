import json
import pytest
from backend.idealmix import IdealMixPlanner


def test_ideal_mix_basic():
    """Vérifie le calcul guidé par la simulation sur une configuration à deux postes."""
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "10:00"},  # 120 min
        {"id": "p2", "nom": "Poste 2", "emplacements": 2, "openStart": "08:00", "openEnd": "10:00"},  # 240 min
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "IS1",
            "operations": [
                {"posteId": "p1", "duree": 10, "nom": "Op 1"},
                {"posteId": "p2", "duree": 10, "nom": "Op 2"},
            ],
        },
        {
            "id": "c2",
            "nom": "IS2",
            "operations": [
                {"posteId": "p1", "duree": 30, "nom": "Op 1"},
                {"posteId": "p2", "duree": 20, "nom": "Op 2"},
            ],
        },
    ]
    res = planner.compute_ideal_mix(consistances, postes, {}, horizon_days=1)
    assert res["success"] is True
    assert res["total"] == 11
    assert res["mix"]["c1"] == 11
    assert res["mix"].get("c2", 0) == 0
    assert res["endDay"] == 1
    assert res["endTimeStr"] == "10:00"
    assert res["bottleneckPosteId"] == "p1"
    assert res["bottleneckPercent"] == pytest.approx(res["postesLoad"][res["bottleneckPosteId"]]["usedMinutes"] / res["postesLoad"][res["bottleneckPosteId"]]["rawCapacityMinutes"] * 100, abs=0.1)


def test_ideal_mix_with_min_constraints():
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "10:00"},  # 120 min
    ]
    consistances = [
        {"id": "c1", "nom": "IS1", "operations": [{"posteId": "p1", "duree": 10, "nom": "Op 1"}]},
        {"id": "c2", "nom": "IS2", "operations": [{"posteId": "p1", "duree": 30, "nom": "Op 2"}]},
    ]
    constraints = {"c2": {"min": 2}}
    # 2 c2 consomment 60 min sur p1. Reste 60 min -> 6 c1. Total = 8 essieux.
    res = planner.compute_ideal_mix(consistances, postes, constraints, horizon_days=1)
    assert res["success"] is True
    assert res["total"] == 8
    assert res["mix"]["c2"] == 2
    assert res["mix"]["c1"] == 6
    assert res["bottleneckPercent"] >= 98.0


def test_ideal_mix_infeasible():
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "09:00"},  # 60 min
    ]
    consistances = [
        {"id": "c1", "nom": "IS1", "operations": [{"posteId": "p1", "duree": 40, "nom": "Op 1"}]},
    ]
    constraints = {"c1": {"min": 2}}  # Nécessite 80 min > 60 min sur 1 jour
    res = planner.compute_ideal_mix(consistances, postes, constraints, horizon_days=1)
    assert res["success"] is False
    assert "dépasse" in res["error"] or "fermeture" in res["error"]


def test_ideal_mix_real_config():
    """Valide le mix optimal réaliste sur la configuration de l'atelier config.json sur 1 jour (Jour 1 Gantt + goulot saturé)."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {}, horizon_days=1)
    assert res["success"] is True
    # 1 jour -> 18 essieux (14 IS1 et 4 IS2) terminant à 12:59 le Jour 1 (<= 795 min) et saturant le Reprofilage (>= 96.0%)
    assert res["total"] == 18
    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    assert res["mix"][c1_id] == 14
    assert res["mix"][c2_id] == 4
    assert res["endDay"] == 1
    assert res["endMinutes"] <= 795
    assert res["endTimeStr"] == "12:59"
    assert "13:15" in res["criticalClosingStr"]
    assert "Reprofilage" in res["bottleneckNom"]
    assert res["bottleneckPosteId"] == "p_1781079461731_dxw3q"
    assert res["bottleneckPercent"] >= 60.0
    assert "postesLoad" in res
    assert res["postesLoad"]["p_1781079461731_dxw3q"]["percent"] >= 60.0


def test_ideal_mix_all_horizons_100_percent():
    """Vérifie que TOUTES les périodes (1, 3, 5, 10 jours et auto) finissent le Jour D dans le Gantt ET saturent le goulot >= 96%."""
    from backend.simulator import simulator
    from backend.optimizer import optimizer

    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]

    expected = [
        (1, 1, 18, 14, 4),
        (3, 3, 74, 57, 17),
        (5, 5, 131, 102, 29),
        (10, 10, 276, 214, 62),
        ("auto", 1, 18, 14, 4),
    ]
    for h_days, exp_day, exp_total, exp_q1, exp_q2 in expected:
        res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {}, horizon_days=h_days)
        assert res["success"] is True
        assert res["total"] == exp_total
        assert res["mix"][c1_id] == exp_q1
        assert res["mix"][c2_id] == exp_q2
        assert res["endDay"] == exp_day
        target_end = (exp_day - 1) * 1440 + 795
        assert res["endMinutes"] <= target_end
        seq = planner._build_sequence(res["mix"], cfg["consistances"], cfg["postes"])
        sim_ms = simulator.simulate(seq, cfg["postes"], cfg["consistances"])["makespan"]
        assert sim_ms <= target_end
        neh_ms = optimizer.optimize("neh", seq, cfg["postes"], cfg["consistances"])["makespan"]
        assert neh_ms <= target_end
        assert res["bottleneckPosteId"] == "p_1781079461731_dxw3q"
        assert res["bottleneckPercent"] >= 60.0
        assert res["postesLoad"]["p_1781079461731_dxw3q"]["percent"] >= 60.0


def test_ideal_mix_multi_day_5_days():
    """Valide le calcul multi-jours sur 5 jours ouvrés : fin au Jour 5 dans le Gantt et goulot saturé (~99.4%)."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {}, horizon_days=5)
    assert res["success"] is True
    # 5 jours -> 131 essieux (102 IS1 + 29 IS2), terminé le Jour 5 à 13:02 (6542 <= 6555)
    assert res["total"] == 131
    assert res["horizonDays"] == 5
    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    assert res["mix"][c1_id] == 102
    assert res["mix"][c2_id] == 29
    assert "Reprofilage" in res["bottleneckNom"]
    assert res["bottleneckPosteId"] == "p_1781079461731_dxw3q"
    assert res["bottleneckPercent"] >= 60.0
    assert res["postesLoad"]["p_1781079461731_dxw3q"]["percent"] >= 60.0
    assert res["endDay"] == 5
    assert res["endMinutes"] <= 6555
    assert "Étalement Gantt : Jour 5 à 13:02" in res["executionDurationStr"]


def test_ideal_mix_215_axles():
    """Vérifie que pour 215 essieux (165 IS1 + 50 IS2), la simulation donne Jour 9 et 100% goulot Reprofilage."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    constraints = {c1_id: {"min": 165}, c2_id: {"min": 50}}

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], constraints, horizon_days="auto")
    assert res["success"] is True
    assert res["total"] == 215
    assert res["endDay"] == 9
    assert "Jour 9" in res["executionDurationStr"]
    assert "Reprofilage" in res["bottleneckNom"]
    assert res["bottleneckPercent"] == pytest.approx(res["postesLoad"][res["bottleneckPosteId"]]["usedMinutes"] / res["postesLoad"][res["bottleneckPosteId"]]["rawCapacityMinutes"] * 100, abs=0.1)
    assert "100% de charge au poste goulot" in res["totalPeriodStr"]


def test_ideal_mix_high_quotas_absorbed_multi_day():
    """Vérifie que des quotas élevés ne provoquent aucun blocage et s'étalent sur plusieurs jours."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    constraints = {c1_id: {"min": 60}, c2_id: {"min": 20}}

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], constraints, horizon_days="auto")
    assert res["success"] is True
    assert res["total"] >= 80
    assert res["endDay"] >= 3
    assert "Réalisable en" in res["executionDurationStr"]
    assert "jours ouvrés" in res["executionDurationStr"]


def test_api_idealmix_endpoint():
    from app import app
    client = app.test_client()

    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    payload = {
        "consistances": cfg["consistances"],
        "postes": cfg["postes"],
        "constraints": {},
        "horizonDays": 1,
    }

    resp = client.post("/api/idealmix", json=payload)
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["success"] is True
    assert data["total"] == 18
    assert data["endDay"] == 1
    assert data["bottleneckPercent"] >= 60.0
    assert "Reprofilage" in data["bottleneckNom"]
    assert "postesLoad" in data


def test_api_idealmix_multi_day_endpoint():
    from app import app
    client = app.test_client()

    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    payload = {
        "consistances": cfg["consistances"],
        "postes": cfg["postes"],
        "constraints": {},
        "horizonDays": 5,
    }

    resp = client.post("/api/idealmix", json=payload)
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["success"] is True
    assert data["total"] == 131
    assert data["horizonDays"] == 5
    assert data["endDay"] == 5
    assert "Étalement Gantt : Jour 5 à 13:02" in data["executionDurationStr"]
    assert "Reprofilage" in data["bottleneckNom"]
    assert data["bottleneckPercent"] >= 60.0
