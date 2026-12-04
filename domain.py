"""Shared domain calculations for SmartFerma (СмартФерма).

Covers pedigree inbreeding detection, feed ration & warehouse forecasting,
cost analytics, veterinary dosage calculation, and pasture geofencing.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any


# Feed nutrition & default daily rules per 100 kg live weight by goal
GOAL_RATES = {
    "откорм": {"hay_per_100kg": 1.8, "grain_per_100kg": 1.35, "silage_per_100kg": 2.2, "mineral_per_head": 0.08},
    "удой": {"hay_per_100kg": 2.1, "grain_per_100kg": 1.15, "silage_per_100kg": 2.8, "mineral_per_head": 0.10},
    "зимовка": {"hay_per_100kg": 2.4, "grain_per_100kg": 0.55, "silage_per_100kg": 1.6, "mineral_per_head": 0.06},
}

DRUG_CATALOG = {
    "ivermectin": {
        "name": "Ивермектин 1%",
        "category": "Паразиты",
        "ml_per_kg": 0.02,  # 1 мл на 50 кг
        "min_ml": 0.5,
        "withdrawal_meat_days": 28,
        "withdrawal_milk_days": 0,
        "note": "Подкожно в область шеи, 1 мл на 50 кг живой массы.",
    },
    "nitox": {
        "name": "Нитокс 200",
        "category": "Антибиотик",
        "ml_per_kg": 0.10,  # 1 мл на 10 кг
        "min_ml": 1.0,
        "withdrawal_meat_days": 28,
        "withdrawal_milk_days": 7,
        "note": "Глубоко внутримышечно, 1 мл на 10 кг, не более 20 мл в одну точку.",
    },
    "tympanol": {
        "name": "Тимпанол",
        "category": "Вздутие (тимпания)",
        "ml_per_kg": 0.45,  # ~0.4-0.5 мл на 1 кг в разведении водой 1:10
        "min_ml": 20.0,
        "withdrawal_meat_days": 0,
        "withdrawal_milk_days": 0,
        "note": "Внутрь через зонд или бутылку, предварительно развести водой 1:10.",
    },
    "vitam": {
        "name": "Витам (аминокислоты)",
        "category": "Витамины",
        "ml_per_kg": 0.15,  # 1.5 мл на 10 кг
        "min_ml": 2.0,
        "withdrawal_meat_days": 0,
        "withdrawal_milk_days": 0,
        "note": "Внутримышечно или подкожно 2 раза в сутки при ослаблении.",
    },
    "calcium": {
        "name": "Кальция борглюконат 20%",
        "category": "Обмен веществ / парез",
        "ml_per_kg": 0.50,
        "min_ml": 25.0,
        "withdrawal_meat_days": 0,
        "withdrawal_milk_days": 0,
        "note": "Подогреть до 37°C, вводить медленно внутривенно или подкожно.",
    },
}


def get_latest_weight(animal: dict[str, Any]) -> float:
    """Return latest recorded weight in kg, falling back to weightKg."""
    weighings = animal.get("weighings") or []
    if weighings:
        sorted_w = sorted(weighings, key=lambda item: item.get("date", ""))
        return float(sorted_w[-1].get("weightKg", animal.get("weightKg", 0)))
    return float(animal.get("weightKg", 0))


def _collect_ancestors(
    animal_id: str,
    by_id: dict[str, dict[str, Any]],
    depth: int = 1,
    max_depth: int = 3,
    seen: dict[str, int] | None = None,
) -> dict[str, int]:
    if seen is None:
        seen = {}
    if depth > max_depth or animal_id not in by_id:
        return seen
    animal = by_id[animal_id]
    for parent_key in ("motherId", "fatherId"):
        pid = animal.get(parent_key)
        if pid and pid in by_id:
            if pid not in seen or depth < seen[pid]:
                seen[pid] = depth
            _collect_ancestors(pid, by_id, depth + 1, max_depth, seen)
    return seen


def check_inbreeding(
    female_id: str,
    male_id: str,
    animals: list[dict[str, Any]],
) -> dict[str, Any]:
    """Check pedigree compatibility between two animals up to 3 generations."""
    by_id = {a["id"]: a for a in animals}
    if female_id not in by_id or male_id not in by_id:
        return {"compatible": False, "risk": "error", "reason": "Животное не найдено", "sharedAncestors": []}
    if female_id == male_id:
        return {"compatible": False, "risk": "critical", "reason": "Выбрано одно и то же животное", "sharedAncestors": []}

    female = by_id[female_id]
    male = by_id[male_id]

    # Direct parent-child check
    if male_id in (female.get("motherId"), female.get("fatherId")) or female_id in (
        male.get("motherId"),
        male.get("fatherId"),
    ):
        return {
            "compatible": False,
            "risk": "critical",
            "reason": "Прямое родство (родитель — потомок). Спаривание запрещено.",
            "sharedAncestors": [female["name"], male["name"]],
        }

    f_anc = _collect_ancestors(female_id, by_id, depth=1, max_depth=3)
    m_anc = _collect_ancestors(male_id, by_id, depth=1, max_depth=3)
    shared_ids = set(f_anc.keys()) & set(m_anc.keys())

    if shared_ids:
        min_distance = min(f_anc[aid] + m_anc[aid] for aid in shared_ids)
        shared_names = [f"{by_id[aid]['name']} ({by_id[aid]['tag']})" for aid in sorted(shared_ids)]
        risk = "critical" if min_distance <= 2 else "warning"
        label = (
            "Обнаружены общие родители (полные или сводные брат/сестра)."
            if min_distance <= 2
            else "Обнаружены общие предки во 2–3 поколении (риск инбридинга)."
        )
        return {
            "compatible": False,
            "risk": risk,
            "reason": label,
            "sharedAncestors": shared_names,
        }

    return {
        "compatible": True,
        "risk": "safe",
        "reason": "Родственных связей в пределах 3 поколений не выявлено. Спаривание безопасно.",
        "sharedAncestors": [],
    }


def calculate_ration_and_warehouse(state: dict[str, Any]) -> dict[str, Any]:
    """Calculate daily feed rations, pasture savings, stock days left, and unit economics."""
    animals = [a for a in state.get("animals", []) if a.get("status", "active") == "active"]
    inventory = state.get("inventory", [])
    pastures = state.get("pastures", [])
    herd_location = state.get("herdLocation", {})

    headcount = len(animals)
    total_weight = sum(get_latest_weight(a) for a in animals)
    avg_weight = round(total_weight / headcount, 1) if headcount else 0.0

    active_sector = next((p for p in pastures if p.get("id") == herd_location.get("activeSectorId")), None)
    # Grazing on a pasture sector reduces hay & silage requirement from warehouse
    hay_grazing_factor = 1.0
    silage_grazing_factor = 1.0
    if active_sector and not active_sector.get("isBarn", False):
        grass_pct = max(0.0, min(100.0, float(active_sector.get("grassHealth", 70))))
        # Up to 70% hay savings and 50% silage savings on lush pasture
        hay_grazing_factor = round(max(0.30, 1.0 - 0.70 * (grass_pct / 100.0)), 2)
        silage_grazing_factor = round(max(0.50, 1.0 - 0.50 * (grass_pct / 100.0)), 2)

    daily_need_by_type = {"hay": 0.0, "grain": 0.0, "silage": 0.0, "mineral": 0.0}
    total_daily_milk = 0.0
    total_daily_gain = 0.0

    for animal in animals:
        w = get_latest_weight(animal)
        goal = animal.get("goal", "откорм")
        rates = GOAL_RATES.get(goal, GOAL_RATES["откорм"])
        daily_need_by_type["hay"] += (w / 100.0) * rates["hay_per_100kg"] * hay_grazing_factor
        daily_need_by_type["grain"] += (w / 100.0) * rates["grain_per_100kg"]
        daily_need_by_type["silage"] += (w / 100.0) * rates["silage_per_100kg"] * silage_grazing_factor
        daily_need_by_type["mineral"] += rates["mineral_per_head"]
        total_daily_milk += float(animal.get("milkYieldLiters", 0) or 0)
        total_daily_gain += float(animal.get("expectedDailyGainKg", 0.85 if goal == "откорм" else 0.25))

    daily_need_by_type = {k: round(v, 2) for k, v in daily_need_by_type.items()}

    # Map inventory items to daily usage and days left
    stock_analysis = []
    daily_feed_cost = 0.0
    min_days_left = None

    for item in inventory:
        ftype = item.get("category", "hay")
        stock_kg = float(item.get("stockKg", 0))
        cost_per_kg = float(item.get("costPerKg", 0))
        daily_use = daily_need_by_type.get(ftype, 0.0)
        days_left = round(stock_kg / daily_use, 1) if daily_use > 0 else 999.0
        daily_cost = round(daily_use * cost_per_kg, 2)
        daily_feed_cost += daily_cost
        if daily_use > 0 and (min_days_left is None or days_left < min_days_left):
            min_days_left = days_left
        stock_analysis.append(
            {
                "id": item["id"],
                "name": item["name"],
                "category": ftype,
                "stockKg": round(stock_kg, 1),
                "dailyUseKg": daily_use,
                "daysLeft": days_left,
                "costPerKg": cost_per_kg,
                "dailyCost": daily_cost,
            }
        )

    cost_per_kg_gain = round(daily_feed_cost / total_daily_gain, 2) if total_daily_gain > 0 else 0.0
    dairy_animals = [a for a in animals if float(a.get("milkYieldLiters", 0) or 0) > 0]
    dairy_feed_share = 0.0
    for animal in dairy_animals:
        w = get_latest_weight(animal)
        rates = GOAL_RATES.get(animal.get("goal", "удой"), GOAL_RATES["удой"])
        # approximate feed cost share using average cost per kg across categories
        avg_costs = {i.get("category"): float(i.get("costPerKg", 0)) for i in inventory}
        dairy_feed_share += (
            (w / 100.0) * rates["hay_per_100kg"] * hay_grazing_factor * avg_costs.get("hay", 10)
            + (w / 100.0) * rates["grain_per_100kg"] * avg_costs.get("grain", 22)
            + (w / 100.0) * rates["silage_per_100kg"] * silage_grazing_factor * avg_costs.get("silage", 7)
            + rates["mineral_per_head"] * avg_costs.get("mineral", 65)
        )
    cost_per_liter_milk = round(dairy_feed_share / total_daily_milk, 2) if total_daily_milk > 0 else 0.0

    return {
        "headcount": headcount,
        "totalWeightKg": round(total_weight, 1),
        "avgWeightKg": avg_weight,
        "activeSectorName": active_sector["name"] if active_sector else "Стойловое содержание",
        "hayGrazingFactor": hay_grazing_factor,
        "haySavedPercent": round((1.0 - hay_grazing_factor) * 100),
        "dailyNeedKg": daily_need_by_type,
        "dailyFeedCost": round(daily_feed_cost, 2),
        "totalDailyGainKg": round(total_daily_gain, 2),
        "totalDailyMilkLiters": round(total_daily_milk, 1),
        "costPerKgGain": cost_per_kg_gain,
        "costPerLiterMilk": cost_per_liter_milk,
        "bottleneckDaysLeft": min_days_left if min_days_left is not None else 0,
        "stockItems": stock_analysis,
    }


def calculate_dosage(animal: dict[str, Any], drug_id: str) -> dict[str, Any]:
    """Calculate exact drug dosage in ml from the animal's latest weight."""
    drug = DRUG_CATALOG.get(drug_id)
    if not drug:
        raise ValueError(f"Unknown drug: {drug_id}")
    weight = get_latest_weight(animal)
    raw_ml = weight * drug["ml_per_kg"]
    dose_ml = round(max(drug["min_ml"], raw_ml), 1)
    return {
        "animalId": animal["id"],
        "animalName": animal["name"],
        "weightKg": weight,
        "drugId": drug_id,
        "drugName": drug["name"],
        "doseMl": dose_ml,
        "withdrawalMeatDays": drug["withdrawal_meat_days"],
        "withdrawalMilkDays": drug["withdrawal_milk_days"],
        "note": drug["note"],
    }


