// "vs usual" baseline strings: dashboard chips, service page chips and last-week chart lines, alert cards (lib/anomaly.ts).
// Imported directly by lib modules too. Keep en and ko in the same shape.
export const en = {
  label: "Vs usual",
  kinds: { latency: "Response time (p95)", errors: "Error rate", drop: "Traffic drop", spike: "Traffic spike" },
  chip: { latency: "p95 {x}× usual", errors: "Errors +{d} pp", drop: "Traffic -{p}%", spike: "Traffic {x}× usual" },
  values: "now {cur}, usual {base}",
  weeks: "Usual = median of the same time {weeks} week(s) ago (per-minute rollups; p95 is approximate)",
  weekSep: ", ",
  perMin: "{v}/min",
  noBaseline: "No baseline",
  noBaselineHint: "Not enough traffic at the same time {w0}-{w1} weeks ago to compare (at least {n} calls)",
  lastWeek: "Last week TPS",
  lastWeekP95: "Last week p95",
};

export const ko: typeof en = {
  label: "평소 대비",
  kinds: { latency: "응답 시간 (p95)", errors: "에러율", drop: "트래픽 급감", spike: "트래픽 급증" },
  chip: { latency: "p95 {x}× 평소", errors: "에러율 +{d}%p", drop: "트래픽 -{p}%", spike: "트래픽 {x}× 평소" },
  values: "현재 {cur}, 평소 {base}",
  weeks: "평소 = {weeks}주 전 같은 시간대의 중앙값 (1분 단위 집계, p95는 근사값)",
  weekSep: "·",
  perMin: "분당 {v}건",
  noBaseline: "기준 없음",
  noBaselineHint: "{w0}~{w1}주 전 같은 시간대에 비교할 트래픽이 부족합니다 (최소 {n}건)",
  lastWeek: "지난주 TPS",
  lastWeekP95: "지난주 p95",
};
