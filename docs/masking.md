# 민감 정보 마스킹

Collector가 데이터를 ClickHouse에 넣기 **전에** 비밀값과 개인정보를 `****`로 바꿉니다. 원래 값은 저장되지 않으므로 나중에 복구할 수 없습니다.

- 규칙은 [`otel/masking.yaml`](../otel/masking.yaml) 한 파일이고, 개발(`docker-compose.yml`)과 운영(`deploy/compose.yml`) Collector가 두 번째 `--config`로 함께 읽습니다. 이 파일이 없으면 Collector가 시작하지 않습니다(마스킹 없이 조용히 저장하는 일을 막기 위해).
- 처리 순서(운영): `memory_limiter` → `redaction/keys`(속성 이름) → `transform/mask`(패턴) → `batch` → ClickHouse
- **서비스에서 애초에 보내지 않는 것이 더 안전합니다.** 패턴은 놓치는 것이 있고, Collector까지 가는 길에는 원래 값이 그대로 있습니다. 비밀번호·토큰은 로그에 찍지 말고, 헤더 캡처나 SQL 파라미터 캡처 옵션은 켜지 마세요.

## 가리는 것

적용 위치: 스팬 이름·속성·상태 메시지, 스팬 이벤트 속성(`exception.message`, `exception.stacktrace` 등), 로그 본문·속성, 지표 데이터포인트 속성, 리소스·스코프 속성. 배열·맵 값과 구조화된 로그 본문도 JSON 문자열로 바꾼 뒤(ClickHouse에 저장되는 모양 그대로) 같은 규칙을 적용합니다.

| 구분 | 대상 | 예 |
|---|---|---|
| 속성 이름 (값 전체) | 이름이 다음으로 **끝나는** 속성, 대소문자 무관: `authorization`, `cookie(s)`, `password`, `passwd`, `passphrase`, `pwd`, `secret`, `token`, `jwt`, `credential(s)`, `signature`, `api_key`·`access_key`·`private_key`·`secret_key`·`service_key`·`app_key`·`auth_key` 등, `session.id`·`sessionId`·`sessid`. 그리고 `db.query.parameter.*`, `db.operation.parameter.*` | `http.request.header.x_api_key` = `****` |
| URL의 계정 | `://`와 `@` 사이 전체(사용자 이름 포함), Oracle thin, Go MySQL DSN | `postgres://****@db:5432/shop` |
| 쿼리 파라미터 | `code`, `key`, `sig`, `session`, `sid`, `auth`, `otp`와 위 이름들로 끝나는 파라미터 | `?code=****&page=2` |
| 이름=값 | `password=...`, `password: ...`, `"password":"..."`(이스케이프된 JSON 포함), `Authorization:`·`Cookie:` 헤더 | `{"password":"****","id":1}` |
| 인증값 | `Bearer ...`, `Basic ...`, JWT(`eyJ...`), PEM 개인 키 | `Bearer ****` |
| 개인정보 | 이메일(`%40` 포함), 휴대전화 번호(하이픈·공백·점이 있거나 없는 것, `+82` 포함), 주민등록번호(하이픈 있는 것), 카드 번호(하이픈·공백으로 나뉜 것) | `/users/****/orders` |
| SQL 문자열 | `db.statement`, `db.query.text`의 `'...'` | `WHERE name = '****' AND n = 7` |

SQL 문자열을 가리는 이유: Java 에이전트는 기본으로 값을 `?`로 바꿔 보내지만, Node 계측은 값이 채워진 SQL을 그대로 보낼 수 있습니다. SQL 화면은 원래 문자열·숫자를 `?`로 바꿔 묶으므로 문자열을 가려도 그룹은 달라지지 않습니다. 단, `session_id = 5`나 `a.session_id = b.session_id`처럼 민감한 이름의 컬럼 뒤에 따옴표 없는 값이 오면 `= ****`로 저장되어 이전과 다른 그룹이 됩니다.

바꾸지 않는 것: trace id, span id, `service.name`, `service.instance.id`, `service.version`, HTTP 상태·메서드·라우트. 속성의 이름(키)도 그대로입니다.

