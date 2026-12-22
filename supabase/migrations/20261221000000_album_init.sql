create table public.album_guests (id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 100), token_hash text not null unique, role text not null default 'guest' check(role in ('guest','admin')), active boolean not null default true, test_mode boolean not null default false, created_at timestamptz not null default now());
create table public.album_settings (id boolean primary key default true check(id), opens_at timestamptz not null, closes_at timestamptz not null, photo_limit integer not null default 20, video_limit integer not null default 5, max_photo_bytes integer not null default 250000, max_video_bytes integer not null default 900000, max_total_bytes bigint not null default 850000000, check(closes_at>opens_at));
insert into public.album_settings(opens_at,closes_at) values ('2026-12-28 15:30:00-04','2026-12-29 00:00:00-04');
create table public.album_media (id uuid primary key default gen_random_uuid(), guest_id uuid not null references public.album_guests(id), kind text not null check(kind in('photo','video')), storage_path text not null unique, bytes integer not null check(bytes>0), state text not null default 'pending' check(state in('pending','published')), created_at timestamptz not null default now());
create index album_media_guest_idx on public.album_media(guest_id,kind);
create index album_media_feed_idx on public.album_media(created_at desc) where state='published';
alter table public.album_guests enable row level security;
alter table public.album_settings enable row level security;
alter table public.album_media enable row level security;
revoke all on public.album_guests, public.album_settings, public.album_media from anon, authenticated;
grant all on public.album_guests,public.album_settings,public.album_media to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values ('wedding-album','wedding-album',false,900000,array['image/jpeg','video/mp4','video/webm']);
create or replace function public.album_reserve(p_guest uuid,p_kind text,p_path text,p_bytes integer) returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare s album_settings; g album_guests; total bigint; cnt integer; ident uuid;
begin
 select * into s from album_settings where id for update;
 select * into g from album_guests where id=p_guest and active for update;
 if not found then raise exception 'INVALID_GUEST'; end if;
 if not g.test_mode and (now()<s.opens_at or now()>=s.closes_at) then raise exception 'CLOSED'; end if;
 if p_kind not in ('photo','video') or p_bytes<=0 or (p_kind='photo' and p_bytes>s.max_photo_bytes) or (p_kind='video' and p_bytes>s.max_video_bytes) then raise exception 'FILE_LIMIT'; end if;
 select count(*) into cnt from album_media where guest_id=p_guest and kind=p_kind;
 if cnt >= (case when p_kind='photo' then s.photo_limit else s.video_limit end) then raise exception 'QUOTA'; end if;
 select coalesce(sum(bytes),0) into total from album_media;
 if total+p_bytes>s.max_total_bytes then raise exception 'STORAGE_LIMIT'; end if;
 insert into album_media(guest_id,kind,storage_path,bytes) values (p_guest,p_kind,p_path,p_bytes) returning id into ident;
 return ident;
end; $$;
revoke all on function public.album_reserve(uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.album_reserve(uuid,text,text,integer) to service_role;