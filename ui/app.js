"use strict";

const $ = (id) => document.getElementById(id);
const dialog = $("dialog");
const key = location.hash.slice(1);
const app = {
  data: null, reading: false, saving: false, revision: 0, ready: false, failure: "",
  view: "matrix", calendarMode: "month", calendarDate: null,
  platformsInColumns: preference("platformsInColumns") === "yes",
  theme: preference("theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
  workday: loadWorkday(),
  filters: { query: "", company: "", platform: "", manager: "" }
};
const basePlatforms = ["Росэлторг", "Фабрикант", "СбербанкАСТ", "РТС-Тэндер"];
const zones = [
  ["Europe/Kaliningrad", "Калининград · UTC+2"], ["Europe/Moscow", "Москва · UTC+3"],
  ["Europe/Samara", "Самара · UTC+4"], ["Asia/Yekaterinburg", "Екатеринбург · UTC+5"],
  ["Asia/Omsk", "Омск · UTC+6"], ["Asia/Krasnoyarsk", "Красноярск · UTC+7"],
  ["Asia/Irkutsk", "Иркутск · UTC+8"], ["Asia/Yakutsk", "Якутск · UTC+9"],
  ["Asia/Vladivostok", "Владивосток · UTC+10"], ["Asia/Magadan", "Магадан · UTC+11"],
  ["Asia/Kamchatka", "Камчатка · UTC+12"]
];

function preference(name, value) {
  // The local port changes on launch, so the browser's same-origin storage is not a suitable preference store.
  try {
    const cookie = "contractTracker_" + name;
    if (value !== undefined) document.cookie = cookie + "=" + encodeURIComponent(value) + "; Max-Age=31536000; Path=/; SameSite=Strict";
    const item = document.cookie.split("; ").find((entry) => entry.startsWith(cookie + "="));
    return item ? decodeURIComponent(item.slice(cookie.length + 1)) : "";
  } catch {
    return "";
  }
}

function minutesOfDay(time) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function loadWorkday() {
  const [start, end] = preference("workday").split(",");
  return minutesOfDay(start) < minutesOfDay(end) ? { start, end } : { start: "09:00", end: "17:00" };
}

function renderWorkdayProgress() {
  const timeZone = app.data?.settings.zone || "Europe/Moscow";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const { hour, minute, second } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const now = minutesOfDay(hour + ":" + minute) + Number(second) / 60;
  const start = minutesOfDay(app.workday.start);
  const end = minutesOfDay(app.workday.end);
  $("workday-progress").value = Math.max(0, Math.min(100, 100 * (now - start) / (end - start)));
}

function el(tag, label, className) {
  const node = document.createElement(tag);
  if (label !== undefined) node.textContent = label;
  if (className) node.className = className;
  return node;
}

function button(label, action, className) {
  const node = el("button", label, className);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function applyTheme() {
  document.documentElement.dataset.theme = app.theme;
  $("theme").textContent = app.theme === "dark" ? "☀" : "☾";
  $("theme").title = app.theme === "dark" ? "Светлая тема" : "Тёмная тема";
  $("theme").setAttribute("aria-label", $("theme").title);
}

function getCalendarDates() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: app.data?.settings.zone || "Europe/Moscow", year: "numeric", month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const { year, month, day } = Object.fromEntries(parts.map(({type, value}) => [type, value]));
  const today = [year, month, day].join("-");
  return { today, tomorrow: dateKey(shiftDays(utcDate(today), 1)) };
}

function utcDate(value) {
  return new Date(value + "T00:00:00Z");
}

function dateKey(date) {
  return date.toISOString().slice(0, 10);
}

function shiftDays(date, amount) {
  const shifted = new Date(date);
  shifted.setUTCDate(shifted.getUTCDate() + amount);
  return shifted;
}

function formatDate(value, opts = { day: "numeric", month: "short" }) {
  return new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", ...opts }).format(utcDate(value));
}

function formatSigned(value) {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: app.data.settings.zone, dateStyle: "medium", timeStyle: "short"
  }).format(new Date(value));
}

function deadlineLabel(record, options = { day: "numeric", month: "short", year: "numeric" }) {
  return formatDate(record.date, options) + " · " + (record.deadlineTime || app.data.defaultDeadlineTime);
}

function deadlineGroup(record, dates) {
  if (record.date === dates.today) return "today";
  if (record.date === dates.tomorrow) return "tomorrow";
  return record.date > dates.tomorrow ? "upcoming" : "past";
}

const deadlineLabels = { today: "Сегодня", tomorrow: "Завтра", upcoming: "Предстоит" };

function nameFor(options, id) {
  return options.find((option) => option.id === id)?.name || "—";
}

function recordTitle(record) {
  return [record.number && "№ " + record.number, record.subject].filter(Boolean).join(" · ") || "Контракт";
}

function sorted(records, fromDate = "") {
  return [...records].sort((a, b) => Number(a.date < fromDate) - Number(b.date < fromDate) ||
    a.date.localeCompare(b.date) ||
    (a.deadlineTime || "24:00").localeCompare(b.deadlineTime || "24:00") || a.id.localeCompare(b.id));
}

