import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const migration = await readFile(new URL('../supabase/migrations/20261202000000_busan_rotation_read.sql', import.meta.url), 'utf8');
const u = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// 1 부산 담당 교역자(보고 51 읽기 가능), 2 부산 담당 교역자(51 못 읽음), 3 분당 교역자
// 셀 11 부산, 12 분당 · 보고 51 부산 제출, 52 부산 작성 중, 53 분당 제출, 54 부산 9주 전
// 동정 61 부산(1만 봄), 62 분당, 63 부산(1·2 모두 봄)

test('로테이션 앱 읽기 창구: 부산 담당 교역자만, 지금 권한 안에서만, 기도제목·연락 요청 없음', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema report;
      create function report.is_campus_clergy() returns boolean language sql as $$select current_setting('test.actor',true) in ('${u(1)}','${u(2)}')$$;
      create table public.cells(id uuid primary key,name text,campus text);
      create table public.weekly_reports(id uuid primary key,cell_id uuid,week_start date,status text,review_status text,meeting_held boolean,meeting_date date,meeting_time text,meeting_place text,meeting_cancel_reason text,grace_notes text,grace_none boolean,leader_message text,leader_message_note text,submitted_at timestamptz,reviewed_at timestamptz,updated_at timestamptz default now());
      create table public.cell_members(id uuid primary key,cell_id uuid,name text);
      create table public.attendance(report_id uuid,member_id uuid,status text,absence_reason text);
      create table public.care_notes(id uuid primary key,report_id uuid,member_id uuid,category text,categories text[],content text,leadership_attention_required boolean,created_at timestamptz default now(),related_name text,relation_kind text,prayer text);
      create table public.prayer_requests(id uuid,report_id uuid,content text);
      alter table public.weekly_reports enable row level security;
      create policy r on public.weekly_reports for select to authenticated using (id <> '${u(51)}' or current_setting('test.actor',true)='${u(1)}');
      grant select on all tables in schema public to authenticated;
      grant usage on schema report to authenticated;
      create function public.pastoral_note_list(p_limit int default 50,p_only_needs boolean default false)
        returns table(id uuid,met_on date,person_name text,category text,content text,prayer text,needs_pastor boolean,acknowledged_name text,acknowledged_at timestamptz,author_name text,mine boolean,created_at timestamptz,visibility text,viewer_ids uuid[],viewer_names text,visit_method text,campus text,acks jsonb,i_acked boolean)
        language sql security definer as $$
          select v.id,v.met_on,v.person_name,'health','내용'||v.n,'기도'||v.n,false,null::text,null::timestamptz,'쓴분',false,now(),'custom',array[]::uuid[],'',null::text,v.campus,'[]'::jsonb,false
          from (values ('${u(61)}'::uuid,current_date-3,'가성도','부산',61,array['${u(1)}']),('${u(62)}'::uuid,current_date-3,'나성도',null,62,array['${u(1)}','${u(2)}','${u(3)}']),('${u(63)}'::uuid,current_date-70,'다성도','부산',63,array['${u(1)}','${u(2)}']),('${u(64)}'::uuid,current_date-5,'라성도','부산',64,array['${u(1)}','${u(2)}'])) v(id,met_on,person_name,campus,n,viewers)
          where current_setting('test.actor',true) = any(v.viewers)$$;
      insert into public.cells values('${u(11)}','부산 1셀','부산'),('${u(12)}','분당 1셀',null);
      insert into public.weekly_reports(id,cell_id,week_start,status,review_status,meeting_held,grace_notes,leader_message,leader_message_note,submitted_at) values
        ('${u(51)}','${u(11)}',current_date-7,'submitted','pending',true,'은혜','contact','연락 부탁',now()),
        ('${u(52)}','${u(11)}',current_date-7,'draft','pending',true,'',null,null,null),
        ('${u(53)}','${u(12)}',current_date-7,'submitted','pending',true,'',null,null,now()),
        ('${u(54)}','${u(11)}',current_date-63,'submitted','reviewed',true,'',null,null,now());
      insert into public.cell_members values('${u(71)}','${u(11)}','김셀원');
      insert into public.attendance values('${u(51)}','${u(71)}','present',null);
      insert into public.care_notes(id,report_id,member_id,category,categories,content,leadership_attention_required,prayer) values('${u(81)}','${u(51)}','${u(71)}','health',array['health','work_school'],'수술 예정',true,'회복 기도'),('${u(82)}','${u(51)}','${u(71)}','prayer',array['prayer'],'기도만 적은 소식',false,null);
    `);
    await db.exec(migration);
    await db.exec(migration); // 다시 실행해도 안전
    const as = (n, sql) => db.transaction(async tx => { await tx.exec(`set local role authenticated; set local test.actor='${u(n)}'`); return (await tx.query(sql)).rows; });

    const rows = await as(1, 'select * from report.busan_cell_reports()');
    assert.deepEqual(rows.map(r => r.id), [u(51)], '부산·제출만, 기본 8주');
    assert.equal(rows[0].cell_name, '부산 1셀');
    assert.deepEqual(rows[0].attendance, [{ member_id: u(71), name: '김셀원', status: 'present', absence_reason: null }]);
    assert.deepEqual(rows[0].care_notes[0].categories, ['health', 'work_school']);
    assert.equal(rows[0].care_notes.length, 1, '기도제목만 적은 소식은 빠짐');
    assert.equal(rows[0].care_notes[0].needs_attention, true);
    const text = JSON.stringify(rows);
    for (const hidden of ['회복 기도', '연락 부탁', 'contact', 'prayer', 'leader_message']) assert.ok(!text.includes(hidden), hidden + ' 빠짐');
    assert.equal((await as(1, "select count(*)::int n from report.busan_cell_reports(current_date - 70)"))[0].n, 2, '기간');
    assert.deepEqual((await as(2, 'select id from report.busan_cell_reports()')).map(r => r.id), [], '표 권한(RLS)이 막은 보고는 안 나옴');
    await assert.rejects(as(3, 'select * from report.busan_cell_reports()'), /forbidden/, '부산 담당이 아니면');

    const notes = await as(1, 'select * from report.busan_pastoral_notes()');
    assert.deepEqual(notes.map(n => n.person_name), ['가성도', '라성도'], '부산·기간 안, 볼 수 있는 동정만');
    assert.ok(!JSON.stringify(notes).includes('기도'), '기도제목 빠짐');
    assert.deepEqual((await as(2, 'select person_name from report.busan_pastoral_notes()')).map(n => n.person_name), ['라성도'], '「보는 분」 밖의 동정은 안 나옴');
    await assert.rejects(as(3, 'select * from report.busan_pastoral_notes()'), /forbidden/);
    await assert.rejects(db.transaction(async tx => { await tx.exec('set local role anon'); return tx.query('select * from report.busan_pastoral_notes()'); }), /permission denied/, '로그인 안 한 사람');
  } finally { await db.close(); }
});
