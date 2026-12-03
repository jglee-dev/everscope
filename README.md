# everscope

OpenTelemetry 기반 APM 대시보드 (제니퍼 스타일). Node / Next / Java / Kotlin 서비스를 OTel로 수집해 ClickHouse에 저장하고, Next.js 화면으로 보여줍니다.

```
[서비스들] --OTLP--> OTel Collector --> ClickHouse <-- everscope (Next.js)
```

## 로컬 실행

필요: Docker Desktop, Node 24+, pnpm

```bash
# 1. 수집 스택 + 샘플 앱 실행 (ClickHouse, Collector, kotlin-api, node-api, 트래픽 생성기)
pnpm samples   # = docker compose up -d --build --remove-orphans

# 2. 대시보드 실행
pnpm install
pnpm dev
```

한 번에 실행하려면 `pnpm local` (= `pnpm samples && next dev`). Next는 프로젝트당 dev 서버를 하나만 허용하므로 이미 떠 있으면 그 서버를 쓰세요.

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
| 4317 / 4318 | OTLP gRPC / HTTP (Collector). 다른 collector가 이미 쓰고 있으면 `.env`에 `OTLP_GRPC_PORT=14317`, `OTLP_HTTP_PORT=14318`처럼 바꿔서 실행 |
| 8123 | ClickHouse HTTP (dev 계정 `otel` / `otel`) |
| 8080, 8081 / 3001, 3002 | 샘플 kotlin-api-1, -2 / node-api-1, -2 |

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

### 인스턴스 구분

같은 서비스를 여러 프로세스(파드)로 띄우면 OTel 리소스 속성 `service.instance.id`로 인스턴스를 구분합니다.
화면의 서비스 > 인스턴스 선택, 인스턴스별 상태·런타임 지표가 모두 이 값을 기준으로 합니다.
샘플은 서비스마다 인스턴스 2개(kotlin-api-1/-2, node-api-1/-2)를 띄우며, kotlin-api-2는 일부러 오류·지연을 더 냅니다.

```bash
# Kubernetes라면 보통 파드 이름을 넣습니다
OTEL_RESOURCE_ATTRIBUTES=service.instance.id=$POD_NAME
```

값을 지정하지 않으면 에이전트가 재시작마다 임의의 UUID를 만들어, 이전 인스턴스는 60초 후 "데이터 없음"으로 표시됩니다.

## Teams 알림

장애가 나면 대시보드를 보고 있지 않아도 Teams 채널로 카드가 옵니다. `TEAMS_WEBHOOK_URL`이 있을 때만 켜집니다.

1. Teams 채널 → `…` → **Workflows** → "Post to a channel when a webhook request is received"(웹후크 요청이 수신되면 채널에 게시) 템플릿으로 워크플로를 만들고, 마지막에 나오는 URL을 복사합니다. (레거시 Office 365 Incoming Webhook 커넥터는 Microsoft가 폐기 중이므로 Workflows를 쓰세요)
2. `.env`에 설정 (URL은 비밀번호처럼 다루고 커밋하지 마세요)
   ```bash
   TEAMS_WEBHOOK_URL=https://...        # 필수. https만 허용 (로컬 테스트용 http://localhost 예외)
   EVERSCOPE_URL=https://apm.example.com # 카드의 "everscope에서 보기" 링크 기준 주소 (기본 http://localhost:3000)
   ALERT_INTERVAL_SEC=60                # 평가 주기 (기본 60, 최소 15)
   ALERT_LOCALE=ko                      # 카드 언어 ko | en
   ```
3. `pnpm alerts:test` — [테스트] 표시된 샘플 카드를 한 장 보내 웹훅을 확인합니다 (응답 코드만 출력).
4. 서버(`pnpm start` / `pnpm dev`)를 다시 시작하면 주기적으로 평가합니다.

| 규칙 | 조건 |
|---|---|
| 서비스 위험 | 최근 5분 Server 트랜잭션 20건 이상이고 에러율 ≥ 5% 또는 p95 ≥ 2000ms (대시보드의 "위험"과 같은 기준). 서비스 전체 집계 기준이라, 인스턴스 하나만 나빠서 대시보드 카드만 "위험"인 경우는 알리지 않습니다. 트랜잭션이 20건 미만이거나 없으면 판단을 보류하고 상태를 유지합니다(트래픽이 끊겼다고 "해소"로 보지 않음) |
| 인스턴스 응답 없음 | 최근 15분 안에 보였던 인스턴스가 60초 넘게 데이터(트레이스·로그·지표)를 보내지 않음. 같은 서비스에 그 뒤(2분 여유)로 새 인스턴스가 떠 있으면 재시작·배포로 id가 바뀐 것으로 보고 알리지 않습니다 |

상태가 바뀔 때만 보냅니다: 발생 시 한 번, 해소 시 한 번(지속 시간 포함). 이력은 ClickHouse `everscope_alerts` 테이블(30일 보관)에 남아 서버를 재시작해도 중복 발송하지 않습니다. 전송에 실패하면 기록하지 않고 다음 주기에 다시 보냅니다.
15분 넘게 데이터가 없거나 새 인스턴스로 교체된 인스턴스는 "추적 종료"(노란색) 카드로 닫습니다. 정상 복구가 아닐 수 있으니 확인하세요.

