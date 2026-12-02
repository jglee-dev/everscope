// Strings for the dashboard resources panel. Keep en and ko in the same shape.
export const en = {
  title: "Resources",
  subtitle: "Latest per instance, last 5 minutes",
  runtimes: { jvm: "JVM", node: "Node.js" },
  heap: "Heap",
  heapAllocated: "Heap (of allocated)",
  cpu: "CPU",
  threads: "Threads",
  eventLoop: "Event loop p99",
  ofLimit: "{used} / {limit}",
  status: { ok: "Normal", warn: "Warning", crit: "Critical" },
  noData: "No data",
  unknownInstance: "(no instance id)",
  empty: "No runtime metrics in the last 5 minutes. Only JVM and Node.js agents report them.",
};

export const ko: typeof en = {
  title: "리소스",
  subtitle: "인스턴스별 최신 값, 최근 5분",
  runtimes: { jvm: "JVM", node: "Node.js" },
  heap: "힙",
  heapAllocated: "힙 (할당 대비)",
  cpu: "CPU",
  threads: "스레드",
  eventLoop: "이벤트 루프 p99",
  ofLimit: "{used} / {limit}",
  status: { ok: "정상", warn: "경고", crit: "위험" },
  noData: "데이터 없음",
  unknownInstance: "(인스턴스 ID 없음)",
  empty: "최근 5분 동안 런타임 지표가 없습니다. JVM과 Node.js 에이전트만 수집합니다.",
};
