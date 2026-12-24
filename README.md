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
| SLO·에러 버짓 (서비스/엔드포인트별 가용성·지연 목표, 7일/30일 버짓, 1h·6h 소진율. 관리자만 생성·수정) | `/ko/slo` |
| 시스템 상태 (데이터 수신, 저장 공간, 디스크, 알림 평가. 외부 모니터링용 `/api/health`는 [설명](docs/self-hosting.md#외부-모니터링) 참고) | `/ko/settings/status` |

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
pnpm test:masking # 마스킹 규칙 (실제 Collector 이미지로, Docker 필요)
pnpm lint
pnpm build

# ClickHouse에 데이터가 들어오는지
docker compose exec clickhouse clickhouse-client --user otel --password otel -d otel \
  -q "SELECT ServiceName, count() FROM otel_traces GROUP BY ServiceName"
```

### E2E 스모크 테스트

Playwright(Chromium)로 모든 화면을 손으로 확인하던 방식 그대로 엽니다. 로컬에서는 이미 떠 있는 서버(`pnpm dev`)와 샘플 스택을 대상으로 돌립니다.

```bash
pnpm exec playwright install chromium   # 처음 한 번
pnpm e2e                                # 기본 http://localhost:3000, 다른 주소는 E2E_BASE_URL=...
```

- 화면 목록(`e2e/pages.spec.ts`의 `PAGES`)을 `/ko`·`/en` 둘 다, 1440x900과 1280x800(한 화면 레이아웃의 최소 크기) 관리자로 엽니다: 응답 OK·로그인으로 리다이렉트 없음, 페이지 에러·콘솔 에러 없음, 로딩 스켈레톤이 사라진 뒤 실패 문구(`데이터를 불러오지 못했습니다` 등) 없음, 한 화면에 맞음(문서 스크롤 없음), `/en`에 한글 없음(언어 선택의 `한국어` 제외).
- 트레이스·엔드포인트·에러·SQL/HTTP 호출 목록의 첫 행 상세 화면, 최근 30분 절대 기간(`from`/`to`)과 서비스 7일(롤업) 화면도 같은 검사를 합니다. 목록이 비어 있으면 상세 테스트는 건너뜁니다(skip).
- 뷰어로는 일반 화면이 열리는지, 사용자 관리·알림 설정·알림 채널·SLO의 관리자 전용 폼/버튼과 사용자 관리 링크가 보이지 않고 읽기 전용 안내가 나오는지 확인합니다.
- 시작할 때 `.env`의 ClickHouse 설정으로 임시 사용자 두 명(`e2e-admin-<랜덤>`, `e2e-viewer-<랜덤>`, 랜덤 비밀번호)을 만들어 로그인 화면으로 로그인하고, 끝나면 그 두 명만 지웁니다.
- CI(`.github/workflows/ci.yml`의 `e2e` job)는 샘플 스택을 띄우고 `pnpm build` 후 `pnpm start`로 돌립니다. 실패하면 `playwright-report`가 artifact로 올라갑니다.

## 운영 설치

집 미니 PC 한 대(Ubuntu + Docker)에 ClickHouse·Collector·everscope를 띄우고 Cloudflare Tunnel로 내 도메인에 노출하는 방법은 [docs/self-hosting.md](docs/self-hosting.md)를 보세요 (`deploy/compose.yml`, 루트 `Dockerfile`).

## 민감 정보 마스킹

Collector가 저장하기 전에 토큰·비밀번호·쿠키·이메일·휴대전화 번호 등을 `****`로 바꿉니다(개발·운영 공통, 규칙은 `otel/masking.yaml`). 가리는 것과 **가리지 못하는 것**, 규칙 추가 방법은 [docs/masking.md](docs/masking.md)를 보세요.

## 내 서비스 연결하기

모두 Collector의 OTLP 엔드포인트(`http://<collector>:4318`)로 보내면 됩니다. 운영 스택(`deploy/compose.yml`)에는 `https://otlp.<도메인>`과 `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<OTLP_TOKEN>`으로 보냅니다([설정](docs/self-hosting.md#5-서비스에서-데이터-보내기)).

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

### 배포 버전 비교

`service.version`을 넣으면 서비스 상세의 "버전별 비교" 표에서 버전마다 호출 수·평균·p95·에러율을 보고,
직전에 배포된 버전 대비 변화(에러율 %p, p95 %)를 확인할 수 있습니다. 에러율 +1%p 이상, 또는 p95가 +20%이면서 +20ms 이상 늘면 "성능 저하"로 표시합니다.
샘플은 kotlin-api-1이 1.4.0, kotlin-api-2가 1.5.0(카나리)이라 두 버전을 바로 비교해 볼 수 있습니다.

```bash
OTEL_RESOURCE_ATTRIBUTES=service.instance.id=$POD_NAME,service.version=$APP_VERSION
```

롤업 테이블에는 버전 컬럼이 없어 원본 스팬(최대 72시간)으로 계산합니다. 7일 범위를 골라도 최근 72시간만 비교합니다.

## 액티브 서비스

지금 처리 중인 요청과 그 요청이 어디서 멈춰 있는지(스택)를 보는 화면입니다(제니퍼의 액티브 서비스). OTel은 스팬이 끝나야 내보내므로
진행 중인 요청은 보이지 않습니다. 그래서 JVM 에이전트 확장([samples/otel-active-extension](samples/otel-active-extension/))이
루트(또는 원격 부모) SERVER 스팬의 시작·종료를 추적하고, 주기마다 진행 중인 요청 하나당 로그 레코드 하나(Body `everscope.active`,
속성 `span_name`, `trace_id`, `span_id`, `elapsed_ms`, `thread_name`, `thread_state`, `stack`, `total`)를 OTLP로 보냅니다.
한 스냅숏의 레코드는 같은 Timestamp를 갖고, 처리 중인 요청이 없으면 `total=0`인 레코드 하나만 보냅니다.
화면은 인스턴스별 최근 15초 안의 최신 스냅숏만 읽어 5초마다 갱신합니다. 데모 수준 구현입니다.

내 JVM 서비스에 붙이기 (확장은 Java agent v2.34.0 기준, 빌드: `cd samples/otel-active-extension && gradle jar` → `build/libs/active.jar`):

```bash
EVERSCOPE_ACTIVE_INTERVAL=5 EVERSCOPE_ACTIVE_MIN_MS=0 \
  java -javaagent:opentelemetry-javaagent.jar -Dotel.javaagent.extensions=/path/active.jar -jar app.jar
```

- `EVERSCOPE_ACTIVE_INTERVAL` (`-Deverscope.active.interval`): 스냅숏 주기, 초 (기본 5). 15초를 넘기면 화면에서 빠집니다.
- `EVERSCOPE_ACTIVE_MIN_MS` (`-Deverscope.active.min.ms`): 이보다 오래된 요청만 보고 (기본 0 = 전부)
- 로그 내보내기(`OTEL_LOGS_EXPORTER`, 에이전트 기본 `otlp`)가 켜져 있어야 합니다.

오버헤드: 요청 스레드는 시작·종료 때 맵 put/remove만 합니다. 나머지는 데몬 스레드 하나가 주기마다 처리하며, 스냅숏당 오래된 순 최대 200건,
스택(상위 15프레임)은 1초 이상 된 요청만 뜹니다(스택 덤프는 대상 스레드를 잠깐 세웁니다). 끝나지 않은 채 10분이 지난 항목은 버립니다.
레코드는 일반 로그로 저장되므로 로그 화면에도 보이고, 인스턴스·주기마다 최대 200건씩 저장량이 늡니다.
node-api 등 JVM이 아닌 서비스는 보고하지 않습니다. 샘플에서는 loadgen이 kotlin-api의 `/reports`(1~10초)를 계속 호출합니다.

## 알림

서버가 떠 있는 동안 규칙을 항상 평가하고 상태 변화를 **알림** 화면(`/ko/alerts`)에 기록합니다. **알림 채널**(`/ko/alerts/channels`)에서 Teams, Slack, Discord, 웹훅(JSON)을 추가하면 켜진 채널 모두로 보냅니다.
채널 추가 방법, JSON 형식, 재시도와 제한은 [docs/alert-channels.md](docs/alert-channels.md), Teams URL 만들기와 카드 종류, 로컬 테스트는 [docs/teams-webhook.md](docs/teams-webhook.md)를 보세요.

환경 변수로 Teams 채널 하나를 지정할 수도 있습니다(화면에는 읽기 전용으로 표시).

1. Teams 채널 → `…` → **Workflows** → "Post to a channel when a webhook request is received"(웹후크 요청이 수신되면 채널에 게시) 템플릿으로 워크플로를 만들고, 마지막에 나오는 URL을 복사합니다. (레거시 Office 365 Incoming Webhook 커넥터는 Microsoft가 폐기 중이므로 Workflows를 쓰세요)
2. `.env`에 설정 (URL은 비밀번호처럼 다루고 커밋하지 마세요)
   ```bash
   TEAMS_WEBHOOK_URL=https://...        # 선택. https만 허용 (로컬 테스트용 http://localhost 예외)
   EVERSCOPE_URL=https://apm.example.com # 메시지의 "everscope에서 보기" 링크 기준 주소 (기본 http://localhost:3000)
   ALERT_INTERVAL_SEC=60                # 평가 주기 (기본 60, 최소 15)
   ALERT_LOCALE=ko                      # 메시지 언어 ko | en
   ```
3. `pnpm alerts:test` — [테스트] 표시된 샘플 카드를 한 장 보내 웹훅을 확인합니다 (응답 코드만 출력).
4. 서버(`pnpm start` / `pnpm dev`)를 다시 시작하면 적용됩니다.

| 규칙 | 조건 |
|---|---|
| 서비스 위험 | 최근 5분 Server 트랜잭션 20건 이상이고 에러율 ≥ 5% 또는 p95 ≥ 2000ms (대시보드의 "위험"과 같은 기준). 서비스 전체 집계 기준이라, 인스턴스 하나만 나빠서 대시보드 카드만 "위험"인 경우는 알리지 않습니다. 트랜잭션이 20건 미만이거나 없으면 판단을 보류하고 상태를 유지합니다(트래픽이 끊겼다고 "해소"로 보지 않음) |
| SLO 빠른 소진 | SLO의 1시간·5분 소진율이 모두 14.4배 이상 (Google SRE 다중 윈도 기준). 서비스 음소거와 최소 트랜잭션(직전 5분 요청 수)을 따르며, 둘 중 하나라도 내려가면 해소 |
| 인스턴스 응답 없음 | 최근 15분 안에 보였던 인스턴스가 60초 넘게 데이터(트레이스·로그·지표)를 보내지 않음. 같은 서비스에 그 뒤(2분 여유)로 새 인스턴스가 떠 있으면 재시작·배포로 id가 바뀐 것으로 보고 알리지 않습니다 |
| 데이터 수신 중단 (시스템 전체) | 들어오던 데이터가 모든 서비스에서 5분 이상 끊김 |
| 디스크 부족 (시스템 전체) | ClickHouse 디스크 여유 공간이 10% 또는 5GB 미만 (12%·6GB 이상이면 해소) |

상태가 바뀔 때만 보냅니다: 발생 시 한 번, 해소 시 한 번(지속 시간 포함). 이력은 ClickHouse `everscope_alerts` 테이블(30일 보관)에 남아 서버를 재시작해도 중복 발송하지 않습니다. 전송에 실패하면 그 채널만 다음 주기에 다시 보냅니다.
15분 넘게 데이터가 없거나 새 인스턴스로 교체된 인스턴스는 "추적 종료"(노란색) 카드로 닫습니다. 정상 복구가 아닐 수 있으니 확인하세요.

주의: 평가는 앱 프로세스 안에서 돌기 때문에 everscope를 여러 대(레플리카)로 띄우면 각자 알림을 보냅니다. 스케일 아웃 시에는 평가를 한 곳(cron/리더)으로 옮기세요. 미해소 알림의 반복 알림(리마인더)은 아직 없습니다.

## 인증

모든 화면과 API(`/api/*`)는 로그인해야 볼 수 있습니다(외부 모니터링용 `/api/health`만 예외). 사내 LDAP/SSO 연동 없이 아이디·비밀번호만 씁니다. 사용자는 ClickHouse `everscope_users` 테이블에 저장되며(비밀번호는 scrypt 해시), 테이블은 첫 로그인 때 자동으로 만들어집니다.

```bash
AUTH_SECRET=...            # 필수. 32자 이상 임의 문자열 (예: openssl rand -base64 36). 세션 쿠키 서명 키이자 알림 채널 URL 암호화 키(바꾸면 URL을 다시 입력해야 함)
ADMIN_USERNAME=admin       # 선택. 사용자가 한 명도 없을 때 첫 로그인 시도에서 이 계정을 만듭니다
ADMIN_PASSWORD=...         # 선택. 10자 이상. 첫 계정이 생긴 뒤에는 쓰이지 않으니 지워도 됩니다
TRUST_PROXY=1              # 선택. 리버스 프록시 뒤일 때만. X-Forwarded-For의 마지막 값(프록시가 붙인 값)을 클라이언트 IP로 씁니다
```

- `AUTH_SECRET`이 없거나 32자 미만이면: 운영(`pnpm start`)에서는 보호된 모든 요청이 503이고 로그인할 수 없습니다(서버 로그에 원인 출력). 개발(`pnpm dev`)에서는 프로세스마다 임의 키를 만들어 쓰므로 서버를 재시작하면 다시 로그인해야 합니다.
- 역할: `admin`(설정 변경·사용자 관리)과 `viewer`(모든 화면 보기만). 뷰어에게 설정 화면은 읽기 전용으로 보이고, 저장 Server Action도 서버에서 관리자인지 다시 확인합니다. `ADMIN_USERNAME`으로 만든 첫 계정과, 역할 컬럼이 생기기 전부터 있던 사용자는 `admin`입니다.
- 화면에서 관리: 관리자는 오른쪽 위 사용자 메뉴의 **사용자 관리**(`/{locale}/settings/users`)에서 사용자 추가(아이디·초기 비밀번호·역할), 비밀번호 재설정, 역할 변경, 비활성화/활성화를 합니다. 자기 자신은 비활성화하거나 관리자에서 뺄 수 없고, 마지막 활성 관리자도 그렇게 할 수 없습니다. 모든 사용자는 아이디를 눌러 **내 계정**(`/{locale}/account`)에서 현재 비밀번호를 확인한 뒤 자기 비밀번호를 바꿀 수 있습니다(틀린 현재 비밀번호는 사용자별 15분에 5회까지).
- 명령줄에서 관리 (비밀번호는 입력이 화면에 보이지 않는 프롬프트, 또는 파이프로 stdin 첫 줄에서 읽습니다. 명령줄 인자로는 받지 않습니다). 복구용이라 위의 자기 자신·마지막 관리자 제한은 적용하지 않습니다.
  ```bash
  pnpm user:add kim                # 사용자 추가 (기본 역할 viewer)
  pnpm user:add lee --role admin   # 관리자 추가
  pnpm user:role kim admin         # 역할 변경 (admin | viewer)
  pnpm user:passwd kim             # 비밀번호 변경 (비활성 사용자는 다시 활성화)
  pnpm user:disable kim            # 비활성화
  ```
  아이디는 소문자 3~64자 `a-z 0-9 . _ -`, 비밀번호는 10자 이상.
- 세션: 서명된 쿠키 `everscope_session`(HttpOnly, SameSite=Lax, HTTPS 또는 운영 모드에서 Secure). 로그인 후 12시간 고정으로 만료되며 연장되지 않습니다. 운영 모드는 Secure 쿠키라 HTTPS(또는 localhost)로 접속해야 로그인이 유지됩니다.
- 로그인 실패 제한: 같은 IP+아이디 15분에 5회, 같은 IP 20회, 같은 아이디 100회(IP 위조 대비) 실패하면 15분 동안 막힙니다. 메시지는 늘 같아 아이디 존재 여부를 알려주지 않습니다.

한계

- 세션은 서버에 저장하지 않는 서명 쿠키입니다. 로그아웃은 그 브라우저의 쿠키만 지우므로, 탈취된 쿠키는 만료(최대 12시간)까지 유효합니다. 비밀번호 변경도 이미 로그인된 세션을 끊지 않습니다. 모든 세션을 즉시 끊으려면 `AUTH_SECRET`을 바꾸고 재시작하세요.
- 비활성화된(또는 지워진) 사용자는 다음 요청에서 로그인 화면으로 보내집니다. 프록시가 사용자 상태를 프로세스마다 15초 캐시하므로, 명령줄이나 다른 레플리카에서 비활성화하면 최대 15초 늦게 적용됩니다. ClickHouse에 닿지 않을 때는 프록시가 쿠키만 보고 통과시키며(화면은 어차피 실패), 설정 저장은 거부됩니다.
- 실패 횟수 제한은 프로세스 메모리에 있어서 재시작하면 초기화되고, 여러 대(레플리카)로 띄우면 각자 셉니다.
- Next.js는 앱 코드에 소켓 주소를 넘겨주지 않아서, `TRUST_PROXY` 없이 직접 노출하면 클라이언트가 X-Forwarded-For를 마음대로 보내 **IP별 제한(5회·20회)이 사실상 효과가 없습니다**. 남는 것은 아이디별 100회 제한뿐이고, 이는 누구나 특정 아이디를 15분간 잠글 수 있다는 뜻이기도 합니다. 운영에서는 리버스 프록시 뒤에 두고 `TRUST_PROXY=1`을 켜세요.
- 권한은 `admin`/`viewer` 두 가지뿐입니다. 서비스별 접근 제한은 없어서 뷰어도 모든 데이터를 봅니다.

## 집계 테이블 (롤업)

원본 스팬(`otel_traces`)은 72시간만 보관합니다. 긴 기간 차트를 빠르게 그리고 더 오래 보려고, Server 스팬을 1분 단위로 미리 집계해 `everscope_span_1m`(90일 보관)에 쌓습니다.
행 하나 = (분, 서비스, 인스턴스 `service.instance.id`, 엔드포인트)의 호출 수·에러 수·응답 시간 합/최대·p50/p95/p99용 t-digest 상태.

- **적용**: `pnpm db:migrate` (또는 서버 시작 시 자동, `instrumentation.ts`). 테이블·머티리얼라이즈드 뷰(`everscope_span_1m_mv`)를 만들고, 처음 만들 때 한 번만 기존 원본 스팬을 백필합니다. 다시 실행해도 중복 집계하지 않습니다. 첫 실행은 늦게 들어오는 스팬을 기다리느라 1~2분 걸립니다.
- **새 데이터만**: 머티리얼라이즈드 뷰는 생성 이후 들어오는 insert만 봅니다. 그래서 뷰는 "생성 시점의 다음 정각 분 이후" 스팬만, 백필은 그 이전 스팬만 집계해 겹치지 않게 나눕니다. 그 경계 분 이전 스팬이 30초 넘게 늦게 들어오면 롤업에서 빠질 수 있습니다.
- **어디에 쓰나**: 서비스 상세에서 1시간 초과 기간(6시간·24시간·7일)의 TPS/에러/응답 시간 차트, 엔드포인트 표, 인스턴스 표의 트래픽 지표. 1시간 이하는 원본 스팬을 그대로 읽습니다(정확·최신). 런타임 지표와 로그는 원본만 있어 최근 72시간까지만 보입니다.
- **근사값**: 호출 수·에러 수·평균·최대는 정확합니다. p95는 t-digest 근사라 순위 오차는 작지만(약 0.1%p), 분포가 둘로 갈린 경우(빠른 응답 대부분 + 아주 느린 일부) p95 값 자체는 원본 대비 수십 % 달라질 수 있습니다. 원본 화면의 `quantile`도 샘플링 근사입니다.
- **백필 안전장치**: 백필은 고정 query_id로 돌고, 시작 전에 경계 이전 행을 지운 뒤 다시 넣으므로 실패·타임아웃 후 재시도해도 두 번 세지 않습니다. 테이블을 만든 프로세스가 백필 전에 죽으면, 경계 5분 뒤 다음 실행(서버 시작·`db:migrate`)이 비어 있는 이력을 채웁니다. 롤업 테이블이 아직 없으면 서비스 화면은 원본 스팬으로 대신 계산합니다(최대 72시간).
- **스키마 변경**: 코드의 테이블·뷰 정의를 바꿔도 기존 설치에는 자동 반영되지 않습니다(`IF NOT EXISTS`). 직접 `ALTER`하거나 아래처럼 다시 만드세요. 다시 만들면 이력은 원본이 남아 있는 최근 72시간만 복구됩니다.
- **수집 영향**: 뷰는 컬렉터의 `otel_traces` insert 안에서 동기로 실행되므로, 뷰가 실패하면 원본 스팬 insert도 실패합니다. 수집이 막히면 뷰부터 지우세요(`DROP TABLE everscope_span_1m_mv`). 뷰만 지웠다 다시 만들면 그 사이 구간은 롤업에서 빠집니다.
- **다시 만들기**: 뷰를 먼저 지워야 합니다(뷰가 없는 테이블을 가리키면 수집 insert가 실패). `DROP TABLE everscope_span_1m_mv; DROP TABLE everscope_span_1m;` 후 `pnpm db:migrate`.

## 구조

- `app/[lang]/` — 화면 (Next 16 App Router, Cache Components)
- `app/api/xview/` — X-View 폴링 API
- `i18n/` — 다국어 (ko, en). 화면별 파일, `ko: typeof en`으로 누락 키는 타입 에러
- `lib/clickhouse.ts` — ClickHouse HTTP 쿼리 (파라미터 바인딩)
- `lib/alerts.ts`, `lib/alerts-run.ts`, `instrumentation.ts` — 알림 (규칙·Teams 카드 / 주기 실행)
- `lib/health.ts`, `app/api/health/` — 자체 상태 점검 (데이터 수신·디스크·저장 공간, 공개 헬스 엔드포인트)
- `lib/alert-channels.ts`, `lib/alert-formats.ts`, `lib/alert-delivery.ts` — 알림 채널 (저장·암호화 / Slack·Discord·JSON 형식 / 전송·재시도)
- `proxy.ts`, `lib/auth/` — 로케일 리다이렉트(`Accept-Language`)와 로그인 검사, 세션·비밀번호·사용자 관리 ([인증](#인증))
- `app/(auth)/[lang]/login/` — 로그인 화면 (앱 셸 없이 별도 루트 레이아웃)
- `scripts/users.ts` — `pnpm user:*` CLI
- `lib/rollups.ts`, `scripts/db-migrate.ts` — 1분 집계 테이블 (스키마·백필 / 원본·롤업 선택)
- `lib/slo.ts` — SLO 테이블(`everscope_slos`)·에러 버짓/소진율 계산. 가용성은 요청 단위(롤업 calls/errors), 지연은 분 단위(1분 p99 ≤ 기준이면 좋은 분: 롤업 t-digest로는 "기준 이하 요청 수"를 셀 수 없음. 나쁜 1분 하나로 호출되지 않도록 지연 목표는 99.5%까지)
- `lib/active.ts`, `samples/otel-active-extension/` — 액티브 서비스 (스냅숏 조회·구간 / 진행 중 요청을 로그로 보내는 Java agent 확장)
- `otel/collector.yaml`, `docker-compose.yml` — 로컬 수집 스택
- `otel/masking.yaml`, `scripts/check-masking.ts` — 저장 전 마스킹 규칙 (개발·운영 공유 / 실제 Collector로 검사)
- `Dockerfile`, `deploy/` — 운영 스택 (앱 이미지, compose, Collector 토큰 인증, 설정 백업). [운영 설치](#운영-설치)

환경 변수 (기본값은 로컬 스택 기준): `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DB` (알림용은 [알림](#알림), 인증은 [인증](#인증) 참고)
