-- ============================================================
-- أوتو زد — إشعارات واتساب لكل حركة على النظام
-- كل حركة في سجل التعديلات => رسالة فيها الفرع + الموظف + المبلغ + الوقت
-- الحركات الكبيرة (خصم/إلغاء فوق الحد، فرق خزنة) تتبعت لحظيًا،
-- والباقي بيتجمع في رسالة واحدة كل مدة قابلة للتغيير من الإعدادات.
-- ============================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 1) المستلمون — يقبل أكتر من رقم من غير ما نعيد كتابة الكود
create table if not exists public.inst_wa_recipients (
  id          text primary key default ('wr-' || replace(gen_random_uuid()::text, '-', '')),
  name        text not null,
  phone       text not null,
  apikey      text,
  provider    text not null default 'callmebot',
  branch      text,
  mode        text not null default 'all',
  active      boolean not null default true,
  note        text,
  created_at  timestamptz not null default now()
);
alter table public.inst_wa_recipients enable row level security;
revoke all on public.inst_wa_recipients from anon, authenticated;

insert into public.inst_wa_recipients(name, phone, provider, mode, active, note)
select 'محمود', '201555758081', 'callmebot', 'all', true, 'المالك — كل الفروع'
where not exists (select 1 from public.inst_wa_recipients);

-- 2) صندوق الصادر: كل حركة بتتحول لصف هنا
create table if not exists public.inst_wa_outbox (
  id          bigint generated always as identity primary key,
  audit_id    bigint,
  ts          timestamptz not null default now(),
  branch      text,
  actor       text,
  actor_role  text,
  action      text,
  title       text,
  summary     text,
  entity      text,
  entity_name text,
  amount      numeric default 0,
  priority    text not null default 'digest',
  status      text not null default 'pending',
  batch_id    text,
  attempts    integer not null default 0,
  last_error  text,
  sent_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists inst_wa_outbox_status_idx on public.inst_wa_outbox(status, priority, id);
alter table public.inst_wa_outbox enable row level security;
revoke all on public.inst_wa_outbox from anon, authenticated;

-- 3) اللوج: كل محاولة إرسال (نجحت أو فشلت)
alter table public.inst_wa_log add column if not exists batch_id text;
alter table public.inst_wa_log add column if not exists recipient_id text;
alter table public.inst_wa_log add column if not exists recipient_name text;
alter table public.inst_wa_log add column if not exists kind text;
alter table public.inst_wa_log add column if not exists mode text;
alter table public.inst_wa_log add column if not exists provider text;
alter table public.inst_wa_log add column if not exists audit_id bigint;
alter table public.inst_wa_log add column if not exists branch text;
alter table public.inst_wa_log add column if not exists actor text;
alter table public.inst_wa_log add column if not exists action text;
alter table public.inst_wa_log add column if not exists preview text;
create index if not exists inst_wa_log_created_idx on public.inst_wa_log(created_at desc);

-- 4) إعدادات الواتساب (الافتراضيات)
insert into public.inst_settings(key, value) values
  ('wa_enabled',       'true'::jsonb),
  ('wa_digest_min',    '15'::jsonb),
  ('wa_big_amount',    '5000'::jsonb),
  ('wa_include_login', 'true'::jsonb),
  ('wa_anon_key',      '"sb_publishable_tK91c67xxA02UcT0lFSidA_ftnn9Yd3"'::jsonb),
  ('wa_function_url',  '"https://dyhccamltemhmfsedgnd.supabase.co/functions/v1/whatsapp-notify"'::jsonb),
  ('wa_cron_key',      to_jsonb(replace(gen_random_uuid()::text, '-', '')))
on conflict (key) do nothing;

-- 5) مساعدات قراءة/كتابة الإعداد
create or replace function public.inst_wa_cfg(p_key text, p_default jsonb)
returns jsonb language sql stable security definer set search_path to 'public' as $f$
  select coalesce((select value from public.inst_settings where key = p_key), p_default);
