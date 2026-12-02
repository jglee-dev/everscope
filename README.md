# everscope

OpenTelemetry 기반 APM 대시보드 (제니퍼 스타일). Node / Next / Java / Kotlin 서비스를 OTel로 수집해 ClickHouse에 저장하고, Next.js 화면으로 보여줍니다.

```
[서비스들] --OTLP--> OTel Collector --> ClickHouse <-- everscope (Next.js)
```

## 로컬 실행

필요: Docker Desktop, Node 24+, pnpm

```bash
# 1. 수집 스택 + 샘플 앱 실행 (ClickHouse, Collector, kotlin-api, node-api, 트래픽 생성기)
pnpm samples   # = docker compose up -d --build

# 2. 대시보드 실행
pnpm install
pnpm dev
```

http://localhost:3000 접속 → 브라우저 언어에 따라 `/ko` 또는 `/en`으로 이동합니다.
샘플 트래픽이 쌓이기까지 10~20초 정도 걸립니다.

| 화면 | URL |
|---|---|
| 서비스 목록 | `/ko` |
| 서비스 상세 (차트, X-View, 엔드포인트, 런타임 지표) | `/ko/services/kotlin-api` |
| 트랜잭션 프로파일 | X-View에서 드래그로 선택 → 목록에서 클릭 |

종료: `pnpm samples:down` (데이터까지 지우려면 `docker compose down -v`)

### 포트

| 포트 | 용도 |
|---|---|
| 3000 | everscope (`pnpm dev -p <포트>`로 변경 가능) |
| 4317 / 4318 | OTLP gRPC / HTTP (Collector) |
| 8123 | ClickHouse HTTP (dev 계정 `otel` / `otel`) |
| 3001, 8080 | 샘플 node-api, kotlin-api |

### 확인 명령

```bash
pnpm test        # 단위 테스트
pnpm lint
pnpm build

# ClickHouse에 데이터가 들어오는지
docker compose exec clickhouse clickhouse-client --user otel --password otel -d otel \
  -q "SELECT ServiceName, count() FROM otel_traces GROUP BY ServiceName"
```

## 내 서비스 연결하기

모두 Collector의 OTLP 엔드포인트(`http://<collector>:4318`)로 보내면 됩니다.

- **Java / Kotlin (JVM)**: [OTel Java Agent](https://github.com/open-telemetry/opentelemetry-java-instrumentation)
  ```bash
  OTEL_SERVICE_NAME=my-api OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 \
    java -javaagent:opentelemetry-javaagent.jar -jar app.jar
  ```
- **Node**: `@opentelemetry/auto-instrumentations-node`
  ```bash
  OTEL_SERVICE_NAME=my-node OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 \
    node --require @opentelemetry/auto-instrumentations-node/register index.js
  ```
- **Next.js**: `@vercel/otel` 설치 후 프로젝트 루트에 `instrumentation.ts`
  ```ts
  import { registerOTel } from "@vercel/otel";
  export function register() {
    registerOTel({ serviceName: "my-next-app" }); // OTEL_EXPORTER_OTLP_ENDPOINT 필요
  }
  ```

예시는 [samples/](samples/)에 있습니다.

## 구조

- `app/[lang]/` — 화면 (Next 16 App Router, Cache Components)
- `app/api/xview/` — X-View 폴링 API
- `i18n/` — 다국어 (ko, en). 화면별 파일, `ko: typeof en`으로 누락 키는 타입 에러
- `lib/clickhouse.ts` — ClickHouse HTTP 쿼리 (파라미터 바인딩)
- `proxy.ts` — 로케일 없는 경로를 `Accept-Language` 기준으로 리다이렉트
- `otel/collector.yaml`, `docker-compose.yml` — 로컬 수집 스택

환경 변수 (기본값은 로컬 스택 기준): `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DB`
