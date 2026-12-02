-- 교역자 로테이션 앱(HB 목사님) 읽기 창구:
-- 부산 셀 보고 · 부산 성도 동정.
-- 부르는 사람: 부산 캠퍼스 담당 교역자
--   (교회 보고서의 report.is_campus_clergy()).
-- 권한은 새로 만들지 않는다. 셀 보고는
--   security invoker라 지금 표의 RLS를 그대로
--   따르고, 동정은 pastoral_note_list가 정한
--   「보는 분」 안에서만 고른다.
-- 기도제목(셀원 소식의 prayer 칸과
--   구분이 기도제목뿐인 소식), 셀리더가 담당 교역자·목사님께
--   남긴 연락 요청(leader_message)은 주지 않는다.
-- 여러 번 실행해도 안전하다.

drop function if exists
  report.busan_cell_reports(date, date);
create function report.busan_cell_reports(
    p_since date default null,
    p_until date default null)
returns table (
  id uuid, cell_id uuid, cell_name text,
  week_start date, status text,
  review_status text,
  meeting_held boolean, meeting_date date,
  meeting_time text, meeting_place text,
  meeting_cancel_reason text,
  grace_notes text, grace_none boolean,
  submitted_at timestamptz,
  reviewed_at timestamptz,
  updated_at timestamptz,
  attendance jsonb, care_notes jsonb)
language plpgsql stable security invoker
set search_path = '' as $$
begin
  if not report.is_campus_clergy() then
    raise exception 'forbidden';
  end if;
  return query
  select r.id, r.cell_id, c.name,
    r.week_start, r.status::text,
    r.review_status::text,
    r.meeting_held, r.meeting_date,
    r.meeting_time, r.meeting_place,
    r.meeting_cancel_reason,
    r.grace_notes, r.grace_none,
    r.submitted_at, r.reviewed_at,
    r.updated_at,
    (select coalesce(jsonb_agg(
        jsonb_build_object(
          'member_id', a.member_id,
          'name', m.name,
          'status', a.status::text,
          'absence_reason', a.absence_reason)
        order by m.name), '[]')
     from public.attendance a
     left join public.cell_members m
       on m.id = a.member_id
     where a.report_id = r.id),
    (select coalesce(jsonb_agg(
        jsonb_build_object(
          'id', n.id,
          'member_id', n.member_id,
          'name', coalesce(m.name,
            n.related_name),
          'categories', coalesce(
            to_jsonb(n.categories),
            jsonb_build_array(
              n.category::text)),
          'content', n.content,
          'related_name', n.related_name,
          'relation_kind', n.relation_kind,
          'needs_attention',
            n.leadership_attention_required,
          'created_at', n.created_at)
        order by n.created_at), '[]')
     from public.care_notes n
     left join public.cell_members m
       on m.id = n.member_id
     where n.report_id = r.id
       -- 기도제목만 적은 소식은 주지 않는다
       and coalesce(n.categories::text[],
         array[n.category::text])
         <> array['prayer'])
  from public.weekly_reports r
  join public.cells c on c.id = r.cell_id
  where c.campus = '부산'
    and r.status::text <> 'draft'
    and r.submitted_at is not null
    and r.week_start >= coalesce(p_since,
      current_date - 56)
    and (p_until is null
      or r.week_start <= p_until)
  order by r.week_start desc, c.name;
end $$;

drop function if exists
  report.busan_pastoral_notes(date, date);
create function report.busan_pastoral_notes(
    p_since date default null,
    p_until date default null)
returns table (
  id uuid, met_on date, person_name text,
  category text, content text,
  needs_pastor boolean, visit_method text,
  author_name text,
  acknowledged_name text,
  acknowledged_at timestamptz,
  created_at timestamptz)
language plpgsql stable security invoker
set search_path = '' as $$
begin
  if not report.is_campus_clergy() then
    raise exception 'forbidden';
  end if;
  return query
  select n.id, n.met_on, n.person_name,
    n.category, n.content, n.needs_pastor,
    n.visit_method, n.author_name,
    n.acknowledged_name, n.acknowledged_at,
    n.created_at
  from public.pastoral_note_list(500, false) n
  where n.campus = '부산'
    and n.met_on >= coalesce(p_since,
      current_date - 56)
    and (p_until is null
      or n.met_on <= p_until)
  order by n.met_on desc, n.created_at desc;
end $$;

revoke all on function
  report.busan_cell_reports(date, date),
  report.busan_pastoral_notes(date, date)
  from public, anon;
grant execute on function
  report.busan_cell_reports(date, date),
  report.busan_pastoral_notes(date, date)
  to authenticated;
notify pgrst, 'reload schema';
