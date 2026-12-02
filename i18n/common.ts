// Shared UI strings. Each screen keeps its own namespace file (services.ts, service.ts, trace.ts)
// with the same en/ko shape; `ko: typeof en` makes a missing translation a type error.
export const en = {
  appName: "everscope",
  language: "Language",
  theme: "Theme",
  themeNames: { system: "System", light: "Light", dark: "Dark" },
  nav: { label: "Main menu", dashboard: "Dashboard", logs: "Logs", open: "Open menu", close: "Close menu" },
  scope: {
    label: "Service and instance",
    service: "Service",
    instance: "Instance",
    allServices: "All services",
    allInstances: "All instances",
    stale: "no data",
    needsService: "Choose a service first",
  },
  localeNames: { ko: "한국어", en: "English" },
  loading: "Loading…",
  noData: "No data yet",
  error: "Failed to load data",
  retry: "Try again",
  notFound: "Page not found",
  backHome: "Back to dashboard",
  description: "OpenTelemetry APM dashboard",
  ms: "ms",
};

export const ko: typeof en = {
  appName: "everscope",
  language: "언어",
  theme: "테마",
  themeNames: { system: "시스템", light: "라이트", dark: "다크" },
  nav: { label: "주 메뉴", dashboard: "대시보드", logs: "로그", open: "메뉴 열기", close: "메뉴 닫기" },
  scope: {
    label: "서비스 및 인스턴스",
    service: "서비스",
    instance: "인스턴스",
    allServices: "전체 서비스",
    allInstances: "전체 인스턴스",
    stale: "데이터 없음",
    needsService: "서비스를 먼저 선택하세요",
  },
  localeNames: { ko: "한국어", en: "English" },
  loading: "불러오는 중…",
  noData: "아직 데이터가 없습니다",
  error: "데이터를 불러오지 못했습니다",
  retry: "다시 시도",
  notFound: "페이지를 찾을 수 없습니다",
  backHome: "대시보드로",
  description: "OpenTelemetry 기반 APM 대시보드",
  ms: "ms",
};

