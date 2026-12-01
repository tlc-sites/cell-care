-- 셀원을 셀리더로 세우기(새 셀 자동 생성) · 담당 없는 셀에 담당 정하기
-- 사용자 결정(2026-11-26)
--  - 교역자(leadership) 누구나와 관리자가 할 수 있다
--  - 세운 분은 원래 셀 출석 명단에서 내려간다(지난 기록 그대로)
--  - 담당은 세울 때 고른다(다른 교역자 / 아직 정하지 않음).
--    「나」는 원래 셀의 지금 담당 교역자일 때만 고를 수 있다
--  - 담당을 정하지 않은 셀은 「담당 교역자 없음」에 보이고,
--    교역자 누구나 거기서 담당을 정한다(담당 바꾸기는 관리자만)
-- 기존 public 함수는 그대로 두고, 트리거는 자기 담당 예외 한 줄만 넣는다.
-- 여러 번 실행해도 안전하다.
begin;

-- 기록(삭제 없음). 앱은 함수로만 쓴다
create table if not exists report.cellcare_leader_promotions(
 id uuid primary key default gen_random_uuid(),
 member_id uuid not null,
 member_name text not null,
 from_cell_id uuid not null,
 from_cell_name text not null,
 new_cell_id uuid not null,
 new_cell_name text not null,
 leader_profile_id uuid not null,
 staff_id uuid,
 start_week date not null,
 created_by uuid not null,
 created_at timestamptz not null default now());
alter table report.cellcare_leader_promotions
 enable row level security;
revoke all on report.cellcare_leader_promotions
 from public, anon, authenticated;

-- 담당으로 고를 수 있는 교역자(목사님·사모님 제외)
create or replace function report.cellcare_staff_pick()
returns jsonb
language sql stable security definer
set search_path = '' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
   'id', p.id, 'name', p.name) order by p.name), '[]')
 from public.profiles p
 where p.active
   and exists (select 1 from public.user_roles r
     where r.user_id = p.id and r.role = 'leadership')
   and not exists (select 1 from public.user_roles r
     where r.user_id = p.id
       and r.role in ('senior_pastor', 'samonim'));
$$;

create or replace function report.cellcare_staff_options()
returns jsonb
language sql stable security definer
set search_path = '' as $$
 select case when report.cellcare_move_staff()
   then report.cellcare_staff_pick() end;
$$;

-- 셀리더로 세우기 화면용
create or replace function
 report.cellcare_promote_options(p_member uuid)
returns jsonb
language sql stable security definer
set search_path = '' as $$
 select case when report.cellcare_move_staff() then (
  select jsonb_build_object(
   'member_id', m.id, 'name', m.name,
   'cell_id', c.id, 'cell_name', c.name,
   'campus', coalesce(c.campus, '분당'),
   'shared', coalesce(c.staff_shared, false),
   'can_self', private.is_cell_leadership(c.id),
   'me', private.current_profile_id(),
   'pending_move', exists (
     select 1 from report.cellcare_member_moves x
     where x.member_id = m.id
       and x.applied_at is null
       and x.canceled_at is null),
   'staff', report.cellcare_staff_pick())
  from public.cell_members m
  join public.cells c on c.id = m.cell_id
  where m.id = p_member and m.active
    and m.deleted_at is null) end;
$$;

-- 알림(셀 이동 알림과 같은 주소 → 알림함 「셀 이동」)
create or replace function report.cellcare_staff_notify(
 p_users uuid[], p_key text,
 p_title text, p_body text)
returns void
language sql security definer
set search_path = '' as $$
 insert into report.cellcare_notification_items(
   profile_id, event_key, title, body, url)
 select distinct u, p_key, p_title, p_body,
   './#section=leadership'
 from unnest(p_users) u
 join public.profiles p on p.id = u and p.active
 where u is not null
   and u <> private.current_profile_id()
 on conflict (profile_id, event_key) do nothing;
$$;

-- 담당 교역자 검사: 자기 자신은 담당이 될 수 없다.
-- 예외는 cellcare_promote_member가 원래 셀의 지금 담당임을
-- 확인한 뒤 그 새 셀에 한해(이번 실행 안에서만) 연 경우뿐
create or replace function
 private.check_leadership_assignment()
