type Dispense = {
  dispenseDate: string;
  daysSupply: number;
};

type CoverageWindow = {
  start: string;
  end: string;
};

type Interval = {
  start: number;
  end: number;
};

function toDay(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

export function countCoveredDays(
  dispenses: readonly Dispense[],
  window: CoverageWindow,
): number {
  const windowStart = toDay(window.start);
  const windowEnd = toDay(window.end);

  if (windowStart > windowEnd) {
    throw new RangeError("Window start must be on or before window end");
  }

  // TODO 1 & 2: Convert to inclusive intervals, clip to window, and discard invalid ones.
  const intervals: Interval[] = [];

  for (const { dispenseDate, daysSupply } of dispenses) {
    if (daysSupply <= 0) continue;

    const rawStart = toDay(dispenseDate);
    const rawEnd = rawStart + daysSupply - 1;

    const clippedStart = Math.max(rawStart, windowStart);
    const clippedEnd = Math.min(rawEnd, windowEnd);

    if (clippedStart <= clippedEnd) {
      intervals.push({ start: clippedStart, end: clippedEnd });
    }
  }

  if (intervals.length === 0) return 0;

  // TODO 3: Sort by start day and merge overlapping (or back-to-back) intervals.
  intervals.sort((a, b) => a.start - b.start);

  let totalDays = 0;
  let currentStart = intervals[0].start;
  let currentEnd = intervals[0].end;

  for (let i = 1; i < intervals.length; i++) {
    const next = intervals[i];

    // Overlap or touching (e.g. ends on day 10, next starts on day 11)
    if (next.start <= currentEnd + 1) {
      currentEnd = Math.max(currentEnd, next.end);
    } else {
      // TODO 4: Gap found — bank the current block and start a new one.
      totalDays += currentEnd - currentStart + 1;
      currentStart = next.start;
      currentEnd = next.end;
    }
  }

  totalDays += currentEnd - currentStart + 1;

  return totalDays;
}
