"""
backend/idealmix.py — Solveur d'optimisation du Mix Produit Idéal
selon la configuration physique, temporelle et réelle des postes de travail de l'atelier,
avec prise en compte multi-jours et horizon paramétrable (1 jour, multi-jours, automatique).
Maximise le débit en régime établi et sature le poste goulot à 100%.
"""

import math
from backend.simulator import parse_time_to_minutes, simulator
from backend.optimizer import optimizer


class IdealMixPlanner:
    """Calcul du mix produit réaliste et équilibré maximisant le débit journalier et multi-jours."""

    def compute_capacities(self, postes: list, horizon_days: float | int = 1) -> dict:
        """Calcule la capacité totale disponible en minutes-machine pour chaque poste sur la période."""
        capacities = {}
        h_days = max(0.1, float(horizon_days or 1))
        for p in postes:
            p_id = p["id"]
            start = parse_time_to_minutes(p.get("openStart", "06:00"))
            end = parse_time_to_minutes(p.get("openEnd", "21:15"))
            duration = max(0, end - start)
            emplacements = max(1, int(p.get("emplacements", 1) or 1))
            total_day = duration * emplacements
            total_minutes = round(total_day * h_days, 1)
            capacities[p_id] = {
                "id": p_id,
                "nom": p.get("nom", p_id),
                "openStart": start,
                "openEnd": end,
                "duration": duration,
                "emplacements": emplacements,
                "total_minutes_day": total_day,
                "total_minutes": total_minutes,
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

    def compute_ideal_mix(
        self,
        consistances: list,
        postes: list,
        constraints: dict | None = None,
        horizon_days: int | str = "auto",
    ) -> dict:
        """
        Détermine le mix d'essieux optimal et 100% réaliste :
        - Capacité de chaque poste p : Capacité(p) = D * dur_jour(p) * emplacements(p)
        - Sature le poste goulot à 100% (ou >= 98-99%).
        - Respecte un ratio équilibré (20% à 30% d'IS2 pour faire tourner la grenailleuse et les bancs dédiés).
        - En mode 'auto' avec quotas minimaux : calcule D = max_p (used_p / cap_jour_p)
          et rapporte les capacités sur D pour saturer le goulot à 100%.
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
            else 999999
            for cid in cons_ids
        }
        has_user_min = any(v > 0 for v in min_bounds.values())
        has_user_max = any(
            constraints.get(cid, {}).get("max") is not None and str(constraints.get(cid, {}).get("max")).strip() != ""
            for cid in cons_ids
        )

        is_auto = (horizon_days == "auto" or horizon_days is None or str(horizon_days).strip() == "")
        target_days = 1 if is_auto else max(1, int(horizon_days))

        cap_1 = self.compute_capacities(postes, 1)

        # 1. Vérification linéaire des contraintes minimales
        min_load_by_poste = {
            pid: sum(min_bounds[cid] * loads.get(cid, {}).get(pid, 0.0) for cid in cons_ids)
            for pid in cap_1
        }
        min_days_linear = max([1] + [
            int(math.ceil(min_load_by_poste[pid] / cap_1[pid]["total_minutes_day"]))
            for pid in cap_1
            if cap_1[pid]["total_minutes_day"] > 0 and min_load_by_poste[pid] > 0
        ])

        # En horizon fixe, blocage si les quotas minimaux dépassent physiquement la période demandée
        if not is_auto and min_days_linear > target_days:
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

        # 2. Détermination du mode et de la durée d'évaluation
        if is_auto and has_user_min:
            best_mix = dict(min_bounds)
            used_by_poste = {
                pid: sum(best_mix[cid] * loads.get(cid, {}).get(pid, 0.0) for cid in cons_ids)
                for pid in cap_1
            }
            d_req = max([0.1] + [
                used_by_poste[pid] / cap_1[pid]["total_minutes_day"]
                for pid in cap_1
                if cap_1[pid]["total_minutes_day"] > 0 and used_by_poste[pid] > 0
            ])
            d_period = max(1, int(math.ceil(d_req)))
            days_float = round(d_req, 1)
            # Rapporter les capacités disponibles sur la durée exacte de travail d_req pour saturer le goulot à 100%
            capacities = self.compute_capacities(postes, d_req)
            best_total = sum(best_mix.values())
        else:
            d_period = target_days
            days_float = float(d_period)
            capacities = self.compute_capacities(postes, d_period)

            # Identification des postes dédiés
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

            if len(cons_ids) == 2:
                c1_id, c2_id = cons_ids[0], cons_ids[1]
                if dedicated.get(c1_id) and not dedicated.get(c2_id):
                    c1_id, c2_id = c2_id, c1_id  # c2_id possède les postes dédiés (ex: IS2)

                q2_min = min_bounds[c2_id]
                q2_max_cand = min([max_bounds[c2_id]] + [
                    int(capacities[pid]["total_minutes"] // loads[c2_id][pid])
                    for pid in capacities
                    if loads[c2_id].get(pid, 0) > 0
                ])
                q2_max = max(q2_min, q2_max_cand)

                best_cand = None
                best_score = None
                has_dedicated = len(dedicated.get(c2_id, [])) > 0

                for q2 in range(q2_min, q2_max + 1):
                    # Faisabilité sur les postes non empruntés par c1
                    if any(
                        q2 * loads[c2_id].get(pid, 0.0) > capacities[pid]["total_minutes"]
                        for pid in capacities
                        if loads[c1_id].get(pid, 0.0) == 0
                    ):
                        continue

                    # Détermination du q1 maximal possible sous contraintes de capacité
                    q1_max_cand = max_bounds[c1_id]
                    feas = True
                    for pid in capacities:
                        c1_dur = loads[c1_id].get(pid, 0.0)
                        if c1_dur > 0:
                            rem = capacities[pid]["total_minutes"] - q2 * loads[c2_id].get(pid, 0.0)
                            if rem < 0:
                                feas = False
                                break
                            max_q1_p = int(rem // c1_dur)
                            if max_q1_p < q1_max_cand:
                                q1_max_cand = max_q1_p

                    if not feas or q1_max_cand < min_bounds[c1_id]:
                        continue

                    q1 = q1_max_cand
                    tot = q1 + q2
                    if tot == 0:
                        continue

                    max_pct = max(
                        (q1 * loads[c1_id].get(pid, 0.0) + q2 * loads[c2_id].get(pid, 0.0)) / capacities[pid]["total_minutes"] * 100.0
                        for pid in capacities
                        if capacities[pid]["total_minutes"] > 0
                    )
                    r2 = q2 / tot

                    # Critères d'arbitrage :
                    # 1. Proximité de 100% de charge sur le goulot (saturer le goulot à >= 98-99%)
                    # 2. Ratio équilibré (IS2 entre 20% et 30%, idéal ~23%) si postes dédiés
                    # 3. Débit total maximal
                    in_ratio = (0.20 <= r2 <= 0.30) if has_dedicated else (q2 == 0)
                    pct_diff = abs(100.0 - max_pct)
                    score = (
                        -pct_diff,  # 0.0 pour 100.0%
                        1 if in_ratio else 0,
                        tot,
                        -abs(r2 - 0.2326) if has_dedicated else -r2
                    )

                    if best_score is None or score > best_score:
                        best_score = score
                        best_cand = (q1, q2)

                if best_cand:
                    best_mix = {c1_id: best_cand[0], c2_id: best_cand[1]}
                    best_total = sum(best_mix.values())

            elif len(cons_ids) == 1:
                cid = cons_ids[0]
                q1 = min([max_bounds[cid]] + [
                    int(capacities[pid]["total_minutes"] // loads[cid][pid])
                    for pid in capacities
                    if loads[cid].get(pid, 0) > 0
                ])
                best_mix = {cid: q1}
                best_total = q1
            else:
                step_mix = dict(min_bounds)
                improved = True
                while improved:
                    improved = False
                    for cid in cons_ids:
                        if step_mix[cid] < max_bounds[cid]:
                            test_mix = dict(step_mix)
                            test_mix[cid] += 1
                            if all(
                                sum(test_mix[c] * loads[c].get(pid, 0.0) for c in cons_ids) <= capacities[pid]["total_minutes"]
                                for pid in capacities
                            ):
                                step_mix = test_mix
                                improved = True
                best_mix = step_mix
                best_total = sum(best_mix.values())

        # 3. Calcul de la charge finale de chaque poste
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

        bottleneck_nom = capacities[bottleneck_id]["nom"] if bottleneck_id else ""
        temporal_bottleneck = ""

        # 4. Métriques temporelles et cadences
        bn_end = cap_1.get(bottleneck_id, {}).get("openEnd", 795) if bottleneck_id else 795
        end_time_str = f"{bn_end // 60:02d}:{bn_end % 60:02d}"
        min_open_end = min((c["openEnd"] for c in cap_1.values()), default=795)
        critical_str = f"{min_open_end // 60:02d}:{min_open_end % 60:02d}"

        days_float_str = f"{days_float:.1f}".replace('.', ',')
        if d_period == 1 and not (is_auto and has_user_min):
            exec_duration_str = f"Terminé à {end_time_str} le Jour 1"
        else:
            exec_duration_str = f"Réalisable en {days_float_str} jours ouvrés (Terminé à {end_time_str} le Jour {d_period})"

        daily_rate = round(best_total / (days_float if days_float > 0 else d_period), 1) if d_period > 0 else best_total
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
            "endDay": d_period,
            "endTimeStr": end_time_str,
            "endMinutes": (d_period - 1) * 1440 + bn_end,
            "criticalClosingStr": critical_str,
            "temporalBottleneck": temporal_bottleneck,
            "bottleneckNom": bottleneck_nom,
            "bottleneckPosteId": bottleneck_id,
            "bottleneckPercent": max_load_pct,
            "postesLoad": postes_load,
        }


ideal_mix_planner = IdealMixPlanner()