화면에서 달라지는 점

- 가려진 값으로는 검색되지 않습니다(예: 로그에서 이메일 검색, 트레이스에서 `session.id` 값 검색). 사용자를 추적해야 하면 내부 사용자 번호처럼 그 자체로 누구인지 알 수 없는 값을 속성으로 보내세요.
- 비밀값만 다르던 스팬 이름·에러 메시지·URL 경로는 한 그룹으로 합쳐집니다. 가려진 값이 들어 있던 그룹은 마스킹을 켜기 전과 다른 그룹이 될 수 있습니다(스택이 있는 에러는 맨 위 프레임으로 묶으므로 대부분 그대로). 그런 그룹은 에러 상태(해결·무시·담당자)가 이어지지 않고, 저장해 둔 상세 링크도 새 데이터와 맞지 않습니다. 엔드포인트 이름에 가려진 값이 있던 SLO는 새 데이터가 잡히지 않으니 새 이름으로 다시 만드세요.
- 지표의 exemplar 속성은 화면에서 쓰지 않으므로 저장하지 않습니다(trace id와 값은 남습니다).

## 가리지 못하는 것

- 이름, 주소, 생년월일, 계좌·여권·운전면허 번호, 일반 전화번호(02-...), IP 주소, 회원 번호 같은 자유 형식 식별자
- 구분자 없는 카드 번호와 하이픈 없는 주민등록번호(주문 번호·시각과 구별할 수 없음), `+` 없이 `82`로 시작하는 휴대전화 번호, `ORD-010-...`처럼 다른 글자나 하이픈에 붙은 번호
- 이름이 없는 비밀값: `password is abc`, `mysql -pabc`, `curl -u user:abc`, 명령행 배열의 `"--password","abc"`, 특정 서비스의 키 형식, 해시
- 목록에 없는 이름: `passwordHash=`, `password1=`, `비밀번호: ...`, XML의 `<password>...</password>`, URL 밖의 `session=`·`code=`·`key=`
- `secret:`·`token:`·`signature:`·`credential:`·`jwt:` 뒤의 따옴표 없는 8자 미만 값(`unexpected token: where` 같은 파서 메시지를 지키기 위해. `=`나 따옴표가 있으면 길이와 관계없이 가림)
- 값의 일부만 가려지는 경우: 따옴표 없는 비밀번호에 공백·`&`·`;`·따옴표가 있을 때 그 뒤, URL 비밀번호에 인코딩하지 않은 `/`·`?`·`#`가 있을 때
- 따옴표 없는 값이 `?`·`:`·`>`·`=`·`[`나 `$숫자`로 시작할 때(SQL 자리표시자 등과 구별할 수 없음)
- `://`가 없는 `user:password@db:5432` 형태의 접속 문자열
- SQL의 숫자, 큰따옴표 문자열, 중간에 잘린 문자열, SQL이 아닌 명령(Redis, MongoDB 등)의 작은따옴표 없는 값.
- `\`로 끝나는 SQL 문자열(PostgreSQL·Oracle·SQL Server의 `'C:\'`) 바로 다음 문자열: `\'`를 항상 이스케이프로 보기 때문에 `p='C:\' AND name='kim'`은 `p='****'kim'`으로 저장되고 SQL 그룹도 값마다 나뉩니다.
- 에러 메시지에 섞인 SQL 값(`Duplicate entry 'kim' ...`)
- 스팬 링크의 속성(이 Collector 버전의 `transform`이 지원하지 않음), 이벤트·지표·속성의 이름
- base64나 압축 등으로 인코딩된 값

반대로 비밀이 아닌데 가려질 수 있는 것: `261224-1234567` 모양의 주문 번호(주민등록번호와 같은 모양), 공백으로 나뉜 네 자리 숫자 네 개(`3000 4000 5000 6000`), `password: must not be blank`의 첫 단어, SQL의 `a.session_id = b.session_id` 오른쪽, `git@github.com` 같은 주소.

## 이미 저장된 데이터

마스킹은 켠 뒤 들어오는 데이터에만 적용됩니다.

- 원본 스팬·로그·지표: 이전에 저장된 값은 72시간 TTL이 지나야 사라집니다.
- 1분 집계(`everscope_span_1m`, 90일)는 스팬 이름을, 알림 이력(`everscope_alerts`, 30일)은 알림 요약(이름·에러 종류)을, SLO 정의(`everscope_slos`, 만료 없음)는 엔드포인트 이름을 담고 있어 더 오래 남습니다. 에러 상태(`everscope_error_status`)에는 해시와 서비스 이름, 상태, 담당자·변경한 사람만 있습니다.
- `deploy/backup.sh`로 만든 백업과 이미 보낸 알림 메시지도 그대로입니다.

## 규칙 추가

`otel/masking.yaml`만 고칩니다. 개발·운영, 모든 신호에 함께 적용됩니다.

- **속성 이름**: `blocked_key_patterns`에 정규식 한 줄. 속성 이름에만 적용됩니다. URL·로그·에러 메시지 안의 `이름=값`, `"이름":"값"`도 가리려면 `&rules`의 `name="value"` 규칙과 `name=value` 규칙(`token`처럼 흔한 단어는 그 아래 `token: x` 규칙까지)의 이름 목록에도 추가합니다.
  ```yaml
  - '(?i)^customer\.name$$'
  ```
- **텍스트 패턴**: `statements: &rules` 목록 끝에 한 항목
  ```yaml
  # <password>...</password>
  - |-
    replace_all_patterns(attributes, "value", "(?i)(<(?:\\w+:)?password>)[^<]+", "$${1}****")
  ```

문법은 RE2(전후방 탐색 없음)이고, `$`는 `$$`로 씁니다. 텍스트 패턴 안에서는 `\`를 `\\`, `"`를 `\"`로 씁니다. `scripts/check-masking.ts`의 `MASK`(가려야 함)·`KEEP`(그대로여야 함) 표에 예를 추가하고 확인합니다. 예에는 진짜 값을 쓰지 마세요.

