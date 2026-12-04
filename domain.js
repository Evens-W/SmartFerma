(function (global) {
  'use strict';

  const GOAL_RATES = {
    'откорм': { hayPer100: 1.8, grainPer100: 1.35, silagePer100: 2.2, mineralPerHead: 0.08 },
    'удой': { hayPer100: 2.1, grainPer100: 1.15, silagePer100: 2.8, mineralPerHead: 0.10 },
    'зимовка': { hayPer100: 2.4, grainPer100: 0.55, silagePer100: 1.6, mineralPerHead: 0.06 },
  };

  const DRUG_CATALOG = {
    ivermectin: {
      id: 'ivermectin',
      name: 'Ивермектин 1%',
      category: 'Паразиты',
      mlPerKg: 0.02,
      minMl: 0.5,
      withdrawalMeatDays: 28,
      withdrawalMilkDays: 0,
      note: 'Подкожно в область шеи, 1 мл на 50 кг живой массы.',
    },
    nitox: {
      id: 'nitox',
      name: 'Нитокс 200',
      category: 'Антибиотик',
      mlPerKg: 0.10,
      minMl: 1.0,
      withdrawalMeatDays: 28,
      withdrawalMilkDays: 7,
      note: 'Глубоко внутримышечно, 1 мл на 10 кг, не более 20 мл в одну точку.',
    },
    tympanol: {
      id: 'tympanol',
      name: 'Тимпанол',
      category: 'Вздутие (тимпания)',
      mlPerKg: 0.45,
      minMl: 20.0,
      withdrawalMeatDays: 0,
      withdrawalMilkDays: 0,
      note: 'Внутрь через зонд/бутылку, предварительно развести водой 1:10.',
    },
    vitam: {
      id: 'vitam',
      name: 'Витам (аминокислоты)',
      category: 'Витамины',
      mlPerKg: 0.15,
      minMl: 2.0,
      withdrawalMeatDays: 0,
      withdrawalMilkDays: 0,
      note: 'Внутримышечно или подкожно 2 раза в сутки при ослаблении.',
    },
    calcium: {
      id: 'calcium',
      name: 'Кальция борглюконат 20%',
      category: 'Обмен веществ / парез',
      mlPerKg: 0.50,
      minMl: 25.0,
      withdrawalMeatDays: 0,
      withdrawalMilkDays: 0,
      note: 'Подогреть до 37°C, вводить медленно внутривенно или подкожно.',
    },
  };

  const SYMPTOM_GUIDES = [
    {
      id: 'bloat',
      title: 'Вздутие рубца (тимпания)',
      urgency: 'Срочно (минуты решают)',
      signs: ['Резкое увеличение левой голодной ямки', 'Учащённое дыхание, беспокойство', 'Отказ от корма и жвачки'],
      firstAid: [
        'Поставить животное передними ногами выше задних (на склон/подставку).',
        'Вставить в рот верёвку или палку, вытянуть язык для отхождения газов.',
        'Дать Тимпанол (доза рассчитывается по весу ниже) в разведении 1:10 водой.',
        'При угрозе удушья — немедленно вызвать ветеринара для прокола рубца троакаром.',
      ],
      recommendedDrug: 'tympanol',
    },
    {
      id: 'mastitis',
      title: 'Мастит (воспаление вымени)',
      urgency: 'Высокий приоритет',
      signs: ['Уплотнение и болезненность доли вымени', 'Хлопья/сгустки в молоке', 'Повышение температуры (> 39.5°C)'],
      firstAid: [
        'Отделить корову от доильной линии, частое аккуратное сдаивание больной доли вручную.',
        'Не давать молоко в общий танк на время лечения и каренции.',
        'Измерить температуру; при лихорадке применить Нитокс 200 по весу и связаться с ветеринаром.',
      ],
      recommendedDrug: 'nitox',
    },
    {
      id: 'injury',
      title: 'Травма / хромота / рана',
      urgency: 'Средний приоритет',
      signs: ['Опора на три ноги или отёк сустава', 'Открытая рана копытного рога/кожи', 'Повышенная местная температура'],
      firstAid: [
        'Зафиксировать животное в станке или спокойном загоне.',
        'Промыть рану антисептиком (хлоргексидин / перекись), удалить инородные тела.',
        'При глубоком инфицировании согласовать курс антибиотика с ветеринаром.',
      ],
      recommendedDrug: 'nitox',
    },
  ];

  function round1(n) { return Math.round(n * 10) / 10; }
  function round2(n) { return Math.round(n * 100) / 100; }

  function getLatestWeight(animal) {
    if (!animal) return 0;
    const weighings = animal.weighings || [];
    if (weighings.length > 0) {
      const sorted = [...weighings].sort((a, b) => String(a.date).localeCompare(String(b.date)));
      return Number(sorted[sorted.length - 1].weightKg || animal.weightKg || 0);
    }
    return Number(animal.weightKg || 0);
  }

  function collectAncestors(animalId, byId, depth = 1, maxDepth = 3, seen = {}) {
    if (depth > maxDepth || !byId[animalId]) return seen;
    const animal = byId[animalId];
    for (const key of ['motherId', 'fatherId']) {
      const pid = animal[key];
      if (pid && byId[pid]) {
        if (!seen[pid] || depth < seen[pid]) seen[pid] = depth;
        collectAncestors(pid, byId, depth + 1, maxDepth, seen);
      }
    }
    return seen;
  }

  function checkInbreeding(femaleId, maleId, animals) {
    const byId = Object.fromEntries((animals || []).map((a) => [a.id, a]));
    if (!byId[femaleId] || !byId[maleId]) {
      return { compatible: false, risk: 'error', reason: 'Выберите обоих производителей', sharedAncestors: [] };
    }
    if (femaleId === maleId) {
      return { compatible: false, risk: 'critical', reason: 'Выбрано одно и то же животное', sharedAncestors: [] };
    }
    const f = byId[femaleId];
    const m = byId[maleId];
    if (maleId === f.motherId || maleId === f.fatherId || femaleId === m.motherId || femaleId === m.fatherId) {
      return {
        compatible: false,
        risk: 'critical',
        reason: 'Прямое родство (родитель — потомок). Спаривание запрещено!',
        sharedAncestors: [`${f.name} (${f.tag})`, `${m.name} (${m.tag})`],
      };
    }
    const fAnc = collectAncestors(femaleId, byId);
    const mAnc = collectAncestors(maleId, byId);
    const sharedIds = Object.keys(fAnc).filter((id) => mAnc[id] !== undefined);
    if (sharedIds.length > 0) {
      const minDist = Math.min(...sharedIds.map((id) => fAnc[id] + mAnc[id]));
      const names = sharedIds.map((id) => `${byId[id].name} (${byId[id].tag})`);
      return {
        compatible: false,
        risk: minDist <= 2 ? 'critical' : 'warning',
        reason: minDist <= 2
          ? 'Близкое родство: общие родители (полные или сводные брат/сестра).'
          : 'Общие предки во 2–3 поколении (риск близкородственного скрещивания).',
        sharedAncestors: names,
      };
    }
    return {
      compatible: true,
      risk: 'safe',
      reason: 'Родственных пересечений в 3 поколениях нет. Спаривание безопасно.',
      sharedAncestors: [],
    };
  }

  function calculateRationAndWarehouse(state) {
    const animals = (state.animals || []).filter((a) => (a.status || 'active') === 'active');
    const inventory = state.inventory || [];
    const pastures = state.pastures || [];
    const activeSector = pastures.find((p) => p.id === (state.herdLocation && state.herdLocation.activeSectorId));

    const headcount = animals.length;
    const totalWeightKg = round1(animals.reduce((acc, a) => acc + getLatestWeight(a), 0));
    const avgWeightKg = headcount ? round1(totalWeightKg / headcount) : 0;

    let hayGrazingFactor = 1.0;
    let silageGrazingFactor = 1.0;
    if (activeSector && !activeSector.isBarn) {
      const grassPct = Math.max(0, Math.min(100, Number(activeSector.grassHealth || 70)));
      hayGrazingFactor = round2(Math.max(0.30, 1.0 - 0.70 * (grassPct / 100)));
      silageGrazingFactor = round2(Math.max(0.50, 1.0 - 0.50 * (grassPct / 100)));
    }

    const dailyNeedKg = { hay: 0, grain: 0, silage: 0, mineral: 0 };
    let totalDailyMilk = 0;
    let totalDailyGain = 0;

    for (const animal of animals) {
      const w = getLatestWeight(animal);
      const goal = animal.goal || 'откорм';
      const rates = GOAL_RATES[goal] || GOAL_RATES['откорм'];
      dailyNeedKg.hay += (w / 100) * rates.hayPer100 * hayGrazingFactor;
      dailyNeedKg.grain += (w / 100) * rates.grainPer100;
      dailyNeedKg.silage += (w / 100) * rates.silagePer100 * silageGrazingFactor;
      dailyNeedKg.mineral += rates.mineralPerHead;
      totalDailyMilk += Number(animal.milkYieldLiters || 0);
      totalDailyGain += Number(animal.expectedDailyGainKg ?? (goal === 'откорм' ? 0.85 : 0.25));
    }

    Object.keys(dailyNeedKg).forEach((k) => { dailyNeedKg[k] = round2(dailyNeedKg[k]); });

    const avgCosts = {};
    inventory.forEach((item) => { avgCosts[item.category] = Number(item.costPerKg || 0); });

    let dailyFeedCost = 0;
    let bottleneckDaysLeft = null;
    const stockItems = inventory.map((item) => {
      const dailyUseKg = dailyNeedKg[item.category] || 0;
      const stockKg = Number(item.stockKg || 0);
      const costPerKg = Number(item.costPerKg || 0);
      const daysLeft = dailyUseKg > 0 ? round1(stockKg / dailyUseKg) : 999;
      const dailyCost = round2(dailyUseKg * costPerKg);
      dailyFeedCost += dailyCost;
      if (dailyUseKg > 0 && (bottleneckDaysLeft === null || daysLeft < bottleneckDaysLeft)) {
        bottleneckDaysLeft = daysLeft;
      }
      return {
        id: item.id,
        name: item.name,
        category: item.category,
        stockKg: round1(stockKg),
        dailyUseKg,
        daysLeft,
        costPerKg,
        dailyCost,
      };
    });

    let dairyFeedCost = 0;
    animals.filter((a) => Number(a.milkYieldLiters || 0) > 0).forEach((a) => {
      const w = getLatestWeight(a);
      const r = GOAL_RATES[a.goal || 'удой'] || GOAL_RATES['удой'];
      dairyFeedCost +=
        (w / 100) * r.hayPer100 * hayGrazingFactor * (avgCosts.hay || 10) +
        (w / 100) * r.grainPer100 * (avgCosts.grain || 22) +
        (w / 100) * r.silagePer100 * silageGrazingFactor * (avgCosts.silage || 7) +
        r.mineralPerHead * (avgCosts.mineral || 65);
    });

    return {
      headcount,
      totalWeightKg,
      avgWeightKg,
      activeSectorName: activeSector ? activeSector.name : 'Стойловое содержание',
      isOnPasture: Boolean(activeSector && !activeSector.isBarn),
      hayGrazingFactor,
      haySavedPercent: Math.round((1 - hayGrazingFactor) * 100),
      dailyNeedKg,
      dailyFeedCost: round2(dailyFeedCost),
      totalDailyGainKg: round2(totalDailyGain),
      totalDailyMilkLiters: round1(totalDailyMilk),
      costPerKgGain: totalDailyGain > 0 ? round2(dailyFeedCost / totalDailyGain) : 0,
      costPerLiterMilk: totalDailyMilk > 0 ? round2(dairyFeedCost / totalDailyMilk) : 0,
      bottleneckDaysLeft: bottleneckDaysLeft ?? 0,
      stockItems,
    };
  }

  function calculateDosage(animal, drugId) {
    const drug = DRUG_CATALOG[drugId];
    if (!drug || !animal) return null;
    const weightKg = getLatestWeight(animal);
    const doseMl = round1(Math.max(drug.minMl, weightKg * drug.mlPerKg));
    return {
      animalId: animal.id,
      animalName: animal.name,
      weightKg,
      drugId,
      drugName: drug.name,
      doseMl,
      withdrawalMeatDays: drug.withdrawalMeatDays,
      withdrawalMilkDays: drug.withdrawalMilkDays,
      note: drug.note,
    };
  }

  function pointInPolygon(point, polygon) {
    const [x, y] = point;
    let inside = false;
    if (!polygon || polygon.length < 3) return false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [xi, yi] = polygon[i];
      const [xj, yj] = polygon[j];
      const intersects = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-9) + xi);
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function evaluateGeofences(state) {
    const activeId = state.herdLocation && state.herdLocation.activeSectorId;
    const activeSector = (state.pastures || []).find((p) => p.id === activeId);
    if (!activeSector) return [];
    const alerts = [];
    for (const tr of state.trackers || []) {
      const inside = pointInPolygon([Number(tr.x), Number(tr.y)], activeSector.polygon);
      if (!inside) {
        alerts.push({
          trackerId: tr.id,
          animalName: tr.animalName,
          sectorName: activeSector.name,
          message: `Вожак «${tr.animalName}» вышел за границу участка «${activeSector.name}»!`,
        });
      }
    }
    return alerts;
  }

  global.SmartFermaDomain = {
    DRUG_CATALOG,
    SYMPTOM_GUIDES,
    getLatestWeight,
    checkInbreeding,
    calculateRationAndWarehouse,
    calculateDosage,
    pointInPolygon,
    evaluateGeofences,
  };
})(window);
