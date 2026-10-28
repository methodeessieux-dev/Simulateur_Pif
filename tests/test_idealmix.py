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
    res = planner.compute_ideal_mix(consistances, postes, {})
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
    res = planner.compute_ideal_mix(consistances, postes, constraints)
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
    constraints = {"c1": {"min": 2}}  # Nécessite 80 min > 60 min
    res = planner.compute_ideal_mix(consistances, postes, constraints)
    assert res["success"] is False
    assert "dépasse" in res["error"] or "fermeture" in res["error"]


def test_ideal_mix_real_config():
    """Valide le mix optimal réaliste sur la configuration de l'atelier config.json."""
    planner = IdealMixPlanner()
    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    res = planner.compute_ideal_mix(cfg["consistances"], cfg["postes"], {})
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


def test_api_idealmix_endpoint():
    from app import app
    client = app.test_client()

    with open("config.json", "r", encoding="utf-8") as f:
        cfg = json.load(f)

    payload = {
        "consistances": cfg["consistances"],
        "postes": cfg["postes"],
        "constraints": {},
    }

    resp = client.post("/api/idealmix", json=payload)
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["success"] is True
    assert data["total"] == 16
    assert data["endTimeStr"] == "13:11"
    assert "postesLoad" in data
