-- 교역자가 새 셀 만들기 (셀 이름·셀리더·담당을 한 번에)
-- 사용자 결정(2026-12-08)
--  - 교역자(leadership) 누구나와 관리자가 할 수 있다
--  - 셀리더는 이름으로 넣는다(셀원이 아닌 분도 가능).
--    명단(profiles)에서 찾는 방식은 cell_leader_add·
--    cellcare_promote_member와 같다
--  - 보고서 확인은 담당 교역자 방식(leadership)만.
--    목사님·사모님 직접 확인 셀은 지금처럼 관리자가 만든다
--  - 담당은 다른 교역자 / 아직 정하지 않음.
--    본인 담당은 기존 규칙대로 안 된다(DB 트리거)
-- 20261126000000_promote_member_leader.sql 다음에 실행.
-- 여러 번 실행해도 안전하다.
begin;

create or replace function
 report.cellcare_create_cell(
 p_name text, p_leader text,
 p_campus text default null,
 p_saturday boolean default false,
 p_staff uuid default null,
 p_next boolean default false)
returns uuid
language plpgsql security definer
set search_path = '' as $$
declare
 v_name text := btrim(coalesce(p_name, ''));
 v_leader text := btrim(coalesce(p_leader, ''));
 v_campus text := nullif(btrim(
   coalesce(p_campus, '')), '');
 v_start date;
 v_pid uuid;
 v_cnt int;
 v_new uuid;
 v_me uuid := private.current_profile_id();
begin
 if not report.cellcare_move_staff() then
   raise exception '%', '교역자와 관리자만 셀을'
     || ' 만들 수 있습니다.'
     using errcode = '42501';
 end if;
 if v_campus is not null and v_campus <> '부산' then
   raise exception '캠퍼스를 다시 골라 주세요.';
 end if;
 if char_length(v_name) < 2
    or char_length(v_name) > 40 then
   raise exception '셀 이름을 다시 확인해 주세요.';
 end if;
 if exists (select 1 from public.cells x
     where replace(x.name, ' ', '')
         = replace(v_name, ' ', '')) then
   raise exception '%', '같은 이름의 셀이 이미'
     || ' 있습니다. (닫은 셀 포함)';
 end if;
 if char_length(v_leader) < 2
    or char_length(v_leader) > 40 then
   raise exception '셀리더 이름을 다시 확인해 주세요.';
 end if;
 v_start := private.week_start_of(
   private.app_today())
   + case when coalesce(p_next, false)
     then 7 else 0 end;

 if p_staff is not null then
   if p_staff = v_me then
     raise exception '%', '본인을 담당으로 정할 수는'
       || ' 없습니다. 「아직 정하지 않음」으로'
       || ' 만든 뒤 다른 교역자나 관리자께'
       || ' 부탁해 주세요.';
   end if;
   if not exists (select 1
       from jsonb_array_elements(
         report.cellcare_staff_pick()) s
       where (s->>'id')::uuid = p_staff) then
     raise exception '담당으로 고를 수 없는 분입니다.';
   end if;
 end if;

 -- 셀리더 명단에서 같은 분 찾기 (없으면 새로 넣음)
 select count(*), min(id::text)::uuid
   into v_cnt, v_pid
   from public.profiles
  where active and name = v_leader;
 if v_cnt = 0 then
   select count(*), min(id::text)::uuid
     into v_cnt, v_pid
     from public.profiles
    where active
      and private.norm_name(name)
        = private.norm_name(v_leader);
 end if;
 if v_cnt > 1 then
   raise exception '%', '같은 이름의 분이 명단에'
     || ' 두 분 이상 있습니다.'
     || ' 관리자에게 부탁해 주세요.';
 end if;
 if v_cnt = 0 then
   if exists (select 1 from public.profiles
       where not active
         and private.norm_name(name)
           = private.norm_name(v_leader)) then
     raise exception '%', '사용 중지된 분입니다.'
       || ' 관리자에게 「다시 사용」을'
       || ' 부탁해 주세요.';
   end if;
   insert into public.profiles(name, active)
   values (v_leader, true) returning id into v_pid;
 end if;
 if p_staff = v_pid then
   raise exception '셀리더 본인은 담당이 될 수 없습니다.';
 end if;

 -- 부산에서 담당을 정하지 않으면 교역자 공동
 insert into public.cells(name, campus, review_mode,
   active, meets_saturday, staff_shared)
 values (v_name, v_campus,
   'leadership'::public.review_mode, true,
   coalesce(p_saturday, false),
   v_campus is not null and p_staff is null)
 returning id into v_new;
 insert into public.cell_leaders(cell_id, user_id,
   start_date, is_primary)
 values (v_new, v_pid, v_start, true);
 if p_staff is not null then
   insert into public.leadership_assignments(
     cell_id, leadership_user_id, start_date)
   values (v_new, p_staff, v_start);
   perform report.cellcare_staff_notify(
     array[p_staff], 'create-' || v_new,
     '새 셀 담당이 되었습니다',
     v_name || ' · 셀리더 ' || v_leader);
 end if;
 return v_new;
end $$;

revoke all on function report.cellcare_create_cell(
 text, text, text, boolean, uuid, boolean)
 from public, anon;
grant execute on function
 report.cellcare_create_cell(
 text, text, text, boolean, uuid, boolean)
 to authenticated;

commit;
notify pgrst, 'reload schema';
