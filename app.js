(function () {
  'use strict';

  const D = window.SmartFermaDomain;
  const STORAGE_STATE_KEY = 'smartferma_local_state_v1';
  const STORAGE_QUEUE_KEY = 'smartferma_sync_queue_v1';
  const STORAGE_OFFLINE_KEY = 'smartferma_offline_mode_v1';

  const appState = {
    data: null,
    syncQueue: [],
    isOfflineMode: !navigator.onLine,
    syncVersion: 1,
    activeTab: 'overview',
    herdSubTab: 'list', // list | breeding
    herdSearch: '',
    herdGoalFilter: 'all',
    selectedAnimalId: null,
    selectedDrugId: 'ivermectin',
    selectedSymptomId: 'bloat',
    selectedSectorId: null,
    vetSubTab: 'calendar', // calendar | dosage | triage
    toastTimer: null,
  };

  // --- Helpers ---
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function todayStr() {
    return new Date().toISOString().slice(0, 10);
  }

  function formatMoney(amount) {
    const cur = (appState.data && appState.data.currency) || '₽';
    return `${Number(amount || 0).toLocaleString('ru-RU')} ${cur}`;
  }

  function getPlanLimit(plan) {
    if (plan === 'freemium') return 30;
    if (plan === 'fermer_pro') return 500;
    return Infinity;
  }

  function planLabel(plan) {
    if (plan === 'freemium') return 'Freemium (до 30)';
    if (plan === 'fermer_pro') return 'Фермер Pro (до 500)';
    return 'Хозяйство B2B';
  }

  function showCascadeToast(message) {
    const el = document.getElementById('cascade-toast');
    el.innerHTML = message;
    el.classList.remove('hidden');
    clearTimeout(appState.toastTimer);
    appState.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 5200);
  }

  // --- Local-First Persistence & Sync ---
  function loadLocal() {
    try {
      const saved = localStorage.getItem(STORAGE_STATE_KEY);
      const q = localStorage.getItem(STORAGE_QUEUE_KEY);
      const off = localStorage.getItem(STORAGE_OFFLINE_KEY);
      if (saved) appState.data = JSON.parse(saved);
      if (q) appState.syncQueue = JSON.parse(q);
      if (off !== null) appState.isOfflineMode = off === 'true';
    } catch (e) {
      console.warn('Local load error', e);
    }
  }

  function persistLocal() {
    localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(appState.data));
    localStorage.setItem(STORAGE_QUEUE_KEY, JSON.stringify(appState.syncQueue));
    localStorage.setItem(STORAGE_OFFLINE_KEY, String(appState.isOfflineMode));
  }

  async function initData() {
    loadLocal();
    if (!appState.isOfflineMode) {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (res.ok) {
          const payload = await res.json();
          if (!appState.data || appState.syncQueue.length === 0) {
            appState.data = payload.state;
            appState.syncVersion = payload.version;
            persistLocal();
          } else {
            await syncNow(true);
          }
        }
      } catch (e) {
        console.info('Running purely offline from local storage');
      }
    }
    if (!appState.data) {
      // Minimal fallback if started totally offline on first visit
      const res = await fetch('/api/state');
      const payload = await res.json();
      appState.data = payload.state;
      persistLocal();
    }
    if (!appState.selectedAnimalId && appState.data.animals.length > 0) {
      appState.selectedAnimalId = appState.data.animals[0].id;
    }
    if (!appState.selectedSectorId && appState.data.herdLocation) {
      appState.selectedSectorId = appState.data.herdLocation.activeSectorId;
    }
    render();
  }

  function mutateState(actionName, mutatorFn, cascadeHtml) {
    mutatorFn(appState.data);
    appState.syncQueue.push({
      id: `${Date.now()}-${Math.random().toString(16).slice(2, 7)}`,
      action: actionName,
      ts: new Date().toISOString(),
    });
    persistLocal();
    render();
    if (cascadeHtml) showCascadeToast(cascadeHtml);
    if (!appState.isOfflineMode) {
      syncNow(true);
    }
  }

  async function syncNow(silent = false) {
    if (appState.isOfflineMode) {
      if (!silent) showCascadeToast('📴 Включён режим «В степи (Офлайн)». Изменения сохранены локально.');
      return;
    }
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: appState.data, ops: appState.syncQueue }),
      });
      if (!res.ok) throw new Error('Sync HTTP error');
      const payload = await res.json();
      appState.data = payload.state;
      appState.syncVersion = payload.version;
      appState.syncQueue = [];
      persistLocal();
      renderTopBar();
      if (!silent) showCascadeToast('☁️ Синхронизировано с облачным сервером (v' + payload.version + ').');
    } catch (e) {
      if (!silent) showCascadeToast('⚠️ Нет связи с сервером — изменения ждут в локальной очереди.');
    }
  }

  // --- Modal ---
  function openModal(title, html) {
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = html;
    document.getElementById('modal-backdrop').classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('modal-backdrop').classList.add('hidden');
  }

  // --- Render Top Bar & Alerts ---
  function renderTopBar() {
    const d = appState.data;
    const analytics = D.calculateRationAndWarehouse(d);
    document.getElementById('farm-title').textContent = d.farmName || 'СмартФерма';
    document.getElementById('farm-subtitle').textContent =
      `${planLabel(d.plan)} • ${d.role} • ${analytics.headcount} гол.`;

    const netBtn = document.getElementById('toggle-offline-btn');
    const netLabel = document.getElementById('net-label');
    const netDot = document.getElementById('net-dot');
    if (appState.isOfflineMode) {
      netBtn.classList.add('offline');
      netDot.textContent = '○';
      netLabel.textContent = 'В степи (Офлайн)';
    } else {
      netBtn.classList.remove('offline');
      netDot.textContent = '●';
      netLabel.textContent = 'Онлайн';
    }

    const qLen = appState.syncQueue.length;
    const syncText = document.getElementById('sync-status-text');
    const syncBtn = document.getElementById('sync-now-btn');
    if (qLen > 0) {
      syncText.textContent = `Локальная БД: ожидает синхронизации (${qLen})`;
      syncBtn.disabled = appState.isOfflineMode;
    } else {
      syncText.textContent = `Local-First БД: актуальна (v${appState.syncVersion})`;
      syncBtn.disabled = appState.isOfflineMode;
    }

    const alerts = D.evaluateGeofences(d);
    const geoBanner = document.getElementById('geofence-banner');
    if (alerts.length > 0) {
      geoBanner.classList.remove('hidden');
      document.getElementById('geofence-banner-text').textContent = '🚨 ' + alerts[0].message;
    } else {
      geoBanner.classList.add('hidden');
    }
  }

  // --- Tab 1: Overview (Cross-Module Cockpit) ---
  function renderOverview() {
    const d = appState.data;
    const analytics = D.calculateRationAndWarehouse(d);
    const pendingVet = (d.vetTasks || []).filter((t) => t.status === 'pending').length;
    const activeSector = (d.pastures || []).find((p) => p.id === d.herdLocation.activeSectorId);

    return `
      <div class="section-header">
        <div>
          <h2 class="section-title">Сводка фермы</h2>
          <div class="muted">Единая Local-First база: все 4 модуля связаны</div>
        </div>
        <span class="badge ${analytics.isOnPasture ? 'badge-green' : 'badge-amber'}">
          ${analytics.isOnPasture ? '🌿 Выпас' : '🏠 База'}
        </span>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Поголовье</div>
          <div class="kpi-value">${analytics.headcount} гол.</div>
          <div class="kpi-sub">Ср. вес ${analytics.avgWeightKg} кг</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Запас кормов</div>
          <div class="kpi-value">${analytics.bottleneckDaysLeft} дн.</div>
          <div class="kpi-sub">${analytics.haySavedPercent > 0 ? `Экономия сена −${analytics.haySavedPercent}%` : 'Стойловый расход'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Себестоимость</div>
          <div class="kpi-value">${formatMoney(analytics.costPerKgGain)}</div>
          <div class="kpi-sub">за 1 кг привеса</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Ветконтроль</div>
          <div class="kpi-value">${pendingVet} задач</div>
          <div class="kpi-sub">Молоко: ${formatMoney(analytics.costPerLiterMilk)}/л</div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>⚡ Быстрые сквозные действия</span>
          <span class="badge badge-blue">Связано</span>
        </div>
        <p class="muted" style="margin-top:0;">
          Любое изменение автоматически пересчитывает рацион, остаток кормов и дозировки лекарств.
        </p>
        <div class="btn-row">
          <button class="btn btn-primary" id="quick-scan-btn">📷 Сканер бирки / RFID</button>
          <button class="btn btn-amber" id="quick-weigh-btn">⚖️ Быстрое взвешивание</button>
          <button class="btn btn-outline" data-jump="map">🗺️ Перегнать на пастбище</button>
          <button class="btn btn-soft" id="quick-passport-btn">📄 PDF-паспорт стада</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>📍 Текущее расположение стада</span>
          <span class="badge badge-green">${esc(activeSector ? activeSector.name : 'База')}</span>
        </div>
        <div class="muted" style="margin-bottom:8px;">
          Трекеры вожаков активны: ${(d.trackers || []).map((t) => `${esc(t.animalName)} (${t.batteryPct}%)`).join(', ')}.
        </div>
        <div class="btn-row">
          <button class="btn btn-soft btn-sm" data-jump="warehouse">Посмотреть рацион →</button>
          <button class="btn btn-soft btn-sm" data-jump="vet">Календарь и дозы →</button>
        </div>
      </div>
    `;
  }

  // --- Module 1: Herd Passport ---
  function renderHerd() {
    const d = appState.data;
    const limit = getPlanLimit(d.plan);
    const activeCount = d.animals.filter((a) => (a.status || 'active') === 'active').length;

    const subtabs = `
      <div class="subtabs">
        <button class="subtab ${appState.herdSubTab === 'list' ? 'active' : ''}" data-herd-sub="list">🐄 Картотека (${activeCount})</button>
        <button class="subtab ${appState.herdSubTab === 'breeding' ? 'active' : ''}" data-herd-sub="breeding">🧬 Проверка родства</button>
      </div>
    `;

    if (appState.herdSubTab === 'breeding') {
      const females = d.animals.filter((a) => a.sex === 'F');
      const males = d.animals.filter((a) => a.sex === 'M');
      return `
        <div class="section-header">
          <h2 class="section-title">Паспорт стада</h2>
          <button class="btn btn-sm btn-outline" id="scan-tag-btn">📷 Бирка</button>
        </div>
        ${subtabs}
        <div class="card">
          <div class="card-title">🧬 Проверка перед спариванием</div>
          <p class="muted" style="margin-top:0;">Автоматический поиск общих предков до 3 колена для исключения инбридинга.</p>
          <div class="form-grid">
            <div>
              <label>Корова / тёлка (Мать)</label>
              <select id="breed-female">
                ${females.map((a) => `<option value="${a.id}">${esc(a.name)} (${esc(a.tag)})</option>`).join('')}
              </select>
            </div>
            <div>
              <label>Бык-производитель (Отец)</label>
              <select id="breed-male">
                ${males.map((a) => `<option value="${a.id}">${esc(a.name)} (${esc(a.tag)})</option>`).join('')}
              </select>
            </div>
          </div>
          <div style="margin-top:12px;">
            <button class="btn btn-primary btn-block" id="run-inbreeding-btn">Проверить родословную</button>
          </div>
          <div id="inbreeding-result" style="margin-top:12px;"></div>
        </div>
      `;
    }

    const q = appState.herdSearch.trim().toLowerCase();
    const filtered = d.animals.filter((a) => {
      const matchGoal = appState.herdGoalFilter === 'all' || a.goal === appState.herdGoalFilter;
      const matchSearch =
        !q ||
        a.name.toLowerCase().includes(q) ||
        a.tag.toLowerCase().includes(q) ||
        (a.rfid || '').toLowerCase().includes(q) ||
        a.breed.toLowerCase().includes(q);
      return matchGoal && matchSearch;
    });

    return `
      <div class="section-header">
        <div>
          <h2 class="section-title">Паспорт стада</h2>
          <div class="muted">Тариф: ${activeCount}/${limit === Infinity ? '∞' : limit} голов</div>
        </div>
        <div class="btn-row">
          <button class="btn btn-sm btn-outline" id="scan-tag-btn">📷 Скан</button>
          <button class="btn btn-sm btn-primary" id="add-animal-btn">+ Голова</button>
        </div>
      </div>
      ${subtabs}
      <div class="card" style="padding:10px;">
        <div class="form-grid">
          <input id="herd-search-input" type="search" placeholder="Поиск: бирка, RFID, кличка..." value="${esc(appState.herdSearch)}" />
          <select id="herd-goal-filter">
            <option value="all" ${appState.herdGoalFilter === 'all' ? 'selected' : ''}>Все цели</option>
            <option value="откорм" ${appState.herdGoalFilter === 'откорм' ? 'selected' : ''}>Откорм</option>
            <option value="удой" ${appState.herdGoalFilter === 'удой' ? 'selected' : ''}>Удой</option>
            <option value="зимовка" ${appState.herdGoalFilter === 'зимовка' ? 'selected' : ''}>Зимовка</option>
          </select>
        </div>
      </div>
      <div class="item-list">
        ${filtered
          .map((a) => {
            const w = D.getLatestWeight(a);
            const goalBadge =
              a.goal === 'удой' ? 'badge-blue' : a.goal === 'откорм' ? 'badge-amber' : 'badge-green';
            return `
              <div class="animal-card" data-animal-id="${a.id}">
                <div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <strong>${esc(a.name)}</strong>
                    <span class="animal-tag">${esc(a.tag)}</span>
                    <span class="badge ${goalBadge}">${esc(a.goal)}</span>
                    ${a.isLeader ? '<span class="badge badge-green">📡 Вожак</span>' : ''}
                  </div>
                  <div class="muted" style="margin-top:3px;">
                    ${esc(a.breed)} • ${a.sex === 'M' ? 'Бык' : 'Корова'} • рожд. ${esc(a.birthDate)}
                  </div>
                </div>
                <div style="text-align:right;white-space:nowrap;">
                  <div style="font-size:16px;font-weight:800;">${w} кг</div>
                  ${a.milkYieldLiters > 0 ? `<div class="muted">${a.milkYieldLiters} л/сут</div>` : '<div class="muted">паспорт →</div>'}
                </div>
              </div>
            `;
          })
          .join('')}
        ${filtered.length === 0 ? '<div class="card muted">Животные по фильтру не найдены.</div>' : ''}
      </div>
    `;
  }

  // --- Module 2: Smart Warehouse & Rations ---
  function renderWarehouse() {
    const d = appState.data;
    const analytics = D.calculateRationAndWarehouse(d);

    const goalBreakdown = ['откорм', 'удой', 'зимовка'].map((g) => {
      const grp = d.animals.filter((a) => a.goal === g);
      const avg = grp.length ? Math.round(grp.reduce((s, a) => s + D.getLatestWeight(a), 0) / grp.length) : 0;
      return { goal: g, count: grp.length, avg };
    });

    return `
      <div class="section-header">
        <div>
          <h2 class="section-title">Умный склад и рационы</h2>
          <div class="muted">Авторасчёт по ${analytics.headcount} гол. (общ. вес ${analytics.totalWeightKg} кг)</div>
        </div>
        <button class="btn btn-sm btn-primary" id="add-stock-btn">+ Приход</button>
      </div>

      ${
        analytics.haySavedPercent > 0
          ? `<div class="alert-box alert-safe">
              🌿 <strong>Активен выпас (${esc(analytics.activeSectorName)}):</strong>
              расход сена со склада снижен на <strong>${analytics.haySavedPercent}%</strong>!
            </div>`
          : `<div class="alert-box alert-warn">
              🏠 <strong>Стойловое содержание:</strong> стадо на базе, расход сена и силоса 100%. Перегон на пастбище сэкономит запасы.
            </div>`
      }

      <div class="card">
        <div class="card-title">
          <span>🥣 Суточный рацион стада</span>
          <span class="badge badge-amber">${formatMoney(analytics.dailyFeedCost)}/сут</span>
        </div>
        <div class="kpi-grid" style="margin-bottom:10px;">
          <div class="kpi-card" style="box-shadow:none;background:var(--surface-alt);">
            <div class="kpi-label">Сено</div>
            <div class="kpi-value" style="font-size:18px;">${analytics.dailyNeedKg.hay} кг</div>
          </div>
          <div class="kpi-card" style="box-shadow:none;background:var(--surface-alt);">
            <div class="kpi-label">Зерно / конц.</div>
            <div class="kpi-value" style="font-size:18px;">${analytics.dailyNeedKg.grain} кг</div>
          </div>
          <div class="kpi-card" style="box-shadow:none;background:var(--surface-alt);">
            <div class="kpi-label">Силос</div>
            <div class="kpi-value" style="font-size:18px;">${analytics.dailyNeedKg.silage} кг</div>
          </div>
          <div class="kpi-card" style="box-shadow:none;background:var(--surface-alt);">
            <div class="kpi-label">Премикс / соль</div>
            <div class="kpi-value" style="font-size:18px;">${analytics.dailyNeedKg.mineral} кг</div>
          </div>
        </div>
        <div class="muted" style="margin-bottom:10px;">
          Группы: ${goalBreakdown.map((g) => `${g.goal} (${g.count} гол., ср. ${g.avg} кг)`).join(' • ')}
        </div>
        <button class="btn btn-primary btn-block" id="deduct-day-btn">
          📉 Списать суточную норму со склада
        </button>
      </div>

      <div class="card">
        <div class="card-title">📊 Экономика и остатки до конца зимы</div>
        <div class="form-grid" style="margin-bottom:12px;">
          <div class="alert-box alert-safe">
            <div class="kpi-label">1 кг привеса</div>
            <strong style="font-size:18px;">${formatMoney(analytics.costPerKgGain)}</strong>
            <div class="muted">+${analytics.totalDailyGainKg} кг/сут</div>
          </div>
          <div class="alert-box alert-safe">
            <div class="kpi-label">1 литр молока</div>
            <strong style="font-size:18px;">${formatMoney(analytics.costPerLiterMilk)}</strong>
            <div class="muted">${analytics.totalDailyMilkLiters} л/сут</div>
          </div>
        </div>
        <div class="item-list">
          ${analytics.stockItems
            .map((item) => {
              const pct = Math.min(100, Math.round((item.daysLeft / 120) * 100));
              const cls = item.daysLeft < 20 ? 'crit' : item.daysLeft < 45 ? 'warn' : '';
              return `
                <div style="border-top:1px solid var(--border);padding-top:9px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <strong>${esc(item.name)}</strong>
                    <span class="badge ${item.daysLeft < 20 ? 'badge-red' : item.daysLeft < 45 ? 'badge-amber' : 'badge-green'}">
                      Хватит на ${item.daysLeft} дн.
                    </span>
                  </div>
                  <div class="muted">
                    Остаток: <strong>${item.stockKg} кг</strong> • Расход: ${item.dailyUseKg} кг/сут (${formatMoney(item.dailyCost)}/сут)
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill ${cls}" style="width:${pct}%"></div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  // --- Module 3: Health & Express Vet ---
  function renderVet() {
    const d = appState.data;
    const subtabs = `
      <div class="subtabs">
        <button class="subtab ${appState.vetSubTab === 'calendar' ? 'active' : ''}" data-vet-sub="calendar">📅 Календарь</button>
        <button class="subtab ${appState.vetSubTab === 'dosage' ? 'active' : ''}" data-vet-sub="dosage">💉 Калькулятор доз</button>
        <button class="subtab ${appState.vetSubTab === 'triage' ? 'active' : ''}" data-vet-sub="triage">🚑 Симптомы и врач</button>
      </div>
    `;

    let bodyHtml = '';

    if (appState.vetSubTab === 'calendar') {
      bodyHtml = `
        <div class="card">
          <div class="card-title">
            <span>📅 План обработок и прививок</span>
            <button class="btn btn-sm btn-outline" id="add-vet-task-btn">+ План</button>
          </div>
          <div class="item-list">
            ${(d.vetTasks || [])
              .map(
                (t) => `
              <div style="border:1px solid var(--border);border-radius:12px;padding:10px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <div>
                  <div style="font-weight:700;">${esc(t.title)}</div>
                  <div class="muted">${esc(t.group)} • срок: ${esc(t.dueDate)}</div>
                </div>
                ${
                  t.status === 'done'
                    ? '<span class="badge badge-green">✓ Выполнено</span>'
                    : `<button class="btn btn-sm btn-primary" data-complete-vet="${t.id}">Отметить</button>`
                }
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `;
    } else if (appState.vetSubTab === 'dosage') {
      const animal = d.animals.find((a) => a.id === appState.selectedAnimalId) || d.animals[0];
      const dose = animal ? D.calculateDosage(animal, appState.selectedDrugId) : null;
      bodyHtml = `
        <div class="card">
          <div class="card-title">💉 Калькулятор дозировок по весу</div>
          <p class="muted" style="margin-top:0;">Вес подтягивается из Паспорта стада автоматически после каждого взвешивания.</p>
          <div class="form-grid">
            <div>
              <label>Животное</label>
              <select id="dosage-animal-select">
                ${d.animals
                  .map(
                    (a) =>
                      `<option value="${a.id}" ${animal && a.id === animal.id ? 'selected' : ''}>${esc(a.name)} (${esc(a.tag)}) — ${D.getLatestWeight(a)} кг</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div>
              <label>Препарат</label>
              <select id="dosage-drug-select">
                ${Object.values(D.DRUG_CATALOG)
                  .map(
                    (dr) =>
                      `<option value="${dr.id}" ${dr.id === appState.selectedDrugId ? 'selected' : ''}>${esc(dr.name)}</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>
          ${
            dose
              ? `
            <div class="alert-box alert-safe" style="margin-top:12px;">
              <div class="kpi-label">Точная доза для «${esc(dose.animalName)}» (${dose.weightKg} кг)</div>
              <div style="font-size:28px;font-weight:800;margin:4px 0;">${dose.doseMl} мл</div>
              <div>${esc(dose.note)}</div>
              <div class="muted" style="margin-top:6px;">
                Каренция: мясо — <strong>${dose.withdrawalMeatDays} дн.</strong>, молоко — <strong>${dose.withdrawalMilkDays} дн.</strong>
              </div>
              <button class="btn btn-primary btn-sm" style="margin-top:10px;" id="apply-dose-btn">
                ✓ Записать в ветпаспорт животного
              </button>
            </div>
          `
              : ''
          }
        </div>
      `;
    } else {
      const guide = D.SYMPTOM_GUIDES.find((g) => g.id === appState.selectedSymptomId) || D.SYMPTOM_GUIDES[0];
      const animal = d.animals.find((a) => a.id === appState.selectedAnimalId) || d.animals[0];
      bodyHtml = `
        <div class="card">
          <div class="card-title">🚑 Экспресс-диагностика и отчёт врачу</div>
          <div class="form-grid">
            <div>
              <label>Острое состояние</label>
              <select id="triage-symptom-select">
                ${D.SYMPTOM_GUIDES.map(
                  (g) => `<option value="${g.id}" ${g.id === guide.id ? 'selected' : ''}>${esc(g.title)}</option>`
                ).join('')}
              </select>
            </div>
            <div>
              <label>Животное</label>
              <select id="triage-animal-select">
                ${d.animals
                  .map(
                    (a) =>
                      `<option value="${a.id}" ${animal && a.id === animal.id ? 'selected' : ''}>${esc(a.name)} (${esc(a.tag)})</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>

          <div class="alert-box alert-warn" style="margin-top:12px;">
            <strong>${esc(guide.title)}</strong> • <span class="badge badge-red">${esc(guide.urgency)}</span>
            <div style="margin-top:6px;font-weight:700;">Признаки:</div>
            <ul style="margin:4px 0 8px 18px;padding:0;">
              ${guide.signs.map((s) => `<li>${esc(s)}</li>`).join('')}
            </ul>
            <div style="font-weight:700;">Первая помощь:</div>
            <ol style="margin:4px 0 0 18px;padding:0;">
              ${guide.firstAid.map((s) => `<li>${esc(s)}</li>`).join('')}
            </ol>
          </div>

          <div class="form-grid" style="margin-top:12px;">
            <div>
              <label>Температура (°C)</label>
              <input id="vet-temp-input" type="number" step="0.1" value="39.8" />
            </div>
            <div>
              <label>Фото / вложение</label>
              <input id="vet-photo-input" type="file" accept="image/*,video/*" />
            </div>
            <div class="form-full">
              <label>Комментарий для ветеринара</label>
              <textarea id="vet-notes-input" rows="2" placeholder="Например: отказ от корма 3 часа, вздутие слева..."></textarea>
            </div>
          </div>

          <button class="btn btn-danger btn-block" style="margin-top:10px;" id="send-vet-report-btn">
            📤 Отправить отчёт ветеринару (файл для мессенджера)
          </button>
        </div>
      `;
    }

    return `
      <div class="section-header">
        <div>
          <h2 class="section-title">Здоровье и ветеринария</h2>
          <div class="muted">Календарь, дозировки по весу и экстренная связь</div>
        </div>
      </div>
      ${subtabs}
      ${bodyHtml}
    `;
  }

  // --- Module 4: Offline Pasture Map & GPS ---
  function renderMap() {
    const d = appState.data;
    const activeId = d.herdLocation.activeSectorId;
    const selectedId = appState.selectedSectorId || activeId;
    const selectedSector = d.pastures.find((p) => p.id === selectedId) || d.pastures[0];
    const alerts = D.evaluateGeofences(d);

    const polygonsSvg = d.pastures
      .map((p) => {
        const pts = p.polygon.map((pt) => pt.join(',')).join(' ');
        const isActive = p.id === activeId;
        const isSelected = p.id === selectedId;
        let fill = '#3B6E3F';
        if (p.isBarn) fill = '#785A3A';
        else if (p.grassHealth < 45) fill = '#8A6D3B';
        else if (p.grassHealth > 80) fill = '#2E7D32';
        return `
          <g class="sector-poly" data-sector-id="${p.id}">
            <polygon points="${pts}" fill="${fill}" fill-opacity="${isActive ? '0.88' : '0.62'}"
              stroke="${isSelected ? '#FDE047' : isActive ? '#FFFFFF' : '#B7D3B9'}"
              stroke-width="${isSelected ? '1.6' : '0.9'}" stroke-dasharray="${p.status === 'resting' ? '2 1.5' : ''}" />
            <text x="${p.center[0]}" y="${p.center[1] - 2}" text-anchor="middle" fill="#FFFFFF" font-size="3.4" font-weight="700">
              ${esc(p.name.split(':')[0])}
            </text>
            <text x="${p.center[0]}" y="${p.center[1] + 2.8}" text-anchor="middle" fill="#E2F4E3" font-size="2.7">
              ${p.isBarn ? 'База' : `Трава ${p.grassHealth}% • ${p.areaHa} га`}
            </text>
            ${isActive ? `<text x="${p.center[0]}" y="${p.center[1] + 7}" text-anchor="middle" fill="#FDE047" font-size="3">🐄 СТАДО ЗДЕСЬ</text>` : ''}
          </g>
        `;
      })
      .join('');

    const waterSvg = (d.waterPoints || [])
      .map(
        (w) => `
      <g>
        <circle cx="${w.x}" cy="${w.y}" r="2.1" fill="#0284C7" stroke="#E0F2FE" stroke-width="0.6" />
        <text x="${w.x}" y="${w.y + 4.3}" text-anchor="middle" fill="#BAE6FD" font-size="2.4">💧 ${esc(w.name)}</text>
      </g>
    `
      )
      .join('');

    const trackersSvg = (d.trackers || [])
      .map(
        (t) => `
      <g>
        <circle cx="${t.x}" cy="${t.y}" r="2.4" fill="#F59E0B" stroke="#FFFFFF" stroke-width="0.7" />
        <text x="${t.x}" y="${t.y - 3.2}" text-anchor="middle" fill="#FEF3C7" font-size="2.6" font-weight="700">📡 ${esc(t.animalName)}</text>
      </g>
    `
      )
      .join('');

    return `
      <div class="section-header">
        <div>
          <h2 class="section-title">Офлайн-карта пастбищ</h2>
          <div class="muted">Ротация секторов, водопои и GPS-ошейники вожаков</div>
        </div>
        <button class="btn btn-sm btn-outline" id="add-sector-btn">+ Сектор</button>
      </div>

      <div class="map-container">
        <svg viewBox="0 0 100 100" class="pasture-svg">
          <defs>
            <pattern id="grid" width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M 10 0 L 0 0 0 10" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="0.3" />
            </pattern>
          </defs>
          <rect width="100" height="100" fill="#213B24" />
          <rect width="100" height="100" fill="url(#grid)" />
          <!-- Offline River contour -->
          <path d="M 80 0 Q 94 28, 78 52 T 92 100" fill="none" stroke="#0EA5E9" stroke-opacity="0.45" stroke-width="2.6" />
          ${polygonsSvg}
          ${waterSvg}
          ${trackersSvg}
        </svg>
      </div>

      ${
        selectedSector
          ? `
        <div class="card">
          <div class="card-title">
            <span>📍 ${esc(selectedSector.name)}</span>
            <span class="badge ${selectedSector.id === activeId ? 'badge-green' : 'badge-blue'}">
              ${selectedSector.id === activeId ? 'Стадо здесь' : `${selectedSector.areaHa} га`}
            </span>
          </div>
          <div class="muted" style="margin-bottom:10px;">
            ${
              selectedSector.isBarn
                ? 'Зимнее стойловое содержание. Расход сена со склада 100%.'
                : `Состояние травостоя: <strong>${selectedSector.grassHealth}%</strong>. Перегон сюда автоматически снизит расход сена со склада.`
            }
          </div>
          ${
            selectedSector.id !== activeId
              ? `<button class="btn btn-primary btn-block" id="move-herd-btn" data-target-sector="${selectedSector.id}">
                  🚶 Перегнать стадо на этот участок
                </button>`
              : `<button class="btn btn-soft btn-block" disabled>Стадо уже находится на этом участке</button>`
          }
        </div>
      `
          : ''
      }

      <div class="card">
        <div class="card-title">
          <span>📡 GPS-ошейники вожаков и геозоны</span>
          <span class="badge ${alerts.length ? 'badge-red' : 'badge-green'}">
            ${alerts.length ? 'Нарушение геозоны!' : 'Внутри границ'}
          </span>
        </div>
        <div class="item-list" style="margin-bottom:10px;">
          ${(d.trackers || [])
            .map(
              (t) => `
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span><strong>${esc(t.animalName)}</strong> (${esc(t.id)}) — [${t.x}, ${t.y}]</span>
              <span class="badge badge-blue">🔋 ${t.batteryPct}%</span>
            </div>
          `
            )
            .join('')}
        </div>
        <div class="btn-row">
          <button class="btn btn-amber btn-sm" id="simulate-breach-btn">⚠️ Симулировать выход вожака</button>
          <button class="btn btn-soft btn-sm" id="return-leaders-btn">↩️ Вернуть вожаков в сектор</button>
        </div>
      </div>
    `;
  }

  // --- Modals ---
  function openAnimalModal(animalId) {
    const animal = appState.data.animals.find((a) => a.id === animalId);
    if (!animal) return;
    appState.selectedAnimalId = animalId;
    const mother = appState.data.animals.find((a) => a.id === animal.motherId);
    const father = appState.data.animals.find((a) => a.id === animal.fatherId);
    const w = D.getLatestWeight(animal);

    openModal(
      `${animal.name} (${animal.tag})`,
      `
      <div class="card" style="box-shadow:none;background:var(--surface-alt);margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <div>
            <span class="animal-tag">${esc(animal.tag)}</span>
            <span class="animal-tag">${esc(animal.rfid || 'RFID не привязан')}</span>
          </div>
          <strong style="font-size:20px;">${w} кг</strong>
        </div>
        <div class="muted" style="margin-top:6px;">
          Порода: <strong>${esc(animal.breed)}</strong> • Пол: ${animal.sex === 'M' ? 'Бык' : 'Корова'} • Д.р.: ${esc(animal.birthDate)}<br/>
          Мать: ${mother ? esc(mother.name) : 'не указана'} • Отец: ${father ? esc(father.name) : 'не указан'}
        </div>
      </div>

      <div class="card" style="margin-bottom:12px;">
        <div class="card-title">⚖️ Записать новое взвешивание</div>
        <div class="form-grid">
          <input id="modal-new-weight" type="number" step="0.5" value="${w + 10}" />
          <button class="btn btn-primary" id="modal-save-weight" data-id="${animal.id}">Сохранить вес</button>
        </div>
        <div class="muted" style="margin-top:6px;">
          После сохранения автоматически обновятся рацион, прогноз склада и доза лекарств.
        </div>
      </div>

      <div class="card" style="margin-bottom:12px;">
        <div class="card-title">📝 История взвешиваний и событий</div>
        <div class="muted">
          <strong>Взвешивания:</strong> ${(animal.weighings || []).map((x) => `${x.date}: ${x.weightKg} кг`).join(' → ')}
        </div>
        <ul style="margin:8px 0 0 18px;padding:0;font-size:13px;">
          ${(animal.events || []).map((e) => `<li><strong>${esc(e.date)}</strong> [${esc(e.type)}]: ${esc(e.title)}</li>`).join('')}
        </ul>
      </div>

      <div class="btn-row no-print">
        <button class="btn btn-outline btn-block" id="print-animal-passport" data-id="${animal.id}">
          📄 PDF-паспорт животного (печать / экспорт)
        </button>
      </div>
    `
    );

    document.getElementById('modal-save-weight').onclick = () => {
      const newW = Number(document.getElementById('modal-new-weight').value);
      if (!newW || newW <= 0) return;
      const before = D.calculateRationAndWarehouse(appState.data);
      mutateState('weigh_animal', (st) => {
        const target = st.animals.find((a) => a.id === animal.id);
        target.weightKg = newW;
        target.weighings = target.weighings || [];
        target.weighings.push({ date: todayStr(), weightKg: newW });
        target.events = target.events || [];
        target.events.unshift({ date: todayStr(), type: 'Взвешивание', title: `Новый вес: ${newW} кг` });
      });
      const after = D.calculateRationAndWarehouse(appState.data);
      const grainDiff = (after.dailyNeedKg.grain - before.dailyNeedKg.grain).toFixed(2);
      const dose = D.calculateDosage(appState.data.animals.find((a) => a.id === animal.id), appState.selectedDrugId);
      closeModal();
      showCascadeToast(
        `⚖️ <strong>Вес обновлён (${newW} кг):</strong> норма зерна ${grainDiff >= 0 ? '+' : ''}${grainDiff} кг/сут → ` +
          `запас склада: ${after.bottleneckDaysLeft} дн. → доза ${dose.drugName}: ${dose.doseMl} мл.`
      );
    };

    document.getElementById('print-animal-passport').onclick = () => {
      window.print();
    };
  }

  function openQuickWeighModal() {
    openModal(
      'Быстрое взвешивание',
      `
      <div class="form-grid">
        <div class="form-full">
          <label>Животное</label>
          <select id="qw-animal">
            ${appState.data.animals.map((a) => `<option value="${a.id}">${esc(a.name)} (${esc(a.tag)}) — ${D.getLatestWeight(a)} кг</option>`).join('')}
          </select>
        </div>
        <div class="form-full">
          <label>Новый вес (кг)</label>
          <input id="qw-weight" type="number" step="0.5" value="535" />
        </div>
      </div>
      <button class="btn btn-primary btn-block" style="margin-top:12px;" id="qw-submit">Зафиксировать вес</button>
    `
    );
    document.getElementById('qw-submit').onclick = () => {
      const id = document.getElementById('qw-animal').value;
      const newW = Number(document.getElementById('qw-weight').value);
      if (!newW || newW <= 0) return;
      const before = D.calculateRationAndWarehouse(appState.data);
      mutateState('quick_weigh', (st) => {
        const a = st.animals.find((x) => x.id === id);
        a.weightKg = newW;
        a.weighings.push({ date: todayStr(), weightKg: newW });
      });
      const after = D.calculateRationAndWarehouse(appState.data);
      const target = appState.data.animals.find((x) => x.id === id);
      const dose = D.calculateDosage(target, appState.selectedDrugId);
      closeModal();
      showCascadeToast(
        `⚖️ <strong>${esc(target.name)}: ${newW} кг</strong> → зерно ${after.dailyNeedKg.grain} кг/сут (было ${before.dailyNeedKg.grain}) → ` +
          `склад пересчитан (${after.bottleneckDaysLeft} дн.) → доза ${dose.drugName}: ${dose.doseMl} мл.`
      );
    };
  }

  function openScannerModal() {
    openModal(
      '📷 Сканер ушной бирки / RFID',
      `
      <p class="muted" style="margin-top:0;">Наведите камеру на штрихкод бирки или выберите метку для быстрого поиска карточки.</p>
      <div class="alert-box alert-safe" style="margin-bottom:10px;">
        <strong>Доступные метки в стаде:</strong><br/>
        ${appState.data.animals
          .map(
            (a) =>
              `<button class="btn btn-sm btn-soft" style="margin:4px 4px 0 0;" data-sim-scan="${esc(a.tag)}">${esc(a.tag)} (${esc(a.name)})</button>`
          )
          .join('')}
      </div>
      <label>Ввод штрихкода или RFID вручную</label>
      <div class="form-grid">
        <input id="scan-manual-input" placeholder="KZ-1002 или RFID-..." />
        <button class="btn btn-primary" id="scan-find-btn">Найти карту</button>
      </div>
    `
    );

    document.querySelectorAll('[data-sim-scan]').forEach((btn) => {
      btn.onclick = () => {
        const code = btn.getAttribute('data-sim-scan');
        const found = appState.data.animals.find((a) => a.tag === code || a.rfid === code);
        if (found) openAnimalModal(found.id);
      };
    });

    document.getElementById('scan-find-btn').onclick = () => {
      const val = document.getElementById('scan-manual-input').value.trim().toLowerCase();
      const found = appState.data.animals.find(
        (a) => a.tag.toLowerCase() === val || (a.rfid || '').toLowerCase() === val
      );
      if (found) {
        openAnimalModal(found.id);
      } else {
        showCascadeToast('⚠️ Бирка «' + esc(val) + '» не найдена в базе.');
      }
    };
  }

  function openAddAnimalModal() {
    const limit = getPlanLimit(appState.data.plan);
    if (appState.data.animals.length >= limit) {
      openModal(
        'Достигнут лимит тарифа',
        `<div class="alert-box alert-warn">На тарифе <strong>${planLabel(appState.data.plan)}</strong> доступно до ${limit} голов. Перейдите в Настройки (⚙️), чтобы переключиться на «Фермер Pro» или «Хозяйство».</div>`
      );
      return;
    }

    openModal(
      'Новое животное в паспорт стада',
      `
      <div class="form-grid">
        <div>
          <label>Кличка</label>
          <input id="na-name" placeholder="Например: Батыр" />
        </div>
        <div>
          <label>Ушная бирка</label>
          <input id="na-tag" value="KZ-100${appState.data.animals.length + 1}" />
        </div>
        <div>
          <label>Порода</label>
          <input id="na-breed" value="Казахская белоголовая" />
        </div>
        <div>
          <label>Пол</label>
          <select id="na-sex">
            <option value="M">Бык</option>
            <option value="F">Корова / тёлка</option>
          </select>
        </div>
        <div>
          <label>Вес (кг)</label>
          <input id="na-weight" type="number" value="320" />
        </div>
        <div>
          <label>Назначение (цель)</label>
          <select id="na-goal">
            <option value="откорм">Откорм</option>
            <option value="удой">Удой</option>
            <option value="зимовка">Зимовка</option>
          </select>
        </div>
        <div>
          <label>Мать</label>
          <select id="na-mother">
            <option value="">Не указана</option>
            ${appState.data.animals.filter((a) => a.sex === 'F').map((a) => `<option value="${a.id}">${esc(a.name)} (${esc(a.tag)})</option>`).join('')}
          </select>
        </div>
        <div>
          <label>Отец</label>
          <select id="na-father">
            <option value="">Не указан</option>
            ${appState.data.animals.filter((a) => a.sex === 'M').map((a) => `<option value="${a.id}">${esc(a.name)} (${esc(a.tag)})</option>`).join('')}
          </select>
        </div>
      </div>
      <button class="btn btn-primary btn-block" style="margin-top:12px;" id="na-save">Добавить в базу</button>
    `
    );

    document.getElementById('na-save').onclick = () => {
      const name = document.getElementById('na-name').value.trim() || 'Новое животное';
      const tag = document.getElementById('na-tag').value.trim();
      const breed = document.getElementById('na-breed').value.trim();
      const sex = document.getElementById('na-sex').value;
      const weightKg = Number(document.getElementById('na-weight').value) || 200;
      const goal = document.getElementById('na-goal').value;
      const motherId = document.getElementById('na-mother').value || null;
      const fatherId = document.getElementById('na-father').value || null;

      mutateState(
        'add_animal',
        (st) => {
          st.animals.push({
            id: 'an-' + Date.now(),
            tag,
            rfid: 'RFID-' + Math.floor(900118000 + Math.random() * 999),
            name,
            breed,
            sex,
            birthDate: todayStr(),
            goal,
            motherId,
            fatherId,
            weightKg,
            expectedDailyGainKg: goal === 'откорм' ? 0.95 : 0.2,
            milkYieldLiters: goal === 'удой' ? 16 : 0,
            status: 'active',
            isLeader: false,
            weighings: [{ date: todayStr(), weightKg }],
            events: [{ date: todayStr(), type: 'Регистрация', title: 'Постановка на учёт' }],
          });
        },
        `🐮 <strong>${esc(name)} (${esc(tag)}) добавлен:</strong> суточный рацион и остаток склада пересчитаны.`
      );
      closeModal();
    };
  }

  function openHerdPdfModal() {
    const d = appState.data;
    const a = D.calculateRationAndWarehouse(d);
    openModal(
      '📄 Единый паспорт стада для субсидий и продажи',
      `
      <div class="card" style="box-shadow:none;margin-bottom:10px;">
        <strong>${esc(d.farmName)}</strong> • Дата выписки: ${todayStr()}<br/>
        Поголовье: ${a.headcount} гол. • Общая живая масса: ${a.totalWeightKg} кг<br/>
        Локация: ${esc(a.activeSectorName)}
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:12px;">
        <thead>
          <tr style="border-bottom:2px solid var(--border);text-align:left;">
            <th style="padding:5px;">Бирка</th>
            <th style="padding:5px;">Кличка / порода</th>
            <th style="padding:5px;">Вес</th>
            <th style="padding:5px;">Прививки</th>
          </tr>
        </thead>
        <tbody>
          ${d.animals
            .map(
              (an) => `
            <tr style="border-bottom:1px solid var(--border);">
              <td style="padding:5px;">${esc(an.tag)}</td>
              <td style="padding:5px;">${esc(an.name)} (${esc(an.breed)})</td>
              <td style="padding:5px;">${D.getLatestWeight(an)} кг</td>
              <td style="padding:5px;">${(an.events || []).length} зап.</td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
      <div class="btn-row no-print">
        <button class="btn btn-primary btn-block" onclick="window.print()">🖨️ Сохранить как PDF / Печать</button>
      </div>
    `
    );
  }

  function openSettingsModal() {
    const d = appState.data;
    openModal(
      '⚙️ Настройки хозяйства и монетизация',
      `
      <div class="form-grid">
        <div class="form-full">
          <label>Название фермы</label>
          <input id="set-farm-name" value="${esc(d.farmName)}" />
        </div>
        <div>
          <label>Тариф</label>
          <select id="set-plan">
            <option value="freemium" ${d.plan === 'freemium' ? 'selected' : ''}>Freemium (до 30 голов)</option>
            <option value="fermer_pro" ${d.plan === 'fermer_pro' ? 'selected' : ''}>Фермер Pro (30–500 голов)</option>
            <option value="enterprise" ${d.plan === 'enterprise' ? 'selected' : ''}>Хозяйство B2B (безлимит + роли)</option>
          </select>
        </div>
        <div>
          <label>Роль сотрудника</label>
          <select id="set-role">
            <option value="Владелец" ${d.role === 'Владелец' ? 'selected' : ''}>Владелец</option>
            <option value="Зоотехник" ${d.role === 'Зоотехник' ? 'selected' : ''}>Зоотехник</option>
            <option value="Ветеринар" ${d.role === 'Ветеринар' ? 'selected' : ''}>Ветеринар</option>
            <option value="Пастух" ${d.role === 'Пастух' ? 'selected' : ''}>Пастух</option>
          </select>
        </div>
        <div>
          <label>Валюта</label>
          <select id="set-currency">
            <option value="₽" ${d.currency === '₽' ? 'selected' : ''}>₽ (Рубль)</option>
            <option value="₸" ${d.currency === '₸' ? 'selected' : ''}>₸ (Тенге)</option>
          </select>
        </div>
      </div>
      <div class="btn-row" style="margin-top:14px;">
        <button class="btn btn-primary btn-block" id="save-settings-btn">Сохранить настройки</button>
        <button class="btn btn-soft btn-block" id="reset-demo-btn">🔄 Сбросить демо-данные</button>
      </div>
    `
    );

    document.getElementById('save-settings-btn').onclick = () => {
      mutateState(
        'update_settings',
        (st) => {
          st.farmName = document.getElementById('set-farm-name').value.trim() || st.farmName;
          st.plan = document.getElementById('set-plan').value;
          st.role = document.getElementById('set-role').value;
          st.currency = document.getElementById('set-currency').value;
        },
        '⚙️ Настройки тарифа и роли обновлены.'
      );
      closeModal();
    };

    document.getElementById('reset-demo-btn').onclick = async () => {
      try {
        const res = await fetch('/api/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (res.ok) {
          const payload = await res.json();
          appState.data = payload.state;
          appState.syncQueue = [];
          persistLocal();
          closeModal();
          render();
          showCascadeToast('🔄 Демо-база СмартФермы восстановлена.');
        }
      } catch (e) {
        showCascadeToast('⚠️ Для сброса демо-базы нужен онлайн-режим.');
      }
    };
  }

  // --- Main Render & Event Wiring ---
  function render() {
    renderTopBar();
    const container = document.getElementById('main-content');
    if (appState.activeTab === 'overview') container.innerHTML = renderOverview();
    else if (appState.activeTab === 'herd') container.innerHTML = renderHerd();
    else if (appState.activeTab === 'warehouse') container.innerHTML = renderWarehouse();
    else if (appState.activeTab === 'vet') container.innerHTML = renderVet();
    else if (appState.activeTab === 'map') container.innerHTML = renderMap();

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === appState.activeTab);
    });

    bindViewEvents();
  }

  function bindViewEvents() {
    document.querySelectorAll('[data-jump]').forEach((el) => {
      el.onclick = () => {
        appState.activeTab = el.getAttribute('data-jump');
        render();
      };
    });

    // Overview actions
    const qScan = document.getElementById('quick-scan-btn');
    if (qScan) qScan.onclick = openScannerModal;
    const qWeigh = document.getElementById('quick-weigh-btn');
    if (qWeigh) qWeigh.onclick = openQuickWeighModal;
    const qPdf = document.getElementById('quick-passport-btn');
    if (qPdf) qPdf.onclick = openHerdPdfModal;

    // Herd events
    document.querySelectorAll('[data-herd-sub]').forEach((btn) => {
      btn.onclick = () => {
        appState.herdSubTab = btn.getAttribute('data-herd-sub');
        render();
      };
    });
    const scanBtn = document.getElementById('scan-tag-btn');
    if (scanBtn) scanBtn.onclick = openScannerModal;
    const addAnimalBtn = document.getElementById('add-animal-btn');
    if (addAnimalBtn) addAnimalBtn.onclick = openAddAnimalModal;

    const searchInp = document.getElementById('herd-search-input');
    if (searchInp) {
      searchInp.oninput = (e) => {
        appState.herdSearch = e.target.value;
        render();
        const el = document.getElementById('herd-search-input');
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      };
    }
    const goalSel = document.getElementById('herd-goal-filter');
    if (goalSel) {
      goalSel.onchange = (e) => {
        appState.herdGoalFilter = e.target.value;
        render();
      };
    }
    document.querySelectorAll('[data-animal-id]').forEach((card) => {
      card.onclick = () => openAnimalModal(card.getAttribute('data-animal-id'));
    });

    const breedBtn = document.getElementById('run-inbreeding-btn');
    if (breedBtn) {
      breedBtn.onclick = () => {
        const fId = document.getElementById('breed-female').value;
        const mId = document.getElementById('breed-male').value;
        const res = D.checkInbreeding(fId, mId, appState.data.animals);
        const cls = res.risk === 'safe' ? 'alert-safe' : res.risk === 'warning' ? 'alert-warn' : 'alert-crit';
        document.getElementById('inbreeding-result').innerHTML = `
          <div class="alert-box ${cls}">
            <strong>${res.compatible ? '✅ Спаривание разрешено' : '⛔ Риск инбридинга!'}</strong>
            <div style="margin-top:4px;">${esc(res.reason)}</div>
            ${
              res.sharedAncestors.length
                ? `<div class="muted" style="margin-top:4px;">Общие предки: ${res.sharedAncestors.map(esc).join(', ')}</div>`
                : ''
            }
          </div>
        `;
      };
    }

    // Warehouse events
    const deductBtn = document.getElementById('deduct-day-btn');
    if (deductBtn) {
      deductBtn.onclick = () => {
        const analytics = D.calculateRationAndWarehouse(appState.data);
        mutateState(
          'deduct_daily_feed',
          (st) => {
            st.inventory.forEach((item) => {
              const used = analytics.dailyNeedKg[item.category] || 0;
              item.stockKg = Math.max(0, Math.round((item.stockKg - used) * 10) / 10);
            });
          },
          `📉 Списана суточная норма кормов (сено −${analytics.dailyNeedKg.hay} кг, зерно −${analytics.dailyNeedKg.grain} кг).`
        );
      };
    }
    const addStockBtn = document.getElementById('add-stock-btn');
    if (addStockBtn) {
      addStockBtn.onclick = () => {
        openModal(
          'Поступление кормов на склад',
          `
          <div class="form-grid">
            <div class="form-full">
              <label>Позиция склада</label>
              <select id="st-item">
                ${appState.data.inventory.map((i) => `<option value="${i.id}">${esc(i.name)} (${i.stockKg} кг)</option>`).join('')}
              </select>
            </div>
            <div class="form-full">
              <label>Добавить кг</label>
              <input id="st-add-kg" type="number" value="1000" />
            </div>
          </div>
          <button class="btn btn-primary btn-block" style="margin-top:12px;" id="st-save">Оприходовать</button>
        `
        );
        document.getElementById('st-save').onclick = () => {
          const itemId = document.getElementById('st-item').value;
          const addKg = Number(document.getElementById('st-add-kg').value) || 0;
          mutateState(
            'restock_feed',
            (st) => {
              const target = st.inventory.find((i) => i.id === itemId);
              if (target) target.stockKg = Math.round((target.stockKg + addKg) * 10) / 10;
            },
            `🌾 На склад добавлено +${addKg} кг. Прогноз дней до закупки обновлён.`
          );
          closeModal();
        };
      };
    }

    // Vet events
    document.querySelectorAll('[data-vet-sub]').forEach((btn) => {
      btn.onclick = () => {
        appState.vetSubTab = btn.getAttribute('data-vet-sub');
        render();
      };
    });
    document.querySelectorAll('[data-complete-vet]').forEach((btn) => {
      btn.onclick = () => {
        const tid = btn.getAttribute('data-complete-vet');
        mutateState(
          'complete_vet_task',
          (st) => {
            const task = st.vetTasks.find((t) => t.id === tid);
            if (task) task.status = 'done';
          },
          '🩺 Обработка отмечена как выполненная.'
        );
      };
    });
    const addVetBtn = document.getElementById('add-vet-task-btn');
    if (addVetBtn) {
      addVetBtn.onclick = () => {
        openModal(
          'Новая плановая обработка',
          `
          <div class="form-grid">
            <div class="form-full"><label>Название</label><input id="vt-title" value="Вакцинация телят" /></div>
            <div><label>Группа</label><input id="vt-group" value="Телята до 1 года" /></div>
            <div><label>Дата</label><input id="vt-date" type="date" value="${todayStr()}" /></div>
          </div>
          <button class="btn btn-primary btn-block" style="margin-top:12px;" id="vt-save">Добавить в календарь</button>
        `
        );
        document.getElementById('vt-save').onclick = () => {
          mutateState('add_vet_task', (st) => {
            st.vetTasks.unshift({
              id: 'vt-' + Date.now(),
              title: document.getElementById('vt-title').value.trim(),
              group: document.getElementById('vt-group').value.trim(),
              dueDate: document.getElementById('vt-date').value,
              status: 'pending',
              drugId: null,
            });
          });
          closeModal();
        };
      };
    }

    const dAnimal = document.getElementById('dosage-animal-select');
    if (dAnimal) {
      dAnimal.onchange = (e) => {
        appState.selectedAnimalId = e.target.value;
        render();
      };
    }
    const dDrug = document.getElementById('dosage-drug-select');
    if (dDrug) {
      dDrug.onchange = (e) => {
        appState.selectedDrugId = e.target.value;
        render();
      };
    }
    const applyDoseBtn = document.getElementById('apply-dose-btn');
    if (applyDoseBtn) {
      applyDoseBtn.onclick = () => {
        const animal = appState.data.animals.find((a) => a.id === appState.selectedAnimalId);
        const dose = D.calculateDosage(animal, appState.selectedDrugId);
        mutateState(
          'log_dosage',
          (st) => {
            const target = st.animals.find((a) => a.id === animal.id);
            target.events.unshift({
              date: todayStr(),
              type: 'Лечение',
              title: `${dose.drugName}: ${dose.doseMl} мл (вес ${dose.weightKg} кг)`,
            });
          },
          `💉 Записано в паспорт ${esc(animal.name)}: ${dose.drugName} — ${dose.doseMl} мл.`
        );
      };
    }

    const tSym = document.getElementById('triage-symptom-select');
    if (tSym) {
      tSym.onchange = (e) => {
        appState.selectedSymptomId = e.target.value;
        render();
      };
    }
    const tAni = document.getElementById('triage-animal-select');
    if (tAni) {
      tAni.onchange = (e) => {
        appState.selectedAnimalId = e.target.value;
        render();
      };
    }
    const sendVetBtn = document.getElementById('send-vet-report-btn');
    if (sendVetBtn) {
      sendVetBtn.onclick = () => {
        const animal = appState.data.animals.find((a) => a.id === appState.selectedAnimalId) || appState.data.animals[0];
        const guide = D.SYMPTOM_GUIDES.find((g) => g.id === appState.selectedSymptomId);
        const temp = document.getElementById('vet-temp-input').value;
        const notes = document.getElementById('vet-notes-input').value || 'Без доп. заметок';
        const photoFile = document.getElementById('vet-photo-input').files[0];
        const reportText = [
          `=== ВЕТЕРИНАРНЫЙ ОТЧЁТ: СмартФерма ===`,
          `Хозяйство: ${appState.data.farmName}`,
          `Дата: ${new Date().toLocaleString('ru-RU')}`,
          `Животное: ${animal.name} (${animal.tag}), порода: ${animal.breed}`,
          `Актуальный вес: ${D.getLatestWeight(animal)} кг`,
          `Состояние: ${guide.title}`,
          `Температура: ${temp} °C`,
          `Вложение: ${photoFile ? photoFile.name : 'нет файла'}`,
          `Заметки фермера: ${notes}`,
          ``,
          `История прививок и обработок:`,
          ...(animal.events || []).map((e) => `- ${e.date} [${e.type}] ${e.title}`),
        ].join('\n');

        mutateState('save_vet_report', (st) => {
          st.vetReports = st.vetReports || [];
          st.vetReports.unshift({ date: todayStr(), animalId: animal.id, symptom: guide.title, temp });
        });

        const blob = new Blob([reportText], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `vet-report-${animal.tag}.txt`;
        a.click();
        URL.revokeObjectURL(url);
        showCascadeToast(`📤 Пакет отчёта для ветеринара сформирован (vet-report-${esc(animal.tag)}.txt).`);
      };
    }

    // Map events
    document.querySelectorAll('[data-sector-id]').forEach((poly) => {
      poly.onclick = () => {
        appState.selectedSectorId = poly.getAttribute('data-sector-id');
        render();
      };
    });

    const moveHerdBtn = document.getElementById('move-herd-btn');
    if (moveHerdBtn) {
      moveHerdBtn.onclick = () => {
        const targetId = moveHerdBtn.getAttribute('data-target-sector');
        const before = D.calculateRationAndWarehouse(appState.data);
        mutateState('move_herd_sector', (st) => {
          const sec = st.pastures.find((p) => p.id === targetId);
          st.herdLocation.activeSectorId = targetId;
          st.herdLocation.movedAt = new Date().toISOString();
          if (sec && st.trackers) {
            st.trackers.forEach((tr, idx) => {
              tr.x = sec.center[0] + (idx === 0 ? -2 : 2);
              tr.y = sec.center[1] + (idx === 0 ? -1 : 2);
            });
          }
        });
        const after = D.calculateRationAndWarehouse(appState.data);
        showCascadeToast(
          `🌿 <strong>Стадо переведено на «${esc(after.activeSectorName)}»:</strong> ` +
            `расход сена ${before.dailyNeedKg.hay} → ${after.dailyNeedKg.hay} кг/сут, запас корма продлён до <strong>${after.bottleneckDaysLeft} дн.</strong>!`
        );
      };
    }

    const simBreachBtn = document.getElementById('simulate-breach-btn');
    if (simBreachBtn) {
      simBreachBtn.onclick = () => {
        mutateState(
          'simulate_geofence_breach',
          (st) => {
            if (st.trackers && st.trackers[0]) {
              st.trackers[0].x = 95;
              st.trackers[0].y = 8;
            }
          },
          '🚨 Тревога геозоны: вожак Буран вышел за пределы участка!'
        );
      };
    }

    const retLeadersBtn = document.getElementById('return-leaders-btn');
    if (retLeadersBtn) {
      retLeadersBtn.onclick = () => {
        mutateState(
          'return_leaders',
          (st) => {
            const sec = st.pastures.find((p) => p.id === st.herdLocation.activeSectorId);
            if (sec && st.trackers) {
              st.trackers.forEach((tr, idx) => {
                tr.x = sec.center[0] + (idx === 0 ? -2 : 2);
                tr.y = sec.center[1] + (idx === 0 ? -1 : 2);
              });
            }
          },
          '✅ Вожаки возвращены в границы активного сектора.'
        );
      };
    }

    const addSecBtn = document.getElementById('add-sector-btn');
    if (addSecBtn) {
      addSecBtn.onclick = () => {
        openModal(
          'Добавить участок пастбища',
          `
          <div class="form-grid">
            <div class="form-full"><label>Название сектора</label><input id="ns-name" value="Сектор Г: Восточный луг" /></div>
            <div><label>Площадь (га)</label><input id="ns-area" type="number" value="14" /></div>
            <div><label>Травостой (%)</label><input id="ns-grass" type="number" value="85" /></div>
          </div>
          <button class="btn btn-primary btn-block" style="margin-top:12px;" id="ns-save">Разметить на карте</button>
        `
        );
        document.getElementById('ns-save').onclick = () => {
          const name = document.getElementById('ns-name').value.trim();
          const areaHa = Number(document.getElementById('ns-area').value) || 12;
          const grassHealth = Number(document.getElementById('ns-grass').value) || 80;
          mutateState(
            'add_sector',
            (st) => {
              st.pastures.push({
                id: 'sec-' + Date.now(),
                name,
                isBarn: false,
                grassHealth,
                areaHa,
                status: 'ready',
                polygon: [[4, 48], [38, 48], [38, 60], [4, 60]],
                center: [21, 54],
              });
            },
            `🗺️ На офлайн-карту добавлен новый участок: ${esc(name)}.`
          );
          closeModal();
        };
      };
    }
  }

  // --- Global Shell Controls ---
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.activeTab = btn.dataset.tab;
      render();
    });
  });

  document.getElementById('toggle-offline-btn').addEventListener('click', () => {
    appState.isOfflineMode = !appState.isOfflineMode;
    persistLocal();
    renderTopBar();
    if (!appState.isOfflineMode && appState.syncQueue.length > 0) {
      syncNow(false);
    } else {
      showCascadeToast(
        appState.isOfflineMode
          ? '📴 Режим «В степи (Офлайн)»: все записи сохраняются в локальную память.'
          : '📶 Сеть восстановлена: готовность к синхронизации.'
      );
    }
  });

  document.getElementById('sync-now-btn').addEventListener('click', () => syncNow(false));
  document.getElementById('open-settings-btn').addEventListener('click', openSettingsModal);
  document.getElementById('modal-close-btn').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
  document.getElementById('geofence-goto-map').addEventListener('click', () => {
    appState.activeTab = 'map';
    render();
  });

  window.addEventListener('online', () => {
    if (!appState.isOfflineMode && appState.syncQueue.length > 0) syncNow(true);
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  initData();
})();
