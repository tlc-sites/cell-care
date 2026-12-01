import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const migration = await readFile(new URL('../supabase/migrations/20261126000000_promote_member_leader.sql', import.meta.url), 'utf8');
const u = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// 1 A셀 담당 교역자, 2 다른 교역자(담당 셀 없음), 3 셀리더(교역자 아님), 4 담임 사모님(교역자 역할도 있음), 5 관리자
// 셀 A=21(분당, 토요일), B=22(부산 공동) / 셀원 31 김은혜(A, 정식), 32 이평안(A, 이번 주 방문자), 33 박부산(B)
// 프로필 6 = 김은혜(가입 전 명단에 있던 분)

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema private; create schema report;
    create type public.review_mode as enum ('leadership','senior_direct','none');
    create type public.member_type as enum ('member','visitor');
    create table public.profiles(id uuid primary key default gen_random_uuid(),name text not null,active boolean not null default true,email text);
    create table public.user_roles(user_id uuid,role text);
    create table public.cells(id uuid primary key default gen_random_uuid(),name text not null,campus text,review_mode public.review_mode not null default 'leadership',
      active boolean not null default true,meets_saturday boolean not null default false,staff_shared boolean not null default false);
    create table public.cell_leaders(id uuid primary key default gen_random_uuid(),cell_id uuid not null,user_id uuid not null,start_date date not null,end_date date,
      is_primary boolean not null default false,created_at timestamptz not null default now());
    create table public.cell_members(id uuid primary key default gen_random_uuid(),cell_id uuid,name text,member_type public.member_type not null default 'member',
      active boolean not null default true,joined_at date,left_at date,deleted_at timestamptz);
    create table public.leadership_assignments(id uuid primary key default gen_random_uuid(),cell_id uuid not null,leadership_user_id uuid not null,start_date date not null,end_date date);
    create table report.cellcare_member_moves(id uuid primary key default gen_random_uuid(),member_id uuid,applied_at timestamptz,canceled_at timestamptz);
    create table report.cellcare_notification_items(id uuid primary key default gen_random_uuid(),profile_id uuid,event_key text,title text,body text,url text,
      created_at timestamptz default now(),read_at timestamptz,unique(profile_id,event_key));
    create function private.current_profile_id() returns uuid language sql as $$select nullif(current_setting('test.actor',true),'')::uuid$$;
    create function private.app_today() returns date language sql as $$select date '2026-11-26'$$;
    create function private.week_start_of(d date) returns date language sql as $$select d - ((extract(isodow from d)::int)-1)$$;
    create function private.norm_name(text) returns text language sql as $$select replace(coalesce($1,''),' ','')$$;
    create function private.has_role(text) returns boolean language sql as $$select exists(select 1 from public.user_roles where user_id=private.current_profile_id() and role=$1)$$;
    create function private.is_admin() returns boolean language sql as $$select private.has_role('admin')$$;
    create function private.is_cell_leadership(p_cell uuid, d date default null) returns boolean language sql as $$
      select private.has_role('leadership') and exists(select 1 from public.leadership_assignments a where a.cell_id=p_cell and a.leadership_user_id=private.current_profile_id()
        and a.start_date<=coalesce(d,private.app_today()) and (a.end_date is null or a.end_date>=coalesce(d,private.app_today())))$$;
    create function report.cellcare_active_me() returns boolean language sql as $$select exists(select 1 from public.profiles where id=private.current_profile_id() and active)$$;
    create function report.cellcare_move_staff() returns boolean language sql as $$select report.cellcare_active_me() and (private.has_role('leadership') or private.is_admin())$$;
    create function private.check_leadership_assignment() returns trigger language plpgsql as $$begin return new; end$$;
    create trigger check_leadership_assignment before insert or update on public.leadership_assignments
      for each row execute function private.check_leadership_assignment();
    insert into public.profiles(id,name,active) values ${[1, 2, 3, 4, 5].map(n => `('${u(n)}','Staff ${n}',true)`).join(',')},('${u(6)}','김 은혜',true);
    insert into public.user_roles values('${u(1)}','leadership'),('${u(2)}','leadership'),('${u(4)}','leadership'),('${u(4)}','samonim'),('${u(5)}','admin');
    insert into public.cells(id,name,campus,meets_saturday,staff_shared) values('${u(21)}','A셀',null,true,false),('${u(22)}','부산B셀','부산',false,true);
    insert into public.leadership_assignments(cell_id,leadership_user_id,start_date) values('${u(21)}','${u(1)}','2026-01-01');
    insert into public.cell_members(id,cell_id,name,member_type,joined_at) values('${u(31)}','${u(21)}','김은혜','member','2026-01-05'),
      ('${u(32)}','${u(21)}','이평안','visitor',null),('${u(33)}','${u(22)}','박부산','member','2026-01-05');
  `);
  await db.exec(migration);
  return db;
}
const as = (db, n) => db.exec(`set test.actor='${n ? u(n) : ''}'`);
const one = async (db, sql) => (await db.query(sql)).rows[0];
const promote = (member, name, staff = null, next = false) =>
  `select report.cellcare_promote_member('${u(member)}','${name}',${staff ? `'${u(staff)}'` : 'null'},${next}) as id`;

test('셀리더로 세우기: 새 셀·대표 셀리더·원래 셀에서 내림·담당·기록·알림', async () => {
  const db = await setup();
  await as(db, 2);
  const { id } = await one(db, promote(31, '김은혜 셀', 1));
  const cell = await one(db, `select name,campus,review_mode::text,meets_saturday,staff_shared from public.cells where id='${id}'`);
  assert.deepEqual(cell, { name: '김은혜 셀', campus: null, review_mode: 'leadership', meets_saturday: true, staff_shared: false });
  // 명단에 있던 같은 분(띄어쓰기 달라도)으로 연결, 새 프로필은 만들지 않음
  const leader = await one(db, `select user_id,start_date::text,is_primary from public.cell_leaders where cell_id='${id}'`);
  assert.deepEqual(leader, { user_id: u(6), start_date: '2026-11-23', is_primary: true });
  assert.equal((await one(db, `select count(*)::int n from public.profiles`)).n, 6);
  assert.equal((await one(db, `select left_at::text from public.cell_members where id='${u(31)}'`)).left_at, '2026-11-22');
  assert.equal((await one(db, `select leadership_user_id from public.leadership_assignments where cell_id='${id}'`)).leadership_user_id, u(1));
  const log = await one(db, `select member_name,from_cell_name,new_cell_name,staff_id,created_by from report.cellcare_leader_promotions`);
  assert.deepEqual(log, { member_name: '김은혜', from_cell_name: 'A셀', new_cell_name: '김은혜 셀', staff_id: u(1), created_by: u(2) });
  // 원래 셀 담당이자 새 담당(1)에게 한 번만, 세운 본인(2)은 제외. 알림함 「셀 이동」 주소
  const ns = (await db.query(`select profile_id,title,body,url from report.cellcare_notification_items`)).rows;
  assert.deepEqual(ns, [{ profile_id: u(1), title: '셀원이 셀리더로 세워졌습니다', body: '김은혜 · A셀 → 김은혜 셀', url: './#section=leadership' }]);
});

test('셀리더로 세우기: 다음 주부터, 담당 미정, 이번 주 방문자는 목록에서만 내림, 명단에 없으면 새로 들어감', async () => {
  const db = await setup();
  await as(db, 5);
  const { id } = await one(db, promote(31, '은혜셀', null, true));
  assert.equal((await one(db, `select start_date::text from public.cell_leaders where cell_id='${id}'`)).start_date, '2026-11-30');
  assert.equal((await one(db, `select left_at::text from public.cell_members where id='${u(31)}'`)).left_at, '2026-11-29');
  assert.equal((await one(db, `select count(*)::int n from public.leadership_assignments where cell_id='${id}'`)).n, 0);
  const n = await one(db, `select profile_id,body from report.cellcare_notification_items`);
  assert.deepEqual(n, { profile_id: u(1), body: '김은혜 · A셀 → 은혜셀 (담당 교역자 없음)' });
  const { id: id2 } = await one(db, promote(32, '평안 셀'));
  assert.deepEqual(await one(db, `select active,left_at from public.cell_members where id='${u(32)}'`), { active: false, left_at: null });
  assert.equal((await one(db, `select p.name from public.cell_leaders l join public.profiles p on p.id=l.user_id where l.cell_id='${id2}'`)).name, '이평안');
});

test('셀리더로 세우기: 부산 셀은 담당을 안 고르면 교역자 공동', async () => {
  const db = await setup();
  await as(db, 2);
  const { id } = await one(db, promote(33, '부산 새 셀'));
  assert.deepEqual(await one(db, `select campus,staff_shared from public.cells where id='${id}'`), { campus: '부산', staff_shared: true });
});

test('셀리더로 세우기: 권한과 막히는 경우', async () => {
  const db = await setup();
  await as(db, 3);   // 셀리더(교역자 아님)
  await assert.rejects(db.query(promote(31, '김은혜 셀')), /교역자와 관리자만/);
  await as(db, 2);
  await assert.rejects(db.query(promote(31, 'A셀')), /같은 이름의 셀/);
  await assert.rejects(db.query(promote(31, 'x')), /이름을 다시/);
  await assert.rejects(db.query(promote(31, '김은혜 셀', 4)), /고를 수 없는 분/);   // 사모님은 담당 후보가 아님
  await assert.rejects(db.query(promote(31, '김은혜 셀', 2)), /원래 셀의 담당 교역자만/);
  await db.query(promote(31, '김은혜 셀', 1));
  await assert.rejects(db.query(promote(31, '또 셀')), /이미 출석 명단에서|셀원을 찾지/);
  const db2 = await setup();
  await db2.exec(`insert into report.cellcare_member_moves(member_id) values('${u(31)}')`);
  await as(db2, 1);
  await assert.rejects(db2.query(promote(31, '김은혜 셀')), /진행 중인 셀 이동/);
  // 실패하면 아무것도 남지 않음
  assert.equal((await one(db2, `select count(*)::int n from public.cells`)).n, 2);
});

test('「나」를 담당으로: 원래 셀 지금 담당만, 트리거 예외는 그 새 셀·그 실행 안에서만', async () => {
  // 트리거는 마이그레이션이 다시 만든 운영 본문을 쓴다
  const db2 = await setup();
  await as(db2, 2);   // 원래 셀 담당이 아닌 교역자
  await assert.rejects(db2.query(promote(31, '김은혜 셀', 2)), /원래 셀의 담당 교역자만/);
  await as(db2, 1);   // 원래 셀 담당
  const { id } = await one(db2, promote(31, '김은혜 셀', 1));
  assert.equal((await one(db2, `select leadership_user_id from public.leadership_assignments where cell_id='${id}'`)).leadership_user_id, u(1));
  assert.equal((await one(db2, `select coalesce(current_setting('cellcare.self_assign',true),'') v`)).v, '');
  // 같은 분이 다른 경로로 자기 자신을 넣는 것은 그대로 막힘
  await assert.rejects(db2.query(`insert into public.leadership_assignments(cell_id,leadership_user_id,start_date) values('${u(21)}','${u(1)}','2026-11-23')`), /자기 자신을/);
  await assert.rejects(db2.query(`select report.cellcare_assign_unassigned('${id}','${u(1)}',false)`), /이미 담당/);
});

test('담당 없는 셀에 담당 정하기', async () => {
  const db = await setup();
  await as(db, 5);
  const { id } = await one(db, promote(31, '김은혜 셀'));
  await as(db, 3);
  await assert.rejects(db.query(`select report.cellcare_assign_unassigned('${id}','${u(2)}',false)`), /교역자와 관리자만/);
  await as(db, 2);
  await assert.rejects(db.query(`select report.cellcare_assign_unassigned('${id}','${u(2)}',false)`), /자기 자신을/);   // 본인은 여기서 못 함
  await assert.rejects(db.query(`select report.cellcare_assign_unassigned('${u(22)}','${u(1)}',false)`), /따로 정하지 않습니다/);   // 부산 공동
  await db.query(`select report.cellcare_assign_unassigned('${id}','${u(1)}',true)`);
  assert.deepEqual(await one(db, `select leadership_user_id,start_date::text from public.leadership_assignments where cell_id='${id}'`), { leadership_user_id: u(1), start_date: '2026-11-30' });
  assert.equal((await one(db, `select count(*)::int n from report.cellcare_notification_items where profile_id='${u(1)}' and title='새 셀 담당이 되었습니다'`)).n, 1);
  await assert.rejects(db.query(`select report.cellcare_assign_unassigned('${id}','${u(4)}',false)`), /이미 담당/);
});

test('화면용 조회: 교역자만, 담당 후보에 목사님·사모님 없음, 「나」 가능 여부', async () => {
  const db = await setup();
  await as(db, 3);
  assert.equal((await one(db, `select report.cellcare_promote_options('${u(31)}') o`)).o, null);
  assert.equal((await one(db, `select report.cellcare_staff_options() o`)).o, null);
  await as(db, 1);
  const o = (await one(db, `select report.cellcare_promote_options('${u(31)}') o`)).o;
  assert.equal(o.name, '김은혜'); assert.equal(o.cell_name, 'A셀'); assert.equal(o.can_self, true); assert.equal(o.pending_move, false);
  assert.deepEqual(o.staff.map(s => s.id).sort(), [u(1), u(2)]);
  await as(db, 2);
  assert.equal((await one(db, `select report.cellcare_promote_options('${u(31)}') o`)).o.can_self, false);
});

test('두 번 실행해도 안전', async () => {
  const db = await setup();
  await db.exec(migration);
  await as(db, 1);
  assert.ok((await one(db, promote(31, '김은혜 셀', 1))).id);
});
