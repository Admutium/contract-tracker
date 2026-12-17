"use strict";

const $ = (id) => document.getElementById(id);
const dialog = $("dialog");
const key = location.hash.slice(1);
const app = {
  data: null, reading: false, saving: false, revision: 0, ready: false, failure: "",
  view: preference("view") || "matrix", calendarMode: "month", calendarDate: null,
  theme: preference("theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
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

function getLocalClock() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: app.data?.settings.zone || "Europe/Moscow", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const clock = Object.fromEntries(parts.map(({type, value}) => [type, value]));
  return { date: [clock.year, clock.month, clock.day].join("-"), time: [clock.hour, clock.minute, clock.second].join(":") };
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

function deadlineLabel(record) {
  return formatDate(record.date, { day: "numeric", month: "short", year: "numeric" }) +
    (record.deadlineTime ? " · " + record.deadlineTime : "");
}

function status(record, clock) {
  if (record.signedAt) return ["Подписано", ""];
  if (record.date < clock.date || (record.date === clock.date &&
      record.deadlineTime && clock.time >= record.deadlineTime + ":00")) return ["Просрочено", "late"];
  if (record.date === clock.date) return ["Сегодня", "today"];
  if (record.date === dateKey(shiftDays(utcDate(clock.date), 1))) return ["Завтра", ""];
  return ["Предстоит", ""];
}

function nameFor(options, id) {
  return options.find((option) => option.id === id)?.name || "—";
}

function recordTitle(record) {
  return [record.number && "№ " + record.number, record.subject].filter(Boolean).join(" · ") || "Контракт";
}

function sorted(records) {
  return [...records].sort((a, b) => a.date.localeCompare(b.date) ||
    (a.deadlineTime || "24:00").localeCompare(b.deadlineTime || "24:00") || a.id.localeCompare(b.id));
}

async function request(change) {
  const headers = { Authorization: "Bearer " + key };
  const options = { headers };
  if (change) {
    options.method = "POST";
    options.body = JSON.stringify(change);
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch("/api/registry", options);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error);
  return payload;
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
    app.failure = error.message || "Связь с реестром потеряна.";
    render();
  } finally {
    app.reading = false;
  }
}

async function save(change, errorBox, successMessage, onSuccess = () => dialog.close()) {
  if (app.saving) return;
  app.saving = true;
  app.revision++;
  errorBox.hidden = true;
  const controls = [...dialog.querySelectorAll("button, input, select, textarea")].filter((node) => !node.disabled);
  for (const control of controls) control.disabled = true;
  try {
    app.data = await request(change);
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

function filtered(records) {
  const filters = app.filters;
  const query = filters.query.trim().toLocaleLowerCase("ru");
  return records.filter((r) =>
    (!filters.company || r.company === filters.company) &&
    (!filters.platform || r.platform === filters.platform) &&
    (!filters.manager || r.manager === filters.manager) &&
    (!query || [r.number, r.subject, r.notes].join(" ").toLocaleLowerCase("ru").includes(query)));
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

let lastMinute = "";
function renderClock() {
  const clock = getLocalClock();
  if (lastMinute !== clock.date + clock.time.slice(0, 5)) render();
}

function render() {
  const clock = getLocalClock();
  lastMinute = clock.date + clock.time.slice(0, 5);
  $("today").textContent = formatDate(clock.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) +
    (app.data ? " · " + (zones.find(([zone]) => zone === app.data.settings.zone)?.[1] || app.data.settings.zone) : "");
  $("notice").textContent = app.failure || app.data?.notice || "";
  $("notice").hidden = !$("notice").textContent;
  $("connection").textContent = app.ready ? "Общий реестр подключён" : "Связь с реестром недоступна";
  $("version").textContent = app.data ? "Версия " + app.data.version : "";
  $("add").disabled = !app.ready;
  $("settings").disabled = !app.ready;
  $("filters").hidden = !app.data;
  $("counts").hidden = !app.data;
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
  filterOptions();
  const active = sorted(app.data.contracts.filter((record) => !record.signedAt));
  const counts = { late: 0, today: 0, upcoming: 0 };
  for (const record of active) {
    const type = status(record, clock)[1] || "upcoming";
    counts[type]++;
  }
  $("counts").replaceChildren(...[
    ["late", "Просрочено"], ["today", "Сегодня"], ["upcoming", "Предстоит"]
  ].map(([type, label]) => {
    const card = el("div", undefined, "count");
    card.append(el("strong", counts[type], type), el("span", label));
    return card;
  }));
  const shown = filtered(active);
  switch (app.view) {
    case "list":
      content.replaceChildren(shown.length ? renderList(shown, clock, false) : activeEmpty(active));
      break;
    case "history": {
      const history = filtered(app.data.contracts.filter((r) => r.signedAt))
        .sort((a, b) => b.signedAt.localeCompare(a.signedAt));
      content.replaceChildren(history.length ? renderList(history, clock, true) :
        empty("История пуста", "Здесь появятся контракты, помеченные кнопкой «Подписано»."));
      break;
    }
    case "calendar":
      content.replaceChildren(renderCalendar(shown, clock));
      break;
    default:
      content.replaceChildren(renderMatrix(shown, clock, active));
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

function renderMatrix(records, clock, active) {
  const { companies, platforms } = app.data.settings;
  const usedCompany = new Set(records.map((r) => r.company));
  const usedPlatform = new Set(records.map((r) => r.platform));
  const columns = companies.filter((o) => (!o.hidden || usedCompany.has(o.id)) &&
    (!app.filters.company || app.filters.company === o.id));
  const rows = platforms.filter((o) => (!o.hidden || usedPlatform.has(o.id)) &&
    (!app.filters.platform || app.filters.platform === o.id));
  if (!columns.length || !rows.length) return activeEmpty(active);
  const grouped = new Map();
  for (const record of records) {
    const key = record.platform + ":" + record.company;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(record);
  }
  const { wrapper, body } = tableWithHeaders("matrix", ["ЭТП", ...columns.map((o) => o.name)]);
  for (const platform of rows) {
    const tr = body.insertRow();
    const th = el("th", platform.name);
    th.scope = "row";
    tr.append(th);
    for (const company of columns) {
      const td = tr.insertCell();
      const items = grouped.get(platform.id + ":" + company.id) || [];
      if (!items.length) { td.append(el("span", "—", "muted")); continue; }
      const record = items[0];
      const cell = button("", () => {
        if (items.length === 1) openEditor(record);
        else openPicker(company.name + " · " + platform.name, () => filtered(sorted(app.data.contracts.filter((r) =>
          !r.signedAt && r.company === company.id && r.platform === platform.id))));
      }, "cell primary-cell");
      const [label, type] = status(record, clock);
      cell.append(el("strong", formatDate(record.date) + (record.deadlineTime ? " · " + record.deadlineTime : "")),
        el("span", label, "meta " + type));
      if (items.length > 1) cell.append(el("span", "Ещё " + (items.length - 1), "meta"));
      td.append(cell);
    }
  }
  return wrapper;
}

function renderList(records, clock, history) {
  const { companies, platforms } = app.data.settings;
  const { wrapper, body } = tableWithHeaders("list", [
    "Срок подписания", "Контракт", "Организация и ЭТП", history ? "Дата отметки" : "Менеджер", "Действия"
  ]);
  for (const record of records) {
    const row = body.insertRow();
    const [label, type] = status(record, clock);
    const deadline = row.insertCell();
    const badge = el("div");
    badge.append(el("span", label, "pill " + type));
    deadline.append(el("span", deadlineLabel(record)), badge);
    row.insertCell().append(button(recordTitle(record), () => openEditor(record), "cell record-link"));
    row.insertCell().append(el("strong", nameFor(companies, record.company)),
      el("span", nameFor(platforms, record.platform), "meta"));
    row.insertCell().textContent = history ? formatSigned(record.signedAt) : record.manager || "—";
    row.insertCell().append(button(history ? "Вернуть" : "Подписано", () => confirmRecord(record, history ? "restore" : "sign"),
      "button secondary"));
  }
  return wrapper;
}

function renderCalendar(records, clock) {
  if (!app.calendarDate) app.calendarDate = clock.date;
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
  bar.append(button("Сегодня", () => { app.calendarDate = clock.date; render(); }, "button secondary"));
  const grid = el("div", undefined, "calendar");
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
    if (value === clock.date) dayButton.setAttribute("aria-current", "date");
    panel.append(dayButton);
    for (const record of items.slice(0, monthMode ? 2 : 5)) {
      const text = nameFor(app.data.settings.companies, record.company) + " · " + recordTitle(record);
      const event = button(text, () => openEditor(record), "day-event " + status(record, clock)[1]);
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

function openEditor(record, initialDate) {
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
  const time = formField("time", record?.deadlineTime);
  const company = el("select");
  const platform = el("select");
  company.required = platform.required = true;
  function choices(entries, selected) {
    return entries.filter((o) => !o.hidden || o.id === selected)
      .map((o) => [o.id, o.name + (o.hidden ? " (скрыта)" : "")]);
  }
  selectOptions(company, "Выберите организацию", choices(app.data.settings.companies, record?.company),
    record?.company || app.filters.company);
  selectOptions(platform, "Выберите ЭТП", choices(app.data.settings.platforms, record?.platform),
    record?.platform || app.filters.platform);
  const number = formField("text", record?.number, 200);
  const subject = formField("text", record?.subject, 1000);
  const manager = formField("text", record?.manager || app.filters.manager, 200);
  const notes = el("textarea");
  notes.maxLength = 7500;
  notes.value = record?.notes || "";
  const check = formField("checkbox");
  check.checked = Boolean(record?.subjects);
  const checkLabel = el("label", undefined, "check wide");
  checkLabel.append(check, el("span", "Субъекты"));
  grid.append(field("Срок подписания *", date), field("Время", time),
    field("Организация *", company), field("ЭТП *", platform), field("Номер", number),
    field("Менеджер", manager), field("Предмет", subject, "wide"), field("Заметки", notes, "wide"), checkLabel);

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
      date: date.value, deadlineTime: time.value, company: company.value, platform: platform.value,
      number: number.value.trim(), subject: subject.value.trim(), manager: manager.value.trim(),
      notes: notes.value.trim(), subjects: check.checked, signedAt: null
    };
    save({ action: record ? "edit" : "create", contract: next }, error, "Контракт сохранён.");
  });
  panel.append(form);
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
    button(actionLabel, () => save({ action, contract: record }, error, success),
      action === "delete" ? "button danger" : "button primary"));
  panel.append(el("strong", recordTitle(record)), el("p", detail, "muted"), error, actions);
}

function openSettings(hint) {
  const config = structuredClone(app.data.settings);
  const savedIDs = new Set([...config.companies, ...config.platforms].map((item) => item.id));
  const panel = openDialog("Настройки");
  const form = el("form");
  if (hint) form.append(el("p", hint, "muted"));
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
  form.append(companyGroup, platformGroup, zoneGroup, error, actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    config.zone = zone.value;
    for (const entries of [config.companies, config.platforms]) {
      for (const item of entries) item.name = item.name.trim();
    }
    save({ action: "settings", settings: config }, error, "Настройки сохранены.");
  });
  panel.append(form);
}

$("brand-icon").textContent = "✓";
$("brand-icon").setAttribute("aria-hidden", "true");
$("add").prepend(el("span", "+"));
$("add").firstChild.setAttribute("aria-hidden", "true");
if (!["matrix", "list", "calendar", "history"].includes(app.view)) app.view = "matrix";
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
  preference("view", view);
  render();
});
$("query").addEventListener("input", (event) => { app.filters.query = event.target.value; render(); });
for (const name of ["company", "platform", "manager"]) {
  $(name + "-filter").addEventListener("change", (event) => { app.filters[name] = event.target.value; render(); });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
if (!key) app.failure = "Откройте программу через исполняемый файл.";
render();
refresh();
setInterval(refresh, 4500);
