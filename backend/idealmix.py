"""
backend/idealmix.py — Solveur d'optimisation du Mix Produit Idéal
selon la configuration des postes de travail d'atelier.
"""

from backend.simulator import parse_time_to_minutes


class IdealMixPlanner:
    """Calcul du mix produit maximisant le débit selon les capacités des postes."""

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

    def compute_ideal_mix(self, consistances: list, postes: list, constraints: dict | None = None) -> dict:
        """
        Détermine le mix d'essieux maximisant le débit total journalier.
        Résout le problème d'optimisation sous contraintes de capacité et bornes min/max.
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
            else None
            for cid in cons_ids
        }

        # 1. Vérification de faisabilité des contraintes minimales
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

        # 2. Recherche par Branch & Bound / Glouton amélioré
        # Comme le nombre de consistances est typiquement <= 10, nous explorons l'espace pour maximiser le total
        best_mix = {cid: min_bounds[cid] for cid in cons_ids}
        best_total = sum(best_mix.values())

        # Calculer la borne supérieure d'essieux possibles
        upper_limits = {}
        for cid in cons_ids:
            limit = 999
            if max_bounds[cid] is not None:
                limit = min(limit, max_bounds[cid])
            for pid, dur in loads.get(cid, {}).items():
                if dur > 0 and pid in capacities:
                    rem_cap = capacities[pid]["total_minutes"] - initial_usage[pid]
                    limit = min(limit, min_bounds[cid] + int(rem_cap // dur))
            upper_limits[cid] = max(min_bounds[cid], limit)

        # Exploration récursive bornée (Branch and Bound)
        def solve(idx, current_mix, current_usage, current_total):
            nonlocal best_mix, best_total

            if idx == len(cons_ids):
                if current_total > best_total:
                    best_total = current_total
                    best_mix = dict(current_mix)
                return

            cid = cons_ids[idx]
            min_q = min_bounds[cid]
            max_q = upper_limits[cid]

            # Calcul du max atteignable avec l'usage actuel
            for pid, dur in loads.get(cid, {}).items():
                if dur > 0 and pid in capacities:
                    avail = capacities[pid]["total_minutes"] - current_usage[pid]
                    max_q = min(max_q, current_mix.get(cid, min_q) + int(avail // dur))

            # Trier par ordre décroissant pour trouver rapidement le maximum
            for q in range(max_q, min_q - 1, -1):
                added_q = q - min_q
                feasible = True
                new_usage = dict(current_usage)
                for pid, dur in loads.get(cid, {}).items():
                    if pid in new_usage:
                        new_usage[pid] += added_q * dur
                        if new_usage[pid] > capacities[pid]["total_minutes"] + 1e-6:
                            feasible = False
                            break
                if feasible:
                    current_mix[cid] = q
                    # Élagage si même en prenant le max sur le reste on ne dépasse pas best_total
                    potential = current_total + added_q + sum(upper_limits[c] - min_bounds[c] for c in cons_ids[idx + 1:])
                    if potential >= best_total:
                        solve(idx + 1, current_mix, new_usage, current_total + added_q)

        start_usage = {pid: initial_usage[pid] for pid in capacities}
        solve(0, {cid: min_bounds[cid] for cid in cons_ids}, start_usage, sum(min_bounds.values()))

        # 3. Calcul des statistiques finales, taux de charge et identification du poste goulot
        final_usage = {pid: 0.0 for pid in capacities}
        for cid, qty in best_mix.items():
            for pid, dur in loads.get(cid, {}).items():
                if pid in final_usage:
                    final_usage[pid] += qty * dur

        postes_load = {}
        bottleneck_id = None
        max_load_pct = -1.0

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

        return {
            "success": True,
            "total": sum(best_mix.values()),
            "mix": best_mix,
            "postesLoad": postes_load,
            "bottleneckPosteId": bottleneck_id,
            "bottleneckNom": capacities[bottleneck_id]["nom"] if bottleneck_id else "",
            "bottleneckPercent": max_load_pct,
        }


ideal_mix_planner = IdealMixPlanner()