async function request(change, path = "/api/registry") {
  const headers = { Authorization: "Bearer " + key };
  const options = { headers };
  if (change) {
    options.method = "POST";
    options.body = JSON.stringify(change);
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error);
  return payload;
}

let reportedActivity = -Infinity;
function reportActivity(event) {
  if (!key || (event && !event.isTrusted)) return;
  const now = performance.now();
  if (now - reportedActivity < 1000) return;
  reportedActivity = now;
  fetch("/api/activity", {
    method: "POST", headers: { Authorization: "Bearer " + key }, keepalive: true
  }).catch(() => {});
}

function showToast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { $("toast").hidden = true; }, 4400);
}

async function refresh() {
  if (!key || app.reading || app.saving) return;
  app.reading = true;
  const revision = app.revision;
  try {
    const previous = JSON.stringify(app.data);
    const data = await request();
    if (app.saving || revision !== app.revision) return;
    const wasReady = app.ready;
    app.data = data;
    app.failure = "";
    app.ready = true;
    if (!wasReady || previous !== JSON.stringify(data)) render();
    else renderClock();
  } catch (error) {
    if (app.saving || revision !== app.revision) return;
    app.ready = false;
    app.failure = error instanceof TypeError
      ? "Связь с программой потеряна. Чтобы открыть реестр снова, запустите ContractTracker.exe."
      : error.message || "Связь с реестром потеряна.";
    render();
  } finally {
    app.reading = false;
  }
}

async function save(operation, errorBox, successMessage, onSuccess = () => dialog.close()) {
  if (app.saving) return;
  app.saving = true;
  app.revision++;
  errorBox.hidden = true;
  const controls = [...dialog.querySelectorAll("button, input, select, textarea")].filter((node) => !node.disabled);
  for (const control of controls) control.disabled = true;
  try {
    await operation();
    app.ready = true;
    app.failure = "";
    render();
    onSuccess();
    showToast(successMessage);
  } catch (error) {
    errorBox.textContent = error.message || "Изменения не сохранены. Повторите попытку.";
    errorBox.hidden = false;
  } finally {
    app.saving = false;
    for (const control of controls) control.disabled = false;
  }
}

function saveChange(change, errorBox, successMessage) {
  return save(async () => { app.data = await request(change); }, errorBox, successMessage);
}

function filtered(records) {
  const filters = app.filters;
  const query = filters.query.trim().toLocaleLowerCase("ru");
  return records.filter((r) =>
    (!filters.company || r.company === filters.company) &&
    (!filters.platform || r.platform === filters.platform) &&
    (!filters.manager || r.manager === filters.manager) &&
    (!query || [r.number, r.subject, r.lpu, r.notes].join(" ").toLocaleLowerCase("ru").includes(query)));
}

function selectOptions(node, initial, options, value) {
  const children = [];
  if (initial !== null) children.push(new Option(initial, ""));
  for (const [id, label] of options) children.push(new Option(label, id));
  node.replaceChildren(...children);
  node.value = value || "";
}

function filterOptions() {
  const { companies, platforms } = app.data.settings;
  const managers = [...new Set(app.data.contracts.map((r) => r.manager).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "ru"));
  for (const [name, label, items] of [
    ["company", "Все организации", companies.map((o) => [o.id, o.name])],
    ["platform", "Все ЭТП", platforms.map((o) => [o.id, o.name])],
    ["manager", "Все менеджеры", managers.map((manager) => [manager, manager])]
  ]) {
    if (!items.some(([id]) => id === app.filters[name])) app.filters[name] = "";
    selectOptions($(name + "-filter"), label, items, app.filters[name]);
  }
}

let lastDate = "";
function renderClock() {
  if (lastDate !== getCalendarDates().today) render();
  else renderWorkdayProgress();
}