returns trigger
language plpgsql security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if private.current_profile_id() is not null
     and new.leadership_user_id
       = private.current_profile_id()
     and (tg_op = 'INSERT'
       or new.leadership_user_id
          is distinct from old.leadership_user_id)
     and coalesce(current_setting(
       'cellcare.self_assign', true), '')
       <> new.cell_id::text then
    raise exception '자기 자신을 담당 분파셀리더로 넣을 수 없습니다. 다른 관리자에게 부탁해 주세요.';
  end if;
  if not exists (select 1 from public.user_roles
      where user_id = new.leadership_user_id
        and role = 'leadership') then
    raise exception '분파셀리더(교역자) 역할이 없는 분은 담당으로 넣을 수 없습니다.';
  end if;
  if exists (
    select 1 from public.cell_leaders cl
     where cl.cell_id = new.cell_id
       and cl.user_id = new.leadership_user_id
       and daterange(cl.start_date,
             coalesce(cl.end_date, 'infinity'::date), '[]')
        && daterange(new.start_date,
             coalesce(new.end_date, 'infinity'::date), '[]'))
  then
    raise exception '이 셀의 셀리더는 같은 셀의 담당 분파셀리더가 될 수 없습니다.';
  end if;
  if (new.end_date is null
      or new.end_date >= private.app_today())
     and (select review_mode from public.cells
          where id = new.cell_id) <> 'leadership' then
    raise exception '목사님·사모님이 직접 확인하는 셀에는 담당 분파셀리더를 넣을 수 없습니다.';
  end if;
  return new;
end $function$;

-- 셀원 → 새 셀의 셀리더
create or replace function report.cellcare_promote_member(
 p_member uuid, p_cell_name text,
 p_staff uuid default null,
 p_next boolean default false)
returns uuid
language plpgsql security definer
set search_path = '' as $$
declare
 m public.cell_members;
 c public.cells;
 v_name text := btrim(coalesce(p_cell_name, ''));
 v_week date;
 v_start date;
 v_pid uuid;
 v_cnt int;
 v_new uuid;
 v_shared boolean;
 v_old uuid[];
 v_me uuid := private.current_profile_id();
begin
 if not report.cellcare_move_staff() then
   raise exception '교역자와 관리자만 셀리더로 세울 수 있습니다.'
     using errcode = '42501';
 end if;
 select * into m from public.cell_members
  where id = p_member and active
    and deleted_at is null
  for update;
 if not found then
   raise exception '셀원을 찾지 못했습니다. 화면을 새로고침해 주세요.';
 end if;
 v_week := private.week_start_of(private.app_today());
 v_start := v_week
   + case when coalesce(p_next, false) then 7 else 0 end;
 if m.left_at is not null and m.left_at < v_start then
   raise exception '이미 출석 명단에서 내려간 분입니다.';
 end if;
 select * into c from public.cells
  where id = m.cell_id and active;
 if not found then
   raise exception '원래 셀이 닫혀 있습니다.';
 end if;
 if exists (select 1 from report.cellcare_member_moves x
     where x.member_id = m.id
       and x.applied_at is null
       and x.canceled_at is null) then
   raise exception '진행 중인 셀 이동이 있습니다. 셀 이동 관리에서 먼저 취소해 주세요.';
 end if;
 if char_length(v_name) < 2
    or char_length(v_name) > 40 then
   raise exception '새 셀 이름을 다시 확인해 주세요.';
 end if;
 if exists (select 1 from public.cells x
     where replace(x.name, ' ', '')
         = replace(v_name, ' ', '')) then
   raise exception '같은 이름의 셀이 이미 있습니다. (닫은 셀 포함)';
 end if;

 -- 담당: 교역자 역할 확인, 「나」는 원래 셀 지금 담당만
 if p_staff is not null then
   if not exists (select 1
       from jsonb_array_elements(
         report.cellcare_staff_pick()) s
       where (s->>'id')::uuid = p_staff) then
     raise exception '담당으로 고를 수 없는 분입니다.';
   end if;
   if p_staff = v_me
      and not private.is_cell_leadership(c.id) then
     raise exception '본인을 담당으로 정하는 것은 원래 셀의 담당 교역자만 할 수 있습니다.';
   end if;
 end if;

 -- 셀리더 명단(profiles)에서 같은 분 찾기 (cell_leader_add와 같은 방식)
 select count(*), min(id::text)::uuid
   into v_cnt, v_pid
   from public.profiles
  where active and name = m.name;
 if v_cnt = 0 then
   select count(*), min(id::text)::uuid
     into v_cnt, v_pid
     from public.profiles
    where active
      and private.norm_name(name)
        = private.norm_name(m.name);
 end if;
 if v_cnt > 1 then
   raise exception '같은 이름의 분이 명단에 두 분 이상 있습니다. 관리자에게 부탁해 주세요.';
 end if;
 if v_cnt = 0 then
   if exists (select 1 from public.profiles
       where not active
         and private.norm_name(name)
           = private.norm_name(m.name)) then
     raise exception '사용 중지된 분입니다. 관리 화면에서 「다시 사용」으로 바꾼 뒤 세워 주세요.';
   end if;
   insert into public.profiles(name, active)
   values (m.name, true) returning id into v_pid;
 end if;
 if p_staff = v_pid then
   raise exception '새 셀리더 본인은 담당이 될 수 없습니다.';
 end if;

 -- 새 셀: 캠퍼스·토요일 모임은 원래 셀을 따른다.
 -- 부산에서 담당을 정하지 않으면 교역자 공동(셀 만들기와 같음)
 v_shared := coalesce(c.campus, '') = '부산'
   and p_staff is null;
 insert into public.cells(name, campus, review_mode,
   active, meets_saturday, staff_shared)
 values (v_name, c.campus,
   'leadership'::public.review_mode, true,
   coalesce(c.meets_saturday, false), v_shared)
 returning id into v_new;
 insert into public.cell_leaders(cell_id, user_id,
   start_date, is_primary)
 values (v_new, v_pid, v_start, true);

 -- 원래 셀: 시작 주부터 내려감 (member_move와 같은 방식)
 if v_start = v_week
    and (m.member_type::text = 'visitor'
      or (m.joined_at is not null
          and m.joined_at >= v_week)) then
   update public.cell_members set active = false
    where id = m.id;
 else
   update public.cell_members set left_at = v_start - 1
    where id = m.id;
 end if;

 if p_staff is not null then
   if p_staff = v_me then
     perform set_config('cellcare.self_assign',
       v_new::text, true);
   end if;
   insert into public.leadership_assignments(
     cell_id, leadership_user_id, start_date)
   values (v_new, p_staff, v_start);
   perform set_config('cellcare.self_assign', '', true);
 end if;

 insert into report.cellcare_leader_promotions(
   member_id, member_name, from_cell_id,
   from_cell_name, new_cell_id, new_cell_name,
   leader_profile_id, staff_id, start_week,
   created_by)
 values (m.id, m.name, c.id, c.name, v_new, v_name,
   v_pid, p_staff, v_start, v_me);

 select array_agg(a.leadership_user_id) into v_old
   from public.leadership_assignments a
  where a.cell_id = c.id
    and a.start_date <= private.app_today()
    and (a.end_date is null
      or a.end_date >= private.app_today());
 perform report.cellcare_staff_notify(
   coalesce(v_old, '{}') || array[p_staff],
   'promote-' || v_new,
   '셀원이 셀리더로 세워졌습니다',
   m.name || ' · ' || c.name || ' → ' || v_name
   || case when p_staff is null
        then ' (담당 교역자 없음)' else '' end);
 return v_new;
