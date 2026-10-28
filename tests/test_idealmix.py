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
    assert res["total"] == 12
    assert res["mix"]["c1"] == 12
    assert res["mix"].get("c2", 0) == 0
    assert res["bottleneckPosteId"] == "p1"
    assert res["bottleneckPercent"] == 100.0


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
    """Valide le mix optimal réaliste sur la configuration de l'atelier config.json sur 1 jour (100% goulot)."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {}, horizon_days=1)
    assert res["success"] is True
    # 1 jour -> 43 essieux (33 IS1 et 10 IS2) saturant le Remontage à 100% (435 min)
    assert res["total"] == 43
    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    assert res["mix"][c1_id] == 33
    assert res["mix"][c2_id] == 10
    assert res["dailyRate"] == 43.0
    assert "43 essieux / jour" in res["dailyRateStr"]
    assert "13:15" in res["criticalClosingStr"]
    assert "Remontage" in res["bottleneckNom"]
    assert res["bottleneckPosteId"] == "p3"
    assert res["bottleneckPercent"] == 100.0
    assert "postesLoad" in res
    assert res["postesLoad"]["p3"]["usedMinutes"] == 435.0
    assert res["postesLoad"]["p3"]["capacityMinutes"] == 435.0
    assert res["postesLoad"]["p3"]["percent"] == 100.0


def test_ideal_mix_all_horizons_100_percent():
    """Vérifie que TOUTES les périodes (1, 3, 5, 10 jours et auto) saturent le poste goulot à 100.0%."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]

    expected = [
        (1, 43, 33, 10, 435.0),
        (3, 129, 99, 30, 1305.0),
        (5, 215, 165, 50, 2175.0),
        (10, 430, 330, 100, 4350.0),
        ("auto", 43, 33, 10, 435.0),
    ]
    for h_days, exp_total, exp_q1, exp_q2, exp_cap in expected:
        res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {}, horizon_days=h_days)
        assert res["success"] is True
        assert res["total"] == exp_total
        assert res["mix"][c1_id] == exp_q1
        assert res["mix"][c2_id] == exp_q2
        assert res["dailyRate"] == 43.0
        assert res["bottleneckPosteId"] == "p3"
        assert res["bottleneckPercent"] == 100.0
        assert res["postesLoad"]["p3"]["usedMinutes"] == exp_cap
        assert res["postesLoad"]["p3"]["capacityMinutes"] == exp_cap
        assert res["postesLoad"]["p3"]["percent"] == 100.0
        assert "100% de charge au poste goulot" in res["totalPeriodStr"]


def test_ideal_mix_multi_day_5_days():
    """Valide le calcul multi-jours sur 5 jours ouvrés : capacité réelle de 215 essieux (100% Remontage)."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {}, horizon_days=5)
    assert res["success"] is True
    # 5 jours -> 215 essieux (165 IS1 + 50 IS2), saturant le Remontage à 100% (2175 min)
    assert res["total"] == 215
    assert res["horizonDays"] == 5
    assert res["dailyRate"] == 43.0
    assert "43 essieux / jour" in res["dailyRateStr"]
    assert "215 essieux (5,0 jours ouvrés à 100% de charge au poste goulot)" in res["totalPeriodStr"]
    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    assert res["mix"][c1_id] == 165
    assert res["mix"][c2_id] == 50
    assert res["bottleneckNom"] == "Remontage"
    assert res["bottleneckPosteId"] == "p3"
    assert res["bottleneckPercent"] == 100.0
    assert res["postesLoad"]["p3"]["percent"] == 100.0
    assert res["postesLoad"]["p3"]["usedMinutes"] == 2175.0
    assert res["postesLoad"]["p3"]["capacityMinutes"] == 2175.0
    assert res["endDay"] == 8
    assert "Étalement Gantt : Jour 8 à 08:59" in res["executionDurationStr"]


def test_ideal_mix_215_axles_gives_day_8():
    """Vérifie que pour 215 essieux (165 IS1 + 50 IS2), la simulation donne Jour 8 (~10619 min) et 100% goulot."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    constraints = {c1_id: {"min": 165}, c2_id: {"min": 50}}

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], constraints, horizon_days="auto")
    assert res["success"] is True
    assert res["total"] == 215
    assert res["endDay"] == 8
    assert res["endMinutes"] in range(10600, 10630)  # 10621 min (~10619 min)
    assert "Jour 8" in res["executionDurationStr"]
    assert "Remontage" in res["bottleneckNom"]
    assert res["bottleneckPercent"] == 100.0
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
    assert data["total"] == 43
    assert data["bottleneckPercent"] == 100.0
    assert "Remontage" in data["bottleneckNom"]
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
    assert data["total"] == 215
    assert data["horizonDays"] == 5
    assert data["dailyRate"] == 43.0
    assert "215 essieux (5,0 jours ouvrés à 100% de charge au poste goulot)" in data["totalPeriodStr"]
    assert data["endDay"] == 8
    assert "Étalement Gantt : Jour 8 à 08:59" in data["executionDurationStr"]
    assert data["bottleneckNom"] == "Remontage"
    assert data["bottleneckPercent"] == 100.0
