# 알림 채널

everscope는 알림을 항상 평가하고 상태가 바뀔 때마다 `everscope_alerts`에 기록합니다. 채널이 하나도 없어도 **알림** 화면에서 이력을 볼 수 있습니다.
채널을 추가하면 같은 알림을 켜져 있는 **모든 채널**로 보냅니다. 규칙과 판정 기준은 [Teams 웹훅 알림 연동](teams-webhook.md#알림-규칙)에 있습니다.

## 채널 추가

사이드바 **알림** → **알림 채널**(`/ko/alerts/channels`)에서 관리합니다. 추가·수정·켜기/끄기·삭제·테스트 전송은 관리자만 할 수 있고, 뷰어는 목록만 봅니다.

| 종류 | 보내는 형식 |
|---|---|
| Teams | Adaptive Card. URL 만드는 법은 [Teams 문서](teams-webhook.md#1-teams에서-웹훅-url-만들기) |
| Slack | Incoming Webhook (Block Kit + 알림용 텍스트) |
| Discord | 임베드. 멘션은 모두 꺼서 보냅니다 |
| 웹훅 (JSON) | 아래 [JSON 형식](#웹훅-json-형식) |

- URL은 `https://`만 받습니다. 개발 서버(`pnpm dev`)에서만 `http://localhost`, `http://127.0.0.1`을 허용합니다. 리다이렉트는 따라가지 않고 실패로 처리합니다.
- 채널은 최대 20개입니다.
- **테스트 전송**은 [테스트] 표시가 붙은 가상의 알림 한 건을 그 채널로만 보냅니다. 꺼 둔 채널에도 보낼 수 있고, 채널마다 10초에 한 번으로 제한합니다.
- 메시지 언어와 링크 주소는 서버 환경 변수 `ALERT_LOCALE`, `EVERSCOPE_URL`을 따릅니다. `EVERSCOPE_URL`이 잘못되면 로그를 남기고 `http://localhost:3000`으로 링크합니다.
- 서버에 `TEAMS_WEBHOOK_URL`이 있으면 **환경 변수** 채널로 함께 표시됩니다. 화면에서는 테스트만 할 수 있고, 끄려면 환경 변수를 지우고 서버를 다시 시작합니다.

### Slack URL 만들기

1. <https://api.slack.com/apps> → **Create New App** → **From scratch** → 앱 이름과 워크스페이스를 고릅니다.
2. **Incoming Webhooks** 메뉴에서 **Activate Incoming Webhooks**를 켭니다.
3. **Add New Webhook to Workspace** → 알림을 받을 채널을 고르고 허용합니다. (워크스페이스 정책에 따라 관리자 승인이 필요할 수 있습니다)
4. 생성된 `https://hooks.slack.com/services/...` URL을 복사해 종류 **Slack**으로 추가합니다.

### Discord URL 만들기

1. 알림을 받을 채널의 **채널 편집**(톱니바퀴) → **연동** → **웹후크** → **새 웹후크**. (웹후크 관리 권한이 필요합니다)
2. 이름과 채널을 확인하고 **웹후크 URL 복사**를 누릅니다.
3. `https://discord.com/api/webhooks/...` URL을 종류 **Discord**로 추가합니다. 뒤에 `/slack`이나 `/github`를 붙이지 마세요.

## URL 보관

웹훅 URL을 아는 사람은 누구나 그 채널에 글을 올릴 수 있으므로 비밀번호처럼 다룹니다.

- URL은 `AUTH_SECRET`에서 만든 키로 암호화(AES-256-GCM)해 `everscope_alert_channels` 테이블에 저장합니다. 저장한 뒤 화면에는 호스트만 나오고, 로그와 오류 메시지에도 URL을 남기지 않습니다. 수정할 때 URL을 비워 두면 기존 값을 유지합니다.
- **`AUTH_SECRET`을 바꾸면 저장된 URL을 읽을 수 없습니다.** 해당 채널은 "URL을 다시 입력하세요"로 표시되고 전송에서 빠지며, 다른 채널과 평가에는 영향이 없습니다. 백업을 복원할 때도 같은 `AUTH_SECRET`이 필요합니다.
- 수정하거나 삭제한 채널의 이전 행(암호화된 URL 포함)은 ClickHouse가 병합할 때까지 디스크에 남을 수 있습니다. 유출이 의심되면 Slack·Discord·Teams에서 웹훅 자체를 폐기하세요.

## 전송과 재시도

- 상태 변화는 먼저 기록하고 나서 보냅니다. 전송에 실패해도 이력은 남습니다.
- 채널끼리는 서로 영향을 주지 않습니다. 한 채널이 실패하면 그 채널만 다음 평가 주기(기본 60초)에 다시 시도합니다.
- 채널 안에서는 순서를 지킵니다. 앞선 [발생]이 전송되거나 포기되기 전에는 그 뒤의 [해소]를 보내지 않습니다.
- 응답 시간 제한은 10초이며, 2xx가 아닌 응답은 실패입니다.

| 제한 | 값 | 넘으면 |
|---|---|---|
| 알림 한 건의 시도 횟수 | 10회 (주기마다 1회) | 그 채널에서는 포기하고 다음 알림으로 넘어감 |
| 채널별 대기 알림 | 100건 | 오래된 것부터 버림 |

- 대기 중인 재시도는 메모리에만 있습니다. **서버를 재시작하면 사라집니다**(이력은 남음).
- 채널을 끄거나 삭제하면 그 채널의 대기 알림도 버립니다. 채널을 추가하거나 다시 켠 뒤에는 그때부터 생긴 상태 변화만 보내므로, [발생] 없이 [해소]만 올 수 있습니다.
- 수신 쪽이 처리하고도 10초 안에 응답하지 못하면 같은 알림이 한 번 더 갈 수 있습니다. 웹훅(JSON) 수신기는 `key` + `state` + `time`으로 중복을 거르세요.
- 여러 대(레플리카)로 띄우면 각자 평가하고 전송합니다. 한 대만 실행하세요.

화면의 **마지막 전송**에 채널별 최근 결과(테스트 포함)가 나옵니다.

| 표시 | 확인할 것 |
|---|---|
| `webhook answered 400` / `404` / `410` | 종류를 잘못 골랐거나 웹훅이 삭제됨 |
| `webhook answered 401` / `403` | URL이 잘렸거나 권한이 막힘 |
| `webhook answered 429` | 수신 쪽 전송 한도. 다음 주기에 다시 시도 |
| `webhook answered 301` / `302` | 리다이렉트는 따라가지 않으므로 최종 주소를 입력 |
| `webhook request failed: ...` | DNS, 방화벽, 인증서, 시간 초과(`TimeoutError`) |

## 웹훅 JSON 형식

`POST`, `Content-Type: application/json`. 필드가 추가될 수는 있으며, 기존 필드의 이름이나 뜻이 바뀌면 `version`을 올립니다.

```json
{
  "version": 1,
  "test": false,
  "state": "firing",
  "rule": "service_critical",
  "service": "kotlin-api",
  "instance": "",
  "key": "service_critical|kotlin-api|",
  "title": "[발생] 서비스 위험: kotlin-api",
  "facts": [
    { "title": "에러율", "value": "7.5%" },
    { "title": "p95", "value": "2,450 ms" }
  ],
  "url": "https://apm.example.com/ko/services/kotlin-api",
  "time": "2026-01-02T03:04:05.678Z"
}
```

| 필드 | 뜻 |
|---|---|
| `version` | 형식 버전. 현재 `1` |
| `test` | 테스트 전송이면 `true`. 자동화에서는 무시하세요 |
| `state` | `firing` 또는 `resolved`. 인스턴스 "추적 종료"도 `resolved` |
| `rule` | `service_critical`, `instance_down`, `slo_burn`, `error_regressed`, `anomaly`, 시스템 전체 규칙 `ingest_stopped`, `disk_low` |
| `service`, `instance` | 텔레메트리에서 온 원본 값. 서비스 단위 규칙이면 `instance`는 빈 문자열, 시스템 전체 규칙이면 둘 다 빈 문자열 |
| `key` | 같은 알림의 발생과 해소를 잇는 값 |
| `title`, `facts` | 사람이 읽는 제목과 항목(`ALERT_LOCALE` 언어). 문구는 바뀔 수 있으니 파싱하지 마세요 |
| `url` | everscope 화면 주소. 시스템 전체 규칙은 상태 화면(`/ko/settings/status`) |
| `time` | 상태 변화를 감지한 시각(UTC). 재시도로 늦게 도착해도 이 값은 그대로 |

`title`, `service`, `instance`는 이스케이프하지 않은 외부 입력입니다. HTML이나 마크다운에 넣을 때는 수신 쪽에서 이스케이프하세요.
서명은 붙이지 않으므로, 수신 URL에 추측하기 어려운 토큰을 넣어 보호하세요.