$f$;

create or replace function public.inst_wa_cfg_num(p_key text, p_default numeric)
returns numeric language sql stable security definer set search_path to 'public' as $f$
  select coalesce(nullif((select value #>> '{}' from public.inst_settings where key = p_key), '')::numeric, p_default);
$f$;

create or replace function public.inst_wa_cfg_text(p_key text, p_default text)
returns text language sql stable security definer set search_path to 'public' as $f$
  select coalesce((select value #>> '{}' from public.inst_settings where key = p_key), p_default);
$f$;

create or replace function public.inst_wa_set(p_key text, p_value jsonb)
returns jsonb language sql security definer set search_path to 'public' as $f$
  insert into public.inst_settings(key, value, updated_at) values (p_key, p_value, now())
  on conflict (key) do update set value = excluded.value, updated_at = now()
  returning value;
$f$;

-- 6) الحركات => صندوق الصادر (تريجر على سجل التعديلات)
create or replace function public.inst_wa_enqueue() returns trigger
language plpgsql security definer set search_path to 'public' as $f$
declare
  v_enabled boolean;
  v_big     numeric;
  v_amt     numeric;
  v_diff    numeric;
  v_prio    text := 'digest';
begin
  begin
    v_enabled := coalesce((public.inst_wa_cfg('wa_enabled', 'true'::jsonb))::text::boolean, true);
    if not v_enabled then return new; end if;
    v_big := public.inst_wa_cfg_num('wa_big_amount', 5000);
    v_amt := coalesce(new.amount, 0);
    if new.action = 'shift_close' then
      v_diff := null;
      if new.entity_id is not null then
        select s.diff into v_diff from public.inst_shifts s where s.id = new.entity_id;
      end if;
      v_diff := coalesce(v_diff,
                         case when new.after ? 'diff' then (new.after->>'diff')::numeric end,
                         case when new.meta ? 'diff' then (new.meta->>'diff')::numeric end);
      if v_diff is not null then v_amt := v_diff; end if;
    end if;
    if new.action in ('discount', 'cancel', 'void') and abs(v_amt) >= v_big then v_prio := 'instant'; end if;
    if new.action = 'shift_close' and coalesce(v_diff, 0) <> 0 then v_prio := 'instant'; end if;
    insert into public.inst_wa_outbox(audit_id, ts, branch, actor, actor_role, action, title, summary, entity, entity_name, amount, priority)
    values (new.id, coalesce(new.ts, now()), coalesce(new.branch, ''), coalesce(new.actor_name, ''),
            coalesce(new.actor_role, ''), new.action, new.title, new.summary, new.entity, new.entity_name,
            v_amt, v_prio);
  exception when others then
    null;  -- الإرسال عمره ما يكسر حركة في التطبيق
  end;
  return new;
end $f$;

drop trigger if exists inst_wa_audit_trg on public.inst_audit;
create trigger inst_wa_audit_trg after insert on public.inst_audit
for each row execute function public.inst_wa_enqueue();

-- 7) تسجيل الدخول/الخروج (لو متاح)
create or replace function public.inst_wa_on_login() returns trigger
language plpgsql security definer set search_path to 'public' as $f$
declare u public.inst_users;
begin
  begin
    if coalesce((public.inst_wa_cfg('wa_include_login', 'true'::jsonb))::text::boolean, true) then
      select * into u from public.inst_users where id = new.user_id;
      if u.id is not null then
        insert into public.inst_wa_outbox(ts, branch, actor, actor_role, action, title, summary, entity, entity_name, amount, priority)
        values (coalesce(new.created_at, now()), coalesce(u.branch, ''), u.name, coalesce(u.role, ''),
                'login', 'تسجيل دخول', 'دخل على النظام', 'user', u.name, 0, 'digest');
      end if;
    end if;
  exception when others then null;
  end;
  return new;
end $f$;

drop trigger if exists inst_wa_login_trg on public.inst_sessions;
create trigger inst_wa_login_trg after insert on public.inst_sessions
for each row execute function public.inst_wa_on_login();

create or replace function public.inst_wa_on_logout() returns trigger
language plpgsql security definer set search_path to 'public' as $f$
declare u public.inst_users;
begin
  begin
    if coalesce((public.inst_wa_cfg('wa_include_login', 'true'::jsonb))::text::boolean, true) then
      select * into u from public.inst_users where id = old.user_id;
      if u.id is not null then
        insert into public.inst_wa_outbox(ts, branch, actor, actor_role, action, title, summary, entity, entity_name, amount, priority)
        values (now(), coalesce(u.branch, ''), u.name, coalesce(u.role, ''),
                'logout', 'تسجيل خروج', 'خرج من النظام', 'user', u.name, 0, 'digest');
      end if;
    end if;
  exception when others then null;
  end;
  return old;
end $f$;

drop trigger if exists inst_wa_logout_trg on public.inst_sessions;
create trigger inst_wa_logout_trg after delete on public.inst_sessions
for each row execute function public.inst_wa_on_logout();

-- 8) استلام الشغل: الحركات اللحظية + ملخص المدة لو حان وقتها
create or replace function public.inst_wa_claim(p_limit integer default 60)
returns jsonb language plpgsql security definer set search_path to 'public' as $f$
declare
  v_interval numeric;
  v_last     timestamptz;
  v_due      boolean := false;
  v_batch    text := 'b-' || replace(gen_random_uuid()::text, '-', '');
  v_instant  jsonb;
  v_digest   jsonb;
  v_recip    jsonb;
begin
  update public.inst_wa_outbox set status = 'pending', batch_id = null
   where status = 'batched' and created_at < now() - interval '10 minutes';

  v_interval := public.inst_wa_cfg_num('wa_digest_min', 15);
  if v_interval < 1 then v_interval := 1; end if;
  v_last := nullif(public.inst_wa_cfg_text('wa_last_digest', ''), '')::timestamptz;
  v_due := (v_last is null) or (now() >= v_last + make_interval(mins => v_interval::int));

  with picked as (
    select id from public.inst_wa_outbox
     where status = 'pending' and priority = 'instant'
     order by id limit greatest(1, least(coalesce(p_limit, 60), 200))
  )
  update public.inst_wa_outbox o set status = 'batched', batch_id = v_batch
    from picked p where o.id = p.id;

  if v_due then
    with picked as (
      select id from public.inst_wa_outbox
       where status = 'pending' and priority = 'digest'
       order by id limit greatest(1, least(coalesce(p_limit, 60), 200))
    )
    update public.inst_wa_outbox o set status = 'batched', batch_id = v_batch
      from picked p where o.id = p.id;
    if exists (select 1 from public.inst_wa_outbox where batch_id = v_batch and priority = 'digest') then
      perform public.inst_wa_set('wa_last_digest', to_jsonb(now()));
    end if;
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]'::jsonb) into v_instant
    from public.inst_wa_outbox x where x.batch_id = v_batch and x.priority = 'instant';
  select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]'::jsonb) into v_digest
    from public.inst_wa_outbox x where x.batch_id = v_batch and x.priority = 'digest';
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'phone', r.phone,
            'apikey', r.apikey, 'branch', r.branch, 'mode', r.mode, 'provider', r.provider)), '[]'::jsonb)
    into v_recip from public.inst_wa_recipients r where r.active;

  if jsonb_array_length(v_instant) = 0 and jsonb_array_length(v_digest) = 0 then
    return jsonb_build_object('batch_id', v_batch, 'instant', '[]'::jsonb, 'digest', '[]'::jsonb,
                              'recipients', v_recip, 'digest_min', v_interval, 'idle', true);
  end if;

  if jsonb_array_length(v_recip) = 0 then
    update public.inst_wa_outbox set status = 'pending', batch_id = null where batch_id = v_batch;
    return jsonb_build_object('batch_id', v_batch, 'instant', '[]'::jsonb, 'digest', '[]'::jsonb,
                              'recipients', '[]'::jsonb, 'digest_min', v_interval, 'no_recipients', true);
  end if;

  return jsonb_build_object('batch_id', v_batch, 'instant', v_instant, 'digest', v_digest,
                            'recipients', v_recip, 'digest_min', v_interval);