주의: 평가는 앱 프로세스 안에서 돌기 때문에 everscope를 여러 대(레플리카)로 띄우면 각자 알림을 보냅니다. 스케일 아웃 시에는 평가를 한 곳(cron/리더)으로 옮기세요. 미해소 알림의 반복 알림(리마인더)은 아직 없습니다.

## 인증

모든 화면과 API(`/api/*`)는 로그인해야 볼 수 있습니다. 사내 LDAP/SSO 연동 없이 아이디·비밀번호만 씁니다. 사용자는 ClickHouse `everscope_users` 테이블에 저장되며(비밀번호는 scrypt 해시), 테이블은 첫 로그인 때 자동으로 만들어집니다.

```bash
AUTH_SECRET=...            # 필수. 32자 이상 임의 문자열 (예: openssl rand -base64 36). 세션 쿠키 서명 키
ADMIN_USERNAME=admin       # 선택. 사용자가 한 명도 없을 때 첫 로그인 시도에서 이 계정을 만듭니다
ADMIN_PASSWORD=...         # 선택. 10자 이상. 첫 계정이 생긴 뒤에는 쓰이지 않으니 지워도 됩니다
TRUST_PROXY=1              # 선택. 리버스 프록시 뒤일 때만. X-Forwarded-For의 마지막 값(프록시가 붙인 값)을 클라이언트 IP로 씁니다
```

- `AUTH_SECRET`이 없거나 32자 미만이면: 운영(`pnpm start`)에서는 보호된 모든 요청이 503이고 로그인할 수 없습니다(서버 로그에 원인 출력). 개발(`pnpm dev`)에서는 프로세스마다 임의 키를 만들어 쓰므로 서버를 재시작하면 다시 로그인해야 합니다.
- 사용자 관리 (비밀번호는 입력이 화면에 보이지 않는 프롬프트, 또는 파이프로 stdin 첫 줄에서 읽습니다. 명령줄 인자로는 받지 않습니다)
  ```bash
  pnpm user:add kim          # 사용자 추가
  pnpm user:passwd kim       # 비밀번호 변경 (비활성 사용자는 다시 활성화)
  pnpm user:disable kim      # 비활성화
  ```
  아이디는 소문자 3~64자 `a-z 0-9 . _ -`, 비밀번호는 10자 이상.
- 세션: 서명된 쿠키 `everscope_session`(HttpOnly, SameSite=Lax, HTTPS 또는 운영 모드에서 Secure). 로그인 후 12시간 고정으로 만료되며 연장되지 않습니다. 운영 모드는 Secure 쿠키라 HTTPS(또는 localhost)로 접속해야 로그인이 유지됩니다.
- 로그인 실패 제한: 같은 IP+아이디 15분에 5회, 같은 IP 20회, 같은 아이디 100회(IP 위조 대비) 실패하면 15분 동안 막힙니다. 메시지는 늘 같아 아이디 존재 여부를 알려주지 않습니다.

한계

- 세션은 서버에 저장하지 않는 서명 쿠키입니다. 로그아웃은 그 브라우저의 쿠키만 지우므로, 탈취된 쿠키는 만료(최대 12시간)까지 유효합니다. 사용자 비활성화·비밀번호 변경도 다음 로그인부터 적용됩니다. 모든 세션을 즉시 끊으려면 `AUTH_SECRET`을 바꾸고 재시작하세요.
- 실패 횟수 제한은 프로세스 메모리에 있어서 재시작하면 초기화되고, 여러 대(레플리카)로 띄우면 각자 셉니다.
- Next.js는 앱 코드에 소켓 주소를 넘겨주지 않아서, `TRUST_PROXY` 없이 직접 노출하면 클라이언트가 X-Forwarded-For를 마음대로 보내 **IP별 제한(5회·20회)이 사실상 효과가 없습니다**. 남는 것은 아이디별 100회 제한뿐이고, 이는 누구나 특정 아이디를 15분간 잠글 수 있다는 뜻이기도 합니다. 운영에서는 리버스 프록시 뒤에 두고 `TRUST_PROXY=1`을 켜세요.
- 역할·권한 구분은 없습니다. 로그인한 사용자는 모두 같은 화면을 봅니다.

## 구조

- `app/[lang]/` — 화면 (Next 16 App Router, Cache Components)
- `app/api/xview/` — X-View 폴링 API
- `i18n/` — 다국어 (ko, en). 화면별 파일, `ko: typeof en`으로 누락 키는 타입 에러
- `lib/clickhouse.ts` — ClickHouse HTTP 쿼리 (파라미터 바인딩)
- `lib/alerts.ts`, `lib/alerts-run.ts`, `instrumentation.ts` — Teams 알림 (규칙·카드 / 주기 실행)
- `proxy.ts`, `lib/auth/` — 로케일 리다이렉트(`Accept-Language`)와 로그인 검사, 세션·비밀번호·사용자 관리 ([인증](#인증))
- `app/(auth)/[lang]/login/` — 로그인 화면 (앱 셸 없이 별도 루트 레이아웃)
- `scripts/users.ts` — `pnpm user:*` CLI
- `otel/collector.yaml`, `docker-compose.yml` — 로컬 수집 스택

환경 변수 (기본값은 로컬 스택 기준): `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DB` (알림용은 [Teams 알림](#teams-알림), 인증은 [인증](#인증) 참고)
