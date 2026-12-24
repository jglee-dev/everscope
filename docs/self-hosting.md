# 집 미니 PC에 운영 설치하기 (Docker + Cloudflare Tunnel)

미니 PC 한 대(Ubuntu + Docker)에 ClickHouse, OTel Collector, everscope를 띄우고, 공유기 포트를 열지 않고 Cloudflare Tunnel로 내 도메인에 노출하는 방법입니다.

```
[서비스들] --OTLP/HTTPS--> otlp.<도메인> ─┐
[브라우저] ------HTTPS-----> everscope.<도메인> ─┤ Cloudflare ── 터널(밖으로 나가는 연결) ── cloudflared ─┬─ otel-collector:4318 ─> clickhouse
                                                                                                   └─ everscope:3000 ──────> clickhouse
```

- 파일: `deploy/compose.yml`(스택), `deploy/collector.yaml`(Collector 설정), `otel/masking.yaml`([민감 정보 마스킹](masking.md) 규칙), `deploy/.env.example`(환경 변수), `deploy/backup.sh`(설정 백업), 루트 `Dockerfile`(앱 이미지)
- 샘플 앱과 트래픽 생성기는 없습니다. 개발용 스택(`docker-compose.yml`)과는 별개입니다.
- 호스트 밖으로 열리는 포트는 없습니다. everscope만 확인용으로 `127.0.0.1:3000`에 붙고, 외부 접속은 모두 터널로 들어옵니다.

## 1. 하드웨어