end $f$;

-- دوال الطابور مقفولة على service_role بس (فيها مفاتيح المستلمين)
revoke all on function public.inst_wa_claim(integer) from public, anon, authenticated;
grant execute on function public.inst_wa_claim(integer) to service_role;

-- 9) خلاص الإرسال: اللوج + حالة كل حركة
create or replace function public.inst_wa_done(p_batch_id text, p_results jsonb, p_log jsonb default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $f$
declare v_sent int := 0; v_failed int := 0;
begin
  insert into public.inst_wa_log(notif_id, status, detail, provider_id, to_number, batch_id,
                                 recipient_id, recipient_name, kind, mode, provider, audit_id,
                                 branch, actor, action, preview)
  select coalesce('aud-' || o.audit_id::text, 'batch-' || p_batch_id),
         case when coalesce((r->>'ok')::boolean, false) then 'sent' else 'failed' end,
         nullif(r->>'detail', ''), nullif(r->>'provider_id', ''), r->>'phone', p_batch_id,
         r->>'recipient_id', r->>'recipient_name', r->>'kind', o.priority,
         coalesce(r->>'provider', 'callmebot'), o.audit_id, o.branch, o.actor, o.action,
         left(coalesce(r->>'preview', ''), 600)
    from jsonb_array_elements(coalesce(p_log, p_results, '[]'::jsonb)) r
    join public.inst_wa_outbox o on o.id = (r->>'outbox_id')::bigint;

  select count(*) filter (where coalesce((r->>'ok')::boolean, false)),
         count(*) filter (where not coalesce((r->>'ok')::boolean, false))
    into v_sent, v_failed
    from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) r;

  update public.inst_wa_outbox o
     set status = case when s.ok then 'sent'
                       when o.attempts + 1 >= 3 then 'failed'
                       else 'pending' end,
         attempts = o.attempts + 1,
         sent_at = case when s.ok then now() else o.sent_at end,
         last_error = case when s.ok then null else s.err end,
         batch_id = case when s.ok then p_batch_id else null end
    from (
      select o2.id,
             bool_or(coalesce((r->>'ok')::boolean, false)) as ok,
             max(nullif(r->>'detail', '')) as err
        from public.inst_wa_outbox o2
        join lateral jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) r
          on (r->>'outbox_id')::bigint = o2.id
       where o2.batch_id = p_batch_id
       group by o2.id
    ) s
   where o.id = s.id;

  update public.inst_wa_outbox set status = 'pending', batch_id = null
   where batch_id = p_batch_id and status = 'batched';

  return jsonb_build_object('sent', v_sent, 'failed', v_failed);
