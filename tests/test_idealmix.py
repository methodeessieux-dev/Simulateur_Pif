import json
import pytest
from backend.idealmix import IdealMixPlanner


def test_ideal_mix_basic():
    """Vérifie le calcul réaliste prenant en compte la latence du flux et l'heure de fermeture."""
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
    # En simulation physique réelle, 11 essieux c1 terminent exactement à 10:00 (latence de 10 min sur p2).
    # Un 12e essieu terminerait à 10:10, soit après la fermeture de 10:00.
    res = planner.compute_ideal_mix(consistances, postes, {}, horizon_days=1)
    assert res["success"] is True
    assert res["total"] == 11
    assert res["mix"]["c1"] == 11
    assert res["mix"].get("c2", 0) == 0
    assert res["endTimeStr"] == "10:00"
    assert res["bottleneckPosteId"] == "p1"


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
    """Valide le mix optimal réaliste sur la configuration de l'atelier config.json."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {}, horizon_days=1)
    assert res["success"] is True
    # Mix équilibré réaliste : 16 essieux (12 IS1 et 4 IS2)
    assert res["total"] == 16
    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    assert res["mix"][c1_id] == 12
    assert res["mix"][c2_id] == 4
    # Heure de fin avant fermeture de 13:15
    assert res["endTimeStr"] == "13:11"
    assert res["endMinutes"] == 791
    assert "13:15" in res["criticalClosingStr"]
    assert "Remontage" in res["bottleneckNom"] or "Contrôle final" in res["bottleneckNom"]
    assert "13:15" in res["bottleneckNom"]
    assert "postesLoad" in res
    assert res["postesLoad"]["p3"]["usedMinutes"] == 168.0


def test_ideal_mix_multi_day_5_days():
    """Valide le calcul multi-jours sur 5 jours ouvrés (1 semaine)."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {}, horizon_days=5)
    assert res["success"] is True
    # 5 jours * 16 essieux = 80 essieux (60 IS1 + 20 IS2)
    assert res["total"] == 80
    assert res["horizonDays"] == 5
    assert res["dailyRate"] == 16.0
    assert "16 essieux / jour" in res["dailyRateStr"]
    assert "80 essieux sur 5 jours" in res["totalPeriodStr"]
    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    assert res["mix"][c1_id] == 60
    assert res["mix"][c2_id] == 20
    # Vérifie la présence de la durée d'atelier
    assert "Réalisable en" in res["executionDurationStr"]
    assert "jours ouvrés" in res["executionDurationStr"]


def test_ideal_mix_high_quotas_absorbed_multi_day():
    """Vérifie que des quotas élevés ne provoquent aucun blocage et s'étalent sur plusieurs jours."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    c1_id = cfg["consistances"][0]["id"]
    c2_id = cfg["consistances"][1]["id"]
    constraints = {c1_id: {"min": 30}, c2_id: {"min": 10}}

    # En mode auto : absorption fluide sur plusieurs jours
    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], constraints, horizon_days="auto")
    assert res["success"] is True
    assert res["total"] >= 40
    assert res["horizonDays"] >= 2
    assert "Réalisable en" in res["executionDurationStr"]
    assert "fermeture des postes le jour 1" not in res.get("error", "")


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
    assert data["total"] == 16
    assert data["endTimeStr"] == "13:11"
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
    assert data["total"] == 80
    assert data["horizonDays"] == 5
    assert data["dailyRate"] == 16.0
    assert "80 essieux sur 5 jours" in data["totalPeriodStr"]