end $$;

-- 담당 교역자 없는 셀에 담당 정하기
create or replace function report.cellcare_assign_unassigned(
 p_cell uuid, p_staff uuid,
 p_next boolean default false)
returns void
language plpgsql security definer
set search_path = '' as $$
declare
 c public.cells;
 v_start date;
begin
 if not report.cellcare_move_staff() then
   raise exception '교역자와 관리자만 담당을 정할 수 있습니다.'
     using errcode = '42501';
 end if;
 select * into c from public.cells
  where id = p_cell and active for update;
 if not found then
   raise exception '셀을 찾을 수 없습니다.';
 end if;
 if coalesce(c.staff_shared, false)
    or c.review_mode::text <> 'leadership' then
   raise exception '이 셀은 담당 교역자를 따로 정하지 않습니다.';
 end if;
 v_start := private.week_start_of(private.app_today())
   + case when coalesce(p_next, false) then 7 else 0 end;
 if exists (select 1 from public.leadership_assignments a
     where a.cell_id = p_cell
       and coalesce(a.end_date, 'infinity'::date)
         >= private.app_today()) then
   raise exception '이미 담당 교역자가 있습니다. 바꾸려면 관리자에게 부탁해 주세요.';
 end if;
 if p_staff is null or not exists (select 1
     from jsonb_array_elements(
       report.cellcare_staff_pick()) s
     where (s->>'id')::uuid = p_staff) then
   raise exception '담당으로 고를 수 없는 분입니다.';
 end if;
 insert into public.leadership_assignments(
   cell_id, leadership_user_id, start_date)
 values (p_cell, p_staff, v_start);
 perform report.cellcare_staff_notify(
   array[p_staff], 'assign-' || p_cell || '-'
     || to_char(now(), 'YYYYMMDDHH24MISS'),
   '새 셀 담당이 되었습니다', c.name);
end $$;

revoke all on function report.cellcare_staff_pick(),
 report.cellcare_staff_notify(uuid[], text, text, text)
 from public, anon, authenticated;
revoke all on function report.cellcare_staff_options(),
 report.cellcare_promote_options(uuid),
 report.cellcare_promote_member(uuid, text, uuid, boolean),
 report.cellcare_assign_unassigned(uuid, uuid, boolean)
 from public, anon;
grant execute on function
 report.cellcare_staff_options(),
 report.cellcare_promote_options(uuid),
 report.cellcare_promote_member(uuid, text, uuid, boolean),
 report.cellcare_assign_unassigned(uuid, uuid, boolean)
 to authenticated;

commit;
notify pgrst, 'reload schema';