```bash
pnpm test:masking   # Docker 필요. 실제 Collector 이미지에 개발·운영 설정을 띄워 결과를 비교 (CI에서도 실행)
```

## 실행 중인 스택에 적용

```bash
# 이 기능이 들어간 버전으로 처음 업데이트할 때: compose 설정이 바뀌었으므로 컨테이너를 새로 만듭니다
docker compose -f deploy/compose.yml up -d --no-deps otel-collector
# 이후 masking.yaml 내용만 바꿨을 때: up은 파일 내용의 변화를 모르므로 재시작합니다
docker compose -f deploy/compose.yml restart otel-collector
docker compose -f deploy/compose.yml logs --tail=20 otel-collector   # "Everything is ready"
```

개발 스택은 `-f deploy/compose.yml`을 빼면 됩니다. 규칙 문법이 틀리면 Collector가 시작하지 않아 수신이 멈추니 `pnpm test:masking`을 먼저 돌리세요.

## 실패와 비용

- 어떤 값에서 규칙이 실패하면 그 규칙만 건너뛰고 나머지 규칙과 저장은 계속합니다(`error_mode: ignore`). 텔레메트리는 잃지 않지만 **그 규칙이 가렸어야 할 값은 그대로** 저장될 수 있고, Collector 로그에 `failed to execute statement` 경고가 남습니다.
  ```bash
  docker compose -f deploy/compose.yml logs otel-collector | grep "failed to execute statement"
  ```
- CPU: 개발 노트북(Apple Silicon)의 Docker에서 재 보니 스팬 하나에 약 0.35ms, 짧은 로그 한 줄에 0.1~0.2ms였습니다(마스킹이 없으면 약 0.01ms와 0.005ms 이하). 코어 하나로 초당 스팬 3천 개 정도이고, 느린 CPU나 스택 트레이스가 많은 환경에서는 더 적습니다. 1MB짜리 로그 한 건은 약 1초 걸립니다.
