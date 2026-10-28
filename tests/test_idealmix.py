import pytest
from backend.idealmix import IdealMixPlanner


def test_ideal_mix_basic():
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
                {"posteId": "p1", "duree": 10},
                {"posteId": "p2", "duree": 10},
            ],
        },
        {
            "id": "c2",
            "nom": "IS2",
            "operations": [
                {"posteId": "p1", "duree": 30},
                {"posteId": "p2", "duree": 20},
            ],
        },
    ]
    # Sans contrainte min, c1 (10 min sur p1) permet de faire 12 essieux max (120/10), alors que c2 n'en ferait que 4 (120/30).
    res = planner.compute_ideal_mix(consistances, postes, {})
    assert res["success"] is True
    assert res["total"] == 12
    assert res["mix"]["c1"] == 12
    assert res["mix"].get("c2", 0) == 0
    assert res["bottleneckPosteId"] == "p1"
    assert res["postesLoad"]["p1"]["percent"] == 100.0


def test_ideal_mix_with_min_constraints():
    planner = IdealMixPlanner()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "10:00"},  # 120 min
    ]
    consistances = [
        {"id": "c1", "nom": "IS1", "operations": [{"posteId": "p1", "duree": 10}]},
        {"id": "c2", "nom": "IS2", "operations": [{"posteId": "p1", "duree": 30}]},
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
        {"id": "c1", "nom": "IS1", "operations": [{"posteId": "p1", "duree": 40}]},
    ]
    constraints = {"c1": {"min": 2}}  # Nécessite 80 min > 60 min
    res = planner.compute_ideal_mix(consistances, postes, constraints)
    assert res["success"] is False
    assert "dépasse" in res["error"]


def test_api_idealmix_endpoint():
    from app import app
    client = app.test_client()

    payload = {
        "consistances": [
            {"id": "c1", "nom": "IS1", "operations": [{"posteId": "p1", "duree": 10}]},
            {"id": "c2", "nom": "IS2", "operations": [{"posteId": "p1", "duree": 30}]},
        ],
        "postes": [
            {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "08:00", "openEnd": "10:00"},
        ],
        "constraints": {"c2": {"min": 1}},
    }

    resp = client.post("/api/idealmix", json=payload)
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["success"] is True
    assert data["total"] > 0
    assert data["mix"]["c2"] >= 1
    assert "postesLoad" in data