def point_in_polygon(point: tuple[float, float], polygon: list[list[float]]) -> bool:
    """Ray-casting check for whether (x, y) lies inside polygon."""
    x, y = point
    inside = False
    n = len(polygon)
    if n < 3:
        return False
    j = n - 1
    for i in range(n):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        intersects = ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-9) + xi)
        if intersects:
            inside = not inside
        j = i
    return inside


def evaluate_geofences(state: dict[str, Any]) -> list[dict[str, Any]]:
    """Evaluate GPS leader collars against the active pasture sector polygon."""
    pastures = state.get("pastures", [])
    active_id = state.get("herdLocation", {}).get("activeSectorId")
    active_sector = next((p for p in pastures if p.get("id") == active_id), None)
    trackers = state.get("trackers", [])
    alerts = []
    if not active_sector:
        return alerts
    polygon = active_sector.get("polygon", [])
    for t in trackers:
        inside = point_in_polygon((float(t["x"]), float(t["y"])), polygon)
        if not inside:
            alerts.append(
                {
                    "trackerId": t["id"],
                    "animalName": t["animalName"],
                    "sectorName": active_sector["name"],
                    "message": f"Вожак «{t['animalName']}» вышел за пределы участка «{active_sector['name']}»!",
                }
            )
    return alerts
