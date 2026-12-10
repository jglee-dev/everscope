// Absolute time window picker and chart drag-to-zoom (shared by the range-based pages).
export const en = {
  window: "Time window",
  from: "From",
  to: "To",
  apply: "Apply",
  clear: "Clear",
  clearTitle: "Back to the selected range (also resets a chart zoom)",
  localTime: "Your browser's local time",
  limit: "Up to {max}, within the last {oldest}",
  hours: "{n} hours",
  days: "{n} days",
  invalid: "Pick an end after the start.",
  ignored: "The time window in the link is too long, too old or invalid for this page; showing the selected range instead.",
  zoomHint: "Drag across the chart to zoom into that time",
};

export const ko: typeof en = {
  window: "조회 기간",
  from: "시작",
  to: "종료",
  apply: "적용",
  clear: "해제",
  clearTitle: "선택한 기간으로 돌아갑니다 (차트 확대도 해제)",
  localTime: "브라우저의 현지 시간 기준",
  limit: "최대 {max}, 최근 {oldest} 이내",
  hours: "{n}시간",
  days: "{n}일",
  invalid: "종료 시각을 시작 시각보다 뒤로 지정하세요.",
  ignored: "링크의 조회 기간이 이 화면에서 쓸 수 없는 범위(너무 길거나 오래됐거나 잘못됨)여서 선택한 기간을 대신 표시합니다.",
  zoomHint: "차트를 가로로 드래그하면 그 구간을 확대합니다",
};