end $f$;

revoke all on function public.inst_wa_done(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.inst_wa_done(text, jsonb, jsonb) to service_role;

-- 10) المنبّه الدقيقة: بينادي الـEdge Function
create or replace function public.inst_wa_tick()
returns bigint language plpgsql security definer set search_path to 'public', 'net', 'extensions' as $f$
declare v_url text; v_key text; v_anon text; v_id bigint;
begin
  v_url  := public.inst_wa_cfg_text('wa_function_url', 'https://dyhccamltemhmfsedgnd.supabase.co/functions/v1/whatsapp-notify');
  v_key  := public.inst_wa_cfg_text('wa_cron_key', '');
  v_anon := public.inst_wa_cfg_text('wa_anon_key', '');
  select net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'apikey', v_anon, 'Authorization', 'Bearer ' || v_anon),
    body := jsonb_build_object('cron', true, 'key', v_key),
    timeout_milliseconds := 20000
  ) into v_id;
  return v_id;
end $f$;

do $do$
begin
  if not exists (select 1 from cron.job where jobname = 'inst-wa-flush') then
    perform cron.schedule('inst-wa-flush', '* * * * *', 'select public.inst_wa_tick()');
  end if;
end $do$;

revoke all on function public.inst_wa_tick() from public, anon, authenticated;
grant execute on function public.inst_wa_tick() to service_role;

