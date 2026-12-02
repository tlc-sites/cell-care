# 교역자 로테이션 앱 연동 창구 — 셀 케어 (부산 셀 보고 · 부산 성도 동정)

HB 목사님의 교역자 로테이션 앱(sweeter.my)이 셀 케어에서 읽어 가는 창구입니다. 읽기만 하고, 셀 케어에 쓰는 함수는 없습니다.
DB: `supabase/migrations/20261202000000_busan_rotation_read.sql` · 시험: `tests/busan-rotation-read.test.mjs` · 시험 자료: `docs/busan-rotation-cellcare-sample.json`

- 부르는 사람: 로그인한 **부산 캠퍼스 담당 교역자**(교회 보고서의 `report.is_campus_clergy()`, 8분). 그 밖의 분은 `forbidden`, 로그인하지 않으면 `permission denied for function …`(42501).
- schema: `report`(교회 보고서와 같음). 부르는 법(supabase-js): `supabase.schema("report").rpc("함수 이름", { 인자 })`.
- 고쳐진 것: 셀 보고는 `updated_at`. 지워진 셀 보고·동정은 다음에 부를 때 목록에서 빠집니다. 동정에는 수정 시각 칸이 없습니다(사본을 두지 않으므로 필요 없음).
- 쓰는 함수는 없습니다(읽기만).
- 로그인: 셀 케어 계정 6자리 코드(같은 Supabase 프로젝트).
- 시각(`timestamptz`)은 UTC(`+00:00`), 날짜(`date`)는 `YYYY-MM-DD`.
- 두 인자 모두 빼면 **최근 8주**(오늘 − 56일부터)입니다.

## 권한: 새로 만들지 않고 지금 셀 케어 권한을 그대로 따릅니다

- 셀 보고는 `security invoker` 함수라 셀 케어 화면과 똑같은 표 권한(RLS)이 적용됩니다. 부산 셀이라도 그 교역자가 셀 케어에서 못 보는 보고는 나오지 않습니다.
- 성도 동정은 셀 케어의 `pastoral_note_list`가 정한 「보는 분」 안에서만 고릅니다. 글마다 보는 분이 다릅니다.
- 그래서 **같은 함수라도 부르는 교역자마다 결과가 다를 수 있습니다.**
- **사본을 둘 때 주의:** 셀 케어 자료는 한 분이 받은 것을 8분이 함께 보는 사본에 두면, 원래 볼 수 없던 분께 보이게 됩니다. 셀 케어 자료는 **사본을 두지 말고 열 때마다 읽어 주세요.** 꼭 두어야 하면 받은 그 교역자 본인만 볼 수 있게 잠가야 합니다.

## 1. `busan_cell_reports(p_since date, p_until date)` — 부산 셀 보고

부산 캠퍼스 셀(`cells.campus = '부산'`)의 **제출된** 보고만(작성 중 제외). 기간은 `week_start` 기준이고, 셀 케어의 주는 **월요일 시작**입니다(교회 보고서는 주일 시작). `p_since`·`p_until`은 `YYYY-MM-DD` 날짜이며 월요일이 아니어도 됩니다. `week_start` 내림차순, 같은 주는 셀 이름순.

| 칸 | 뜻 |
|---|---|
| `id`, `cell_id`, `cell_name` | 보고·셀 |
| `week_start` | 그 주 시작일 |
| `status` | 제출 상태(작성 중은 오지 않음) |
| `review_status` | 확인 상태(셀 케어 값 그대로, 예: `pending`) |
| `meeting_held`, `meeting_date`, `meeting_time`, `meeting_place` | 모임 여부·날짜·시간·장소 |
| `meeting_cancel_reason` | 모이지 못한 까닭 |
| `grace_notes`, `grace_none` | 은혜 나눔(없음 표시) |
| `submitted_at`, `reviewed_at`, `updated_at` | 제출·확인·마지막 수정 시각 |
| `attendance` | 출석 `[{member_id, name, status, absence_reason}]` |
| `care_notes` | 셀원 소식 `[{id, member_id, name, categories, content, related_name, relation_kind, needs_attention, created_at}]` — `needs_attention`은 셀리더가 「교역자 관심 필요」로 표시한 것 |

빠진 것: 코멘트·대화(지금은 넣지 않음, 필요하면 따로 정함), 기도제목(`prayer_requests`, 셀원 소식의 `prayer`, 구분이 `prayer`뿐인 셀원 소식), 셀리더가 담당 교역자·목사님께 남긴 연락 요청(`leader_message`, `leader_message_note`).

## 2. `busan_pastoral_notes(p_since date, p_until date)` — 부산 성도 동정

캠퍼스가 부산인 동정 중 **부르는 분이 볼 수 있는 것**만. 기간은 `met_on`(만난 날) 기준. 최근 500건 안에서 고르며, 만난 날 내림차순.

| 칸 | 뜻 |
|---|---|
| `id` | 동정 id |
| `met_on` | 만난 날 |
| `person_name` | 성도 이름 |
| `category` | 이슈 구분(첫 값) |
| `content` | 내용 |
| `needs_pastor` | 목사님 확인 필요 |
| `visit_method` | 만난 방법 |
| `author_name` | 쓴 분 |
| `acknowledged_name`, `acknowledged_at` | 확인한 분·때 |
| `created_at` | 쓴 때 |

빠진 것: 기도제목(`prayer`), 보는 분 목록(`viewer_ids`, `viewer_names`, `visibility`).

## 값 목록 (셀 케어 화면 이름)

| 칸 | 값 → 화면 이름 |
|---|---|
| `status` | `submitted` 제출 완료 · `revision_requested` 수정 요청(제출했다가 고치도록 돌려받은 것) |
| `review_status` | `pending` 확인 전 · `reviewed` 확인 완료 · `not_required` 확인 없이 제출 완료 |
| 출석 `status` | `present` 참석 · `absent` 결석 · `unknown` 미확인 |
| 소식·동정 구분(`categories`, `category`) | `update` 근황 · `prayer` 기도제목 · `faith` 신앙 · `health` 건강 · `family` 가정 · `work_school` 직장 / 학업 · `relationship` 관계 · `long_absence` 장기결석 · `care_needed` 돌봄 필요 · `other` 기타 |
| 동정 `visit_method` | `in_person` 대면 심방 · `phone` 전화 심방 · `text` 문자 심방 · `other` 기타 (빈 값일 수 있음) |

## 적용 순서

1. SQL Editor에서 위 마이그레이션 실행(셀 케어 앱 화면은 바뀌지 않음, 새 함수 두 개만).
2. 읽기 전용 확인: 두 함수가 있고 `anon`은 실행 권한 없음.
3. HB 목사님께 이 문서와 시험 자료 전달.
