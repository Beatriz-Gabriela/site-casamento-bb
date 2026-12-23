alter table public.album_media add column if not exists thumbnail_path text;
update public.album_settings set max_photo_bytes=800000,max_video_bytes=4500000 where id=true;
update storage.buckets set file_size_limit=4500000 where id='wedding-album';
