// Strings for the home dashboard (page layout + overview panels). Keep en and ko in the same shape.
export const en = {
  title: "Dashboard",
  window: "Last 5 minutes · refreshes every 10s",
  vsPrev: "vs previous 5 min",
  kpi: {
    label: "Key metrics",
    tps: "TPS",
    avg: "Avg response (ms)",
    p95: "p95 (ms)",
    errorRate: "Error rate",
    errors: "Errors",
    services: "Active services",
  },
  health: "Service health",
  tps: "TPS",
  p95: "p95",
  errorRate: "Error rate",
  noTraffic: "No traffic",
  new: "new",
  status: { normal: "Normal", warning: "Warning", critical: "Critical" },
};

export const ko: typeof en = {
  title: "대시보드",
  window: "최근 5분 · 10초마다 갱신",
  vsPrev: "직전 5분 대비",
  kpi: {
    label: "주요 지표",
    tps: "TPS",
    avg: "평균 응답 시간 (ms)",
    p95: "p95 (ms)",
    errorRate: "에러율",
    errors: "에러 수",
    services: "활성 서비스",
  },
  health: "서비스 상태",
  tps: "TPS",
  p95: "p95",
  errorRate: "에러율",
  noTraffic: "트래픽 없음",
  new: "신규",
  status: { normal: "정상", warning: "경고", critical: "위험" },
};