function render(focusPair) {
  const dates = getCalendarDates();
  lastDate = dates.today;
  renderWorkdayProgress();
  document.querySelector("main").dataset.view = app.view;
  $("today").textContent = formatDate(dates.today, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) +
    (app.data ? " · " + (zones.find(([zone]) => zone === app.data.settings.zone)?.[1] || app.data.settings.zone) : "");
  $("notice").textContent = app.failure || app.data?.notice || "";
  $("notice").hidden = !$("notice").textContent;
  $("connection").textContent = app.ready ? "Общий реестр подключён" : "Связь с реестром недоступна";
  $("version").textContent = app.data ? "Версия " + app.data.version : "";
  $("add").disabled = !app.ready;
  $("settings").disabled = !app.ready;
  $("filters").hidden = !app.data || app.view === "checks";
  $("counts").hidden = !app.data || app.view === "checks";
  for (const tab of $("views").querySelectorAll("button")) {
    if (tab.dataset.view === app.view) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  const content = $("content");
  if (!app.data) {
    content.replaceChildren(empty("Ожидание реестра", "Откройте программу из общей папки или повторите подключение.",
      button("Повторить подключение", refresh, "button secondary")));
    return;
  }
  renderDeadlineSuggestion();
  if (app.view === "checks") {
    replacePairView(renderCheckPage(), focusPair);
    return;
  }
  filterOptions();
  const active = sorted(app.data.contracts.filter((record) => !record.signedAt), dates.today);
  const counts = { today: 0, tomorrow: 0, upcoming: 0, past: 0 };
  for (const record of active) counts[deadlineGroup(record, dates)]++;
  $("counts").replaceChildren(...Object.entries(deadlineLabels).map(([type, label]) => {
    const card = el("div", undefined, "count " + type);
    card.append(el("strong", counts[type]), el("span", type === "tomorrow" ? "Ближайшие · завтра" : label));
    return card;
  }));
  const shown = filtered(active);
  switch (app.view) {
    case "list":
      content.replaceChildren(shown.length ? renderList(shown, dates, false) : activeEmpty(active));
      break;
    case "history": {
      const history = filtered(app.data.contracts.filter((r) => r.signedAt))
        .sort((a, b) => b.signedAt.localeCompare(a.signedAt));
      content.replaceChildren(history.length ? renderList(history, dates, true) :
        empty("История пуста", "Здесь появятся контракты, помеченные кнопкой «Подписано»."));
      break;
    }
    case "calendar":
      content.replaceChildren(renderCalendar(shown, dates));
      break;
    default:
      replacePairView(renderMatrix(shown, dates, active), focusPair);
  }
}

function empty(title, detail, action) {
  const box = el("div", undefined, "empty");
  box.append(el("h3", title), el("p", detail));
  if (action) box.append(action);
  return box;
}

function hasActiveDictionaries() {
  const { companies, platforms } = app.data.settings;
  return companies.some((o) => !o.hidden) && platforms.some((o) => !o.hidden);
}

function activeEmpty(active) {
  if (active.length) return empty("Совпадений нет", "Измените запрос или фильтры.");
  if (!hasActiveDictionaries()) return empty("Добавьте организацию и ЭТП",
    "Заполните справочники, чтобы внести первый срок подписания.",
    button("Открыть настройки", openSettings, "button secondary"));
  return empty("Активных контрактов пока нет", "Добавьте контракт, чтобы отслеживать его срок.",
    button("Добавить контракт", () => openEditor(), "button secondary"));
}

function tableWithHeaders(className, labels) {
  const wrapper = el("div", undefined, "scroll");
  const table = el("table", undefined, className);
  const head = table.createTHead().insertRow();
  for (const label of labels) {
    const th = el("th", label);
    th.scope = "col";
    head.append(th);
  }
  wrapper.append(table);
  return { wrapper, body: table.createTBody() };
}

function pairKey(company, platform) {
  return JSON.stringify([company, platform]);
}

function markedPairs() {
  return new Set(app.data.checks?.pairs.map(({company, platform}) => pairKey(company, platform)));
}

function renderPairMatrix(companies, platforms, fillCell) {
  const columns = app.platformsInColumns ? platforms : companies;
  const rows = app.platformsInColumns ? companies : platforms;
  const rowHeading = app.platformsInColumns ? "Организации" : "ЭТП";
  const { wrapper, body } = tableWithHeaders("matrix", [rowHeading, ...columns.map((o) => o.name)]);
  wrapper.dataset.pairLayout = app.view + ":" + app.platformsInColumns;
  for (const row of rows) {
    const tr = body.insertRow();
    const th = el("th", row.name);
    th.scope = "row";
    tr.append(th);
    for (const column of columns) {
      const company = app.platformsInColumns ? row : column;
      const platform = app.platformsInColumns ? column : row;
      fillCell(tr.insertCell(), company, platform);
    }
  }
  return wrapper;
}

function replacePairView(view, focusPair) {
  const content = $("content");
  const oldScroll = content.querySelector("[data-pair-layout]");
  const scrollLeft = oldScroll?.scrollLeft ?? 0;
  const selected = content.contains(document.activeElement) ? document.activeElement : null;
  const pair = focusPair || selected?.dataset.checkPair;
  const orientationFocused = selected?.id === "matrix-orientation";
  content.replaceChildren(view);
  const scroll = content.querySelector("[data-pair-layout]");
  if (scroll && oldScroll?.dataset.pairLayout === scroll.dataset.pairLayout) {
    scroll.scrollLeft = scrollLeft;
  }
  if (pair) {
    const checkbox = [...content.querySelectorAll("input[data-check-pair]")]
      .find((input) => input.dataset.checkPair === pair);
    checkbox?.focus({ preventScroll: true });
  }
  if (orientationFocused) $("matrix-orientation")?.focus({ preventScroll: true });
}

function setMatrixOrientation(platformsInColumns) {
  app.platformsInColumns = platformsInColumns;
  preference("platformsInColumns", platformsInColumns ? "yes" : "no");
  render();
}

async function savePairCheck(input, company, platform, previous) {
  if (app.saving || !app.ready) {
    input.checked = previous;
    return;
  }
  const checked = input.checked;
  const view = app.view;
  const orientation = app.platformsInColumns;
  app.saving = true;
  app.revision++;
  input.disabled = true;
  let retry = false;
  try {
    app.data.checks = await request({
      company: company.id, platform: platform.id, date: app.data.checks.date, checked
    }, "/api/etp-checks");
  } catch (error) {
    retry = true;
    showToast(error instanceof TypeError ? "Не удалось сохранить отметку. Повторите попытку." : error.message);
  } finally {
    app.saving = false;
    render(app.view === view && app.platformsInColumns === orientation ? input.dataset.checkPair : undefined);
    if (retry) refresh();
  }
}

function checkControl(company, platform, marked, dedicated) {
  const key = pairKey(company.id, platform.id);
  const checked = marked.has(key);
  const label = el("label", undefined, dedicated ? "etp-check dedicated-check" : "etp-check");
  const toggle = formField("checkbox");
  toggle.checked = checked;
  toggle.disabled = !app.ready;
  toggle.dataset.checkPair = key;
  toggle.setAttribute("aria-label", "Проверено сегодня · " + company.name + " · " + platform.name);
  toggle.addEventListener("change", () => savePairCheck(toggle, company, platform, checked));
  const text = dedicated ? (checked ? "Проверено" : "Отметить") : "Проверено сегодня";
  label.append(toggle, el("span", text));
  return label;
}

function renderCheckPage() {
  if (!hasActiveDictionaries()) {
    return empty("Добавьте организацию и ЭТП",
      "После заполнения справочников здесь можно отмечать ежедневную проверку кабинетов.",
      button("Открыть настройки", openSettings, "button secondary"));
  }
  if (!app.data.checks) {
    return empty("Отметки о проверках недоступны", "Проверьте доступ к общей папке.",
      button("Обновить", refresh, "button secondary"));
  }

  const companies = app.data.settings.companies.filter((o) => !o.hidden);
  const platforms = app.data.settings.platforms.filter((o) => !o.hidden);
  const marked = markedPairs();
  const matrix = renderPairMatrix(companies, platforms, (td, company, platform) => {
    td.append(checkControl(company, platform, marked, true));
  });
  const overview = el("div", undefined, "checks-overview");
  overview.append(checksSummary(companies, platforms, marked));
  const view = el("div");
  view.append(overview, matrix);
  return view;
}

function checksSummary(companies, platforms, marked) {
  const activeCompanies = new Set(companies.filter((option) => !option.hidden).map((option) => option.id));
  const activePlatforms = new Set(platforms.filter((option) => !option.hidden).map((option) => option.id));
  const total = activeCompanies.size * activePlatforms.size;
  const summary = el("div", undefined, "checks-summary");
  summary.setAttribute("role", "status");
  if (!app.data.checks) {
    summary.append(el("span", "Отметки о проверках недоступны", "muted"));
    return summary;
  }
  if (!total) {
    summary.append(el("span", "Нет кабинетов для проверки", "muted"));
    return summary;
  }
  let checked = 0;
  for (const company of activeCompanies) {
    for (const platform of activePlatforms) {
      if (marked.has(pairKey(company, platform))) checked++;
    }
  }
  summary.append(el("strong", "Сегодня проверено " + checked + " из " + total),
    el("span", "Осталось " + (total - checked), "muted"));
  return summary;
}

function renderMatrix(records, dates, active) {
  const { companies, platforms } = app.data.settings;
  const usedCompany = new Set(records.map((r) => r.company));
  const usedPlatform = new Set(records.map((r) => r.platform));
  const companyOptions = companies.filter((o) => (!o.hidden || usedCompany.has(o.id)) &&
    (!app.filters.company || app.filters.company === o.id));
  const platformOptions = platforms.filter((o) => (!o.hidden || usedPlatform.has(o.id)) &&
    (!app.filters.platform || app.filters.platform === o.id));
  if (!companyOptions.length || !platformOptions.length) return activeEmpty(active);
  const grouped = new Map();
  for (const record of records) {
    const key = pairKey(record.company, record.platform);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(record);
  }
  const marked = markedPairs();
  const matrix = renderPairMatrix(companyOptions, platformOptions, (td, company, platform) => {
    td.classList.add("contract-matrix-cell");
    const items = grouped.get(pairKey(company.id, platform.id)) || [];
    const activePair = !company.hidden && !platform.hidden;
    const checkSlot = el("div", undefined, "contract-check-slot");
    if (activePair && app.data.checks) checkSlot.append(checkControl(company, platform, marked, false));
    td.append(checkSlot);
    if (items.length) {
      const record = items[0];
      const cell = button("", () => {
        if (items.length === 1) openEditor(record);
        else openPicker(company.name + " · " + platform.name, () => filtered(sorted(app.data.contracts.filter((r) =>
          !r.signedAt && r.company === company.id && r.platform === platform.id), dates.today)));
      }, "cell primary-cell");
      const type = deadlineGroup(record, dates);
      cell.classList.add(type);
      cell.append(el("strong", deadlineLabel(record, { day: "numeric", month: "short" })));
      if (deadlineLabels[type]) cell.append(el("span", deadlineLabels[type], "meta"));
      if (items.length > 1) cell.append(el("span", "Ещё " + (items.length - 1), "meta"));
      td.append(cell);
    } else if (activePair) {
      const label = "Добавить контракт · " + company.name + " · " + platform.name;
      const add = button("+", () => openEditor(null, "", { company: company.id, platform: platform.id }), "matrix-add");
      add.setAttribute("aria-label", label);
      add.title = label;
      add.disabled = !app.ready;
      td.append(add);
    } else {
      td.append(el("span", "—", "muted"));
    }
  });
  const toolbar = el("div", undefined, "checks-overview matrix-toolbar");
  const orientation = button("ЭТП слева направо",
    () => setMatrixOrientation(!app.platformsInColumns), "button secondary");
  orientation.id = "matrix-orientation";
  orientation.title = "Поменять строки и столбцы местами";
  orientation.setAttribute("aria-pressed", String(app.platformsInColumns));
  toolbar.append(checksSummary(companyOptions, platformOptions, marked), orientation);
  const view = el("div");
  view.append(toolbar, matrix);
  return view;
}

function renderList(records, dates, history) {
  const { companies, platforms } = app.data.settings;
  const { wrapper, body } = tableWithHeaders("list", [
    "Срок подписания", "Контракт", "Организация и ЭТП", history ? "Дата отметки" : "Менеджер", "Действия"
  ]);
  for (const record of records) {
    const row = body.insertRow();
    const type = history ? "" : deadlineGroup(record, dates);
    const label = history ? "Подписано" : deadlineLabels[type];
    const deadline = row.insertCell();
    deadline.append(el("span", deadlineLabel(record), type));
    if (label) {
      const badge = el("div");
      badge.append(el("span", label, "pill " + type));
      deadline.append(badge);
    }
    const title = row.insertCell();
    title.append(button(recordTitle(record), () => openEditor(record), "cell record-link"));
    if (record.lpu) title.append(el("span", "ЛПУ · " + record.lpu, "meta"));
    row.insertCell().append(el("strong", nameFor(companies, record.company)),
      el("span", nameFor(platforms, record.platform), "meta"));
    row.insertCell().textContent = history ? formatSigned(record.signedAt) : record.manager || "—";
    row.insertCell().append(button(history ? "Вернуть" : "Подписано", () => confirmRecord(record, history ? "restore" : "sign"),
      "button secondary"));
  }
  return wrapper;
}

function renderCalendar(records, dates) {
  if (!app.calendarDate) app.calendarDate = dates.today;
  const focus = utcDate(app.calendarDate);
  const monthMode = app.calendarMode === "month";
  const month = new Date(Date.UTC(focus.getUTCFullYear(), focus.getUTCMonth(), 1));
  const first = monthMode ? month : focus;
  const start = shiftDays(first, -((first.getUTCDay() + 6) % 7));
  const end = monthMode ? new Date(Date.UTC(focus.getUTCFullYear(), focus.getUTCMonth() + 1, 0)) : shiftDays(start, 6);
  const days = monthMode ? Math.ceil(((end - start) / 86400000 + 1) / 7) * 7 : 7;
  const container = el("div");
  const bar = el("div", undefined, "calendar-bar");
  const heading = monthMode ? formatDate(dateKey(month), { month: "long", year: "numeric" }) :
    formatDate(dateKey(start)) + " — " + formatDate(dateKey(end), { day: "numeric", month: "long", year: "numeric" });
  bar.append(el("h2", heading));
  for (const [mode, title] of [["week", "Неделя"], ["month", "Месяц"]]) {
    const toggle = button(title, () => { app.calendarMode = mode; render(); }, "button secondary");
    toggle.setAttribute("aria-pressed", String(mode === app.calendarMode));
    bar.append(toggle);
  }
  for (const [title, label, move] of [["‹", "Предыдущий период", -1], ["›", "Следующий период", 1]]) {
    const step = button(title, () => {
      const next = monthMode ? new Date(Date.UTC(focus.getUTCFullYear(), focus.getUTCMonth() + move, 1)) :
        shiftDays(focus, move * 7);
      app.calendarDate = dateKey(next);
      render();
    }, "icon-button");
    step.setAttribute("aria-label", label);
    bar.append(step);
  }
  bar.append(button("Сегодня", () => { app.calendarDate = dates.today; render(); }, "button secondary"));
  const grid = el("div", undefined, monthMode ? "calendar calendar-month" : "calendar");
  for (const day of ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]) grid.append(el("div", day, "weekday"));
  const byDay = new Map();
  for (const record of records) {
    if (!byDay.has(record.date)) byDay.set(record.date, []);
    byDay.get(record.date).push(record);
  }
  for (let i = 0; i < days; i++) {
    const date = shiftDays(start, i);
    const value = dateKey(date);
    const items = byDay.get(value) || [];
    const panel = el("div", undefined, "day" + (monthMode && date.getUTCMonth() !== month.getUTCMonth() ? " other-month" : ""));
    const openDay = () => openPicker(formatDate(value, { day: "numeric", month: "long", year: "numeric" }),
      () => filtered(sorted(app.data.contracts.filter((r) => !r.signedAt && r.date === value))), value);
    const dayButton = button(date.getUTCDate(), openDay, "day-number");
    dayButton.setAttribute("aria-label", formatDate(value, { day: "numeric", month: "long", year: "numeric" }) +
      " · контрактов " + items.length);
    if (value === dates.today) {
      dayButton.setAttribute("aria-current", "date");
      dayButton.classList.add("today");
    }
    if (value === dates.tomorrow) dayButton.classList.add("tomorrow");
    panel.append(dayButton);
    for (const record of items.slice(0, monthMode ? 2 : 5)) {
      const text = nameFor(app.data.settings.companies, record.company) + " · " + recordTitle(record);
      const event = button(text, () => openEditor(record), "day-event " + deadlineGroup(record, dates));
      event.title = text;
      panel.append(event);
    }
    const limit = monthMode ? 2 : 5;
    if (items.length > limit) panel.append(button("Ещё " + (items.length - limit), openDay, "day-event"));
    grid.append(panel);
  }
  const scroll = el("div", undefined, "scroll");
  scroll.append(grid);
  container.append(bar, scroll);
  return container;
}

