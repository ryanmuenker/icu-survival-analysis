(() => {
  "use strict";

  const data = globalThis.REVIEW_DESK_DATA;
  const sim = globalThis.ReviewDeskSimulator;
  const pool = data.validation;
  const defaults = data.defaults;
  const form = document.getElementById("settings");
  const results = document.getElementById("result-panel");
  const modeButtons = [...document.querySelectorAll("[data-mode]")];
  const deskSvg = document.getElementById("desk-chart");
  const minutesSvg = document.getElementById("minutes-chart");
  const deskTip = document.getElementById("desk-tip");
  const minutesTip = document.getElementById("minutes-tip");
  const pilotSvg = document.getElementById("pilot-chart");
  const pilotTip = document.getElementById("pilot-tip");
  const valueSvg = document.getElementById("value-chart");
  const valueTip = document.getElementById("value-tip");
  const z = 1.959963984540054;
  const powerZ = 0.8416212335729143;
  const maxPilotDays = 1095;
  const healthyYearWorth = [100000, 150000];
  const icuDayCost = { full: 4300, avoidable: 750 };
  const preventableShare = 3.1;
  const icuShort = { "Cardiac surgery recovery": "CSRU", "Coronary care": "CCU", "Medical ICU": "MICU", "Surgical ICU": "SICU" };
  const maxSweepPoints = 20;
  const view = { width: 640, height: 280 };
  const frame = { left: 48, right: 628, top: 24, bottom: 236 };
  const valueFrame = { left: 64, right: 628, top: 22, bottom: 150 };
  const cache = new Map();
  let mode = "desk";
  let timer = null;
  let deskState = null;
  let minutesState = null;
  let pilotState = null;
  let valueState = null;
  let dragging = false;

  const $ = (id) => document.getElementById(id);
  const setText = (id, text) => { $(id).textContent = text; };
  const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const number = (value, digits = 1) => Number.isFinite(value)
    ? value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : "–";
  const whole = (value) => Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "–";
  const money = (value) => {
    if (!Number.isFinite(value)) return "–";
    const size = Math.abs(value);
    const sign = value < 0 ? "−" : "";
    if (size >= 1e6) return `${sign}$${number(size / 1e6, 1)}M`;
    return `${sign}$${whole(size >= 10000 ? Math.round(size / 1000) * 1000 : size)}`;
  };
  const axisMoney = (value) => {
    const size = Math.abs(value);
    if (!size) return "$0";
    const label = size >= 1e6 ? `${Number((size / 1e6).toFixed(2))}M` : size >= 1000 ? `${Math.round(size / 1000)}k` : whole(size);
    return `${value < 0 ? "−" : ""}$${label}`;
  };
  const percent = (value, digits = 0) => Number.isFinite(value) ? `${number(100 * value, digits)}%` : "–";
  const share = (value) => {
    if (!Number.isFinite(value)) return "–";
    if (value > 0 && value < 0.005) return "<1%";
    if (value < 1 && value > 0.995) return ">99%";
    return percent(value);
  };
  const signed = (value, digits = 1) => {
    if (!Number.isFinite(value)) return "–";
    const sign = value > 0 ? "+" : value < 0 ? "−" : "";
    return `${sign}${number(Math.abs(value), digits)}`;
  };
  const found = (result) => result.summary["deaths reviewed within 24 h per 1,000 stays"];
  const reviews = (result) => found(result) + result.summary["unnecessary reviews per 1,000 stays"];
  const slotCount = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

  function fill() {
    for (const [name, value] of Object.entries(defaults)) {
      const element = form.elements.namedItem(name);
      if (element) element.value = value;
    }
  }

  function sync() {
    for (const node of document.querySelectorAll("[data-modes]")) node.hidden = !node.dataset.modes.split(" ").includes(mode);
    for (const button of modeButtons) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    $("threshold-field").hidden = form.elements.namedItem("rule").value !== "threshold";
  }

  function read() {
    const values = { ...defaults, rule: form.elements.namedItem("rule").value };
    let valid = true;
    for (const input of form.querySelectorAll('input[type="number"]')) {
      const value = input.valueAsNumber;
      const invalid = !input.closest("[hidden]") && !(value >= Number(input.min) && value <= Number(input.max));
      input.setAttribute("aria-invalid", String(invalid));
      if (invalid) valid = false;
      values[input.name] = value;
    }
    return { values, valid };
  }

  function slotsFor(values, minutes) {
    return Math.floor(minutes / values.minutesPerReview);
  }

  function capacityPer100(values, weekdayMinutes, weekendMinutes) {
    const factor = values.weekendAdmissionPercent / 100;
    const averageSlots = (5 * slotsFor(values, weekdayMinutes) + 2 * slotsFor(values, weekendMinutes)) / 7;
    const averageAdmissions = values.admissionsPerDay * (5 + 2 * factor) / 7;
    return 100 * averageSlots / averageAdmissions;
  }

  function simulateAt(values, weekdayMinutes) {
    const weekendMinutes = Math.max(0, values.seniorMinutesWeekend + weekdayMinutes - values.seniorMinutesWeekday);
    let rule = "threshold";
    let cutoff = values.thresholdPercent / 100;
    if (values.rule === "capacity") cutoff = sim.capacityCutoff(data.trainingRisk, capacityPer100(values, weekdayMinutes, weekendMinutes));
    if (values.rule === "queue") {
      rule = "top-k";
      cutoff = null;
    }
    const key = [rule, cutoff, values.admissionsPerDay, values.minutesPerReview, weekdayMinutes, weekendMinutes,
      values.weekendAdmissionPercent, values.unnecessaryReviewsPerDeath].join("|");
    if (!cache.has(key)) {
      if (cache.size >= 400) cache.clear();
      cache.set(key, {
        ...sim.simulate(pool, {
          rule,
          cutoff,
          admissionsPerDay: values.admissionsPerDay,
          minutesPerReview: values.minutesPerReview,
          seniorMinutesWeekday: weekdayMinutes,
          seniorMinutesWeekend: weekendMinutes,
          weekendAdmissionFactor: values.weekendAdmissionPercent / 100,
          tradeoff: 1 / (1 + values.unnecessaryReviewsPerDeath),
          days: defaults.days,
          seed: defaults.seed,
          traceDays: maxPilotDays,
        }),
        cutoff,
      });
    }
    return cache.get(key);
  }

  function niceScale(max) {
    if (!(max > 0)) return { step: 1, top: 1 };
    const raw = max / 5;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw);
    return { step, top: Math.ceil(max / step - 1e-9) * step };
  }

  function text(x, y, content, anchor = "start", className = "") {
    return `<text x="${x}" y="${y}" text-anchor="${anchor}"${className ? ` class="${className}"` : ""}>${escapeHtml(content)}</text>`;
  }

  function line(x1, y1, x2, y2, className) {
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${className}"/>`;
  }

  function chartLabel(values, result) {
    const slots = result.weekdaySlots === result.weekendSlots
      ? slotCount(result.weekdaySlots, "slot")
      : `${slotCount(result.weekdaySlots, "slot")} (${result.weekendSlots} weekends)`;
    if (values.rule === "queue") return slots;
    if (result.cutoff === -Infinity) return `${slots} · everyone flagged`;
    if (result.cutoff === Infinity) return `${slots} · nobody flagged`;
    return `${slots} · ${values.rule === "threshold" ? "threshold" : "cut-off"} ${percent(result.cutoff, values.rule === "threshold" ? 1 : 2)}`;
  }

  function renderDesk(values) {
    const result = simulateAt(values, values.seniorMinutesWeekday);
    const s = result.summary;
    setText("desk-over", share(s["days with more flags than slots"]));
    setText("desk-found", number(found(result)));
    setText("desk-unnecessary", whole(s["unnecessary reviews per 1,000 stays"]));

    const { left, right, top, bottom } = frame;
    const counts = [];
    for (const flags of result.flagsPerDay) counts[flags] = (counts[flags] || 0) + 1;
    const columns = Math.max(counts.length, result.weekdaySlots + 2);
    const bars = Array.from({ length: columns }, (_, k) => (counts[k] || 0) / result.flagsPerDay.length);
    const scale = niceScale(Math.max(...bars));
    const step = (right - left) / columns;
    const y = (fraction) => bottom - fraction / scale.top * (bottom - top);
    const limit = left + (result.weekdaySlots + 1) * step;
    const labelEvery = Math.ceil(columns / 16);
    const parts = [];
    for (let tick = 0; tick <= scale.top + 1e-9; tick += scale.step) {
      parts.push(line(left, y(tick), right, y(tick), "grid"), text(left - 10, y(tick) + 4, percent(tick), "end"));
    }
    bars.forEach((fraction, k) => {
      const height = bottom - y(fraction);
      parts.push(`<rect x="${left + k * step + 2}" y="${bottom - height}" width="${Math.max(step - 4, 1)}" height="${height}" class="bar${k > result.weekdaySlots ? " over" : ""}"/>`);
      if (k % labelEvery === 0) parts.push(text(left + (k + 0.5) * step, bottom + 20, String(k), "middle"));
    });
    parts.push(line(left, bottom, right, bottom, "axis"), line(limit, top - 8, limit, bottom, "limit"),
      `<rect x="${limit - 5}" y="${top - 16}" width="10" height="16" rx="3" class="knob"/>`,
      limit > right - 220
        ? text(limit - 10, top - 4, chartLabel(values, result), "end", "label")
        : text(limit + 10, top - 4, chartLabel(values, result), "start", "label"),
      text((left + right) / 2, 274, "Flags per day", "middle"));
    deskSvg.innerHTML = parts.join("");
    deskSvg.setAttribute("aria-valuenow", String(result.weekdaySlots));
    deskSvg.setAttribute("aria-valuetext", `${slotCount(result.weekdaySlots, "review slot")} on weekdays; ${share(s["days with more flags than slots"])} of days over capacity`);
    deskState = { left, top, bottom, step, columns, bars, limit, y, slots: result.weekdaySlots, minutesPerReview: values.minutesPerReview };
  }

  function renderMinutes(values) {
    const current = values.seniorMinutesWeekday;
    const end = Math.max(180, current + 60);
    const step = Math.max(15, Math.ceil(end / maxSweepPoints / 15) * 15);
    const points = new Set([current, current + 15]);
    if (current >= 15) points.add(current - 15);
    for (let minutes = 0; minutes <= end; minutes += step) points.add(minutes);
    const rows = [...points].sort((a, b) => a - b).map((minutes) => ({ minutes, value: found(simulateAt(values, minutes)) }));
    const now = simulateAt(values, current);
    const next = simulateAt(values, current + 15);
    const gain = found(next) - found(now);
    setText("minutes-gain", signed(gain));
    setText("minutes-last", current >= 15 ? signed(found(now) - found(simulateAt(values, current - 15))) : "–");
    setText("minutes-cost", gain > 0 ? number((reviews(next) - reviews(now)) / gain) : "–");

    const { left, right, top, bottom } = frame;
    const total = now.summary["deaths per 1,000 stays"];
    const maxX = rows[rows.length - 1].minutes;
    const scale = niceScale(Math.max(total, ...rows.map((row) => row.value)));
    const x = (minutes) => left + minutes / maxX * (right - left);
    const y = (value) => bottom - value / scale.top * (bottom - top);
    const parts = [];
    for (let tick = 0; tick <= scale.top + 1e-9; tick += scale.step) {
      parts.push(line(left, y(tick), right, y(tick), "grid"), text(left - 10, y(tick) + 4, number(tick, 0), "end"));
    }
    const xStep = [30, 60, 120, 240, 480].find((s) => maxX / s <= 8);
    for (let tick = 0; tick <= maxX; tick += xStep) parts.push(text(x(tick), bottom + 20, String(tick), "middle"));
    parts.push(line(left, bottom, right, bottom, "axis"), line(left, y(total), right, y(total), "ceiling"),
      text(right, y(total) - 8, "All early deaths", "end"),
      `<polyline points="${rows.map((row) => `${x(row.minutes)},${y(row.value)}`).join(" ")}" class="curve"/>`);
    for (const row of rows) {
      if (row.minutes !== current) parts.push(`<circle cx="${x(row.minutes)}" cy="${y(row.value)}" r="2.5" class="point"/>`);
    }
    parts.push(`<g class="guide" id="minutes-guide" visibility="hidden"><line x1="0" y1="${top}" x2="0" y2="${bottom}"/><circle cx="0" cy="0" r="4"/></g>`,
      `<circle cx="${x(current)}" cy="${y(found(now))}" r="6" class="current"/>`,
      text((left + right) / 2, 274, "Protected weekday minutes", "middle"));
    minutesSvg.innerHTML = parts.join("");
    minutesSvg.setAttribute("aria-valuenow", String(current));
    minutesSvg.setAttribute("aria-valuetext", `${current} weekday minutes; ${number(found(now))} early deaths reviewed per 1,000`);
    minutesState = { rows, x, y, current, currentValue: found(now) };
  }

  function renderGroups(values) {
    const now = simulateAt(values, values.seniorMinutesWeekday);
    const then = simulateAt(values, values.comparisonMinutes);
    setText("groups-now-head", `${values.seniorMinutesWeekday} min`);
    setText("groups-then-head", `${values.comparisonMinutes} min`);
    const cells = (a, b) => {
      const change = b - a;
      return `<td>${share(a)}</td><td>${share(b)}</td>`
        + `<td${change < -0.005 ? ' class="drop"' : ""}>${Number.isFinite(change) ? `${signed(100 * change, 0)} pts` : "–"}</td>`;
    };
    const key = "share of deaths reviewed within 24 h";
    const rows = [`<tr class="total"><th scope="row">All patients</th>${cells(now.summary[key], then.summary[key])}</tr>`];
    let grouping = null;
    now.byGroup.forEach((row, i) => {
      if (row.grouping !== grouping) {
        grouping = row.grouping;
        rows.push(`<tr class="section"><th colspan="4" scope="colgroup">${escapeHtml(grouping)}</th></tr>`);
      }
      rows.push(`<tr><th scope="row">${escapeHtml(row.group)}</th>${cells(row.share, then.byGroup[i].share)}</tr>`);
    });
    $("groups-rows").innerHTML = rows.join("");
  }

  function pilotSeries(result, values) {
    const share = values.shareStaying48Hours / 100;
    const length = result.trace.length;
    const withScore = new Float64Array(length + 1);
    const without = new Float64Array(length + 1);
    result.trace.forEach((day, i) => {
      let deaths = 0;
      let reached = 0;
      day.stays.forEach((stay, rank) => {
        if (pool.died[stay] !== 1) return;
        deaths += 1;
        if (rank < day.reviewed) reached += 1;
      });
      const expected = day.stays.length ? day.reviewed * deaths / day.stays.length : 0;
      withScore[i + 1] = withScore[i] + share * reached;
      without[i + 1] = without[i] + share * expected;
    });
    return { withScore, without, length };
  }

  function gainRates(result, values) {
    const share = values.shareStaying48Hours / 100;
    const reviewsPer1000 = reviews(result);
    const base = result.summary["deaths per 1,000 stays"] / 1000;
    const hitRate = reviewsPer1000 > 0 ? found(result) / reviewsPer1000 : 0;
    const perDay = (found(result) - base * reviewsPer1000) / 1000 * result.summary["admissions per day"] * share;
    const reviewsPerDay = result.summary["reviews per day"] * share;
    let proofDays = Infinity;
    if (reviewsPerDay > 0 && hitRate > base) {
      const needed = ((z * Math.sqrt(base * (1 - base)) + powerZ * Math.sqrt(hitRate * (1 - hitRate))) / (hitRate - base)) ** 2;
      proofDays = Math.ceil(needed / reviewsPerDay);
    }
    return { perDay, proofDays };
  }

  function renderDay(trace, index) {
    const day = trace[index];
    const age = pool.groups["Age band"];
    const icu = pool.groups["ICU type"];
    let deaths = 0;
    let reached = 0;
    const chips = day.stays.map((stay, rank) => {
      const died = pool.died[stay] === 1;
      if (died) deaths += 1;
      if (died && rank < day.reviewed) reached += 1;
      const state = rank < day.reviewed ? " reviewed" : rank < day.flagged ? " overflow" : "";
      const band = age.labels[age.codes[stay]] === "65 and over" ? "65+" : "<65";
      const unit = icuShort[icu.labels[icu.codes[stay]]] || icu.labels[icu.codes[stay]];
      return `<li class="chip${state}${died ? " died" : ""}">${number(100 * pool.risk[stay], 1)}% · ${band} · ${escapeHtml(unit)}${died ? " †" : ""}</li>`;
    });
    setText("pilot-day-title", `Day ${index + 1}: ${slotCount(day.stays.length, "arrival")}, ${slotCount(day.slots, "slot")}, `
      + `${deaths} died by day 7, ${reached} of them on the list`);
    $("pilot-day-list").innerHTML = chips.join("") || '<li class="chip">No arrivals</li>';
  }

  function renderPilot(values) {
    const result = simulateAt(values, values.seniorMinutesWeekday);
    const series = pilotSeries(result, values);
    const rates = gainRates(result, values);
    const noSlots = result.weekdaySlots === 0 && result.weekendSlots === 0;
    const days = Math.min(values.pilotDays, series.length);
    const reached = series.withScore[days];
    const baseline = series.without[days];
    const gain = Math.round(reached) - Math.round(baseline);
    setText("pilot-with", whole(reached));
    setText("pilot-without", whole(baseline));
    setText("pilot-gain", noSlots ? "–" : `${signed(gain, 0)}${baseline > 0 ? ` (${number(reached / baseline, 1)}×)` : ""}`);
    let note = "No review slots: the list is empty, so the score has nothing to add.";
    if (!noSlots) {
      note = `Over ${whole(days)} days, ${whole(reached)} patients who went on to die by day 7 would get a senior review, against `
        + `${whole(baseline)} if the same hour went to charts picked without the score: about ${whole(rates.perDay * 365)} more a year. `
        + (Number.isFinite(rates.proofDays)
          ? `A silent pilot needs about ${whole(rates.proofDays)} days to show this gain (80% power). `
          : "Here the list does not beat unscored picks, so a pilot could not show a gain. ")
        + "Counts cover stays of 48 hours or more.";
    }
    setText("pilot-note", note);

    const { left, right, top, bottom } = frame;
    const proof = Number.isFinite(rates.proofDays) ? rates.proofDays : 0;
    const xScale = niceScale(Math.min(maxPilotDays, Math.max(days, proof, 120) * 1.1));
    const xMax = xScale.top;
    const end = Math.min(xMax, series.length);
    const yScale = niceScale(Math.max(series.withScore[end], series.without[end], 1) * 1.08);
    const x = (d) => left + d / xMax * (right - left);
    const y = (v) => bottom - v / yScale.top * (bottom - top);
    const step = Math.max(1, Math.floor(end / 300));
    const marks = [];
    for (let d = 0; d <= end; d += step) marks.push(d);
    if (marks[marks.length - 1] !== end) marks.push(end);
    const points = (counts) => marks.map((d) => `${x(d)},${y(counts[d])}`);
    const parts = [];
    for (let tick = 0; tick <= yScale.top + 1e-9; tick += yScale.step) {
      parts.push(line(left, y(tick), right, y(tick), "grid"), text(left - 10, y(tick) + 4, String(Math.round(tick)), "end"));
    }
    for (let tick = 0; tick <= xMax + 1e-9; tick += xScale.step) {
      parts.push(text(x(tick), bottom + 20, String(Math.round(tick)), "middle"));
    }
    parts.push(`<polygon points="${[...points(series.withScore), ...points(series.without).reverse()].join(" ")}" class="gain"/>`,
      line(left, bottom, right, bottom, "axis"),
      `<polyline points="${points(series.without).join(" ")}" class="curve secondary"/>`,
      `<polyline points="${points(series.withScore).join(" ")}" class="curve"/>`,
      text(x(end) - 4, y(series.withScore[end]) - 10, "With the score", "end", "label"),
      text(x(end) - 4, y(series.without[end]) + 18, "Same hour, no score", "end"));
    if (proof && proof <= xMax) {
      parts.push(line(x(proof), top, x(proof), bottom, "ceiling"),
        text(x(proof) + 6, bottom - 8, `gain provable ~${whole(proof)} days`, "start"));
    }
    const labelFits = x(days) + 96 <= right;
    parts.push(line(x(days), top - 8, x(days), bottom, "limit"),
      text(x(days) + (labelFits ? 8 : -8), top + 4, `${whole(days)}-day pilot`, labelFits ? "start" : "end", "label"),
      `<circle cx="${x(days)}" cy="${y(reached)}" r="4.5" class="current"/>`,
      `<g class="guide" id="pilot-guide" visibility="hidden"><line x1="0" y1="${top}" x2="0" y2="${bottom}"/><circle cx="0" cy="0" r="4"/></g>`,
      text(left, 12, "Reviewed patients who died by day 7 (48 h+ stays)"), text((left + right) / 2, 274, "Pilot day", "middle"));
    pilotSvg.innerHTML = parts.join("");
    pilotSvg.setAttribute("aria-valuenow", String(days));
    pilotSvg.setAttribute("aria-valuetext", `${whole(days)}-day pilot; ${whole(reached)} reviewed patients died by day 7, against ${whole(baseline)} without the score`);
    const firstHit = result.trace.slice(0, days).findIndex((day) => day.stays.slice(0, day.reviewed).some((stay) => pool.died[stay] === 1));
    pilotState = { x, y, xMax, end, days, series, trace: result.trace, defaultDay: Math.max(firstHit, 0) };
    renderDay(pilotState.trace, pilotState.defaultDay);
  }

  function renderValue(values) {
    const result = simulateAt(values, values.seniorMinutesWeekday);
    const share = values.shareStaying48Hours / 100;
    const rate = values.seniorCostPerHour;
    const hours = (5 * values.seniorMinutesWeekday + 2 * values.seniorMinutesWeekend) / 7 * 365 / 60;
    const cost = hours * rate;
    const reviewsYear = result.summary["reviews per day"] * 365;
    const perYear = result.summary["admissions per day"] * 365 * share / 1000;
    const early = found(result) * perYear;
    const earlyUnscored = result.summary["deaths per 1,000 stays"] / 1000 * reviewsYear * share;
    const scoreHours = reviewsYear * (early / earlyUnscored - 1) * values.minutesPerReview / 60;
    const reached = result.summary["hospital deaths reviewed within 24 h per 1,000 stays"] * perYear;
    const unscored = result.summary["hospital deaths per 1,000 stays"] / 1000 * reviewsYear * share;
    const effect = values.reviewEffectPercent;
    const years = values.healthyYearsPerDeath;
    const [worthLow, worthHigh] = healthyYearWorth;
    const averted = (prevented) => reached * prevented / 100;
    const net = (prevented, worth) => averted(prevented) * years * worth - cost;
    const breakEven = (worth) => cost / (reached * years * worth) * 100;
    const span = (low, high, format, join, suffix = "") => Number.isFinite(low) && Number.isFinite(high)
      ? `${format(low)}${join}${format(high)}${suffix}`
      : "–";
    const signedMoney = (value) => `${value > 0 ? "+" : ""}${money(value)}`;
    const oneDecimal = (value) => number(value, 1);
    const smallPercent = (value) => number(value, value < 1 ? 2 : 1);
    const worthText = `${money(worthLow)}–${whole(worthHigh)}`;
    const effectText = String(Number(effect.toFixed(2)));
    const lifeYears = averted(effect) * years;
    const every = span(years * worthLow / cost, years * worthHigh / cost, oneDecimal, "–", " years");
    const sheet = [
      ["Cost"],
      ["Protected senior time", `${whole(hours)} h × ${money(rate)}`, money(cost), true],
      ["Cost per review", `${whole(reviewsYear)} reviews`, money(cost / reviewsYear)],
      ["What the time reaches"],
      ["Reviewed patients who die by day 7", `${whole(earlyUnscored)} without the score`, whole(early)],
      ["Reviewed patients who die in hospital", `${whole(unscored)} without the score`, whole(reached)],
      ["Senior time the score is worth", `${whole(scoreHours)} h × ${money(rate)}`, money(scoreHours * rate)],
      [`If reviews prevent ${effectText}% of those in-hospital deaths`],
      ["Deaths averted", `${whole(reached)} × ${effectText}%`, oneDecimal(averted(effect))],
      ["Value of the health gained", `${oneDecimal(lifeYears)} life-years × ${worthText}`, span(lifeYears * worthLow, lifeYears * worthHigh, money, " to ")],
      ["Net value", "health gained − cost", span(net(effect, worthLow), net(effect, worthHigh), signedMoney, " to "), true],
      [`Deaths averted at ${preventableShare}%`, "share of deaths judged preventable", oneDecimal(averted(preventableShare))],
      ["Break-even"],
      ["Deaths to prevent", every === "–" ? "" : `one every ${every}`, span(breakEven(worthHigh), breakEven(worthLow), smallPercent, "–", "%")],
      ["ICU days to repay it in cash", `at ${money(icuDayCost.full)} full / ${money(icuDayCost.avoidable)} avoidable a day`,
        `${whole(cost / icuDayCost.full)} / ${whole(cost / icuDayCost.avoidable)}`],
    ];
    $("value-rows").innerHTML = sheet.map(([label, basis, amount, total]) => basis === undefined
      ? `<tr class="section"><th colspan="3" scope="colgroup">${escapeHtml(label)}</th></tr>`
      : `<tr${total ? ' class="total"' : ""}><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(basis)}</td><td>${escapeHtml(amount)}</td></tr>`).join("");

    const { left, right, top, bottom } = valueFrame;
    const xScale = niceScale(Math.max(5, effect * 1.2));
    const xMax = xScale.top;
    const upside = Math.max(net(xMax, worthHigh), 0);
    const ySpan = niceScale(upside + cost);
    const yLow = -Math.ceil(cost / ySpan.step - 1e-9) * ySpan.step;
    const yHigh = Math.max(Math.ceil(upside / ySpan.step - 1e-9), 1) * ySpan.step;
    const x = (prevented) => left + prevented / xMax * (right - left);
    const y = (value) => bottom - (Math.min(Math.max(value, yLow), yHigh) - yLow) / (yHigh - yLow) * (bottom - top);
    const parts = [];
    for (let tick = yLow; tick <= yHigh + 1e-9; tick += ySpan.step) {
      parts.push(line(left, y(tick), right, y(tick), "grid"), text(left - 10, y(tick) + 4, axisMoney(tick), "end"));
    }
    for (let tick = 0; tick <= xMax + 1e-9; tick += xScale.step) {
      parts.push(text(x(tick), bottom + 18, `${Number(tick.toFixed(2))}%`, "middle"));
    }
    parts.push(`<polygon points="${x(0)},${y(-cost)} ${x(xMax)},${y(net(xMax, worthLow))} ${x(xMax)},${y(net(xMax, worthHigh))}" class="gain"/>`,
      line(left, y(0), right, y(0), "axis"),
      line(x(0), y(-cost), x(xMax), y(net(xMax, worthHigh)), "curve secondary"),
      line(x(0), y(-cost), x(xMax), y(net(xMax, worthLow)), "curve"));
    if (reached > 0) {
      parts.push(text(right - 4, y(net(xMax, worthHigh)) - 8, `${axisMoney(worthHigh)} a life-year`, "end"),
        text(right - 4, y(net(xMax, worthLow)) - 8, `${axisMoney(worthLow)} a life-year`, "end", "label"));
    }
    const paysBack = breakEven(worthLow) <= xMax;
    if (paysBack) {
      parts.push(`<circle cx="${x(breakEven(worthHigh))}" cy="${y(0)}" r="3" class="point"/>`,
        `<circle cx="${x(breakEven(worthLow))}" cy="${y(0)}" r="3" class="point"/>`);
    }
    const labelFits = x(effect) + 96 <= right;
    parts.push(line(x(effect), top - 6, x(effect), bottom, "limit"),
      text(x(effect) + (labelFits ? 8 : -8), top + 4, `${effectText}% assumed`, labelFits ? "start" : "end", "label"),
      `<circle cx="${x(effect)}" cy="${y(net(effect, worthLow))}" r="4.5" class="current"/>`,
      paysBack ? text(x(breakEven(worthLow)) + 8, y(0) + 15, `pays for itself from ${span(breakEven(worthHigh), breakEven(worthLow), smallPercent, "–", "%")}`, "start", "label halo") : "",
      `<g class="guide" id="value-guide" visibility="hidden"><line x1="0" y1="${top}" x2="0" y2="${bottom}"/><circle cx="0" cy="0" r="4"/></g>`,
      text(left, 10, "Net value a year (health gained minus cost)"),
      text((left + right) / 2, 188, "Share of those deaths a review prevents (%)", "middle"));
    valueSvg.innerHTML = parts.join("");
    valueSvg.setAttribute("aria-valuenow", String(effect));
    valueSvg.setAttribute("aria-valuetext", `${effectText}% prevented; ${oneDecimal(averted(effect))} deaths averted a year; net ${money(net(effect, worthLow))}`);
    valueState = { x, y, xMax, effect, averted, net, worthLow, worthHigh };
  }

  const renderers = { desk: renderDesk, minutes: renderMinutes, groups: renderGroups, pilot: renderPilot, value: renderValue };

  function update() {
    sync();
    const { values, valid } = read();
    results.classList.toggle("is-stale", !valid);
    hideDeskHover();
    hideMinutesHover();
    hidePilotHover();
    hideValueHover();
    if (!valid) {
      deskState = null;
      minutesState = null;
      pilotState = null;
      valueState = null;
      return;
    }
    renderers[mode](values);
  }

  function setWeekdayMinutes(minutes) {
    const weekday = form.elements.namedItem("seniorMinutesWeekday");
    const weekend = form.elements.namedItem("seniorMinutesWeekend");
    const target = Math.min(Math.max(minutes, 0), Number(weekday.max));
    const delta = target - weekday.valueAsNumber;
    if (!delta) return;
    weekday.value = target;
    weekend.value = Math.min(Math.max(weekend.valueAsNumber + delta, 0), Number(weekend.max));
    clearTimeout(timer);
    update();
  }

  function toView(svg, event) {
    const rect = svg.getBoundingClientRect();
    const ratio = view.width / rect.width;
    return { x: (event.clientX - rect.left) * ratio, y: (event.clientY - rect.top) * ratio };
  }

  function placeTip(tip, svg, x, y, html) {
    const width = svg.getBoundingClientRect().width;
    const ratio = width / view.width;
    tip.innerHTML = html;
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(x * ratio, half), width - half)}px`;
    tip.style.top = `${y * ratio}px`;
  }

  function hideDeskHover() {
    deskTip.hidden = true;
    deskSvg.classList.remove("is-hovering", "near-line");
    for (const bar of deskSvg.querySelectorAll(".bar.active")) bar.classList.remove("active");
  }

  function nearLine(point) {
    return Math.abs(point.x - deskState.limit) <= 10 && point.y >= frame.top - 18 && point.y <= frame.bottom;
  }

  function slotTip() {
    placeTip(deskTip, deskSvg, deskState.limit, frame.top - 16, `<strong>${slotCount(deskState.slots, "slot")} a day</strong><br>Drag to change`);
  }

  function hoverDesk(event) {
    if (!deskState) return;
    const point = toView(deskSvg, event);
    if (dragging) {
      const slots = Math.min(Math.max(Math.round((point.x - deskState.left) / deskState.step) - 1, 0), deskState.columns - 1);
      if (slots !== deskState.slots) setWeekdayMinutes(slots * deskState.minutesPerReview);
      if (deskState) slotTip();
      return;
    }
    hideDeskHover();
    if (nearLine(point)) {
      deskSvg.classList.add("near-line");
      slotTip();
      return;
    }
    const k = Math.floor((point.x - deskState.left) / deskState.step);
    if (k < 0 || k >= deskState.columns || point.y < frame.top - 18 || point.y > frame.bottom + 26) return;
    deskSvg.classList.add("is-hovering");
    deskSvg.querySelectorAll(".bar")[k].classList.add("active");
    const extra = k - deskState.slots;
    placeTip(deskTip, deskSvg, deskState.left + (k + 0.5) * deskState.step, Math.min(deskState.y(deskState.bars[k]), frame.bottom - 4),
      `<strong>${k} flags</strong> on ${percent(deskState.bars[k], 1)} of days<br>${extra > 0 ? `${extra} more than the slots` : "Within the slots"}`);
  }

  function endDrag(event) {
    if (!dragging) return;
    dragging = false;
    deskSvg.classList.remove("dragging");
    if (deskSvg.hasPointerCapture(event.pointerId)) deskSvg.releasePointerCapture(event.pointerId);
  }

  function hideMinutesHover() {
    minutesTip.hidden = true;
    const guide = document.getElementById("minutes-guide");
    if (guide) guide.setAttribute("visibility", "hidden");
  }

  function nearestRow(x) {
    return minutesState.rows.reduce((best, row) =>
      (Math.abs(minutesState.x(row.minutes) - x) < Math.abs(minutesState.x(best.minutes) - x) ? row : best));
  }

  function hoverMinutes(event) {
    if (!minutesState) return;
    const row = nearestRow(toView(minutesSvg, event).x);
    const gx = minutesState.x(row.minutes);
    const gy = minutesState.y(row.value);
    const guide = document.getElementById("minutes-guide");
    const [rule, dot] = guide.children;
    rule.setAttribute("x1", gx);
    rule.setAttribute("x2", gx);
    dot.setAttribute("cx", gx);
    dot.setAttribute("cy", gy);
    guide.setAttribute("visibility", "visible");
    const detail = row.minutes === minutesState.current
      ? "Current budget"
      : `${signed(row.value - minutesState.currentValue)} vs now · click to set ${row.minutes} min`;
    placeTip(minutesTip, minutesSvg, gx, gy - 6, `<strong>${row.minutes} min</strong> · ${number(row.value)} per 1,000<br>${detail}`);
  }

  function arrowStep(event) {
    return { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key] || 0;
  }

  deskSvg.addEventListener("pointerdown", (event) => {
    if (!deskState || !nearLine(toView(deskSvg, event))) return;
    dragging = true;
    deskSvg.classList.add("dragging");
    deskSvg.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  deskSvg.addEventListener("pointermove", hoverDesk);
  deskSvg.addEventListener("pointerup", endDrag);
  deskSvg.addEventListener("pointercancel", endDrag);
  deskSvg.addEventListener("pointerleave", () => { if (!dragging) hideDeskHover(); });
  deskSvg.addEventListener("keydown", (event) => {
    const step = arrowStep(event);
    if (!deskState || !step) return;
    event.preventDefault();
    setWeekdayMinutes(Math.max(deskState.slots + step, 0) * deskState.minutesPerReview);
  });

  minutesSvg.addEventListener("pointermove", hoverMinutes);
  minutesSvg.addEventListener("pointerleave", hideMinutesHover);
  minutesSvg.addEventListener("click", (event) => {
    if (!minutesState) return;
    setWeekdayMinutes(nearestRow(toView(minutesSvg, event).x).minutes);
    hoverMinutes(event);
  });
  minutesSvg.addEventListener("keydown", (event) => {
    const step = arrowStep(event);
    if (!minutesState || !step) return;
    event.preventDefault();
    setWeekdayMinutes(minutesState.current + 15 * step);
  });

  function setPilotDays(days) {
    const input = form.elements.namedItem("pilotDays");
    const target = Math.min(Math.max(Math.round(days), Number(input.min)), Number(input.max));
    if (target === input.valueAsNumber) return;
    input.value = target;
    clearTimeout(timer);
    update();
  }

  function hidePilotHover() {
    pilotTip.hidden = true;
    const guide = document.getElementById("pilot-guide");
    if (guide) guide.setAttribute("visibility", "hidden");
    if (pilotState) renderDay(pilotState.trace, pilotState.defaultDay);
  }

  function pilotDayAt(event) {
    const point = toView(pilotSvg, event);
    const raw = (point.x - frame.left) / (frame.right - frame.left) * pilotState.xMax;
    return Math.min(Math.max(Math.round(raw), 1), pilotState.end);
  }

  function hoverPilot(event) {
    if (!pilotState) return;
    const day = pilotDayAt(event);
    const { x, y, series } = pilotState;
    const gx = x(day);
    const gy = y(series.withScore[day]);
    const guide = document.getElementById("pilot-guide");
    const [rule, dot] = guide.children;
    rule.setAttribute("x1", gx);
    rule.setAttribute("x2", gx);
    dot.setAttribute("cx", gx);
    dot.setAttribute("cy", gy);
    guide.setAttribute("visibility", "visible");
    placeTip(pilotTip, pilotSvg, gx, gy - 6, `<strong>Day ${whole(day)}</strong> · list ${whole(series.withScore[day])} · `
      + `no score ${whole(series.without[day])}<br>${day === pilotState.days ? "Current pilot length" : `click to set ${whole(day)}-day pilot`}`);
    renderDay(pilotState.trace, day - 1);
  }

  pilotSvg.addEventListener("pointermove", hoverPilot);
  pilotSvg.addEventListener("pointerleave", hidePilotHover);
  pilotSvg.addEventListener("click", (event) => {
    if (!pilotState) return;
    setPilotDays(pilotDayAt(event));
    hoverPilot(event);
  });
  pilotSvg.addEventListener("keydown", (event) => {
    const step = arrowStep(event);
    if (!pilotState || !step) return;
    event.preventDefault();
    setPilotDays(pilotState.days + 30 * step);
  });

  function setEffect(prevented) {
    const input = form.elements.namedItem("reviewEffectPercent");
    const target = Math.min(Math.max(Math.round(prevented * 10) / 10, Number(input.min)), Number(input.max));
    if (target === input.valueAsNumber) return;
    input.value = target;
    clearTimeout(timer);
    update();
  }

  function hideValueHover() {
    valueTip.hidden = true;
    const guide = document.getElementById("value-guide");
    if (guide) guide.setAttribute("visibility", "hidden");
  }

  function valueEffectAt(event) {
    const point = toView(valueSvg, event);
    const raw = (point.x - valueFrame.left) / (valueFrame.right - valueFrame.left) * valueState.xMax;
    return Math.min(Math.max(Math.round(raw * 10) / 10, 0), valueState.xMax);
  }

  function hoverValue(event) {
    if (!valueState) return;
    const prevented = valueEffectAt(event);
    const { x, y, averted, net, worthLow, worthHigh } = valueState;
    const gx = x(prevented);
    const gy = y(net(prevented, worthLow));
    const guide = document.getElementById("value-guide");
    const [rule, dot] = guide.children;
    rule.setAttribute("x1", gx);
    rule.setAttribute("x2", gx);
    dot.setAttribute("cx", gx);
    dot.setAttribute("cy", gy);
    guide.setAttribute("visibility", "visible");
    placeTip(valueTip, valueSvg, gx, gy - 6, `<strong>${number(prevented, 1)}% prevented</strong> · ${number(averted(prevented), 1)} deaths averted a year<br>`
      + `net ${money(net(prevented, worthLow))} to ${money(net(prevented, worthHigh))}`
      + (prevented === valueState.effect ? "" : ` · click to set ${number(prevented, 1)}%`));
  }

  valueSvg.addEventListener("pointermove", hoverValue);
  valueSvg.addEventListener("pointerleave", hideValueHover);
  valueSvg.addEventListener("click", (event) => {
    if (!valueState) return;
    setEffect(valueEffectAt(event));
    hoverValue(event);
  });
  valueSvg.addEventListener("keydown", (event) => {
    const step = arrowStep(event);
    if (!valueState || !step) return;
    event.preventDefault();
    setEffect(valueState.effect + 0.5 * step);
  });

  form.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(update, 120);
  });
  form.addEventListener("submit", (event) => event.preventDefault());
  $("reset").addEventListener("click", () => {
    fill();
    update();
  });
  for (const button of modeButtons) {
    button.addEventListener("click", () => {
      mode = button.dataset.mode;
      update();
    });
  }
  fill();
  update();
})();
