(() => {
  "use strict";

  const data = globalThis.REVIEW_DESK_DATA;
  const sim = globalThis.ReviewDeskSimulator;
  const pool = data.validation;
  const defaults = data.defaults;
  const form = document.getElementById("settings");
  const results = document.getElementById("result-panel");
  const errorMessage = document.getElementById("error-message");
  const modeButtons = [...document.querySelectorAll("[data-mode]")];
  const deskSvg = document.getElementById("desk-chart");
  const minutesSvg = document.getElementById("minutes-chart");
  const deskTip = document.getElementById("desk-tip");
  const minutesTip = document.getElementById("minutes-tip");
  const totalDeaths = pool.died.reduce((sum, value) => sum + value, 0);
  const prevalence = totalDeaths / pool.died.length;
  const smallGroup = 10;
  const z = 1.959963984540054;
  const planningShare = 0.5;
  const maxSweepPoints = 20;
  const view = { width: 640, height: 280 };
  const frame = { left: 48, right: 628, top: 24, bottom: 236 };
  const cache = new Map();
  const validationDeaths = {};
  for (const [name, group] of Object.entries(pool.groups)) {
    validationDeaths[name] = group.labels.map(() => 0);
    group.codes.forEach((code, index) => { validationDeaths[name][code] += pool.died[index]; });
  }
  let mode = "desk";
  let timer = null;
  let deskState = null;
  let minutesState = null;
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
    const problems = [];
    for (const input of form.querySelectorAll('input[type="number"]')) {
      const value = input.valueAsNumber;
      const invalid = !input.closest("[hidden]") && !(value >= Number(input.min) && value <= Number(input.max));
      input.setAttribute("aria-invalid", String(invalid));
      if (invalid) problems.push(`${input.labels[0].textContent.replace(/\s+/g, " ").trim()}: enter ${input.min} to ${input.max}.`);
      values[input.name] = value;
    }
    return { values, problems };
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

  function slotsText(result) {
    return result.weekdaySlots === result.weekendSlots
      ? `${slotCount(result.weekdaySlots, "review slot")} a day`
      : `${slotCount(result.weekdaySlots, "review slot")} on weekdays, ${result.weekendSlots} on weekends`;
  }

  function ruleText(values, result) {
    if (values.rule === "queue") return "highest scores first";
    if (values.rule === "threshold") return `threshold ${percent(result.cutoff, 1)} risk; flags beyond the slots go to usual care`;
    if (result.cutoff === -Infinity) return "enough slots to flag everyone";
    if (result.cutoff === Infinity) return "no slots, so nobody is flagged";
    return `cut-off ${percent(result.cutoff, 2)} risk; flags beyond the slots go to usual care`;
  }

  function renderDesk(values) {
    const result = simulateAt(values, values.seniorMinutesWeekday);
    const s = result.summary;
    setText("desk-over", share(s["days with more flags than slots"]));
    setText("desk-found", number(found(result)));
    setText("desk-unnecessary", whole(s["unnecessary reviews per 1,000 stays"]));
    setText("desk-note", `${slotsText(result)} · ${ruleText(values, result)}. Drag the dashed line to change the slots.`);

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
      text(limit + 10, top - 4, slotCount(result.weekdaySlots, "slot"), "start", "label"),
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
    const cells = (a, b, few) => {
      const change = b - a;
      return `<td>${share(a)}</td><td>${share(b)}</td>`
        + `<td${!few && change < -0.005 ? ' class="drop"' : ""}>${Number.isFinite(change) ? `${signed(100 * change, 0)} pts` : "–"}</td>`;
    };
    const key = "share of deaths reviewed within 24 h";
    const rows = [`<tr class="total"><th scope="row">All patients</th>${cells(now.summary[key], then.summary[key], false)}</tr>`];
    let grouping = null;
    now.byGroup.forEach((row, i) => {
      if (row.grouping !== grouping) {
        grouping = row.grouping;
        rows.push(`<tr class="section"><th colspan="4" scope="colgroup">${escapeHtml(grouping)}</th></tr>`);
      }
      const few = validationDeaths[row.grouping][pool.groups[row.grouping].labels.indexOf(row.group)] < smallGroup;
      rows.push(`<tr${few ? ' class="few"' : ""}><th scope="row">${escapeHtml(row.group)}${few ? "*" : ""}</th>${cells(row.share, then.byGroup[i].share, few)}</tr>`);
    });
    $("groups-rows").innerHTML = rows.join("");
  }

  function renderPilot(values) {
    const reviewsNobody = slotsFor(values, values.seniorMinutesWeekday) === 0 && slotsFor(values, values.seniorMinutesWeekend) === 0;
    const averageAdmissions = values.admissionsPerDay * (5 + 2 * values.weekendAdmissionPercent / 100) / 7;
    const eligiblePerDay = averageAdmissions * values.shareStaying48Hours / 100;
    const deathsPerDay = eligiblePerDay * prevalence;
    const halfWidth = values.pilotPrecisionPoints / 100;
    const deathsNeeded = reviewsNobody ? 0 : Math.ceil(z * z * planningShare * (1 - planningShare) / (halfWidth * halfWidth));
    const targetDays = Math.ceil(values.pilotTargetDeaths / deathsPerDay);
    const precisionDays = Math.ceil(deathsNeeded / deathsPerDay);
    const pilotDays = Math.max(targetDays, precisionDays);
    setText("pilot-days", `${whole(pilotDays)} days`);
    setText("pilot-deaths", whole(pilotDays * deathsPerDay));
    setText("pilot-note", reviewsNobody
      ? `${whole(targetDays)} days to see ${whole(values.pilotTargetDeaths)} early deaths. This schedule has no review slots, `
        + "so nobody is reviewed and there is no share to estimate."
      : `Longer of ${whole(targetDays)} days to see ${whole(values.pilotTargetDeaths)} early deaths and ${whole(precisionDays)} days `
        + `to measure the share reviewed to ±${number(values.pilotPrecisionPoints, 0)} points (${whole(deathsNeeded)} deaths, `
        + `sized for a 50% share, the hardest case). Assumes ${number(eligiblePerDay)} eligible stays a day.`);
  }

  const renderers = { desk: renderDesk, minutes: renderMinutes, groups: renderGroups, pilot: renderPilot };

  function update() {
    sync();
    const { values, problems } = read();
    errorMessage.hidden = problems.length === 0;
    errorMessage.textContent = problems.join(" ");
    results.classList.toggle("is-stale", problems.length > 0);
    hideDeskHover();
    hideMinutesHover();
    if (problems.length) {
      deskState = null;
      minutesState = null;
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
      : `${signed(row.value - minutesState.currentValue)} vs now · click to use`;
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

  setText("caveat", `Projection from ${whole(pool.risk.length)} validation stays (${totalDeaths} early deaths) over `
    + `${whole(defaults.days)} simulated days. Not clinically validated.`);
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
