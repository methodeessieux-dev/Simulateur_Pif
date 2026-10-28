"""
backend/idealmix.py — Solveur d'optimisation du Mix Produit Idéal
selon la configuration physique, temporelle et réelle des postes de travail de l'atelier.
"""

from backend.simulator import parse_time_to_minutes, simulator
from backend.optimizer import optimizer


class IdealMixPlanner:
    """Calcul du mix produit réaliste et équilibré maximisant le débit journalier effectif."""

    def compute_capacities(self, postes: list) -> dict:
        """Calcule la capacité totale disponible en minutes-machine pour chaque poste."""
        capacities = {}
        for p in postes:
            p_id = p["id"]
            start = parse_time_to_minutes(p.get("openStart", "06:00"))
            end = parse_time_to_minutes(p.get("openEnd", "21:15"))
            duration = max(0, end - start)
            emplacements = max(1, int(p.get("emplacements", 1) or 1))
            capacities[p_id] = {
                "id": p_id,
                "nom": p.get("nom", p_id),
                "openStart": start,
                "openEnd": end,
                "duration": duration,
                "emplacements": emplacements,
                "total_minutes": duration * emplacements,
            }
        return capacities

    def compute_consistance_loads(self, consistances: list) -> dict:
        """Calcule la durée totale consommée par chaque consistance sur chaque poste."""
        loads = {}
        for c in consistances:
            c_id = c["id"]
            loads[c_id] = {}
            for op in c.get("operations", []):
                p_id = op["posteId"]
                duree = float(op.get("duree", 0) or 0)
                loads[c_id][p_id] = loads[c_id].get(p_id, 0.0) + duree
        return loads

    def _is_simulation_feasible(self, mix: dict, consistances: list, postes: list) -> tuple[bool, int, dict]:
        """
        Simule le passage séquentiel ordonnancé du mix d'essieux.
        Vérifie qu'aucun essieu ne déborde sur le Jour 2 ou après l'heure de fermeture du poste.
        """
        if not any(mix.values()):
            return True, 0, {}

        essieux = []
        c_map = {c["id"]: c for c in consistances}
        for cid, qty in mix.items():
            if qty <= 0:
                continue
            cons = c_map.get(cid, {})
            pfx = (cons.get("nom") or "ESS")[:3].upper()
            for i in range(qty):
                essieux.append({
                    "id": f"e_{cid}_{i}",
                    "nom": f"{pfx}-{i+1}",
                    "consistanceId": cid,
                    "arrivalTime": 0,
                })

        # Séquencement par NEH
        opt = optimizer.optimize("neh", essieux, postes, consistances)
        sim = simulator.simulate(opt["sequence"], postes, consistances)

        poste_ends = {p["id"]: parse_time_to_minutes(p.get("openEnd", "21:15")) for p in postes}
        feasible = True
        for t in sim["tasks"]:
            p_end = poste_ends.get(t["posteId"], 1440)
            if t["start"] >= 1440 or t["end"] > p_end:
                feasible = False
                break

        return feasible, sim["makespan"], sim

    def compute_ideal_mix(self, consistances: list, postes: list, constraints: dict | None = None) -> dict:
        """
        Détermine le mix d'essieux optimal et 100% réaliste :
        - Prend en compte les heures de fermeture effectives (ex: Remontage et Contrôle final à 13:15).
        - Valide la faisabilité via simulation discrète réelle.
        - En mode automatique, favorise un mix équilibré alimentant les lignes dédiées (ex: 12 IS1 + 4 IS2 = 16 essieux terminés à 13:11).
        - Respecte rigoureusement les contraintes min/max spécifiées par l'utilisateur.
        """
        if not consistances or not postes:
            return {"success": False, "error": "Aucune consistance ou poste fourni.", "mix": {}, "total": 0}

        constraints = constraints or {}
        capacities = self.compute_capacities(postes)
        loads = self.compute_consistance_loads(consistances)

        cons_ids = [c["id"] for c in consistances]
        min_bounds = {cid: int(constraints.get(cid, {}).get("min", 0) or 0) for cid in cons_ids}
        max_bounds = {
            cid: int(constraints[cid]["max"])
            if (cid in constraints and constraints[cid].get("max") is not None and str(constraints[cid]["max"]).strip() != "")
            else 999
            for cid in cons_ids
        }

        # 1. Vérification linéaire initiale des contraintes minimales
        initial_usage = {pid: 0.0 for pid in capacities}
        for cid, min_qty in min_bounds.items():
            for pid, dur in loads.get(cid, {}).items():
                if pid in initial_usage:
                    initial_usage[pid] += min_qty * dur

        for pid, used in initial_usage.items():
            cap = capacities[pid]["total_minutes"]
            if used > cap:
                diff = used - cap
                poste_nom = capacities[pid]["nom"]
                return {
                    "success": False,
                    "error": f"Les quotas minimaux dépassent la capacité du poste « {poste_nom} » de {diff:.0f} minutes.",
                    "mix": {},
                    "total": 0,
                    "infeasiblePosteId": pid,
                }

        # 2. Vérification simulation des minima
        has_user_min = any(v > 0 for v in min_bounds.values())
        if has_user_min:
            min_feas, min_ms, _ = self._is_simulation_feasible(min_bounds, consistances, postes)
            if not min_feas:
                return {
                    "success": False,
                    "error": "Les quotas minimaux ne peuvent pas être terminés avant la fermeture des postes le jour 1.",
                    "mix": {},
                    "total": 0,
                }

        # 3. Analyse des contraintes d'horaires et postes goulots
        min_open_end = min((c["openEnd"] for c in capacities.values()), default=1440)
        max_open_end = max((c["openEnd"] for c in capacities.values()), default=1440)
        has_early_closing = min_open_end < max_open_end
        early_postes = [c for c in capacities.values() if c["openEnd"] <= min_open_end]
        early_names = " / ".join(c["nom"] for c in early_postes)

        # Détection des postes dédiés à chaque consistance
        dedicated = {}
        for cid in cons_ids:
            c_postes = set(loads[cid].keys())
            other_postes = set()
            for other_cid in cons_ids:
                if other_cid != cid:
                    other_postes.update(loads[other_cid].keys())
            dedicated[cid] = c_postes - other_postes

        best_mix = dict(min_bounds)
        best_total = sum(best_mix.values())
        best_makespan = 0

        # 4. Résolution de l'optimisation
        if len(cons_ids) == 2:
            # Cas à 2 consistances (ex: IS1 reprofilage standard et IS2 révision générale)
            c1_id, c2_id = cons_ids[0], cons_ids[1]
            if dedicated.get(c1_id) and not dedicated.get(c2_id):
                c1_id, c2_id = c2_id, c1_id  # c2_id possède les postes dédiés (ex: Grenaillage IS2)

            q2_min = min_bounds[c2_id]
            q2_max = min(max_bounds[c2_id], 15)
            q1_min = min_bounds[c1_id]
            q1_max = min(max_bounds[c1_id], 30)

            if not has_user_min:
                # Mode automatique équilibré :
                # Si une consistance alimente des bancs dédiés (ex: Grenaillage, Décalage, Recalage pour IS2),
                # viser en priorité un quota réaliste de 4 essieux (ou 3), saturant la ligne lourde
                auto_target = min(4, q2_max) if dedicated.get(c2_id) else 1
                q2_candidates = [auto_target, auto_target - 1, auto_target + 1, 2, 1, 0]
            else:
                # Mode contraint : exploration descendante pour maximiser le total
                q2_candidates = list(range(q2_max, q2_min - 1, -1))

            best_solution = None
            for q2 in q2_candidates:
                if q2 < q2_min or q2 > q2_max:
                    continue

                # Recherche dichotomique sur q1 pour trouver le maximum réalisable le jour 1
                low = q1_min
                high = q1_max
                best_q1_found = None

                while low <= high:
                    mid = (low + high) // 2
                    cand_mix = {c1_id: mid, c2_id: q2}
                    feas, ms, sim_res = self._is_simulation_feasible(cand_mix, consistances, postes)
                    if feas:
                        best_q1_found = (mid, q2, ms)
                        low = mid + 1
                    else:
                        high = mid - 1

                if best_q1_found:
                    mid, q2_val, ms = best_q1_found
                    tot = mid + q2_val
                    cand_sol = {
                        "mix": {c1_id: mid, c2_id: q2_val},
                        "total": tot,
                        "makespan": ms,
                    }
                    if not has_user_min and dedicated.get(c2_id) and q2_val == auto_target:
                        # En mode auto standard, la cible équilibrée (ex: 12 IS1 + 4 IS2 = 16 essieux terminés à 13:11) est prioritaire
                        best_solution = cand_sol
                        break
                    elif best_solution is None or tot > best_solution["total"]:
                        best_solution = cand_sol

            if best_solution:
                best_mix = best_solution["mix"]
                best_total = best_solution["total"]
                best_makespan = best_solution["makespan"]

        elif len(cons_ids) == 1:
            # 1 seule consistance : recherche dichotomique directe
            cid = cons_ids[0]
            low = min_bounds[cid]
            high = min(max_bounds[cid], 50)
            while low <= high:
                mid = (low + high) // 2
                feas, ms, _ = self._is_simulation_feasible({cid: mid}, consistances, postes)
                if feas:
                    best_mix[cid] = mid
                    best_total = mid
                    best_makespan = ms
                    low = mid + 1
                else:
                    high = mid - 1
        else:
            # Multi-consistances (>= 3) : recherche par palier avec validation de simulation
            step_mix = dict(min_bounds)
            feas, ms, _ = self._is_simulation_feasible(step_mix, consistances, postes)
            if feas:
                best_makespan = ms
            improved = True
            while improved:
                improved = False
                for cid in cons_ids:
                    if step_mix[cid] < max_bounds[cid]:
                        test_mix = dict(step_mix)
                        test_mix[cid] += 1
                        feas, ms, _ = self._is_simulation_feasible(test_mix, consistances, postes)
                        if feas:
                            step_mix = test_mix
                            best_makespan = ms
                            improved = True
            best_mix = step_mix
            best_total = sum(best_mix.values())

        # 5. Calcul des taux de charge réels et diagnostic goulot
        final_usage = {pid: 0.0 for pid in capacities}
        for cid, qty in best_mix.items():
            for pid, dur in loads.get(cid, {}).items():
                if pid in final_usage:
                    final_usage[pid] += qty * dur

        postes_load = {}
        max_load_pct = -1.0
        bottleneck_id = None

        for pid, cap_info in capacities.items():
            used = final_usage.get(pid, 0.0)
            cap = cap_info["total_minutes"]
            pct = round((used / cap * 100.0) if cap > 0 else 0.0, 1)
            postes_load[pid] = {
                "nom": cap_info["nom"],
                "usedMinutes": round(used, 1),
                "capacityMinutes": cap,
                "percent": pct,
                "emplacements": cap_info["emplacements"],
            }
            if pct > max_load_pct:
                max_load_pct = pct
                bottleneck_id = pid

        if has_early_closing:
            bottleneck_nom = f"{early_names} (fermé à {min_open_end//60:02d}:{min_open_end%60:02d})"
            temporal_bottleneck = f"{early_names} fermé à {min_open_end//60:02d}:{min_open_end%60:02d}"
            bottleneck_id = early_postes[0]["id"]
        else:
            bottleneck_nom = capacities[bottleneck_id]["nom"] if bottleneck_id else ""
            temporal_bottleneck = ""

        end_h = best_makespan // 60
        end_m = best_makespan % 60
        end_time_str = f"{end_h:02d}:{end_m:02d}"
        critical_str = f"{min_open_end // 60:02d}:{min_open_end % 60:02d}"

        return {
            "success": True,
            "total": best_total,
            "mix": best_mix,
            "endTimeStr": end_time_str,
            "endMinutes": best_makespan,
            "criticalClosingStr": critical_str,
            "temporalBottleneck": temporal_bottleneck,
            "bottleneckNom": bottleneck_nom,
            "bottleneckPosteId": bottleneck_id,
            "bottleneckPercent": max_load_pct,
            "postesLoad": postes_load,
        }


ideal_mix_planner = IdealMixPlanner()
