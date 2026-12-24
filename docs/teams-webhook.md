# Microsoft Teams 웹훅 알림 연동

everscope는 서비스 장애나 인스턴스 응답 없음을 감지하면 Teams 채널로 Adaptive Card를 보냅니다.
대시보드를 보고 있지 않아도 채널에서 바로 상황을 알 수 있고, 카드의 버튼을 누르면 해당 서비스 화면이 열립니다.

- 알림 평가와 이력 기록은 채널 설정과 관계없이 항상 동작합니다. Teams로 받으려면 화면에서 Teams 채널을 추가하거나([알림 채널](alert-channels.md)) 서버 환경변수 `TEAMS_WEBHOOK_URL`을 설정합니다. 이 문서는 URL을 만드는 법과 환경변수 방식을 설명합니다.
- 관련 코드: `lib/alerts.ts`(규칙 판정·카드 생성·전송), `lib/alerts-run.ts`(주기 실행·이력 저장), `lib/alert-delivery.ts`(채널별 전송·재시도), `instrumentation.ts`(서버 시작 시 기동), `scripts/send-test-alert.ts`(테스트 발송)

## 1. Teams에서 웹훅 URL 만들기

Teams의 **Workflows**(Power Automate)로 웹훅을 만듭니다.
예전 방식인 Office 365 커넥터의 "Incoming Webhook"은 Microsoft가 폐기 중이라 새로 만들지 않는 것을 권장합니다. everscope가 보내는 메시지 형식은 두 방식 모두에서 동작하므로, 이미 쓰던 커넥터 URL이 있다면 당분간은 그대로 써도 됩니다.

1. 알림을 받을 Teams 채널에서 채널 이름 옆 `…` → **Workflows**를 엽니다.
2. 템플릿 **"웹후크 요청이 수신되면 채널에 게시"**(Post to a channel when a webhook request is received)를 고릅니다.
3. 워크플로 이름(예: `everscope 알림`)을 정하고, 게시할 팀과 채널을 확인한 뒤 만듭니다.
4. 마지막 화면에 나오는 **HTTP POST URL**을 복사합니다. 이 URL을 알림 채널 화면이나 `TEAMS_WEBHOOK_URL`에 넣습니다.

> 이 URL을 아는 사람은 누구나 그 채널에 글을 올릴 수 있습니다. 비밀번호처럼 다루고 저장소에 커밋하거나 메신저에 붙여 넣지 마세요.
> 유출이 의심되면 Teams의 Workflows 관리 화면에서 워크플로를 삭제하고 새로 만든 뒤 URL을 교체하세요.

카드는 워크플로를 만든 사람의 이름으로 "Workflows를 통해" 게시됩니다. 퇴사 등으로 그 계정이 비활성화되면 워크플로가 멈출 수 있으니, 공용 계정이나 팀 소유자 계정으로 만드는 편이 안전합니다.

## 2. everscope 설정

알림 채널 화면(`/ko/alerts/channels`)에서 종류 **Teams**로 추가하면 재시작 없이 다음 평가부터 적용됩니다. 환경변수로 설정하려면 아래를 따르세요.

everscope 서버의 환경변수(로컬에서는 프로젝트 루트의 `.env`, `.gitignore`에 포함되어 있음)에 설정합니다.

```bash
TEAMS_WEBHOOK_URL=https://...          # 1단계에서 복사한 URL. 화면에 읽기 전용 '환경 변수' 채널로 표시
EVERSCOPE_URL=https://apm.example.com  # 카드의 "everscope에서 보기" 버튼이 여는 주소 (기본 http://localhost:3000)
ALERT_INTERVAL_SEC=60                  # 규칙 평가 주기(초). 기본 60, 최소 15, 최대 86400
ALERT_LOCALE=ko                        # 카드 언어 ko | en (기본 ko)
```

