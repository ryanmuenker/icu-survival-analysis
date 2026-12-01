(() => {
  "use strict";

  const data = globalThis.REVIEW_DESK_DATA;
  const sim = globalThis.ReviewDeskSimulator;
  const pool = data.validation;
  const defaults = data.defaults;
  const form = document.getElementById("settings");
  const panel = document.getElementById("result-panel");
  const errorMessage = document.getElementById("error-message");
  const modeButtons = [...document.querySelectorAll("[data-mode]")];
  const totalDeaths = pool.died.reduce((sum, value) => sum + value, 0);
  const prevalence = totalDeaths / pool.died.length;
  const smallGroup = 10;
  const z = 1.959963984540054;
  const titles = {
    desk: "Ten simulated years",
    minutes: "What the next 15 minutes buy",
    groups: "Who loses when the budget shrinks",
    pilot: "Silent pilot length",
  };
  const ruleHelp = {
    capacity: "One cut-off sized to fill the slots on average. Overflow goes to usual care.",
    threshold: "Flag everyone above a set risk. Overflow goes to usual care.",
    queue: "Review the highest scores each day until the slots run out.",
  };
  const validationDeaths = {};
  for (const [name, group] of Object.entries(pool.groups)) {
    validationDeaths[name] = group.labels.map(() => 0);
    group.codes.forEach((code, index) => { validationDeaths[name][code] += pool.died[index]; });
  }
  let mode = "desk";
  let timer = null;

  const $ = (id) => document.getElementById(id);
  const setText = (id, text) => { $(id).textContent = text; };
  const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const number = (value, digits = 1) => Number.isFinite(value)
    ? value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : "–";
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

  function fill() {
    for (const [name, value] of Object.entries(defaults)) {
      const element = form.elements.namedItem(name);
      if (element) element.value = value;
    }
  }

  function sync() {
    for (const node of document.querySelectorAll("[data-modes]")) node.hidden = node.dataset.modes !== mode;
    for (const button of modeButtons) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    const rule = form.elements.namedItem("rule").value;
    $("threshold-field").hidden = rule !== "threshold";
    setText("rule-help", ruleHelp[rule]);
    setText("results-heading", titles[mode]);
  }

  function read() {
    const values = { rule: form.elements.namedItem("rule").value };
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

  function capacityPer100(values, weekdayMinutes, weekendMinutes) {
    const slots = (minutes) => Math.floor(minutes / values.minutesPerReview);
    const factor = values.weekendAdmissionPercent / 100;
    const averageSlots = (5 * slots(weekdayMinutes) + 2 * slots(weekendMinutes)) / 7;
    const averageAdmissions = values.admissionsPerDay * (5 + 2 * factor) / 7;
    return Math.floor(100 * averageSlots / averageAdmissions);
  }

  function runner(values) {
    const cache = new Map();
    return (weekdayMinutes) => {
      if (cache.has(weekdayMinutes)) return cache.get(weekdayMinutes);
      const weekendMinutes = Math.max(0, values.seniorMinutesWeekend + weekdayMinutes - values.seniorMinutesWeekday);
      const capacity = capacityPer100(values, weekdayMinutes, weekendMinutes);
      let rule = "threshold";
      let cutoff = values.thresholdPercent / 100;
      if (values.rule === "capacity") cutoff = sim.capacityCutoff(data.trainingRisk, capacity);
      if (values.rule === "queue") {
        rule = "top-k";
        cutoff = null;
      }
      const result = {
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
        capacity,
        cutoff,
      };
      cache.set(weekdayMinutes, result);
      return result;
    };
  }

  function ruleText(values, result) {
    if (values.rule === "queue") return `top ${result.weekdaySlots} each weekday, ${result.weekendSlots} each weekend day`;
    if (values.rule === "threshold") return `flag at ${percent(result.cutoff, 1)} risk or more`;
    if (result.cutoff === -Infinity) return "enough slots to flag everyone";
    if (result.cutoff === Infinity) return "no slots, so nobody is flagged";
    return `capacity ${result.capacity} per 100 admissions, cut-off ${percent(result.cutoff, 2)} risk`;
  }
  function status(title, detail, ok) {
    $("status").classList.toggle("is-infeasible", !ok);
    setText("status-title", title);
    setText("status-detail", detail);
  }

  function niceScale(max) {
    if (!(max > 0)) return { step: 1, top: 1 };
    const raw = max / 5;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw);
    return { step, top: Math.ceil(max / step - 1e-9) * step };
  }

  function text(x, y, content, anchor = "start") {
    return `<text x="${x}" y="${y}" text-anchor="${anchor}">${escapeHtml(content)}</text>`;
  }

  function line(x1, y1, x2, y2, className) {
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${className}"/>`;
  }

  const frame = { left: 64, right: 610, top: 30, bottom: 252 };

  function renderDesk(values, at) {
    const result = at(values.seniorMinutesWeekday);
    const s = result.summary;
    const over = s["days with more flags than slots"];
    status(over > 0 ? `More flags than slots on ${share(over)} of days` : "Fits the slots every day",
      `${result.weekdaySlots} slots on weekdays, ${result.weekendSlots} on weekends · ${ruleText(values, result)} · `
        + `${share(s["flags not reviewed within 24 h"])} of flags not reviewed within 24 h.`,
      over === 0);
    setText("desk-reviews", number(s["reviews per day"]));
    setText("desk-minutes", number(s["senior minutes used per day"], 0));
    setText("desk-over", share(over));
    setText("desk-found", `${number(found(result))} per 1,000`);
    setText("desk-missed", `${number(s["deaths without an extra review per 1,000 stays"])} per 1,000`);
    setText("desk-unnecessary", `${number(s["unnecessary reviews per 1,000 stays"], 0)} per 1,000`);
    setText("desk-unreviewed", share(s["flags not reviewed within 24 h"]));
    setText("desk-share", share(s["share of deaths reviewed within 24 h"]));
    setText("desk-benefit", number(s["net benefit of reviews"], 4));
    setText("desk-everyone", number(s["net benefit of reviewing everyone"], 4));
    renderHistogram(result);
  }

  function renderHistogram(result) {
    const { left, right, top, bottom } = frame;
    const counts = [];
    for (const flags of result.flagsPerDay) counts[flags] = (counts[flags] || 0) + 1;
    const columns = Math.max(counts.length, result.weekdaySlots + 2);
    const days = result.flagsPerDay.length;
    const bars = Array.from({ length: columns }, (_, k) => (counts[k] || 0) / days);
    const scale = niceScale(Math.max(...bars));
    const step = (right - left) / columns;
    const y = (fraction) => bottom - fraction / scale.top * (bottom - top);
    const limit = left + (result.weekdaySlots + 1) * step;
    const labelEvery = Math.ceil(columns / 16);
    const parts = [`<rect x="${limit}" y="${top}" width="${right - limit}" height="${bottom - top}" class="chart-over-capacity"/>`];
    for (let tick = 0; tick <= scale.top + 1e-9; tick += scale.step) {
      parts.push(line(left, y(tick), right, y(tick), "chart-grid"), text(left - 10, y(tick) + 4, percent(tick), "end"));
    }
    bars.forEach((fraction, k) => {
      const height = bottom - y(fraction);
      parts.push(`<rect x="${left + k * step + 1}" y="${bottom - height}" width="${Math.max(step - 2, 1)}" height="${height}" `
        + `class="chart-bar${k > result.weekdaySlots ? " is-over" : ""}"><title>${k} flags: ${percent(fraction, 1)} of days</title></rect>`);
      if (k % labelEvery === 0) parts.push(text(left + (k + 0.5) * step, bottom + 22, String(k), "middle"));
    });
    parts.push(line(left, top, left, bottom, "chart-axis"), line(left, bottom, right, bottom, "chart-axis"),
      line(limit, top, limit, bottom, "chart-capacity"), text(left, 16, "Share of days"),
      text((left + right) / 2, 290, "Flags on a day", "middle"));
    $("desk-chart").innerHTML = parts.join("");
    const overDays = bars.reduce((sum, fraction, k) => sum + (k > result.weekdaySlots ? fraction : 0), 0);
    setText("desk-chart-description", `${result.weekdaySlots} weekday slots. ${percent(overDays, 1)} of simulated days have more flags than weekday slots.`);
  }

  function renderMinutes(values, at) {
    const current = values.seniorMinutesWeekday;
    const end = Math.max(180, current + 60);
    const points = new Set([current, current + 15]);
    for (let minutes = 0; minutes <= end; minutes += 15) points.add(minutes);
    const rows = [...points].sort((a, b) => a - b).map((minutes) => ({ minutes, result: at(minutes) }));
    const now = at(current);
    const next = at(current + 15);
    const before = current >= 15 ? at(current - 15) : null;
    const gain = found(next) - found(now);
    const cost = gain > 0 ? (reviews(next) - reviews(now)) / gain : NaN;
    const lastGain = before ? found(now) - found(before) : NaN;
    status(gain > 0 ? `The next 15 minutes add ${number(gain)} early deaths reviewed per 1,000` : "The next 15 minutes add no early deaths reviewed",
      `${current} → ${current + 15} weekday minutes: ${now.weekdaySlots} → ${next.weekdaySlots} weekday slots`
        + `${Number.isFinite(cost) ? `, ${number(cost)} extra reviews per extra death found` : ""}. Weekend minutes move by the same amount.`,
      gain > 0);
    setText("minutes-gain", signed(gain));
    setText("minutes-cost", number(cost));
    setText("minutes-last", signed(lastGain));
    renderMinutesChart(rows, current, now.summary["deaths per 1,000 stays"]);
    $("minutes-rows").innerHTML = rows.map((row, i) => {
      const s = row.result.summary;
      const previous = i ? rows[i - 1].result : null;
      const change = previous ? found(row.result) - found(previous) : NaN;
      const perDeath = change > 0 ? (reviews(row.result) - reviews(previous)) / change : NaN;
      const cells = [number(s["review slots per day"]), number(s["reviews per day"]), share(s["days with more flags than slots"]),
        number(found(row.result)), signed(change), number(perDeath), number(s["net benefit of reviews"], 4)];
      return `<tr${row.minutes === current ? ' class="selected-row"' : ""}><th scope="row">${row.minutes}</th>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
    }).join("");
  }

  function renderMinutesChart(rows, current, total) {
    const { left, right, top, bottom } = frame;
    const maxX = rows[rows.length - 1].minutes;
    const scale = niceScale(Math.max(total, ...rows.map((row) => found(row.result))));
    const x = (minutes) => left + minutes / maxX * (right - left);
    const y = (value) => bottom - value / scale.top * (bottom - top);
    const parts = [];
    for (let tick = 0; tick <= scale.top + 1e-9; tick += scale.step) {
      parts.push(line(left, y(tick), right, y(tick), "chart-grid"), text(left - 10, y(tick) + 4, number(tick, 0), "end"));
    }
    const xStep = maxX <= 240 ? 30 : 60;
    for (let tick = 0; tick <= maxX; tick += xStep) {
      parts.push(line(x(tick), bottom, x(tick), bottom + 5, "chart-axis"), text(x(tick), bottom + 22, String(tick), "middle"));
    }
    parts.push(line(left, top, left, bottom, "chart-axis"), line(left, bottom, right, bottom, "chart-axis"),
      line(left, y(total), right, y(total), "chart-target"),
      `<polyline points="${rows.map((row) => `${x(row.minutes)},${y(found(row.result))}`).join(" ")}" class="chart-curve"/>`);
    for (const row of rows) {
      const selected = row.minutes === current;
      parts.push(`<circle cx="${x(row.minutes)}" cy="${y(found(row.result))}" r="${selected ? 6 : 3}" class="${selected ? "chart-selected" : "chart-point"}">`
        + `<title>${row.minutes} min: ${number(found(row.result))} per 1,000</title></circle>`);
    }
    parts.push(text(left, 16, "Early deaths reviewed per 1,000"), text((left + right) / 2, 290, "Protected weekday minutes", "middle"));
    $("minutes-chart").innerHTML = parts.join("");
    const selected = rows.find((row) => row.minutes === current);
    setText("minutes-chart-description", `At ${current} weekday minutes, ${number(found(selected.result))} of ${number(total)} early deaths per 1,000 stays are reviewed within 24 hours.`);
  }

  function renderGroups(values, at) {
    const now = at(values.seniorMinutesWeekday);
    const then = at(values.comparisonMinutes);
    const rows = now.byGroup.map((row, i) => {
      const deaths = validationDeaths[row.grouping][pool.groups[row.grouping].labels.indexOf(row.group)];
      return { ...row, other: then.byGroup[i].share, deaths, small: deaths < smallGroup, change: then.byGroup[i].share - row.share };
    });
    const judged = rows.filter((row) => !row.small && Number.isFinite(row.change));
    const worst = judged.reduce((a, b) => (b.change < a.change ? b : a), judged[0]);
    const nowLabel = `${values.seniorMinutesWeekday} min`;
    const thenLabel = `${values.comparisonMinutes} min`;
    if (worst && worst.change < 0) {
      status(`${worst.group} loses most: ${share(worst.share)} → ${share(worst.other)} of early deaths reviewed`,
        `${nowLabel} vs ${thenLabel} on weekdays. Grey rows have fewer than ${smallGroup} validation deaths and are too few to judge.`, false);
    } else {
      status(`No group loses at ${thenLabel}`, `${nowLabel} vs ${thenLabel} on weekdays. Grey rows have fewer than ${smallGroup} validation deaths and are too few to judge.`, true);
    }
    setText("groups-now-label", `Early deaths reviewed at ${nowLabel}`);
    setText("groups-then-label", `At ${thenLabel}`);
    setText("groups-now", share(now.summary["share of deaths reviewed within 24 h"]));
    setText("groups-then", share(then.summary["share of deaths reviewed within 24 h"]));
    setText("groups-now-head", `At ${nowLabel}`);
    setText("groups-then-head", `At ${thenLabel}`);
    $("groups-rows").innerHTML = rows.map((row) => `<tr${row.small ? ' class="muted-row"' : ""}>`
      + `<th scope="row"><span class="row-group">${escapeHtml(row.grouping)}</span>${escapeHtml(row.group)}</th>`
      + `<td>${row.deaths}${row.small ? " · too few" : ""}</td><td>${share(row.share)}</td><td>${share(row.other)}</td>`
      + `<td${!row.small && row.change < -0.005 ? ' class="is-drop"' : ""}>${Number.isFinite(row.change) ? `${signed(100 * row.change, 0)} pts` : "–"}</td></tr>`).join("");
  }

  function renderPilot(values, at) {
    const result = at(values.seniorMinutesWeekday);
    const s = result.summary;
    const averageAdmissions = values.admissionsPerDay * (5 + 2 * values.weekendAdmissionPercent / 100) / 7;
    const eligiblePerDay = averageAdmissions * values.shareStaying48Hours / 100;
    const deathsPerDay = eligiblePerDay * prevalence;
    const p = s["share of deaths reviewed within 24 h"];
    const halfWidth = values.pilotPrecisionPoints / 100;
    const deathsNeeded = Number.isFinite(p) ? Math.ceil(z * z * p * (1 - p) / (halfWidth * halfWidth)) : NaN;
    const targetDays = Math.ceil(values.pilotTargetDeaths / deathsPerDay);
    const precisionDays = Number.isFinite(deathsNeeded) ? Math.ceil(deathsNeeded / deathsPerDay) : NaN;
    const pilotDays = Math.max(targetDays, Number.isFinite(precisionDays) ? precisionDays : 0);
    const months = number(pilotDays / 30.44, 1);
    status(`Run the silent pilot for ${pilotDays.toLocaleString("en-US")} days (about ${months} months)`,
      `The longer of ${targetDays.toLocaleString("en-US")} days to see ${values.pilotTargetDeaths} early deaths and `
        + `${Number.isFinite(precisionDays) ? precisionDays.toLocaleString("en-US") : "–"} days to measure the share reviewed to ±${values.pilotPrecisionPoints} points.`,
      pilotDays <= 365);
    setText("pilot-days", `${pilotDays.toLocaleString("en-US")} days`);
    setText("pilot-deaths", number(pilotDays * deathsPerDay, 0));
    setText("pilot-eligible", `${number(eligiblePerDay)} of ${number(averageAdmissions)}`);
    setText("pilot-rate", number(deathsPerDay, 2));
    setText("pilot-target-label", `Days to see ${values.pilotTargetDeaths} early deaths`);
    setText("pilot-target-days", targetDays.toLocaleString("en-US"));
    setText("pilot-precision-label", `Days for ±${values.pilotPrecisionPoints} points`);
    setText("pilot-precision-days", Number.isFinite(precisionDays) ? precisionDays.toLocaleString("en-US") : "–");
    setText("pilot-share", share(p));
    setText("pilot-needed", Number.isFinite(deathsNeeded) ? deathsNeeded.toLocaleString("en-US") : "–");
    setText("pilot-over", Math.round(pilotDays * s["days with more flags than slots"]).toLocaleString("en-US"));
  }

  const renderers = { desk: renderDesk, minutes: renderMinutes, groups: renderGroups, pilot: renderPilot };

  function update() {
    sync();
    const { values, problems } = read();
    errorMessage.hidden = problems.length === 0;
    errorMessage.textContent = problems.join(" ");
    panel.classList.toggle("is-stale", problems.length > 0);
    if (problems.length) return;
    setText("tradeoff-help", `= ${percent(1 / (1 + values.unnecessaryReviewsPerDeath), 1)} risk threshold for net benefit. Notebook: 19 (5%).`);
    renderers[mode](values, runner(values));
  }

  setText("reference", `Validation · ${pool.risk.length.toLocaleString("en-US")} eligible stays · ${totalDeaths} early deaths (${percent(prevalence, 1)}) · `
    + `${data.provenance.model.split(":")[0]}, day ${data.provenance.horizonDays} · ${defaults.days.toLocaleString("en-US")} simulated days, seed ${defaults.seed}`);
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