function openDialog(title) {
  $("dialog-title").textContent = title;
  $("dialog-body").replaceChildren();
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  return $("dialog-body");
}

function openPicker(title, getRecords, date) {
  const panel = openDialog(title);
  const items = getRecords();
  if (!items.length) panel.append(el("p", "На этот день контрактов нет.", "muted"));
  for (const record of items) {
    const row = el("div", undefined, "pick");
    const detail = el("div");
    detail.append(button(recordTitle(record), () => openEditor(record), "cell record-link"),
      el("span", nameFor(app.data.settings.companies, record.company) + " · " +
        nameFor(app.data.settings.platforms, record.platform) + " · " + deadlineLabel(record), "meta"));
    row.append(detail, button("Подписано", () => confirmRecord(record, "sign"), "button secondary"));
    panel.append(row);
  }
  if (date) {
    const actions = el("div", undefined, "form-actions");
    actions.append(button("Добавить на эту дату", () => openEditor(null, date), "button primary"));
    panel.append(actions);
  }
}

function field(title, control, extra) {
  const label = el("label", undefined, "field" + (extra ? " " + extra : ""));
  label.append(el("span", title), control);
  return label;
}

function formField(type, value, maxLength) {
  const input = el("input");
  input.type = type;
  input.value = value || "";
  if (maxLength) input.maxLength = maxLength;
  return input;
}

