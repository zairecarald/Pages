-- Grace: run this once in Supabase > SQL Editor > New query.

-- 1. Records: book progress, bookmarks, settings, stats, OCR text, reading plan (everything that is JSON)
create table if not exists public.records (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  store      text not null,
  key        text not null,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),   -- set by the device that wrote it (decides who wins)
  synced_at  timestamptz not null default now(),   -- set by the server (devices pull "what is new since")
  primary key (user_id, store, key)
);
create index if not exists records_sync on public.records (user_id, synced_at);

-- 2. Works: your own catalogue of books, replacing the Notion Books database
create table if not exists public.works (
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id           text not null,
  title        text not null,
  authors      text[] not null default '{}',
  format       text not null default '',
  genre        text not null default '',
  status       text not null default '',          -- Plan to read / Reading / Completed
  date         text not null default '',          -- date finished, YYYY-MM-DD
  url          text not null default '',
  cover        text not null default '',
  author_photo text not null default '',
  updated_at   timestamptz not null default now(),
  primary key (user_id, id)
);

-- the server stamps synced_at on every write
create or replace function public.touch_synced() returns trigger language plpgsql as $$
begin new.synced_at = now(); return new; end $$;
drop trigger if exists records_touch on public.records;
create trigger records_touch before insert or update on public.records for each row execute function public.touch_synced();

-- 3. Each account only sees and changes its own rows
alter table public.records enable row level security;
alter table public.works   enable row level security;
drop policy if exists "own records" on public.records;
drop policy if exists "own works"   on public.works;
create policy "own records" on public.records for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own works"   on public.works   for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 4. Private storage for the PDFs/EPUBs and the sharpened pages (folder = account id)
insert into storage.buckets (id, name, public) values ('files', 'files', false) on conflict (id) do nothing;
drop policy if exists "own files read"   on storage.objects;
drop policy if exists "own files write"  on storage.objects;
drop policy if exists "own files update" on storage.objects;
drop policy if exists "own files delete" on storage.objects;
create policy "own files read"   on storage.objects for select using (bucket_id = 'files' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own files write"  on storage.objects for insert with check (bucket_id = 'files' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own files update" on storage.objects for update using (bucket_id = 'files' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own files delete" on storage.objects for delete using (bucket_id = 'files' and (storage.foldername(name))[1] = auth.uid()::text);
