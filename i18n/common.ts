// Shared UI strings. Each screen keeps its own namespace file (services.ts, service.ts, trace.ts)
// with the same en/ko shape; `ko: typeof en` makes a missing translation a type error.
export const en = {
  appName: "everscope",
  language: "Language",
  localeNames: { ko: "한국어", en: "English" },
  loading: "Loading…",
  noData: "No data yet",
  error: "Failed to load data",
  retry: "Try again",
  notFound: "Page not found",
  backHome: "Back to services",
  description: "OpenTelemetry APM dashboard",
  ms: "ms",
};

export const ko: typeof en = {
  appName: "everscope",
  language: "언어",
  localeNames: { ko: "한국어", en: "English" },
  loading: "불러오는 중…",
  noData: "아직 데이터가 없습니다",
  error: "데이터를 불러오지 못했습니다",
  retry: "다시 시도",
  notFound: "페이지를 찾을 수 없습니다",
  backHome: "서비스 목록으로",
  description: "OpenTelemetry 기반 APM 대시보드",
  ms: "ms",
};

