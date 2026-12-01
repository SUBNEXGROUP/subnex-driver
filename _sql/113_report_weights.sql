-- 113. Monthly weight for partner reports (01.12.2026).
--
-- Kostia's decision (30.11): for Partner Email and Partner WhatsApp he types one weight (kg, whole number)
-- per month in Reports → Month summary. The console splits it between charities by bags for the Excel
-- (whole kg, the sum equals what he typed). SUBNEX and Missing Collections keep bags × 4.
-- Nothing else changes; subnex_private.charity_totals (old manual kg per charity) is left untouched.

create table if not exists subnex_private.report_weights(
  ym text not null check (ym ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  source text not null check (source in ('partner_email','partner_whatsapp')),
  kg integer not null check (kg > 0 and kg <= 1000000),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (ym, source));
alter table subnex_private.report_weights enable row level security;

-- list:  {ym}                     → {ym, weights:[{source,kg,updated_at}]}
-- save:  {ym, source, kg}         → same; kg empty or 0 clears the month's weight for that source
create or replace function public.subnex_report_weights(p_action text default 'list', p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_ym text; v_src text; v_kg numeric;
begin
 if coalesce(subnex_private.member_role(),'')<>'admin' then raise exception 'ACCESS_DENIED' using errcode='42501'; end if;
 v_ym:=coalesce(nullif(btrim(p_data->>'ym'),''),to_char(now() at time zone 'Europe/London','YYYY-MM'));
 if v_ym !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'BAD_MONTH'; end if;
 if p_action='save' then
  v_src:=btrim(coalesce(p_data->>'source',''));
  if v_src not in ('partner_email','partner_whatsapp') then raise exception 'BAD_SOURCE'; end if;
  v_kg:=round(coalesce(nullif(btrim(p_data->>'kg'),'')::numeric,0));
  if v_kg<0 or v_kg>1000000 then raise exception 'BAD_KG'; end if;
  if v_kg=0 then
   delete from subnex_private.report_weights where ym=v_ym and source=v_src;
  else
   insert into subnex_private.report_weights(ym,source,kg,updated_by) values(v_ym,v_src,v_kg::int,auth.uid())
   on conflict(ym,source) do update set kg=excluded.kg, updated_at=now(), updated_by=excluded.updated_by;
  end if;
 elsif p_action<>'list' then
  raise exception 'UNKNOWN_ACTION';
 end if;
 return jsonb_build_object('ym',v_ym,'weights',coalesce((
   select jsonb_agg(jsonb_build_object('source',w.source,'kg',w.kg,'updated_at',w.updated_at) order by w.source)
   from subnex_private.report_weights w where w.ym=v_ym),'[]'));
end $$;

revoke all on function public.subnex_report_weights(text,jsonb) from public, anon;
grant execute on function public.subnex_report_weights(text,jsonb) to authenticated;