| 변수 | 잘못 넣었을 때 |
|---|---|
| `TEAMS_WEBHOOK_URL` | `https://`가 아니면 이 채널만 무시하고(평가와 다른 채널은 계속 동작) 서버 로그에 `[alerts] TEAMS_WEBHOOK_URL must be an https URL` 출력. 로컬 테스트용 `http://localhost`, `http://127.0.0.1`만 예외 |
| `EVERSCOPE_URL` | http(s) 주소가 아니면 로그에 원인을 출력하고 `http://localhost:3000`으로 링크. 운영에서는 사용자가 브라우저로 여는 실제 주소를 넣으세요 (설정하지 않으면 카드 버튼이 localhost로 연결됨) |
| `ALERT_INTERVAL_SEC` | 숫자가 아니면 60, 15 미만이면 15로 처리 |
| `ALERT_LOCALE` | `en`이 아니면 모두 `ko` |

## 3. 테스트 발송

```bash
pnpm alerts:test
```

`.env`를 읽어 **[테스트]** 표시가 붙은 샘플 카드(가상의 `sample-api` 서비스) 한 장을 보냅니다.
출력은 결과만 보여 주고 URL은 찍지 않습니다.

- `OK: webhook answered 202` → 성공. Workflows 웹훅은 202(Accepted)로 답하며, 카드는 몇 초 안에 채널에 올라옵니다.
- `FAILED: webhook answered 4xx/5xx` → 아래 [문제 해결](#문제-해결) 참고
- `TEAMS_WEBHOOK_URL is not set or not an https URL` → `.env` 값 확인

## 4. 서버 재시작

환경변수는 서버가 시작될 때 읽습니다. 설정을 바꾼 뒤에는 everscope 서버(`pnpm start` 또는 `pnpm dev`)를 다시 시작하세요.
이후 `ALERT_INTERVAL_SEC`마다 규칙을 평가합니다. 평가가 실패하면 서버 로그에 `[alerts] evaluation failed: ...`가 남고 다음 주기에 다시 시도합니다.

## 알림 규칙

| 규칙 | 발생 조건 | 해소 조건 |
|---|---|---|
| **서비스 위험** | 최근 5분 동안 Server 트랜잭션이 20건 이상이면서 에러율 ≥ 5% 또는 p95 ≥ 2000ms (대시보드의 "위험"과 같은 기준) | 같은 집계에서 기준 아래로 내려감 |
| **SLO 빠른 소진** | SLO(`/slo` 화면에서 관리자가 등록)의 1시간·5분 소진율이 모두 ≥ 14.4배. 1분 집계 테이블 기준, 직전 5분 요청이 최소 트랜잭션 수 이상일 때만 | 1시간 또는 5분 소진율이 14.4배 아래로 내려감, 또는 SLO 삭제. 트래픽이 끊기면 판단을 보류 |
| **인스턴스 응답 없음** | 최근 15분 안에 보였던 인스턴스가 60초 넘게 트레이스·로그·지표를 하나도 보내지 않음 | 그 인스턴스가 다시 데이터를 보냄 |

판정 세부 사항:

- 서비스 위험은 **서비스 전체** 집계 기준입니다. 인스턴스 하나만 나빠서 대시보드의 인스턴스 표시만 "위험"인 경우는 알리지 않습니다.
- 트랜잭션이 20건 미만이면 표본이 너무 적어 판단을 보류하고 이전 상태를 유지합니다. 트래픽이 끊겼다고 "해소"로 보지 않습니다.
- 재시작·배포로 인스턴스 id가 바뀐 경우(같은 서비스에 2분 여유 안에서 새 인스턴스가 뜬 경우)는 응답 없음으로 알리지 않습니다. 인스턴스 id는 `service.instance.id` 리소스 속성으로 정합니다 (README의 "인스턴스 구분" 참고).

## 카드 종류

상태가 **바뀔 때만** 보냅니다. 같은 장애가 계속되는 동안 매 주기 반복해서 보내지 않습니다.

| 카드 | 색 | 언제 |
|---|---|---|
| [발생] | 빨강 | 규칙 조건을 처음 만족했을 때. 에러율·p95·트랜잭션 수 또는 마지막 수신 시각과 판정 조건을 함께 표시 |
| [해소] | 초록 | 정상으로 돌아왔을 때. 지속 시간 포함 |
| [추적 종료] | 노랑 | 인스턴스가 15분 넘게 데이터를 보내지 않거나 새 인스턴스로 교체되어 더 추적하지 않을 때. 정상 복구가 아닐 수 있으니 확인 필요 |

모든 카드에는 **everscope에서 보기** 버튼이 있고, `EVERSCOPE_URL` 기준으로 해당 서비스(인스턴스 알림이면 그 인스턴스로 필터된) 화면을 엽니다.

전송 형식은 아래와 같은 메시지 봉투에 Adaptive Card 1.4를 담은 JSON입니다. Workflows 웹훅과 레거시 커넥터 모두 이 형식을 받습니다.

```json
{
  "type": "message",
  "attachments": [
    {
      "contentType": "application/vnd.microsoft.card.adaptive",
      "content": {
        "type": "AdaptiveCard",
        "version": "1.4",
        "body": ["제목(RichTextBlock)", "지표(FactSet)"],
        "actions": [{ "type": "Action.OpenUrl", "title": "everscope에서 보기", "url": "..." }]
      }
    }
  ]
}
```

서비스·인스턴스 이름은 텔레메트리에서 온 값이라, 마크다운으로 해석되지 않는 일반 텍스트(TextRun)로만 넣습니다.

## 이력과 중복 방지

감지한 상태 변화는 채널 유무나 전송 성공 여부와 관계없이 ClickHouse `everscope_alerts` 테이블에 기록되고 30일 뒤 자동 삭제됩니다.
서버를 재시작해도 이 기록을 보고 이어서 판단하므로 같은 알림을 다시 보내지 않습니다.
전송이 실패하면 그 채널만 다음 주기에 다시 보냅니다(횟수 제한과 재시작 시 동작은 [전송과 재시도](alert-channels.md#전송과-재시도) 참고).

최근 이력 확인:

```sql
SELECT ts, rule, service, instance, state, summary
FROM everscope_alerts
ORDER BY ts DESC
LIMIT 20;
```

```bash
# 로컬 docker compose 환경
docker compose exec clickhouse clickhouse-client --user otel --password otel -d otel \
  -q "SELECT ts, rule, service, instance, state, summary FROM everscope_alerts ORDER BY ts DESC LIMIT 20"
```

## 실제 채널 없이 로컬에서 확인하기

`TEAMS_WEBHOOK_URL`은 `http://localhost`를 예외로 허용하므로, 받은 요청을 출력만 하는 수신기로 동작을 확인할 수 있습니다.

```bash
# 터미널 1: 받은 카드를 출력하는 가짜 웹훅 (Workflows처럼 202로 응답)
node -e 'require("http").createServer((q,s)=>{let b="";q.on("data",c=>b+=c).on("end",()=>{console.log(new Date().toISOString(),JSON.parse(b).attachments[0].content.body[0].inlines[0].text);s.writeHead(202).end()})}).listen(9999)'
```

```bash
# 터미널 2: 테스트 카드 발송
TEAMS_WEBHOOK_URL=http://localhost:9999 pnpm alerts:test
```

규칙까지 확인하려면 같은 값으로 everscope 서버를 띄운 뒤 샘플 인스턴스 하나를 멈춥니다.
60초 남짓 뒤 [발생] 카드가, 다시 띄우면 [해소] 카드가 찍힙니다.

```bash
docker compose stop kotlin-api-2    # 응답 없음 → [발생]
docker compose start kotlin-api-2   # 다시 수신 → [해소]
```

## 알림 화면과 서비스별 규칙

사이드바의 **알림**(`/ko/alerts`)에서 기록된 알림을 볼 수 있습니다. 헤더에서 고른 서비스(인스턴스)로 범위가 좁혀집니다.

- **현재 발생 중**: 해소되지 않은 알림(최대 100건, 넘으면 `100+`). 시작 시각, 최근 상태, 서비스 화면 링크(서비스 위험이면 오류 트레이스 검색 링크도)
- **알림 이력**: 발생과 그다음 해소를 한 건으로 묶어 시작·종료(진행 중)·지속 시간을 보여 줍니다. 인스턴스가 다시 보고하지 않고 끝난 건은 카드처럼 **추적 종료**로 표시합니다. `?range=24h|7d|30d`(기본 7d), `?rule=service_critical|instance_down`으로 거르며 최근 200건까지 표시합니다.
- **요약**: 기간 안의 규칙별 건수와 발생 시간 합계

보낼 수 있는 채널이 없으면 기록만 되고 전송되지 않는다는 안내가 화면 위에 나옵니다.

**규칙 설정**(`/ko/alerts/settings`)에서 서비스별로 다음을 바꿀 수 있습니다. 로그인한 사용자는 누구나 바꿀 수 있고, 마지막으로 바꾼 사람과 시각이 남습니다.

| 항목 | 기본값 | 범위 |
|---|---|---|
| 에러율 기준 | 5% | 0 초과 ~ 100 |
| p95 기준 | 2000ms | 1~600000 |
| 최소 트랜잭션(5분) | 20 | 1~100000 정수 |
| 서비스 위험 / 인스턴스 응답 없음 | 켜짐 | 규칙별 켜기·끄기 |
| 음소거 | 없음 | 1시간 / 4시간 / 24시간 / 해제할 때까지 |

- 빈 칸은 기본값을 따릅니다. 대시보드·토폴로지·서비스 화면(인스턴스 표, 엔드포인트 에러율)의 상태 색도 같은 서비스별 에러율·p95 기준을 씁니다(경고 색은 그 1/5·1/2, 음소거·꺼짐과 무관, 전체 p95·에러율 KPI 타일은 기본값).
- 음소거 중이거나 꺼진 규칙은 새 [발생]을 보내지 않습니다. 이미 발생 중인 알림은 해소로 처리하지 않고 열린 채로 두었다가, 규칙이 다시 켜지면(음소거가 끝나면) 평상시처럼 판단해 [해소]를 보냅니다.
- 설정은 ClickHouse `everscope_alert_rules` 테이블(서비스별 최신 행이 유효)에 저장되고, 스케줄러가 매 주기 읽으므로 다음 평가부터 적용됩니다. 테이블은 처음 쓸 때 또는 `pnpm db:migrate`로 만들어집니다.

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| `answered 400` | 워크플로의 트리거가 웹훅 요청이 맞는지, 템플릿을 수정하면서 카드 게시 단계의 입력이 바뀌지 않았는지 확인 |
| `answered 401` / `403` | 워크플로 트리거의 "트리거할 수 있는 사람" 설정이 막혀 있거나 URL이 잘렸을 수 있음. URL 전체(쿼리 문자열의 `sig=...` 포함)를 복사했는지 확인 |
| `answered 404` | 워크플로가 삭제·비활성화됨. 새로 만들고 URL 교체 |
| `request failed: TimeoutError` / `ENOTFOUND` | 서버에서 Microsoft 쪽으로 나가는 HTTPS(443)가 방화벽·프록시에 막혔는지 확인 |
| 테스트는 되는데 실제 알림이 안 옴 | 서버를 재시작했는지, 서버 로그의 `[alerts]` 메시지, 트래픽이 5분에 20건 이상인지(서비스 위험), `everscope_alerts`에 기록이 있는지 확인 |
| 202인데 채널에 안 보임 | Teams의 Workflows 실행 기록에서 실패한 단계 확인. 워크플로 소유자 계정이 비활성화되었을 수 있음 |
| 같은 알림이 여러 번 옴 | everscope를 여러 대(레플리카)로 띄운 경우. 아래 제한 사항 참고 |

## 제한 사항

- 평가는 everscope 앱 프로세스 안에서 돕니다. 서버를 여러 대로 띄우면 **각 서버가 따로 알림을 보냅니다**. 스케일 아웃할 때는 everscope를 한 대만 실행하거나 평가를 별도 작업으로 옮기세요.
- 해소되지 않은 알림을 일정 간격으로 다시 알려 주는 리마인더는 아직 없습니다.
- 에러율·p95·최소 트랜잭션은 서비스별로 바꿀 수 있지만(위 "규칙 설정"), 판정 구간(5분)과 응답 없음 기준(60초)은 코드 상수입니다.
- 모든 알림이 켜져 있는 모든 채널로 갑니다. 서비스별로 다른 채널에 보내는 기능은 없습니다.
