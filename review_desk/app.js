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
  const totalDeaths = pool.died.reduce((sum, value) => sum + value, 0);
  const prevalence = totalDeaths / pool.died.length;
  const z = 1.959963984540054;
  const planningShare = 0.5;
  const maxSweepPoints = 20;
  const view = { width: 640, height: 280 };
  const frame = { left: 48, right: 628, top: 24, bottom: 236 };
  const cache = new Map();
  let mode = "desk";
  let timer = null;
  let deskState = null;
  let minutesState = null;
  let pilotState = null;
  let dragging = false;

  const $ = (id) => document.getElementById(id);
  const setText = (id, text) => { $(id).textContent = text; };
  const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const number = (value, digits = 1) => Number.isFinite(value)
    ? value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : "–";
  const whole = (value) => Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "–";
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
    for (const node of document.querySelectorAll("[data-modes]")) node.hidden = node.dataset.modes !== mode;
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

  function precisionPoints(count) {
    return count > 0 ? 100 * z * Math.sqrt(planningShare * (1 - planningShare) / count) : Infinity;
  }

  function renderPilot(values) {
    const result = simulateAt(values, values.seniorMinutesWeekday);
    const reviewsNobody = result.weekdaySlots === 0 && result.weekendSlots === 0;
    const queue = values.rule === "queue";
    const averageAdmissions = values.admissionsPerDay * (5 + 2 * values.weekendAdmissionPercent / 100) / 7;
    const deathsPerDay = averageAdmissions * values.shareStaying48Hours / 100 * prevalence;
    const days = values.pilotDays;
    const target = values.pilotPrecisionPoints;
    const countNeeded = Math.ceil(z * z * planningShare * (1 - planningShare) / (target / 100) ** 2);
    const deathDays = Math.ceil(countNeeded / deathsPerDay);
    const workloadDays = Math.ceil(countNeeded);
    const deaths = days * deathsPerDay;
    const flags = days * result.summary["flags per day"];
    setText("pilot-deaths", whole(deaths));
    setText("pilot-death-precision", reviewsNobody ? "–" : `±${number(precisionPoints(deaths), 0)}`);
    setText("pilot-day-precision", queue ? "–" : `±${number(precisionPoints(days), 0)}`);
    let note;
    if (reviewsNobody) {
      note = `No review slots: nobody would be reviewed, so there is no share of early deaths to measure. `
        + `About ${whole(deaths)} early deaths would occur in ${whole(days)} days.`;
    } else if (queue) {
      note = `In ${whole(days)} days: about ${whole(deaths)} early deaths and ${whole(flags)} flags logged. The daily queue `
        + `never overflows, so only the share of early deaths reached needs measuring: ±${number(precisionPoints(deaths), 0)} `
        + `points now, ±${number(target, 0)} after ${whole(deathDays)} days.`;
    } else {
      note = `In ${whole(days)} days: about ${whole(deaths)} early deaths and ${whole(flags)} flags logged. Days over capacity `
        + `are pinned down to ±${number(precisionPoints(days), 0)} points, but the share of early deaths the list reaches only `
        + `to ±${number(precisionPoints(deaths), 0)}. ±${number(target, 0)} points needs ${whole(workloadDays)} days for `
        + `workload and ${whole(deathDays)} days for deaths.`;
    }
    setText("pilot-note", note);

    const { left, right, top, bottom } = frame;
    const yMax = 40;
    const xScale = niceScale(Math.max(days, reviewsNobody ? workloadDays : deathDays, 120) * 1.15);
    const xMax = xScale.top;
    const x = (d) => left + d / xMax * (right - left);
    const y = (points) => bottom - Math.min(points, yMax) / yMax * (bottom - top);
    const countAt = (points) => z * z * planningShare * (1 - planningShare) / (points / 100) ** 2;
    const path = (rate) => {
      const start = countAt(yMax) / rate;
      return Array.from({ length: 161 }, (_, i) => start + i * (xMax - start) / 160)
        .map((d) => `${x(d)},${y(precisionPoints(d * rate))}`).join(" ");
    };
    const parts = [];
    for (let tick = 0; tick <= yMax; tick += 10) {
      parts.push(line(left, y(tick), right, y(tick), "grid"), text(left - 10, y(tick) + 4, `±${tick}`, "end"));
    }
    for (let tick = 0; tick <= xMax + 1e-9; tick += xScale.step) {
      parts.push(text(x(tick), bottom + 20, String(Math.round(tick)), "middle"));
    }
    parts.push(line(left, bottom, right, bottom, "axis"), line(left, y(target), right, y(target), "ceiling"),
      text(left + 6, y(target) - 6, `±${number(target, 0)} target`, "start"));
    if (!queue) {
      parts.push(`<polyline points="${path(1)}" class="curve secondary"/>`,
        `<circle cx="${x(workloadDays)}" cy="${y(target)}" r="3.5" class="point"/>`,
        text(x(workloadDays), y(target) + 16, `${whole(workloadDays)} d`, "middle", "label"),
        text(right, y(precisionPoints(xMax)) + 16, "Days over capacity", "end"));
    }
    if (!reviewsNobody) {
      const labelLevel = Math.min(target + 14, yMax - 6);
      const labelX = x(countAt(labelLevel) / deathsPerDay) + 8;
      const fits = labelX + 190 <= right;
      parts.push(`<polyline points="${path(deathsPerDay)}" class="curve"/>`,
        `<circle cx="${x(deathDays)}" cy="${y(target)}" r="3.5" class="point"/>`,
        text(x(deathDays), y(target) - 10, `${whole(deathDays)} d`, "middle", "label"),
        text(fits ? labelX : right, y(labelLevel) - 4, "Share of early deaths reached", fits ? "start" : "end", "label"));
    }
    const pilotLabelFits = x(days) + 96 <= right;
    parts.push(line(x(days), top - 8, x(days), bottom, "limit"),
      text(x(days) + (pilotLabelFits ? 8 : -8), top + 12, `${whole(days)}-day pilot`, pilotLabelFits ? "start" : "end", "label"),
      `<g class="guide" id="pilot-guide" visibility="hidden"><line x1="0" y1="${top}" x2="0" y2="${bottom}"/><circle cx="0" cy="0" r="4"/></g>`,
      text(left, 12, "Uncertainty (± percentage points)"), text((left + right) / 2, 274, "Pilot length (days)", "middle"));
    pilotSvg.innerHTML = parts.join("");
    pilotSvg.setAttribute("aria-valuenow", String(days));
    pilotSvg.setAttribute("aria-valuetext", `${whole(days)}-day pilot; about ${whole(deaths)} early deaths`);
    pilotState = { x, y, xMax, days, deathsPerDay, reviewsNobody, queue };
  }

  const renderers = { desk: renderDesk, minutes: renderMinutes, groups: renderGroups, pilot: renderPilot };

  function update() {
    sync();
    const { values, valid } = read();
    results.classList.toggle("is-stale", !valid);
    hideDeskHover();
    hideMinutesHover();
    hidePilotHover();
    if (!valid) {
      deskState = null;
      minutesState = null;
      pilotState = null;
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
  }

  function pilotDayAt(event) {
    const point = toView(pilotSvg, event);
    const raw = (point.x - frame.left) / (frame.right - frame.left) * pilotState.xMax;
    return Math.min(Math.max(Math.round(raw / 5) * 5, 7), 1095);
  }

  function hoverPilot(event) {
    if (!pilotState) return;
    const day = pilotDayAt(event);
    const { x, y, deathsPerDay, reviewsNobody, queue } = pilotState;
    const deaths = day * deathsPerDay;
    const gx = x(day);
    const gy = y(reviewsNobody ? precisionPoints(day) : precisionPoints(deaths));
    const guide = document.getElementById("pilot-guide");
    const [rule, dot] = guide.children;
    rule.setAttribute("x1", gx);
    rule.setAttribute("x2", gx);
    dot.setAttribute("cx", gx);
    dot.setAttribute("cy", gy);
    guide.setAttribute("visibility", "visible");
    const detail = [];
    if (!reviewsNobody) detail.push(`deaths ±${number(precisionPoints(deaths), 0)}`);
    if (!queue) detail.push(`overflow ±${number(precisionPoints(day), 0)}`);
    placeTip(pilotTip, pilotSvg, gx, gy - 6, `<strong>${whole(day)} days</strong> · ${whole(deaths)} early deaths<br>`
      + `${detail.join(" · ")}${day === pilotState.days ? "" : ` · click to set ${whole(day)}-day pilot`}`);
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
