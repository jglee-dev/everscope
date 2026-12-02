// Strings for the runtime component. Keep en and ko in the same shape.
export const en = {
  title: "Runtime metrics",
  subtitle: "Last 15 minutes, 1-minute buckets",
  runtimes: { jvm: "JVM", node: "Node.js" },
  heap: "Heap used",
  ofLimit: "of {limit}",
  cpu: "CPU usage",
  gc: "GC time per minute",
  threads: "Threads",
  dbPool: "DB connections in use",
  eventLoopP99: "Event loop delay (p99)",
  eventLoopP50: "p50 {value}",
  eventLoopUtil: "Event loop utilization",
  empty: "No runtime metrics for this service in the last 15 minutes. Only JVM and Node.js agents report them.",
};

export const ko: typeof en = {
  title: "런타임 지표",
  subtitle: "최근 15분, 1분 단위",
  runtimes: { jvm: "JVM", node: "Node.js" },
  heap: "힙 사용량",
  ofLimit: "최대 {limit}",
  cpu: "CPU 사용률",
  gc: "분당 GC 시간",
  threads: "스레드 수",
  dbPool: "사용 중인 DB 커넥션",
  eventLoopP99: "이벤트 루프 지연 (p99)",
  eventLoopP50: "p50 {value}",
  eventLoopUtil: "이벤트 루프 사용률",
  empty: "최근 15분 동안 이 서비스의 런타임 지표가 없습니다. JVM과 Node.js 에이전트만 수집합니다.",
};
