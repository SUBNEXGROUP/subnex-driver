-- 118: the request queue tells the console when a day-offer SMS is waiting in the auto-SMS queue
-- for its scheduled time (send_after in the future). The console then shows "Offer queued · goes out at 08:00"
-- instead of "Offer not sent", which stays for real failures. (8 Dec 2026)
-- Safe to run again; the previous version is kept in subnex_private.dispatch_backups.

insert into subnex_private.dispatch_backups(name,definition)
select '118:public.subnex_dispatch(text,jsonb)', pg_get_functiondef('public.subnex_dispatch(text,jsonb)'::regprocedure)
 where not exists(select 1 from subnex_private.dispatch_backups where name='118:public.subnex_dispatch(text,jsonb)');

do $do$
declare def text; anchor text;
begin
 def:=pg_get_functiondef('public.subnex_dispatch(text,jsonb)'::regprocedure);
 if position('offer_send_after' in def)=0 then
  anchor:=$a$(select max(q.created_at) from subnex_private.auto_sms_queue q where q.address_id=qa.id and q.event='reminder') as reminded_at,$a$;
  if position(anchor in def)=0 then raise exception '118: anchor not found'; end if;
  def:=replace(def, anchor, anchor||E'\n     '||
   $a$(select min(q.send_after) from subnex_private.auto_sms_queue q where q.address_id=qa.id and q.event='day_offer' and q.state='pending' and q.send_after>now()) as offer_send_after,$a$);
  execute def;
 end if;
end $do$;
