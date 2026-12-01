(function () {
  const data = globalThis.REVIEW_DESK_DATA;
  const sim = globalThis.ReviewDeskSimulator;
  const pool = data.validation;
  const defaults = data.defaults;
  const prevalence = pool.died.reduce((sum, value) => sum + value, 0) / pool.died.length;
  const forms = ["settings", "comparison-form", "pilot-form"].map((id) => document.getElementById(id));
  const $ = (id) => document.getElementById(id);

  const number = (value, digits = 1) => Number.isFinite(value)
    ? value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : "–";
  const percent = (value, digits = 0) => Number.isFinite(value) ? `${number(100 * value, digits)}%` : "–";
  const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function fill() {
    for (const form of forms) {
      for (const element of form.elements) {
        if (!(element.name in defaults)) continue;
        if (element.type === "radio") element.checked = element.value === defaults[element.name];
        else element.value = defaults[element.name];
      }
    }
  }

  function field(name) {
    for (const form of forms) {
      const element = form.elements[name];
      if (element) return element;
    }
    return null;
  }

  function read() {
    const values = {};
    const problems = [];
    for (const name of Object.keys(defaults)) {
      const element = field(name);
      if (!element) continue;
      if (name === "rule") {
        values.rule = element.value;
        continue;
      }
      const input = element;
      const value = Number(input.value);
      const min = Number(input.min);
      const max = Number(input.max);
      if (input.value === "" || !Number.isFinite(value) || value < min || value > max) {
        problems.push(`${input.closest("label").textContent.trim().replace(/\s+/g, " ")}: enter a number from ${min} to ${max}.`);
      }
      values[name] = value;
    }
    return { values, problems };
  }

  function slots(minutes, minutesPerReview) {
    return Math.floor(minutes / minutesPerReview);
  }

  function capacityPer100(values, weekdayMinutes, weekendMinutes) {
    const factor = values.weekendAdmissionPercent / 100;
    const averageSlots = (5 * slots(weekdayMinutes, values.minutesPerReview) + 2 * slots(weekendMinutes, values.minutesPerReview)) / 7;
    const averageAdmissions = values.admissionsPerDay * (5 + 2 * factor) / 7;
    return Math.floor(100 * averageSlots / averageAdmissions);
  }

  function run(values, weekdayMinutes) {
    const weekendMinutes = Math.max(0, values.seniorMinutesWeekend + (weekdayMinutes - values.seniorMinutesWeekday));
    const capacity = capacityPer100(values, weekdayMinutes, weekendMinutes);
    let rule = "threshold";
    let cutoff = values.thresholdPercent / 100;
    if (values.rule === "capacity") cutoff = sim.capacityCutoff(data.trainingRisk, capacity);
    if (values.rule === "queue") {
      rule = "top-k";
      cutoff = null;
    }
    const result = sim.simulate(pool, {
      rule, cutoff,
      admissionsPerDay: values.admissionsPerDay,
      minutesPerReview: values.minutesPerReview,
      seniorMinutesWeekday: weekdayMinutes,
      seniorMinutesWeekend: weekendMinutes,
      weekendAdmissionFactor: values.weekendAdmissionPercent / 100,
      tradeoff: 1 / (1 + values.unnecessaryReviewsPerDeath),
      days: defaults.days,
      seed: defaults.seed,
    });
    return { ...result, capacity, cutoff, weekdayMinutes, weekendMinutes };
  }

  function card(label, value, note, tone) {
    return `<div class="kpi${tone ? ` ${tone}` : ""}"><p class="kpi-label">${escapeHtml(label)}</p>
      <p class="kpi-value">${value}</p>${note ? `<p class="kpi-note">${escapeHtml(note)}</p>` : ""}</div>`;
  }

  function reviewsPer1000(summary) {
    return summary["unnecessary reviews per 1,000 stays"] + summary["deaths reviewed within 24 h per 1,000 stays"];
  }

  function renderDerived(values, current) {
    const tradeoff = 1 / (1 + values.unnecessaryReviewsPerDeath);
    $("tradeoff-note").textContent = `That is a ${percent(tradeoff, 1)} trade-off for net benefit. The notebook uses 5%, i.e. 19 unnecessary reviews (Vickers et al., 2016).`;
    const parts = [`${current.weekdaySlots} review slots on a weekday and ${current.weekendSlots} on a weekend day`];
    if (values.rule === "capacity") {
      const cutoffText = current.cutoff === -Infinity ? "there are enough slots to flag everyone"
        : current.cutoff === Infinity ? "there are no slots, so nobody is flagged"
        : `the cut-off is a predicted risk of ${percent(current.cutoff, 2)}`;
      parts.push(`capacity ${current.capacity} reviews per 100 admissions on average, so ${cutoffText}`);
    } else if (values.rule === "threshold") {
      parts.push(`flag every admission at or above ${percent(current.cutoff, 1)} predicted risk`);
    } else {
      parts.push("review the highest scores each day until the slots run out");
    }
    $("derived").textContent = `${parts.join("; ")}.`;
  }

  function renderDesk(current) {
    const s = current.summary;
    const over = s["days with more flags than slots"];
    const unreviewed = s["flags not reviewed within 24 h"];
    const benefit = s["net benefit of reviews"];
    const everyone = s["net benefit of reviewing everyone"];
    $("kpis").innerHTML = [
      card("Flags a day", number(s["flags per day"]), `against ${number(s["review slots per day"])} slots on average`),
      card("Reviews a day", number(s["reviews per day"]), `${number(s["senior minutes used per day"], 0)} senior minutes used`),
      card("Days with more flags than slots", percent(over), "these days overflow to usual care", over > 0.1 ? "warn" : ""),
      card("Flags not reviewed within 24 h", percent(unreviewed), "counted as missed by this list", unreviewed > 0.1 ? "warn" : ""),
      card("Early deaths reviewed within 24 h", `${number(s["deaths reviewed within 24 h per 1,000 stays"])} per 1,000`,
        `${percent(s["share of deaths reviewed within 24 h"])} of ${number(s["deaths per 1,000 stays"])} early deaths`),
      card("Unnecessary reviews", `${number(s["unnecessary reviews per 1,000 stays"], 0)} per 1,000`, "flagged patients who did not die by day 7"),
      card("Net benefit of the reviews", number(benefit, 4), `reviewing everyone: ${number(everyone, 4)}; no one: 0`,
        benefit > Math.max(everyone, 0) ? "good" : "warn"),
    ].join("");
    renderHistogram(current);
  }

  function renderHistogram(current) {
    const counts = [];
    for (const flags of current.flagsPerDay) counts[flags] = (counts[flags] || 0) + 1;
    const maxFlags = Math.max(counts.length - 1, current.weekdaySlots + 1);
    const bars = Array.from({ length: maxFlags + 1 }, (_, k) => counts[k] || 0);
    const width = 720;
    const height = 240;
    const left = 48;
    const bottom = 36;
    const top = 16;
    const plotWidth = width - left - 16;
    const plotHeight = height - top - bottom;
    const tallest = Math.max(...bars, 1);
    const step = plotWidth / bars.length;
    const days = current.flagsPerDay.length;
    const rects = bars.map((count, k) => {
      const h = plotHeight * count / tallest;
      const over = k > current.weekdaySlots;
      return `<rect x="${left + k * step + 2}" y="${top + plotHeight - h}" width="${Math.max(step - 4, 1)}" height="${h}"
        class="${over ? "bar over" : "bar"}"><title>${k} flags: ${count} days (${percent(count / days, 1)})</title></rect>`;
    }).join("");
    const labels = bars.map((_, k) => (bars.length <= 25 || k % 2 === 0)
      ? `<text x="${left + k * step + step / 2}" y="${height - bottom + 16}" class="tick" text-anchor="middle">${k}</text>` : "").join("");
    const slotX = left + (current.weekdaySlots + 1) * step;
    $("histogram").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="histogram-caption">
      <line x1="${left}" y1="${top + plotHeight}" x2="${width - 16}" y2="${top + plotHeight}" class="axis"/>
      ${rects}${labels}
      <line x1="${slotX}" y1="${top}" x2="${slotX}" y2="${top + plotHeight}" class="limit"/>
      <text x="${slotX + 6}" y="${top + 12}" class="limit-label">weekday slots: ${current.weekdaySlots}</text>
      <text x="${left + plotWidth / 2}" y="${height - 4}" class="axis-label" text-anchor="middle">Flags on a day</text>
      <text x="14" y="${top + plotHeight / 2}" class="axis-label" text-anchor="middle" transform="rotate(-90 14 ${top + plotHeight / 2})">Days</text>
    </svg>`;
    const overDays = bars.reduce((sum, count, k) => sum + (k > current.weekdaySlots ? count : 0), 0);
    $("histogram-caption").textContent = `Days by number of flags. Bars to the right of the line (${percent(overDays / days)} of days) have more flags than weekday slots.`;
  }

  function sweep(values) {
    const end = Math.max(180, values.seniorMinutesWeekday + 60);
    const points = [];
    for (let minutes = 0; minutes <= end; minutes += 15) points.push(minutes);
    if (!points.includes(values.seniorMinutesWeekday)) points.push(values.seniorMinutesWeekday);
    points.sort((a, b) => a - b);
    return points.map((minutes) => ({ minutes, result: run(values, minutes) }));
  }

  function renderMinutes(values, rows) {
    const width = 720;
    const height = 260;
    const left = 56;
    const bottom = 40;
    const top = 16;
    const right = 16;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const xs = rows.map((row) => row.minutes);
    const reviewed = rows.map((row) => row.result.summary["deaths reviewed within 24 h per 1,000 stays"]);
    const total = rows[0].result.summary["deaths per 1,000 stays"];
    const maxX = Math.max(...xs);
    const maxY = Math.max(total, ...reviewed) * 1.05;
    const x = (value) => left + plotWidth * value / maxX;
    const y = (value) => top + plotHeight * (1 - value / maxY);
    const path = rows.map((row, i) => `${i ? "L" : "M"}${x(row.minutes).toFixed(1)},${y(reviewed[i]).toFixed(1)}`).join(" ");
    const current = rows.find((row) => row.minutes === values.seniorMinutesWeekday);
    const ticks = xs.filter((value) => value % 30 === 0).map((value) =>
      `<text x="${x(value)}" y="${height - bottom + 16}" class="tick" text-anchor="middle">${value}</text>`).join("");
    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((share) => {
      const value = maxY * share;
      return `<text x="${left - 8}" y="${y(value) + 4}" class="tick" text-anchor="end">${number(value, 0)}</text>
        <line x1="${left}" y1="${y(value)}" x2="${width - right}" y2="${y(value)}" class="grid"/>`;
    }).join("");
    $("minutes-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="minutes-caption">
      ${yTicks}
      <line x1="${left}" y1="${y(total)}" x2="${width - right}" y2="${y(total)}" class="limit"/>
      <text x="${width - right}" y="${y(total) - 6}" class="limit-label" text-anchor="end">all early deaths: ${number(total)}</text>
      <path d="${path}" class="line"/>
      ${rows.map((row, i) => `<circle cx="${x(row.minutes)}" cy="${y(reviewed[i])}" r="${row === current ? 6 : 3.5}" class="${row === current ? "dot current" : "dot"}"><title>${row.minutes} min: ${number(reviewed[i])} per 1,000</title></circle>`).join("")}
      ${ticks}
      <text x="${left + plotWidth / 2}" y="${height - 4}" class="axis-label" text-anchor="middle">Protected senior minutes on a weekday</text>
      <text x="16" y="${top + plotHeight / 2}" class="axis-label" text-anchor="middle" transform="rotate(-90 16 ${top + plotHeight / 2})">Early deaths reviewed per 1,000</text>
    </svg>`;
    $("minutes-caption").textContent = `Early deaths reviewed within 24 hours per 1,000 stays as protected time changes. The large dot is your current setting (${values.seniorMinutesWeekday} minutes).`;
    const header = ["Weekday minutes", "Slots a day", "Reviews a day", "Days over slots", "Deaths reviewed per 1,000",
      "Extra deaths per 1,000", "Extra reviews per extra death", "Net benefit"];
    const body = rows.map((row, i) => {
      const s = row.result.summary;
      const previous = i ? rows[i - 1].result.summary : null;
      const gain = previous ? s["deaths reviewed within 24 h per 1,000 stays"] - previous["deaths reviewed within 24 h per 1,000 stays"] : NaN;
      const extraReviews = previous ? reviewsPer1000(s) - reviewsPer1000(previous) : NaN;
      const perDeath = gain > 0 ? extraReviews / gain : NaN;
      const cells = [row.minutes, number(s["review slots per day"]), number(s["reviews per day"]), percent(s["days with more flags than slots"]),
        number(s["deaths reviewed within 24 h per 1,000 stays"]), previous ? number(gain) : "–", Number.isFinite(perDeath) ? number(perDeath) : "–",
        number(s["net benefit of reviews"], 4)];
      return `<tr${row === current ? ' class="current"' : ""}>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
    }).join("");
    $("minutes-table").innerHTML = `<caption>Each row adds senior time to the row above it.</caption>
      <thead><tr>${header.map((cell) => `<th scope="col">${cell}</th>`).join("")}</tr></thead><tbody>${body}</tbody>`;
  }

  function renderWho(values, current) {
    const comparison = run(values, values.comparisonMinutes);
    const poolDeaths = {};
    for (const [name, group] of Object.entries(pool.groups)) {
      poolDeaths[name] = group.labels.map(() => 0);
      group.codes.forEach((code, index) => { poolDeaths[name][code] += pool.died[index]; });
    }
    const rows = current.byGroup.map((row, i) => {
      const other = comparison.byGroup[i];
      const deaths = poolDeaths[row.grouping][pool.groups[row.grouping].labels.indexOf(row.group)];
      const small = deaths < 10;
      const change = other.share - row.share;
      return `<tr${small ? ' class="muted"' : ""}><th scope="row">${escapeHtml(row.grouping)}</th><td>${escapeHtml(row.group)}</td>
        <td>${deaths}${small ? " · too few to judge" : ""}</td><td>${percent(row.share)}</td><td>${percent(other.share)}</td>
        <td class="${change < -0.05 ? "drop" : ""}">${Number.isFinite(change) ? `${change > 0 ? "+" : ""}${number(100 * change, 0)} pts` : "–"}</td></tr>`;
    }).join("");
    $("who-table").innerHTML = `<caption>Share of each group's early deaths reviewed within 24 hours.</caption>
      <thead><tr><th scope="col">Grouping</th><th scope="col">Group</th><th scope="col">Deaths among validation stays</th>
      <th scope="col">At ${values.seniorMinutesWeekday} min</th><th scope="col">At ${values.comparisonMinutes} min</th>
      <th scope="col">Change</th></tr></thead><tbody>${rows}</tbody>`;
  }

  function renderPilot(values, current) {
    const s = current.summary;
    const averageAdmissions = values.admissionsPerDay * (5 + 2 * values.weekendAdmissionPercent / 100) / 7;
    const eligiblePerDay = averageAdmissions * values.shareStaying48Hours / 100;
    const deathsPerDay = eligiblePerDay * prevalence;
    const p = s["share of deaths reviewed within 24 h"];
    const h = values.pilotPrecisionPoints / 100;
    const deathsForPrecision = Number.isFinite(p) ? Math.ceil(1.959963984540054 ** 2 * p * (1 - p) / (h * h)) : NaN;
    const daysForTarget = Math.ceil(values.pilotTargetDeaths / deathsPerDay);
    const daysForPrecision = Math.ceil(deathsForPrecision / deathsPerDay);
    const pilotDays = Math.max(daysForTarget, Number.isFinite(daysForPrecision) ? daysForPrecision : 0);
    const months = (days) => `${number(days / 30.44, 1)} months`;
    $("pilot").innerHTML = [
      card("Eligible stays a day", number(eligiblePerDay), `of ${number(averageAdmissions)} admissions`),
      card("Early deaths a day among them", number(deathsPerDay, 2), `${percent(prevalence, 1)} of eligible stays (validation)`),
      card(`Days to see ${values.pilotTargetDeaths} early deaths`, `${daysForTarget}`, months(daysForTarget)),
      card(`Days for ±${values.pilotPrecisionPoints} points`, Number.isFinite(daysForPrecision) ? `${daysForPrecision}` : "–",
        Number.isFinite(deathsForPrecision) ? `${deathsForPrecision} deaths at the projected ${percent(p)} reviewed` : "no deaths to estimate from"),
      card("Expected days over slots in that pilot", `${Math.round(pilotDays * s["days with more flags than slots"])}`,
        `of ${pilotDays} days; the pilot measures the real number`),
    ].join("");
  }

  function renderProvenance() {
    $("provenance").innerHTML = `Data: ${pool.risk.length} validation stays (${pool.died.reduce((a, b) => a + b, 0)} early deaths),
      split manifest SHA-256 <code>${data.provenance.splitSha256.slice(0, 12)}…</code>. Model: ${escapeHtml(data.provenance.model)},
      day ${data.provenance.horizonDays}. Simulated ${defaults.days.toLocaleString("en-US")} days with seed ${defaults.seed}.
      Regenerate with <code>python review_desk/export_data.py</code>.`;
  }

  let timer = null;
  function update() {
    const { values, problems } = read();
    const error = $("form-error");
    if (problems.length) {
      error.hidden = false;
      error.textContent = problems.join(" ");
      return;
    }
    error.hidden = true;
    field("thresholdPercent").disabled = values.rule !== "threshold";
    const current = run(values, values.seniorMinutesWeekday);
    renderDerived(values, current);
    renderDesk(current);
    renderMinutes(values, sweep(values));
    renderWho(values, current);
    renderPilot(values, current);
  }

  fill();
  renderProvenance();
  update();
  for (const form of forms) {
    form.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(update, 120);
    });
    form.addEventListener("submit", (event) => event.preventDefault());
  }
})();