-- 11) واجهة التطبيق: قراءة/تغيير الإعداد + آخر المحاولات
create or replace function public.inst_wa_cfg_get(p_token text)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $f$
declare u public.inst_users;
begin
  u := public.inst_actor(p_token);
  return jsonb_build_object(
    'enabled',       coalesce((public.inst_wa_cfg('wa_enabled', 'true'::jsonb))::text::boolean, true),
    'digest_min',    public.inst_wa_cfg_num('wa_digest_min', 15),
    'big_amount',    public.inst_wa_cfg_num('wa_big_amount', 5000),
    'include_login', coalesce((public.inst_wa_cfg('wa_include_login', 'true'::jsonb))::text::boolean, true),
    'last_digest',   public.inst_wa_cfg_text('wa_last_digest', ''),
    'pending',       (select count(*) from public.inst_wa_outbox where status = 'pending'),
    'recipients',    (select coalesce(jsonb_agg(jsonb_build_object('name', r.name, 'phone', r.phone,
                              'branch', r.branch, 'mode', r.mode, 'active', r.active) order by r.created_at), '[]'::jsonb)
                        from public.inst_wa_recipients r)
  );
end $f$;

create or replace function public.inst_wa_cfg_set(p_token text, p_key text, p_value numeric)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $f$
declare u public.inst_users;
begin
  u := public.inst_actor(p_token);
  if u.role <> 'admin' then
    raise exception 'الإعدادات للمالك بس' using errcode = '42501';
  end if;
  if p_key not in ('wa_digest_min', 'wa_big_amount', 'wa_enabled', 'wa_include_login') then
    raise exception 'الإعداد ده مش موجود' using errcode = '22023';
  end if;
  if p_key = 'wa_digest_min' and (p_value < 1 or p_value > 1440) then
    raise exception 'المدة لازم تكون من دقيقة لـ 1440 دقيقة' using errcode = '22023';
  end if;
  if p_key in ('wa_enabled', 'wa_include_login') then
    perform public.inst_wa_set(p_key, to_jsonb(p_value <> 0));
  else
    perform public.inst_wa_set(p_key, to_jsonb(p_value));
  end if;
  return public.inst_wa_cfg_get(p_token);
end $f$;

create or replace function public.inst_wa_log_recent(p_token text, p_limit integer default 40)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $f$
declare u public.inst_users;
begin
  u := public.inst_actor(p_token);
  if u.role <> 'admin' then
    raise exception 'اللوج للمالك بس' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
            'ts', l.created_at, 'status', l.status, 'detail', coalesce(l.detail, ''),
            'to', l.to_number, 'who', coalesce(l.recipient_name, ''), 'kind', coalesce(l.kind, ''),
            'mode', coalesce(l.mode, ''), 'branch', coalesce(l.branch, ''),
            'actor', coalesce(l.actor, ''), 'action', coalesce(l.action, ''),
            'preview', coalesce(l.preview, '')) order by l.created_at desc), '[]'::jsonb)
          from (select * from public.inst_wa_log order by created_at desc
                 limit greatest(1, least(coalesce(p_limit, 40), 200))) l);
end $f$;

grant execute on function public.inst_wa_cfg_get(text) to anon, authenticated;
grant execute on function public.inst_wa_cfg_set(text, text, numeric) to anon, authenticated;
grant execute on function public.inst_wa_log_recent(text, integer) to anon, authenticated;