- **RAM 16GB 이상**: ClickHouse가 기본으로 RAM의 90%까지 씁니다. 다른 용도와 같이 쓰면 `deploy/compose.yml`의 clickhouse에 `mem_limit: 8g`처럼 상한을 두세요.
- **NVMe SSD**: 스팬이 계속 들어오고 병합(merge)되므로 디스크 쓰기가 많습니다. SD카드·USB 메모리·HDD는 피하세요. 용량은 트래픽에 따라 다르니 운영하면서 아래 [디스크 사용량](#디스크-사용량)으로 확인합니다(원본 72시간, 1분 집계 90일 보관).
- **UPS 권장**: 정전으로 쓰기 도중 꺼지면 ClickHouse 데이터 조각이 깨질 수 있습니다([정전 후](#정전-후)).
- 유선 랜 권장. BIOS에서 "전원 복구 시 자동 켜기(Restore on AC power loss)"를 켜 두면 정전 후 스스로 올라옵니다.

## 2. Ubuntu와 Docker

- Ubuntu Server LTS 설치: https://ubuntu.com/download/server
- Docker Engine + Compose 플러그인: https://docs.docker.com/engine/install/ubuntu/ (apt 저장소 방식). 설치 후 `sudo usermod -aG docker $USER`로 sudo 없이 쓰고 다시 로그인합니다.
- 부팅 시 Docker 자동 시작: `sudo systemctl enable docker`. 컨테이너는 `restart: unless-stopped`라 Docker가 뜨면 같이 올라옵니다.

## 3. 설치

```bash
git clone <저장소 주소> everscope && cd everscope
cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
```

`deploy/.env`를 채웁니다. 비밀값은 `openssl`로 만듭니다(파일 안 주석에 각 명령이 있습니다).

| 변수 | 내용 |
|---|---|
| `CLICKHOUSE_PASSWORD` | ClickHouse `otel` 사용자 비밀번호. `openssl rand -hex 24` |
| `OTLP_TOKEN` | 서비스가 데이터를 보낼 때 붙이는 토큰. `openssl rand -hex 32` |
| `AUTH_SECRET` | 로그인 세션 서명 키이자 알림 채널 URL 암호화 키(32자 이상, 바꾸지 말고 보관). `openssl rand -base64 36` |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | 첫 관리자 계정(비밀번호 10자 이상). `$`가 들어가면 Compose가 값을 바꾸므로 작은따옴표로 감싸거나(`ADMIN_PASSWORD='...'`) `openssl rand -base64 18`로 만드세요. 첫 로그인 뒤에는 `ADMIN_PASSWORD`를 지워도 됩니다 |
| `TUNNEL_TOKEN` | Cloudflare Tunnel 토큰 (4단계) |
| `EVERSCOPE_URL` | `https://everscope.<도메인>`. 알림 메시지의 링크 주소 |
| `TEAMS_WEBHOOK_URL`, `ALERT_LOCALE` | 선택. 환경 변수로 지정하는 [Teams 채널](teams-webhook.md)과 메시지 언어. 알림 평가는 항상 동작하며, 채널은 화면에서 추가할 수 있습니다([알림 채널](alert-channels.md)) |
| `EVERSCOPE_PORT` | 확인용 로컬 포트(기본 3000, `127.0.0.1`에만 열림) |

ClickHouse 사용자·DB 이름(`otel`), `CLICKHOUSE_URL`, `TRUST_PROXY=1`은 `deploy/compose.yml`에 고정돼 있습니다. `TRUST_PROXY=1`은 X-Forwarded-For의 마지막 값(Cloudflare가 붙인 실제 접속 IP)을 로그인 실패 제한에 쓰게 합니다. everscope는 cloudflared와 `127.0.0.1`로만 닿으므로 이 값을 위조할 수 없습니다.

먼저 터널 없이 띄워 확인합니다.

```bash
docker compose -f deploy/compose.yml up -d --build
docker compose -f deploy/compose.yml ps          # clickhouse와 everscope가 healthy, 나머지 Up
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/ko/login   # 200
```

everscope 전용 테이블은 각 화면을 처음 쓸 때, 집계 테이블은 서버 시작 시(Collector가 시작하며 `otel_traces`를 만든 뒤) 자동으로 만들어집니다. 한 번에 미리 만들려면(업데이트 후에도 실행 권장):

```bash
docker compose -f deploy/compose.yml exec everscope node scripts/db-migrate.ts
```

마이그레이션은 집계 테이블부터 만들고 여기에 `otel_traces`가 필요합니다. Collector가 아직 시작하지 않았다면 첫 단계에서 실패하고 나머지 테이블도 만들지 않으니, `docker compose -f deploy/compose.yml ps`에서 otel-collector가 Up인지 확인한 뒤 다시 실행하세요.

## 4. Cloudflare Tunnel

도메인이 Cloudflare에 등록(네임서버가 Cloudflare)돼 있어야 합니다.

1. Cloudflare 대시보드 → **Zero Trust** → **Networks** → **Tunnels** → **Create a tunnel** → **Cloudflared** → 이름(예: `everscope`).
2. 설치 안내에 나오는 명령의 `--token` 뒤 긴 값만 복사해 `deploy/.env`의 `TUNNEL_TOKEN`에 넣습니다. (안내의 `cloudflared` 설치 명령은 실행하지 않습니다. 컨테이너로 띄웁니다)
3. **Public Hostname** 두 개를 추가합니다. 서비스 주소는 compose 네트워크 안의 이름입니다.

   | Public hostname | Service |
   |---|---|
   | `everscope.<도메인>` | `HTTP` · `everscope:3000` |
   | `otlp.<도메인>` | `HTTP` · `otel-collector:4318` |

4. `deploy/.env`의 `COMPOSE_PROFILES=tunnel` 주석을 풀고 다시 띄웁니다. 이후 모든 `docker compose -f deploy/compose.yml ...` 명령에 cloudflared가 포함됩니다.
   ```bash
   docker compose -f deploy/compose.yml up -d --build
   docker compose -f deploy/compose.yml logs cloudflared   # "Registered tunnel connection"
   ```

확인:

```bash
# 브라우저로 https://everscope.<도메인> → 로그인 화면, ADMIN_USERNAME / ADMIN_PASSWORD로 로그인
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://otlp.<도메인>/v1/traces -H 'Content-Type: application/json' -d '{}'   # 401 (토큰 없음)
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://otlp.<도메인>/v1/traces -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $(grep ^OTLP_TOKEN= deploy/.env | cut -d= -f2-)" -d '{}'                                        # 200
```

gRPC(4317)는 터널로 내보내지 않습니다. 서비스는 OTLP/HTTP(`http/protobuf`)로 보냅니다.

## 5. 서비스에서 데이터 보내기

모든 OTel SDK·에이전트에 공통인 환경 변수입니다. 헤더 값의 공백은 `%20`으로 씁니다(OTel 규격).

```bash
OTEL_SERVICE_NAME=my-api
OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp.<도메인>
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<OTLP_TOKEN>
OTEL_RESOURCE_ATTRIBUTES=service.instance.id=<호스트/파드 이름>,service.version=<버전>
```

- **Java / Kotlin**: [OTel Java Agent](https://github.com/open-telemetry/opentelemetry-java-instrumentation) + 액티브 서비스 확장([samples/otel-active-extension](../samples/otel-active-extension/), `gradle jar` → `build/libs/active.jar`)
  ```bash
  java -javaagent:opentelemetry-javaagent.jar -Dotel.javaagent.extensions=/path/active.jar -jar app.jar
  ```
- **Node**: `@opentelemetry/auto-instrumentations-node`
  ```bash
  node --require @opentelemetry/auto-instrumentations-node/register index.js
  ```
  traces·metrics·logs 모두 보내려면 `OTEL_TRACES_EXPORTER=otlp OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp`.

토큰을 바꾸려면 `deploy/.env`의 `OTLP_TOKEN`을 바꾸고 `docker compose -f deploy/compose.yml up -d otel-collector` 후 모든 서비스의 헤더를 바꿉니다.

**샘플링은 끄세요.** everscope는 저장된 스팬으로 TPS, 에러율, p95, SLO, 이상 탐지 기준선을 계산하므로, 스팬을 버리면 이 숫자가 모두 틀어집니다. `deploy/collector.yaml`의 `tail_sampling`은 주석으로만 두었고, SDK의 `OTEL_TRACES_SAMPLER`도 기본값(전부 수집)으로 두세요.

## 6. 보안 점검표

- [ ] SSH는 키 로그인만: `/etc/ssh/sshd_config`에서 `PasswordAuthentication no`, `PermitRootLogin no` 후 `sudo systemctl restart ssh`
- [ ] 방화벽: `sudo ufw default deny incoming && sudo ufw allow OpenSSH && sudo ufw enable`. Docker가 게시한 포트는 ufw를 우회하므로, compose에 `127.0.0.1:` 없는 `ports:`를 추가하지 마세요
- [ ] 자동 보안 업데이트: `sudo apt install unattended-upgrades && sudo dpkg-reconfigure -plow unattended-upgrades`
- [ ] ClickHouse 포트(8123/9000)는 열지 않습니다. 관리가 필요하면 `docker compose -f deploy/compose.yml exec clickhouse clickhouse-client --user otel --password` (비밀번호 입력 프롬프트)
- [ ] `deploy/.env`는 `chmod 600`, 저장소에 커밋하지 않습니다(`.gitignore`에 있음). 모든 비밀값은 `openssl`로 만든 값
- [ ] [민감 정보 마스킹](masking.md)이 가리지 못하는 것을 확인하고, 비밀값은 서비스에서 애초에 로그·속성으로 남기지 않습니다
- [ ] 첫 로그인 후 `ADMIN_PASSWORD`를 `deploy/.env`에서 지웁니다
- [ ] UI 앞에 **Cloudflare Access**(Zero Trust → Access → Applications, `everscope.<도메인>`에 이메일 OTP 등)를 두는 것을 권장합니다. 외부 모니터링을 쓴다면 `/api/health`만 예외로 둡니다([외부 모니터링](#외부-모니터링)). `otlp.<도메인>`에는 두지 마세요(SDK가 로그인할 수 없음). 대신 토큰이 그 역할을 합니다
- [ ] Cloudflare의 Bot Fight Mode 등이 `otlp.<도메인>`의 POST를 막지 않는지 확인합니다

## 7. 운영

### 외부 모니터링

혼자 돌아가는 PC라서, 멈춘 것을 알려 줄 무언가가 **PC 밖에** 있어야 합니다. 무료 업타임 서비스(UptimeRobot, Better Stack, Cloudflare Health Checks 등)에 아래 주소를 등록하고, 상태 코드가 200이 아니면 알리도록 설정하세요. 확인 주기는 1~5분이면 충분합니다.

```
https://everscope.<도메인>/api/health
```

로그인 없이 열리는 유일한 데이터 주소입니다. 누구나 볼 수 있으므로 아래 값만 답하고 버전, 호스트, 용량, 서비스 이름, 오류 내용은 담지 않습니다. 결과는 약 10초 동안 재사용하므로 자주 호출해도 ClickHouse에 부담이 없습니다.

```json
{ "status": "ok", "database": "ok", "ingest": "ok" }
```

| 코드 | `status` | 뜻 |
|---|---|---|
| 200 | `ok` | 앱과 ClickHouse가 정상이고 데이터가 들어오는 중(`ingest: "ok"`), 또는 아직 한 번도 받은 적 없는 새 설치(`ingest: "none"`) |
| 503 | `degraded` | ClickHouse는 정상이지만 5분 넘게 어떤 서비스에서도 데이터가 들어오지 않음(`ingest: "stale"`) |
| 503 | `down` | ClickHouse에 3초 안에 연결되지 않음(`database: "down"`, `ingest: "unknown"`) |
| 그 외(502, 530, 시간 초과) | - | everscope 컨테이너, 터널, 인터넷, PC 전원 중 하나가 꺼짐 |

ClickHouse가 막 시작한 뒤 5분 동안은 보내는 쪽이 다시 연결할 시간을 주기 위해 `stale`로 보지 않습니다. 데이터를 5분보다 드물게 보내는 환경에서는 `stale`이 반복될 수 있습니다.

무엇이 무엇을 잡는지:

| 상황 | 외부 모니터링 | everscope 알림 | 컨테이너 healthcheck |
|---|---|---|---|
| PC 전원·인터넷·터널 끊김 | O | X (알림도 못 나감) | X |
| ClickHouse 멈춤 | O | X (이력이 ClickHouse에 있어 평가 불가) | clickhouse가 unhealthy |
| Collector 멈춤, 토큰·네트워크 문제로 전체 수신 중단 | O | O (데이터 수신 중단) | X |
| 디스크 부족 | X (가득 차서 수신이 멈춘 뒤에야) | O (디스크 부족, 10% 미만) | X |
| 서비스나 신호 하나만 안 들어옴 | X | 인스턴스 응답 없음 등 서비스별 규칙 | X |
| everscope 프로세스가 응답 없음 | O | X | everscope가 unhealthy (표시만 하고 재시작하지 않음) |

- **Cloudflare Access를 쓴다면** 업타임 서비스가 로그인 화면(302)을 받게 되므로 이 경로를 빼야 합니다. Zero Trust → Access → Applications에서 `everscope.<도메인>`, Path `api/health`로 애플리케이션을 하나 더 만들고 정책의 Action을 **Bypass**, 대상을 **Everyone**으로 둡니다. 더 구체적인 경로가 우선하므로 나머지 화면은 계속 보호됩니다. Bot Fight Mode가 업타임 서비스를 막지 않는지도 확인하세요.
- 로그인하면 **시스템 상태** 화면(`/ko/settings/status`, 뷰어도 가능)에서 신호별 마지막 수신, 테이블별 용량, 디스크 여유 공간, 하루 증가량, 1분 집계 지연, 알림 평가 결과를 볼 수 있습니다. ClickHouse가 멈춰도 열립니다.

### 업데이트

```bash
git pull
docker compose -f deploy/compose.yml up -d --build
docker compose -f deploy/compose.yml exec everscope node scripts/db-migrate.ts
docker compose -f deploy/compose.yml restart otel-collector   # Collector 설정·마스킹 규칙 파일의 변경 반영
docker image prune -f   # 이전 빌드의 이미지 정리
```

새 빌드마다 Server Action 키가 바뀌므로 열려 있던 브라우저 탭은 새로고침이 필요할 수 있습니다.

### 로그

```bash
docker compose -f deploy/compose.yml logs -f --tail=100 everscope        # clickhouse, otel-collector, cloudflared도 같은 방식
```

Docker 기본 로그 드라이버는 로그를 계속 쌓으므로 `/etc/docker/daemon.json`에 `{"log-driver": "local"}`을 두고 Docker를 재시작하면 크기가 제한됩니다(이후 만드는 컨테이너부터 적용).

### 사용자 관리

```bash
docker compose -f deploy/compose.yml exec everscope node scripts/users.ts add kim --role admin
```

`passwd`, `disable`, `role`도 같은 방식입니다([인증](../README.md#인증)). 비밀번호는 프롬프트로 입력합니다.

### 백업

`deploy/backup.sh`는 설정 테이블(`everscope_users`, `everscope_alert_rules`, `everscope_alert_channels`, `everscope_slos`, `everscope_error_status`, `everscope_alerts`)을 `deploy/backups/<UTC 시각>/`에 저장하고 최근 14개(`KEEP=`로 변경)만 남깁니다. 스팬·지표·로그는 72시간 보관이 설계이므로 백업하지 않습니다. 사용자 테이블에 비밀번호 해시가 있으니 백업 폴더는 외부에 공유하지 마세요.

```bash
crontab -e
30 3 * * * /home/<사용자>/everscope/deploy/backup.sh >> /home/<사용자>/everscope/deploy/backup.log 2>&1
```

복원 방법은 `deploy/backup.sh` 맨 위 주석에 있습니다(마이그레이션으로 테이블을 만든 뒤 테이블별 `TRUNCATE` + `INSERT ... FORMAT Native`).

알림 채널의 웹훅 URL은 `AUTH_SECRET`으로 암호화돼 있어 **복원하려면 백업할 때와 같은 `AUTH_SECRET`이 필요합니다**. `deploy/.env`도 안전한 곳에 따로 보관하세요. 값이 다르면 채널은 남지만 URL을 화면에서 다시 입력해야 합니다.

### 디스크 사용량

**시스템 상태** 화면(`/ko/settings/status`)에 테이블별 용량, 여유 공간, 하루 증가량이 나오고, 여유 공간이 10%(또는 5GB) 아래로 내려가면 [디스크 부족 알림](teams-webhook.md#시스템-전체-규칙)이 갑니다. 터미널에서는:

```bash
df -h /var/lib/docker
docker system df
docker compose -f deploy/compose.yml exec clickhouse sh -c 'clickhouse-client --user otel --password "$CLICKHOUSE_PASSWORD" -q "
  SELECT table, formatReadableSize(sum(bytes_on_disk)) AS size FROM system.parts
  WHERE active AND database = '\''otel'\'' GROUP BY table ORDER BY sum(bytes_on_disk) DESC"'
```

### 정전 후

전원이 돌아오면 Docker와 컨테이너가 스스로 올라옵니다. 쓰기 도중 꺼졌다면 ClickHouse가 깨진 데이터 조각을 발견하는데, `samples/clickhouse/merge-tree.xml`(`max_suspicious_broken_parts`)을 마운트해 두었으므로 테이블을 거부하지 않고 그 조각을 버리고 시작합니다. 직전 몇 초~몇 분의 스팬이 빠질 수 있습니다.

```bash
docker compose -f deploy/compose.yml ps                   # clickhouse가 healthy인지
docker compose -f deploy/compose.yml logs clickhouse | grep -i -E "broken|error" | tail
```

설정 테이블이 상했다면 백업에서 복원합니다.

## 주의

- 샘플링은 TPS·에러율·p95·SLO·이상 탐지를 틀리게 만듭니다. 끈 채로 운영하세요.
- 가정용 인터넷 약관이 서버 운영이나 대량 트래픽을 제한할 수 있으니 통신사 약관을 확인하세요.
- 회사 서비스의 텔레메트리(URL, SQL, 에러 메시지에 개인정보가 섞일 수 있고, [마스킹](masking.md)이 전부 가리지는 못함)를 집 PC에 두는 것이 회사 데이터 정책상 허용되는지 먼저 확인하세요.