function formError() {
  const error = el("p", undefined, "form-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  return error;
}

function renderDeadlineSuggestion() {
  const hint = $("deadline-suggestion");
  if (!dialog.open || !hint) return;
  const recommendation = app.data.recommendation;
  hint.textContent = recommendation
    ? "Рекомендуемый срок — " + formatDate(recommendation.date, { day: "numeric", month: "long", year: "numeric" }) +
      " · " + recommendation.workingDays + (recommendation.workingDays === 4 ? " рабочих дня" : " рабочих дней")
    : "Для расчёта на этот период нет производственного календаря. Укажите дату вручную.";
  $("apply-deadline").hidden = !recommendation;
}

function openEditor(record, initialDate, selection = {}) {
  if (!record && !hasActiveDictionaries()) {
    openSettings("Добавьте организацию и ЭТП, чтобы сохранить первый контракт.");
    return;
  }
  const panel = openDialog(record ? recordTitle(record) : "Новый контракт");
  const form = el("form");
  const grid = el("div", undefined, "form-grid");
  const date = formField("date", record?.date || initialDate);
  date.required = true;
  date.min = "1900-01-01";
  date.max = "9999-12-31";
  const time = formField("text", app.data.defaultDeadlineTime);
  time.readOnly = true;
  const company = el("select");
  const platform = el("select");
  company.required = platform.required = true;
  function choices(entries, selected) {
    return entries.filter((o) => !o.hidden || o.id === selected)
      .map((o) => [o.id, o.name + (o.hidden ? " (скрыта)" : "")]);
  }
  selectOptions(company, "Выберите организацию", choices(app.data.settings.companies, record?.company),
    record?.company || selection.company || app.filters.company);
  selectOptions(platform, "Выберите ЭТП", choices(app.data.settings.platforms, record?.platform),
    record?.platform || selection.platform || app.filters.platform);
  const number = formField("text", record?.number, 200);
  const subject = formField("text", record?.subject, 1000);
  const lpu = formField("text", record?.lpu, 500);
  const manager = formField("text", record?.manager || app.filters.manager, 200);
  const notes = el("textarea");
  notes.maxLength = 7500;
  notes.value = record?.notes || "";
  const check = formField("checkbox");
  check.checked = Boolean(record?.subjects);
  const checkLabel = el("label", undefined, "check wide");
  checkLabel.append(check, el("span", "Субъекты"));
  grid.append(field("Срок подписания *", date), field("Время при сохранении", time));
  if (!record?.signedAt) {
    const suggestion = el("div", undefined, "wide deadline-suggestion");
    const hint = el("p", undefined, "muted");
    hint.id = "deadline-suggestion";
    const apply = button("Применить дату", () => {
      if (app.data.recommendation) date.value = app.data.recommendation.date;
    }, "button secondary");
    apply.id = "apply-deadline";
    suggestion.append(hint, apply);
    grid.append(suggestion);
  }
  grid.append(field("Организация *", company), field("ЭТП *", platform), field("Номер", number),
    field("Менеджер", manager), field("ЛПУ", lpu, "wide"), field("Предмет", subject, "wide"),
    field("Заметки", notes, "wide"), checkLabel);

  const error = formError();
  const actions = el("div", undefined, "form-actions");
  if (record) {
    actions.append(button("Удалить", () => confirmRecord(record, "delete"), "button danger"),
      button(record.signedAt ? "Вернуть в активные" : "Подписано",
        () => confirmRecord(record, record.signedAt ? "restore" : "sign"), "button secondary"));
  }
  actions.append(button("Отмена", () => dialog.close(), "button secondary"));
  const submit = el("button", "Сохранить", "button primary");
  submit.type = "submit";
  actions.append(submit);
  if (record?.signedAt) form.append(el("p", "Отметка о подписании · " + formatSigned(record.signedAt), "meta"));
  form.append(grid, error, actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const next = {
      id: record?.id || "", version: record?.version || 0,
      date: date.value, company: company.value, platform: platform.value,
      number: number.value.trim(), subject: subject.value.trim(), manager: manager.value.trim(),
      lpu: lpu.value.trim(), notes: notes.value.trim(), subjects: check.checked, signedAt: null
    };
    saveChange({ action: record ? "edit" : "create", contract: next }, error, "Контракт сохранён.");
  });
  panel.append(form);
  renderDeadlineSuggestion();
}

