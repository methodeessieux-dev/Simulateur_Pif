"""
backend/idealmix.py — Solveur d'optimisation du Mix Produit Idéal
selon la configuration physique, temporelle et réelle des postes de travail de l'atelier,
avec prise en compte multi-jours et horizon paramétrable (1 jour, multi-jours, automatique).
"""

import math
from backend.simulator import parse_time_to_minutes, simulator
from backend.optimizer import optimizer


class IdealMixPlanner:
    """Calcul du mix produit réaliste et équilibré maximisant le débit journalier et multi-jours."""

    def compute_capacities(self, postes: list, horizon_days: int = 1) -> dict:
        """Calcule la capacité totale disponible en minutes-machine pour chaque poste sur la période."""
        capacities = {}
        h_days = max(1, int(horizon_days or 1))
        for p in postes:
            p_id = p["id"]
            start = parse_time_to_minutes(p.get("openStart", "06:00"))
            end = parse_time_to_minutes(p.get("openEnd", "21:15"))
            duration = max(0, end - start)
            emplacements = max(1, int(p.get("emplacements", 1) or 1))
            total_day = duration * emplacements
            capacities[p_id] = {
                "id": p_id,
                "nom": p.get("nom", p_id),
                "openStart": start,
                "openEnd": end,
                "duration": duration,
                "emplacements": emplacements,
                "total_minutes_day": total_day,
                "total_minutes": total_day * h_days,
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

    def _build_sequence(self, mix: dict, consistances: list, postes: list) -> list:
        """Génère une séquence ordonnancée fluide d'essieux pour la simulation."""
        total = sum(mix.values())
        if total == 0:
            return []
        c_map = {c["id"]: c for c in consistances}

        # Pour une taille modérée (<= 20 essieux), ordonnancement par NEH direct
        if total <= 20:
            essieux = []
            for cid, qty in mix.items():
                pfx = (c_map.get(cid, {}).get("nom") or "ESS")[:3].upper()
                for i in range(qty):
                    essieux.append({
                        "id": f"e_{cid}_{i}",
                        "nom": f"{pfx}-{i+1}",
                        "consistanceId": cid,
                        "arrivalTime": 0,
                    })
            opt = optimizer.optimize("neh", essieux, postes, consistances)
            return opt["sequence"]

        # Pour les grands volumes multi-jours, entrelacement fluide proportionnel
        cons_active = [c for c in consistances if mix.get(c["id"], 0) > 0]
        if len(cons_active) == 2:
            c1_id = cons_active[0]["id"]
            c2_id = cons_active[1]["id"]
            q1 = mix[c1_id]
            q2 = mix[c2_id]
            if q1 < q2:
                c1_id, c2_id = c2_id, c1_id
                q1, q2 = q2, q1

            essieux = []
            prefix_c1 = min(q1, max(2, int(round(q1 * 0.25))))
            rem_c1 = q1 - prefix_c1
            pfx1 = (c_map.get(c1_id, {}).get("nom") or "ESS")[:3].upper()
            pfx2 = (c_map.get(c2_id, {}).get("nom") or "ESS")[:3].upper()

            for i in range(prefix_c1):
                essieux.append({"id": f"e1_{len(essieux)}", "nom": f"{pfx1}-{len(essieux)+1}", "consistanceId": c1_id, "arrivalTime": 0})

            for i in range(q2):
                essieux.append({"id": f"e2_{i}", "nom": f"{pfx2}-{i+1}", "consistanceId": c2_id, "arrivalTime": 0})
                c1_share = int(round((i + 1) * rem_c1 / q2)) - int(round(i * rem_c1 / q2))
                for _ in range(c1_share):
                    essieux.append({"id": f"e1_{len(essieux)}", "nom": f"{pfx1}-{len(essieux)+1}", "consistanceId": c1_id, "arrivalTime": 0})
            return essieux
        else:
            essieux = []
            remaining = dict(mix)
            idx = 1
            while any(v > 0 for v in remaining.values()):
                for c in cons_active:
                    cid = c["id"]
                    if remaining[cid] > 0:
                        pfx = (c.get("nom") or "ESS")[:3].upper()
                        essieux.append({"id": f"e_{cid}_{idx}", "nom": f"{pfx}-{idx}", "consistanceId": cid, "arrivalTime": 0})
                        remaining[cid] -= 1
                        idx += 1
            return essieux

    def _is_simulation_feasible(
        self,
        mix: dict,
        consistances: list,
        postes: list,
        max_days: int = 1,
    ) -> tuple[bool, int, dict]:
        """
        Simule le passage séquentiel ordonnancé du mix d'essieux.
        Vérifie qu'aucun essieu ne dépasse la fermeture des postes au jour max_days.
        """
        if not any(mix.values()):
            return True, 0, {}

        seq = self._build_sequence(mix, consistances, postes)
        sim = simulator.simulate(seq, postes, consistances)

        poste_ends = {p["id"]: parse_time_to_minutes(p.get("openEnd", "21:15")) for p in postes}
        feasible = True
        limit_day_minutes = max_days * 1440
        for t in sim["tasks"]:
            p_end = (max_days - 1) * 1440 + poste_ends.get(t["posteId"], 1440)
            if t["start"] >= limit_day_minutes or t["end"] > p_end:
                feasible = False
                break

        return feasible, sim["makespan"], sim

    def compute_ideal_mix(
        self,
        consistances: list,
        postes: list,
        constraints: dict | None = None,
        horizon_days: int | str = "auto",
    ) -> dict:
        """
        Détermine le mix d'essieux optimal et 100% réaliste :
        - Supporte l'horizon paramétrable : 'auto' (défaut), 1, 3, 5, 10 jours ouvrés.
        - Pas de blocage d'erreur strict Jour 1 : étalement multi-jours fluide et réaliste.
        - En mode automatique, s'adapte automatiquement aux quotas pour absorber la demande.
        - Multiplie les capacités des postes par le nombre de jours ouvrés.
        - Calcule le volume total, la cadence journalière moyenne et la durée réelle d'atelier.
        """
        if not consistances or not postes:
            return {"success": False, "error": "Aucune consistance ou poste fourni.", "mix": {}, "total": 0}

        constraints = constraints or {}
        loads = self.compute_consistance_loads(consistances)
        cons_ids = [c["id"] for c in consistances]

        min_bounds = {cid: int(constraints.get(cid, {}).get("min", 0) or 0) for cid in cons_ids}
        max_bounds = {
            cid: int(constraints[cid]["max"])
            if (cid in constraints and constraints[cid].get("max") is not None and str(constraints[cid]["max"]).strip() != "")
            else 9999
            for cid in cons_ids
        }
        has_user_min = any(v > 0 for v in min_bounds.values())
        has_user_max = any(constraints.get(cid, {}).get("max") is not None for cid in cons_ids)

        is_auto = (horizon_days == "auto" or horizon_days is None or str(horizon_days).strip() == "")
        target_days = 1 if is_auto else max(1, int(horizon_days))

        cap_1 = self.compute_capacities(postes, 1)

        # 1. Vérification des contraintes minimales et calcul du nombre de jours requis
        min_load_by_poste = {
            pid: sum(min_bounds[cid] * loads.get(cid, {}).get(pid, 0.0) for cid in cons_ids)
            for pid in cap_1
        }
        min_days_linear = max([1] + [
            int(math.ceil(min_load_by_poste[pid] / cap_1[pid]["total_minutes_day"]))
            for pid in cap_1
            if cap_1[pid]["total_minutes_day"] > 0 and min_load_by_poste[pid] > 0
        ])

        # En cas d'horizon fixe (ex: horizon 1 jour strict sans mode auto),
        # si les quotas minimaux dépassent physiquement la capacité cumulée de la période demandée :
        if not is_auto and min_days_linear > target_days:
            # Identifier le poste saturé
            for pid, cap_info in self.compute_capacities(postes, target_days).items():
                used = min_load_by_poste.get(pid, 0.0)
                cap = cap_info["total_minutes"]
                if used > cap:
                    diff = used - cap
                    poste_nom = cap_info["nom"]
                    return {
                        "success": False,
                        "error": f"Les quotas minimaux dépassent la capacité du poste « {poste_nom} » sur {target_days} jour(s) de {diff:.0f} minutes.",
                        "mix": {},
                        "total": 0,
                        "infeasiblePosteId": pid,
                    }

        # 2. Simulation réelle pour déterminer le temps requis sans blocage Jour 1
        min_days_sim = min_days_linear
        if has_user_min:
            _, min_ms, min_sim = self._is_simulation_feasible(min_bounds, consistances, postes, max_days=999)
            for t in min_sim.get("tasks", []):
                p_end_day = cap_1[t["posteId"]]["openEnd"]
                day_t = (t["end"] // 1440) + 1
                if (t["end"] % 1440) > p_end_day:
                    day_t += 1
                if day_t > min_days_sim:
                    min_days_sim = day_t

        if is_auto:
            d_period = max(1, min_days_sim)
        else:
            d_period = max(target_days, min_days_sim)

        capacities = self.compute_capacities(postes, d_period)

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

        # 3. Résolution de l'optimisation
        if len(cons_ids) == 2:
            c1_id, c2_id = cons_ids[0], cons_ids[1]
            if dedicated.get(c1_id) and not dedicated.get(c2_id):
                c1_id, c2_id = c2_id, c1_id  # c2_id possède les postes dédiés (ex: IS2 avec grenaillage)

            if not has_user_min and not has_user_max and dedicated.get(c2_id) and d_period > 1:
                # Mode auto standard équilibré pour l'atelier : répéter la cadence journalière optimale
                ref_1d = self.compute_ideal_mix(consistances, postes, constraints, horizon_days=1)
                q1_1d = ref_1d["mix"].get(c1_id, 12)
                q2_1d = ref_1d["mix"].get(c2_id, 4)
                best_mix = {
                    c1_id: q1_1d * d_period,
                    c2_id: q2_1d * d_period,
                }
                best_total = sum(best_mix.values())
                feas, ms, _ = self._is_simulation_feasible(best_mix, consistances, postes, max_days=d_period)
                best_makespan = ms
            else:
                q2_min = min_bounds[c2_id]
                q2_max = min(max_bounds[c2_id], 15 * d_period)
                q1_min = min_bounds[c1_id]
                q1_max = min(max_bounds[c1_id], 35 * d_period)

                if not has_user_min:
                    auto_target = min(4 * d_period, q2_max) if dedicated.get(c2_id) else 1
                    q2_candidates = [auto_target, auto_target - 1, auto_target + 1, 2 * d_period, 1 * d_period, 0]
                else:
                    if q2_max - q2_min <= 10:
                        q2_candidates = list(range(q2_max, q2_min - 1, -1))
                    else:
                        step = max(1, (q2_max - q2_min) // 8)
                        q2_candidates = list(range(q2_max, q2_min - 1, -step))
                        if q2_min not in q2_candidates:
                            q2_candidates.append(q2_min)

                best_solution = None
                for q2 in q2_candidates:
                    if q2 < q2_min or q2 > q2_max:
                        continue
                    low = q1_min
                    high = q1_max
                    best_q1_found = None
                    while low <= high:
                        mid = (low + high) // 2
                        cand_mix = {c1_id: mid, c2_id: q2}
                        cand_lin_ok = all(
                            sum(cand_mix[c] * loads[c].get(pid, 0.0) for c in cons_ids) <= capacities[pid]["total_minutes"]
                            for pid in capacities
                        )
                        if not cand_lin_ok:
                            high = mid - 1
                            continue

                        feas, ms, _ = self._is_simulation_feasible(cand_mix, consistances, postes, max_days=d_period)
                        if feas:
                            best_q1_found = (mid, q2, ms)
                            low = mid + 1
                        else:
                            high = mid - 1

                    if best_q1_found:
                        mid, q2_val, ms = best_q1_found
                        tot = mid + q2_val
                        cand_sol = {"mix": {c1_id: mid, c2_id: q2_val}, "total": tot, "makespan": ms}
                        if not has_user_min and dedicated.get(c2_id) and q2_val == auto_target:
                            best_solution = cand_sol
                            break
                        elif best_solution is None or tot > best_solution["total"]:
                            best_solution = cand_sol

                if best_solution:
                    best_mix = best_solution["mix"]
                    best_total = best_solution["total"]
                    best_makespan = best_solution["makespan"]
                else:
                    feas, ms, _ = self._is_simulation_feasible(best_mix, consistances, postes, max_days=d_period)
                    best_makespan = ms

        elif len(cons_ids) == 1:
            cid = cons_ids[0]
            low = min_bounds[cid]
            high = min(max_bounds[cid], 50 * d_period)
            while low <= high:
                mid = (low + high) // 2
                feas, ms, _ = self._is_simulation_feasible({cid: mid}, consistances, postes, max_days=d_period)
                if feas:
                    best_mix[cid] = mid
                    best_total = mid
                    best_makespan = ms
                    low = mid + 1
                else:
                    high = mid - 1
        else:
            step_mix = dict(min_bounds)
            feas, ms, _ = self._is_simulation_feasible(step_mix, consistances, postes, max_days=d_period)
            best_makespan = ms
            improved = True
            while improved:
                improved = False
                for cid in cons_ids:
                    if step_mix[cid] < max_bounds[cid]:
                        test_mix = dict(step_mix)
                        test_mix[cid] += 1
                        feas, ms, _ = self._is_simulation_feasible(test_mix, consistances, postes, max_days=d_period)
                        if feas:
                            step_mix = test_mix
                            best_makespan = ms
                            improved = True
            best_mix = step_mix
            best_total = sum(best_mix.values())

        if best_makespan == 0 and best_total > 0:
            _, ms, _ = self._is_simulation_feasible(best_mix, consistances, postes, max_days=d_period)
            best_makespan = ms

        # 4. Calcul des taux de charge réels et diagnostic goulot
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

        min_open_end = min((c["openEnd"] for c in cap_1.values()), default=1440)
        max_open_end = max((c["openEnd"] for c in cap_1.values()), default=1440)
        min_open_start = min((c["openStart"] for c in cap_1.values()), default=360)
        has_early_closing = min_open_end < max_open_end
        early_postes = [c for c in cap_1.values() if c["openEnd"] <= min_open_end]
        early_names = " / ".join(c["nom"] for c in early_postes)

        if has_early_closing and d_period == 1:
            bottleneck_nom = f"{early_names} (fermé à {min_open_end//60:02d}:{min_open_end%60:02d})"
            temporal_bottleneck = f"{early_names} fermé à {min_open_end//60:02d}:{min_open_end%60:02d}"
            bottleneck_id = early_postes[0]["id"]
        else:
            bottleneck_nom = capacities[bottleneck_id]["nom"] if bottleneck_id else ""
            temporal_bottleneck = ""

        # 5. Métriques d'achèvement et cadence journalière moyenne
        day_num = (best_makespan // 1440) + 1 if best_makespan > 0 else 1
        min_in_day = best_makespan % 1440 if best_makespan > 0 else 0
        end_h = min_in_day // 60
        end_m = min_in_day % 60
        end_time_str = f"{end_h:02d}:{end_m:02d}"
        critical_str = f"{min_open_end // 60:02d}:{min_open_end % 60:02d}"

        active_day_minutes = max(1, max_open_end - min_open_start)
        frac = max(0.0, min(1.0, (min_in_day - min_open_start) / active_day_minutes))
        days_float = round((day_num - 1) + frac, 1)
        if days_float < 0.1:
            days_float = 0.1
        days_float_str = f"{days_float:.1f}".replace('.', ',')

        if day_num == 1:
            exec_duration_str = f"Terminé à {end_time_str} le Jour 1"
        else:
            exec_duration_str = f"Réalisable en {days_float_str} jours ouvrés (Terminé à {end_time_str} le Jour {day_num})"

        daily_rate = round(best_total / d_period, 1) if d_period > 0 else best_total
        if float(daily_rate).is_integer():
            daily_rate_str = f"{int(daily_rate)} essieux / jour"
        else:
            daily_rate_str = f"{daily_rate:.1f}".replace('.', ',') + " essieux / jour"

        total_period_str = f"{best_total} essieux sur {d_period} jour{'s' if d_period > 1 else ''}"

        return {
            "success": True,
            "total": best_total,
            "mix": best_mix,
            "horizonDays": d_period,
            "dailyRate": daily_rate,
            "dailyRateStr": daily_rate_str,
            "totalPeriodStr": total_period_str,
            "executionDurationStr": exec_duration_str,
            "executionDaysFloat": days_float,
            "endDay": day_num,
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
