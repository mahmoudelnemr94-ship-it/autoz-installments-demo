-- أوتو زد — إشعارات واتساب للمالك
-- جدول لوج + دالتين للتطبيق (pending / log list)
-- الإرسال نفسه بيتم في Edge Function اسمها whatsapp-notify

create table if not exists public.inst_wa_log (
  id          text primary key default ('wl-' || replace(gen_random_uuid()::text, '-', '')),
  notif_id    text not null,
  status      text not null check (status in ('sent', 'failed')),
  detail      text,
  provider_id text,
  to_number   text,
  created_at  timestamptz not null default now()
);

create index if not exists inst_wa_log_notif_idx
  on public.inst_wa_log (notif_id, created_at desc);

alter table public.inst_wa_log enable row level security;
revoke all on public.inst_wa_log from anon, authenticated;

-- الإشعارات اللي محتاجة تتبعت واتساب
create or replace function public.inst_wa_pending(p_token text, p_limit integer default 10)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  u public.inst_users;
  r jsonb;
begin
  u := public.inst_actor(p_token);

  select coalesce(jsonb_agg(x order by ord), '[]'::jsonb)
    into r
  from (
    select jsonb_build_object(
             'id',     n.id,
             'kind',   n.kind,
             'title',  n.title,
             'body',   coalesce(n.body, ''),
             'amount', coalesce(n.amount, 0),
             'actor',  coalesce(n.actor_name, ''),
             'branch', coalesce(n.branch, ''),
             'ts',     n.ts
           ) as x,
           n.ts as ord
    from public.inst_notifs n
    where n.kind in ('sale', 'discount', 'cancel', 'void', 'shift')
      and n.ts > now() - interval '2 days'
      and not exists (
        select 1 from public.inst_wa_log l
        where l.notif_id = n.id and l.status = 'sent'
      )
      and (
        select count(*) from public.inst_wa_log l
        where l.notif_id = n.id and l.status = 'failed'
      ) < 3
      and not exists (
        select 1 from public.inst_wa_log l
        where l.notif_id = n.id and l.created_at > now() - interval '3 minutes'
      )
    order by n.ts
    limit greatest(1, least(coalesce(p_limit, 10), 25))
  ) s;

  return r;
end
$function$;

-- حالة الواتساب لكل إشعار (للمالك بس)
create or replace function public.inst_wa_log_list(p_token text, p_limit integer default 300)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  u public.inst_users;
  r jsonb;
begin
  u := public.inst_actor(p_token);
  if u.role <> 'admin' then
    raise exception 'الإشعارات للمالك بس' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(x order by ord desc), '[]'::jsonb)
    into r
  from (
    select jsonb_build_object(
             'notif_id', l.notif_id,
             'status',   l.status,
             'detail',   coalesce(l.detail, ''),
             'ts',       l.created_at
           ) as x,
           l.created_at as ord
    from public.inst_wa_log l
    order by l.created_at desc
    limit greatest(1, least(coalesce(p_limit, 300), 500))
  ) s;

  return r;
end
$function$;

grant execute on function public.inst_wa_pending(text, integer) to anon, authenticated;
grant execute on function public.inst_wa_log_list(text, integer) to anon, authenticated;