function confirmRecord(record, action) {
  const descriptions = {
    sign: ["Отметить подписанным", "Контракт переместится в историю.", "Подписано", "Контракт перемещён в историю."],
    restore: ["Вернуть контракт в активные", "Срок сохранится и снова появится в активных видах.", "Вернуть", "Контракт возвращён в активные."],
    delete: ["Удалить контракт", "Запись будет удалена из общего реестра.", "Удалить", "Контракт удалён."]
  };
  const [title, detail, actionLabel, success] = descriptions[action];
  const panel = openDialog(title);
  const error = formError();
  const actions = el("div", undefined, "form-actions");
  actions.append(button("Отмена", () => dialog.close(), "button secondary"),
    button(actionLabel, () => saveChange({ action, contract: record }, error, success),
      action === "delete" ? "button danger" : "button primary"));
  panel.append(el("strong", recordTitle(record)), el("p", detail, "muted"), error, actions);
}

function openSettings(hint) {
  let originalConfig = JSON.stringify(app.data.settings);
  const config = JSON.parse(originalConfig);
  const savedIDs = new Set([...config.companies, ...config.platforms].map((item) => item.id));
  const panel = openDialog("Настройки");
  const form = el("form");
  if (hint) form.append(el("p", hint, "muted"));
  const display = el("section", undefined, "group");
  const orientation = formField("checkbox");
  orientation.setAttribute("role", "switch");
  orientation.checked = app.platformsInColumns;
  const orientationLabel = el("label", undefined, "switch-label");
  orientationLabel.append(orientation, el("span", "Площадки ЭТП слева направо"));
  const layoutDescription = el("p", undefined, "meta");
  layoutDescription.id = "matrix-layout-description";
  orientation.setAttribute("aria-describedby", layoutDescription.id);
  function showLayout() {
    layoutDescription.textContent = app.platformsInColumns
      ? "ЭТП в столбцах, организации в строках."
      : "ЭТП в строках, организации в столбцах.";
  }
  showLayout();
  orientation.addEventListener("change", () => {
    setMatrixOrientation(orientation.checked);
    showLayout();
  });
  display.append(el("h3", "Вид таблицы"), orientationLabel, layoutDescription);
  const workday = el("section", undefined, "group");
  const workdayFields = el("div", undefined, "workday-fields");
  const start = formField("time", app.workday.start);
  const end = formField("time", app.workday.end);
  start.required = end.required = true;
  const validateWorkday = () => {
    const invalid = start.value && end.value && minutesOfDay(start.value) >= minutesOfDay(end.value);
    end.setCustomValidity(invalid ? "Конец рабочего дня должен быть позже начала." : "");
  };
  start.addEventListener("input", validateWorkday);
  end.addEventListener("input", validateWorkday);
  workdayFields.append(field("Начало рабочего дня", start), field("Конец рабочего дня", end));
  workday.append(el("h3", "Рабочий день"), workdayFields,
    el("p", "Эти часы сохраняются в этом браузере. Полоска использует часовой пояс реестра.", "meta"));
  const autoCloseSection = el("section", undefined, "group auto-close");
  const autoCloseEnabled = formField("checkbox");
  const autoCloseMinutes = formField("number", app.data.autoClose.minutes);
  autoCloseEnabled.checked = app.data.autoClose.enabled;
  autoCloseMinutes.min = "1";
  autoCloseMinutes.max = String(Number.MAX_SAFE_INTEGER);
  autoCloseMinutes.step = "1";
  autoCloseMinutes.required = true;
  autoCloseMinutes.disabled = !autoCloseEnabled.checked;
  autoCloseEnabled.addEventListener("change", () => { autoCloseMinutes.disabled = !autoCloseEnabled.checked; });
  const autoCloseLabel = el("label", undefined, "check");
  autoCloseLabel.append(autoCloseEnabled, el("span", "Автоматически закрывать программу"));
  autoCloseSection.append(el("h3", "Автозакрытие"), autoCloseLabel,
    field("Через сколько минут бездействия", autoCloseMinutes),
    el("p", "Таймер работает и после закрытия вкладки.", "meta"));
  const companyGroup = el("section", undefined, "group");
  const platformGroup = el("section", undefined, "group");
  const zone = el("select");
  const options = zones.some(([id]) => id === config.zone) ? zones : [...zones, [config.zone, config.zone]];
  selectOptions(zone, null, options, config.zone);
  zone.required = true;
  const zoneGroup = el("section", undefined, "group");
  zoneGroup.append(field("Часовой пояс реестра", zone));
  const error = formError();
  const actions = el("div", undefined, "form-actions");
  const submit = el("button", "Сохранить настройки", "button primary");
  submit.type = "submit";
  actions.append(button("Отмена", () => dialog.close(), "button secondary"), submit);

  function renderGroup(group, entries, title, addLabel, presets) {
    group.replaceChildren(el("h3", title));
    const labelTitle = presets ? "Название ЭТП" : "Название организации";
    for (const [index, item] of entries.entries()) {
      const row = el("div", undefined, "setting-row");
      const name = formField("text", item.name, 60);
      name.setAttribute("aria-label", labelTitle + " " + (index + 1));
      name.placeholder = labelTitle;
      name.required = true;
      name.addEventListener("input", () => { item.name = name.value; });
      const checkbox = formField("checkbox");
      checkbox.checked = item.hidden;
      checkbox.addEventListener("change", () => { item.hidden = checkbox.checked; });
      const hide = el("label", undefined, "check");
      hide.append(checkbox, el("span", "Скрыть"));
      const move = button("↑", () => {
        [entries[index - 1], entries[index]] = [entries[index], entries[index - 1]];
        renderGroup(group, entries, title, addLabel, presets);
        group.querySelectorAll("input[type=text]")[index - 1].focus();
      }, "icon-button");
      move.setAttribute("aria-label", "Переместить выше");
      move.disabled = index === 0;
      const remove = button("Убрать", () => {
        entries.splice(index, 1);
        renderGroup(group, entries, title, addLabel, presets);
      }, "button secondary");
      row.append(name, savedIDs.has(item.id) ? hide : remove, move);
      group.append(row);
    }
    const addRow = el("div", undefined, "group-actions");
    addRow.append(button(addLabel, () => {
      entries.push({ id: crypto.randomUUID(), name: "", hidden: false });
      renderGroup(group, entries, title, addLabel, presets);
      group.querySelector("div.setting-row:nth-last-child(2) input").focus();
    }, "button secondary"));
    if (presets) {
      addRow.append(button("Добавить базовые ЭТП", () => {
        const names = new Set(entries.map((o) => o.name.trim().toLocaleLowerCase("ru")));
        for (const name of basePlatforms) {
          if (!names.has(name.toLocaleLowerCase("ru"))) entries.push({ id: crypto.randomUUID(), name, hidden: false });
        }
        renderGroup(group, entries, title, addLabel, presets);
      }, "button secondary"));
    }
    group.append(addRow);
  }

  renderGroup(companyGroup, config.companies, "Организации", "Добавить организацию", false);
  renderGroup(platformGroup, config.platforms, "ЭТП", "Добавить ЭТП", true);
  form.append(display, workday, autoCloseSection, companyGroup, platformGroup, zoneGroup, error, actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    validateWorkday();
    if (!form.reportValidity()) return;
    config.zone = zone.value;
    for (const entries of [config.companies, config.platforms]) {
      for (const item of entries) item.name = item.name.trim();
    }
    const saveWorkday = () => {
      app.workday = { start: start.value, end: end.value };
      preference("workday", start.value + "," + end.value);
      renderWorkdayProgress();
      dialog.close();
    };
    const previousTimer = app.data.autoClose;
    const enteredMinutes = autoCloseMinutes.valueAsNumber;
    const timer = {
      enabled: autoCloseEnabled.checked,
      minutes: Number.isSafeInteger(enteredMinutes) && enteredMinutes >= 1 ? enteredMinutes : previousTimer.minutes
    };
    save(async () => {
      if (JSON.stringify(config) !== originalConfig) {
        app.data = await request({ action: "settings", settings: config });
        config.version = app.data.settings.version;
        originalConfig = JSON.stringify(config);
      }
      if (timer.enabled !== previousTimer.enabled || timer.minutes !== previousTimer.minutes) {
        app.data.autoClose = await request(timer, "/api/auto-close");
      }
    }, error, "Настройки сохранены.", saveWorkday);
  });
  panel.append(form);
}

$("add").prepend(el("span", "+"));
$("add").firstChild.setAttribute("aria-hidden", "true");
applyTheme();
$("theme").addEventListener("click", () => {
  app.theme = app.theme === "dark" ? "light" : "dark";
  preference("theme", app.theme);
  applyTheme();
});
$("settings").addEventListener("click", () => openSettings());
$("add").addEventListener("click", () => openEditor());
$("close").addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", (event) => { if (app.saving) event.preventDefault(); });
$("views").addEventListener("click", (event) => {
  const view = event.target.dataset.view;
  if (!view) return;
  app.view = view;
  render();
});
$("query").addEventListener("input", (event) => { app.filters.query = event.target.value; render(); });
for (const name of ["company", "platform", "manager"]) {
  $(name + "-filter").addEventListener("change", (event) => { app.filters[name] = event.target.value; render(); });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
if (!key) app.failure = "Откройте программу через исполняемый файл.";
render();
for (const type of ["pointerdown", "keydown", "wheel", "input"]) {
  document.addEventListener(type, reportActivity, { capture: true, passive: true });
}
window.addEventListener("focus", reportActivity);
reportActivity();
refresh();
setInterval(refresh, 4500);
