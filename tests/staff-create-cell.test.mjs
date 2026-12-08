import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const migration = await readFile(new URL('../supabase/migrations/20261126000000_promote_member_leader.sql', import.meta.url), 'utf8');
const created = await readFile(new URL('../supabase/migrations/20261208000000_staff_create_cell.sql', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const u = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// 1 A셀 담당 교역자, 2 다른 교역자, 3 셀리더(교역자 아님), 4 담임 사모님(교역자 역할도 있음), 5 관리자, 6 김 은혜(명단에 있는 분)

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
  await db.exec(created);
  return db;
}
const as = (db, n) => db.exec(`set test.actor='${n ? u(n) : ''}'`);
const one = async (db, sql) => (await db.query(sql)).rows[0];
const mk = (name, leader, campus = null, sat = false, staff = null, next = false) =>
  `select report.cellcare_create_cell('${name}','${leader}',${campus ? `'${campus}'` : 'null'},${sat},${staff ? `'${u(staff)}'` : 'null'},${next}) as id`;

test('교역자는 셀 이름·셀리더·담당을 한 번에 정해 새 셀을 만든다', async () => {
  const db = await setup();
  await as(db, 2);
  const { id } = await one(db, mk('새가족 셀', '홍길동', null, true, 1));
  const c = await one(db, `select * from public.cells where id='${id}'`);
  assert.equal(c.review_mode, 'leadership');
  assert.equal(c.meets_saturday, true);
  assert.equal(c.staff_shared, false);
  assert.equal(c.campus, null);
  const l = await one(db, `select p.name, cl.start_date::text s, cl.is_primary from public.cell_leaders cl join public.profiles p on p.id=cl.user_id where cl.cell_id='${id}'`);
  assert.deepEqual(l, { name: '홍길동', s: '2026-11-23', is_primary: true });
  const a = await one(db, `select leadership_user_id::text who from public.leadership_assignments where cell_id='${id}'`);
  assert.equal(a.who, u(1));
  const n = await one(db, `select count(*)::int n from report.cellcare_notification_items where profile_id='${u(1)}' and event_key='create-${id}'`);
  assert.equal(n.n, 1);
});

test('셀리더가 명단에 있으면 그분을 쓰고(띄어쓰기 무시), 다음 주부터도 고를 수 있다', async () => {
  const db = await setup();
  await as(db, 1);
  const { id } = await one(db, mk('은혜 셀', '김은혜', null, false, null, true));
  const l = await one(db, `select user_id::text who, start_date::text s from public.cell_leaders where cell_id='${id}'`);
  assert.deepEqual(l, { who: u(6), s: '2026-11-30' });
  const p = await one(db, `select count(*)::int n from public.profiles where replace(name,' ','')='김은혜'`);
  assert.equal(p.n, 1);
  const a = await one(db, `select count(*)::int n from public.leadership_assignments where cell_id='${id}'`);
  assert.equal(a.n, 0);
});

test('부산에서 담당을 정하지 않으면 교역자 공동, 담당을 정하면 공동이 아님', async () => {
  const db = await setup();
  await as(db, 5);
  const a = await one(db, mk('부산C셀', '최부산', '부산'));
  const b = await one(db, mk('부산D셀', '정부산', '부산', false, 2));
  assert.equal((await one(db, `select staff_shared from public.cells where id='${a.id}'`)).staff_shared, true);
  assert.equal((await one(db, `select staff_shared from public.cells where id='${b.id}'`)).staff_shared, false);
});

test('셀리더·관리자 아닌 분은 만들 수 없고, 잘못된 값은 막는다', async () => {
  const db = await setup();
  await as(db, 3);
  await assert.rejects(db.query(mk('X셀', '홍길동')), /교역자와 관리자만/);
  await as(db, 2);
  await assert.rejects(db.query(mk('A 셀', '홍길동')), /같은 이름의 셀/);
  await assert.rejects(db.query(mk('가', '홍길동')), /셀 이름/);
  await assert.rejects(db.query(mk('Y셀', '홍')), /셀리더 이름/);
  await assert.rejects(db.query(mk('Y셀', '홍길동', '서울')), /캠퍼스/);
  await assert.rejects(db.query(mk('Y셀', '홍길동', null, false, 2)), /본인을 담당/);
  await assert.rejects(db.query(mk('Y셀', '홍길동', null, false, 4)), /고를 수 없는/);
  await assert.rejects(db.query(mk('Y셀', 'Staff 1', null, false, 1)), /셀리더 본인은 담당/);
  const n = await one(db, `select count(*)::int n from public.cells`);
  assert.equal(n.n, 2);
});

test('사용 중지된 분이나 같은 이름이 두 분이면 관리자에게 넘긴다', async () => {
  const db = await setup();
  await db.exec(`insert into public.profiles(name,active) values('박쉼',false),('이중복',true),('이중복',true)`);
  await as(db, 2);
  await assert.rejects(db.query(mk('Z셀', '박쉼')), /사용 중지/);
  await assert.rejects(db.query(mk('Z셀', '이중복')), /두 분 이상/);
});

test('화면: 교역자 첫 화면에 「새 셀 만들기」가 있고 함수를 부른다', () => {
  assert.match(html, /data-act="nsc-open"/);
  assert.match(html, /rpc\('cellcare_create_cell'/);
  assert.ok(html.includes('|assign_unassigned|create_cell|'));
});
