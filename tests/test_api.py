"""
tests/test_api.py — Tests d'intégration de l'API REST Python + PostgreSQL
"""

from app import app
import pytest


@pytest.fixture
def client():
    return app.test_client()


def test_api_status_and_state():
    client = app.test_client()

    res_status = client.get("/api/status")
    assert res_status.status_code == 200
    data_status = res_status.get_json()
    assert data_status["connected"] is True
    assert data_status["database"] == "lormafer"

    res_state = client.get("/api/state")
    assert res_state.status_code == 200
    state = res_state.get_json()
    assert "config" in state
    assert "postes" in state["config"]
    assert "consistances" in state["config"]


def test_api_optimize_and_steadystate():
    client = app.test_client()
    state = client.get("/api/state").get_json()
    postes = state["config"]["postes"]
    consistances = state["config"]["consistances"]
    first_cons = consistances[0]["id"]

    essieux = [
        {"id": "api_e1", "nom": "IS1-01", "consistanceId": first_cons},
        {"id": "api_e2", "nom": "IS1-02", "consistanceId": first_cons},
    ]

    res_opt = client.post(
        "/api/optimize",
        json={
            "method": "neh",
            "essieux": essieux,
            "postes": postes,
            "consistances": consistances,
            "preloads": {},
        },
    )
    assert res_opt.status_code == 200
    opt_data = res_opt.get_json()
    assert opt_data["makespan"] > 0
    assert len(opt_data["sequence"]) == 2
    assert "simResult" in opt_data

    # Nettoyer l'échantillon enregistré pendant le test
    client.put("/api/sample", json={"essieux": [], "preloads": {}})

    res_ss = client.post(
        "/api/steadystate",
        json={
            "targets": {first_cons: 2},
            "frequencyHours": 8,
            "startHourStr": "07:00",
            "freezeStartHour": True,
            "autoPreload": False,
            "simDays": 5,
            "postes": postes,
            "consistances": consistances,
        },
    )
    assert res_ss.status_code == 200
    ss_data = res_ss.get_json()
    assert len(ss_data["dailyMix"]) == 2
    assert ss_data["multiDayResult"]["totalAxlesSimulated"] == 10


def test_api_heartbeat():
    client = app.test_client()
    res = client.post("/api/heartbeat")
    assert res.status_code == 200
    assert res.get_json()["status"] == "ok"


def test_api_shutdown():
    client = app.test_client()
    res = client.post("/api/shutdown")
    assert res.status_code == 200
    assert res.get_json()["status"] == "ok"


def test_api_stats():
    client = app.test_client()
    res = client.get("/api/stats")
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "ok"
    assert data["app"] == "Simulateur Révision Pièces Frein"


def test_api_simulate_with_capacite_tampon():
    client = app.test_client()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "Op1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "Op2", "duree": 50, "delai": 0},
            ],
        }
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1"},
        {"id": "e2", "nom": "E2", "consistanceId": "c1"},
    ]

    res = client.post(
        "/api/simulate",
        json={
            "essieux": essieux,
            "postes": postes,
            "consistances": consistances,
            "preloads": {},
        },
    )
    assert res.status_code == 200
    data = res.get_json()
    assert "tasks" in data
    assert "stats" in data
    assert data["stats"]["totalBlocage"] == 40

    task_e2_p1 = next(t for t in data["tasks"] if t["essieuxId"] == "e2" and t["posteId"] == "p1")
    assert task_e2_p1["end"] == 20
    assert task_e2_p1["departure"] == 60
    assert task_e2_p1["blocage"] == 40


def test_api_optimize_with_capacite_tampon():
    client = app.test_client()
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c_fast_slow",
            "nom": "FastSlow",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 50, "delai": 0},
            ],
        },
        {
            "id": "c_slow_fast",
            "nom": "SlowFast",
            "operations": [
                {"id": "o3", "posteId": "p1", "nom": "O3", "duree": 50, "delai": 0},
                {"id": "o4", "posteId": "p2", "nom": "O4", "duree": 10, "delai": 0},
            ],
        },
    ]
    essieux = [
        {"id": "opt_e1", "nom": "FastSlow", "consistanceId": "c_fast_slow"},
        {"id": "opt_e2", "nom": "SlowFast", "consistanceId": "c_slow_fast"},
    ]

    res = client.post(
        "/api/optimize",
        json={
            "method": "exhaustive",
            "essieux": essieux,
            "postes": postes,
            "consistances": consistances,
            "preloads": {},
        },
    )
    assert res.status_code == 200
    data = res.get_json()
    assert "sequence" in data
    assert len(data["sequence"]) == 2
    assert "makespan" in data
    assert data["makespan"] <= 110
    assert "simResult" in data
    assert "stats" in data["simResult"]
    assert "totalBlocage" in data["simResult"]["stats"]

    # Nettoyage de l'échantillon créé pendant l'optimisation
    client.put("/api/sample", json={"essieux": [], "preloads": {}})


def test_api_simulate_and_optimize_with_only_preloads(client):
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "Op1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "Op2", "duree": 20, "delai": 0},
            ],
        }
    ]
    preloads = {"p1": {"c1": 1}}

    # 1. /api/simulate avec essieux vide et préchargés seuls
    res_sim = client.post(
        "/api/simulate",
        json={
            "essieux": [],
            "postes": postes,
            "consistances": consistances,
            "preloads": preloads,
        },
    )
    assert res_sim.status_code == 200
    sim_data = res_sim.get_json()
    assert sim_data["makespan"] > 0
    assert sim_data["stats"]["nbEssieux"] == 1
    assert len(sim_data["tasks"]) == 2
    assert [t["posteId"] for t in sim_data["tasks"]] == ["p1", "p2"]
    assert all(t.get("isPreload") is True for t in sim_data["tasks"])

    # 2. /api/optimize avec essieux vide et préchargés seuls
    res_opt = client.post(
        "/api/optimize",
        json={
            "method": "neh",
            "essieux": [],
            "postes": postes,
            "consistances": consistances,
            "preloads": preloads,
        },
    )
    assert res_opt.status_code == 200
    opt_data = res_opt.get_json()
    assert "simResult" in opt_data
    assert opt_data["simResult"]["makespan"] > 0
    assert opt_data["simResult"]["stats"]["nbEssieux"] == 1
    assert len(opt_data["simResult"]["tasks"]) == 2
    assert [t["posteId"] for t in opt_data["simResult"]["tasks"]] == ["p1", "p2"]
    assert all(t.get("isPreload") is True for t in opt_data["simResult"]["tasks"])
    assert opt_data["makespan"] == opt_data["simResult"]["makespan"] > 0

    # Nettoyage de l'échantillon créé pendant l'optimisation
    client.put("/api/sample", json={"essieux": [], "preloads": {}})


