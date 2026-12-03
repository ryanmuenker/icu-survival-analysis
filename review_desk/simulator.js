(function (root) {
  function randomStream(seed) {
    let state = seed >>> 0;
    return function draw() {
      state = (state + 0x6D2B79F5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), state | 1) >>> 0;
      t = (((t + (Math.imul(t ^ (t >>> 7), t | 61) >>> 0)) >>> 0) ^ t) >>> 0;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function poisson(draw, mean) {
    if (mean <= 0) return 0;
    const limit = Math.exp(-mean);
    let count = 0;
    let product = draw();
    while (product > limit) {
      count += 1;
      product *= draw();
    }
    return count;
  }

  function quantileLinear(sorted, q) {
    const n = sorted.length;
    const virtualIndex = (n - 1) * q;
    const lower = Math.floor(virtualIndex);
    const upper = Math.min(lower + 1, n - 1);
    const gamma = virtualIndex - lower;
    const a = sorted[lower];
    const b = sorted[upper];
    const difference = b - a;
    return gamma >= 0.5 ? b - difference * (1 - gamma) : a + difference * gamma;
  }

  function capacityCutoff(sortedTrainingRisk, capacityPer100) {
    if (capacityPer100 >= 100) return -Infinity;
    if (capacityPer100 <= 0) return Infinity;
    return quantileLinear(sortedTrainingRisk, 1 - capacityPer100 / 100);
  }

  function simulate(pool, settings) {
    const { risk, died } = pool;
    const inHospital = pool.diedInHospital;
    const groups = pool.groups || {};
    const {
      rule, cutoff, admissionsPerDay, minutesPerReview, seniorMinutesWeekday, seniorMinutesWeekend,
      weekendAdmissionFactor, tradeoff, days, seed, traceDays = 0,
    } = settings;
    if (rule !== "threshold" && rule !== "top-k") throw new Error("rule must be 'threshold' or 'top-k'.");
    const weekdaySlots = Math.floor(seniorMinutesWeekday / minutesPerReview);
    const weekendSlots = Math.floor(seniorMinutesWeekend / minutesPerReview);
    const slotsByDay = [weekdaySlots, weekdaySlots, weekdaySlots, weekdaySlots, weekdaySlots, weekendSlots, weekendSlots];
    const draw = randomStream(seed);
    const totals = {
      admissions: 0, deaths: 0, flagged: 0, flaggedDeaths: 0, reviewed: 0, reviewedDeaths: 0, daysOver: 0, slots: 0,
      hospitalDeaths: 0, reviewedHospitalDeaths: 0,
    };
    const groupTotals = {};
    for (const [name, group] of Object.entries(groups)) {
      groupTotals[name] = group.labels.map(() => [0, 0, 0]);
    }
    const flagsPerDay = new Array(days);
    const trace = [];
    for (let day = 0; day < days; day += 1) {
      const weekend = day % 7 >= 5;
      const slots = slotsByDay[day % 7];
      const mean = admissionsPerDay * (weekend ? weekendAdmissionFactor : 1.0);
      const count = poisson(draw, mean);
      const picks = new Array(count);
      for (let i = 0; i < count; i += 1) picks[i] = Math.floor(draw() * risk.length);
      const ranked = Array.from({ length: count }, (_, position) => position)
        .sort((a, b) => (risk[picks[b]] - risk[picks[a]]) || (a - b));
      const flagged = rule === "threshold" ? ranked.filter((position) => risk[picks[position]] >= cutoff) : ranked.slice(0, slots);
      const reviewed = new Set(flagged.slice(0, slots));
      const flaggedSet = new Set(flagged);
      flagsPerDay[day] = flagged.length;
      totals.admissions += count;
      totals.slots += slots;
      totals.flagged += flagged.length;
      totals.reviewed += reviewed.size;
      totals.daysOver += flagged.length > slots ? 1 : 0;
      if (day < traceDays) {
        trace.push({ stays: ranked.map((position) => picks[position]), flagged: flagged.length, reviewed: reviewed.size, slots });
      }
      for (let position = 0; position < count; position += 1) {
        const index = picks[position];
        const death = died[index] === 1;
        if (death) {
          totals.deaths += 1;
          if (flaggedSet.has(position)) totals.flaggedDeaths += 1;
          if (reviewed.has(position)) totals.reviewedDeaths += 1;
        }
        if (inHospital && inHospital[index] === 1) {
          totals.hospitalDeaths += 1;
          if (reviewed.has(position)) totals.reviewedHospitalDeaths += 1;
        }
        for (const [name, group] of Object.entries(groups)) {
          const counts = groupTotals[name][group.codes[index]];
          counts[0] += 1;
          if (death) {
            counts[1] += 1;
            if (reviewed.has(position)) counts[2] += 1;
          }
        }
      }
    }
    const { admissions, deaths, reviewed, reviewedDeaths, flagged } = totals;
    const odds = tradeoff / (1 - tradeoff);
    const per1000 = admissions ? 1000 / admissions : NaN;
    const summary = {
      "simulated days": days,
      "admissions per day": admissions / days,
      "review slots per day": totals.slots / days,
      "flags per day": flagged / days,
      "reviews per day": reviewed / days,
      "senior minutes used per day": reviewed * minutesPerReview / days,
      "days with more flags than slots": totals.daysOver / days,
      "flags not reviewed within 24 h": flagged ? (flagged - reviewed) / flagged : 0.0,
      "deaths per 1,000 stays": deaths * per1000,
      "deaths flagged per 1,000 stays": totals.flaggedDeaths * per1000,
      "deaths reviewed within 24 h per 1,000 stays": reviewedDeaths * per1000,
      "deaths without an extra review per 1,000 stays": (deaths - reviewedDeaths) * per1000,
      "unnecessary reviews per 1,000 stays": (reviewed - reviewedDeaths) * per1000,
      "share of deaths reviewed within 24 h": deaths ? reviewedDeaths / deaths : NaN,
      "net benefit of reviews": admissions ? (reviewedDeaths - odds * (reviewed - reviewedDeaths)) / admissions : NaN,
      "net benefit of reviewing everyone": admissions ? (deaths - odds * (admissions - deaths)) / admissions : NaN,
      "hospital deaths per 1,000 stays": totals.hospitalDeaths * per1000,
      "hospital deaths reviewed within 24 h per 1,000 stays": totals.reviewedHospitalDeaths * per1000,
    };
    const byGroup = [];
    for (const [name, group] of Object.entries(groups)) {
      group.labels.forEach((label, code) => {
        const [stays, groupDeaths, seen] = groupTotals[name][code];
        byGroup.push({ grouping: name, group: label, stays, deaths: groupDeaths, reviewed: seen,
          share: groupDeaths ? seen / groupDeaths : NaN });
      });
    }
    return { summary, byGroup, flagsPerDay, weekdaySlots, weekendSlots, trace };
  }

  const api = { randomStream, poisson, quantileLinear, capacityCutoff, simulate };
  root.ReviewDeskSimulator = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
