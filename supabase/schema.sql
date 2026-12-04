-- Run this once in Supabase Dashboard → SQL Editor.
-- Application tables use Supabase Auth user IDs; RLS isolates every user's rows.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  role text not null default 'user' check (role in ('user', 'admin')),
  bot_name text not null default 'Kindred' check (char_length(bot_name) between 1 and 24),
  theme text not null default 'light' check (theme in ('light', 'dark')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null check (char_length(client_id) between 1 and 100),
  title text not null default 'New conversation' check (char_length(title) <= 200),
  category text not null default 'Casual' check (char_length(category) <= 30),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, client_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) between 1 and 12000),
  rating smallint check (rating in (-1, 1) or rating is null),
  response_ms integer check (response_ms is null or response_ms between 0 and 600000),
  created_at timestamptz not null default now()
);

alter table public.messages add column if not exists response_ms integer
  check (response_ms is null or response_ms between 0 and 600000);

create table if not exists public.attachments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  storage_path text not null unique,
  filename text not null check (char_length(filename) between 1 and 180),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  created_at timestamptz not null default now()
);

create index if not exists conversations_user_updated_idx
  on public.conversations (user_id, updated_at desc);
create index if not exists messages_conversation_created_idx
  on public.messages (conversation_id, created_at);
create index if not exists attachments_message_idx
  on public.attachments (message_id);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();
drop trigger if exists conversations_set_updated_at on public.conversations;
create trigger conversations_set_updated_at before update on public.conversations
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_auth_user();

alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.attachments enable row level security;

drop policy if exists "Users read their own profile" on public.profiles;
create policy "Users read their own profile" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
drop policy if exists "Users update their own profile" on public.profiles;
create policy "Users update their own profile" on public.profiles
  for update to authenticated using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "Users read their conversations" on public.conversations;
create policy "Users read their conversations" on public.conversations
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Users create their conversations" on public.conversations;
create policy "Users create their conversations" on public.conversations
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "Users update their conversations" on public.conversations;
create policy "Users update their conversations" on public.conversations
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "Users delete their conversations" on public.conversations;
create policy "Users delete their conversations" on public.conversations
  for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users read messages in their conversations" on public.messages;
create policy "Users read messages in their conversations" on public.messages
  for select to authenticated using (
    exists (select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid()))
  );
drop policy if exists "Users create messages in their conversations" on public.messages;
create policy "Users create messages in their conversations" on public.messages
  for insert to authenticated with check (
    exists (select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid()))
  );
drop policy if exists "Users rate messages in their conversations" on public.messages;
create policy "Users rate messages in their conversations" on public.messages
  for update to authenticated using (
    exists (select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid()))
  ) with check (
    exists (select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid()))
  );
drop policy if exists "Users delete messages in their conversations" on public.messages;
create policy "Users delete messages in their conversations" on public.messages
  for delete to authenticated using (
    exists (select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid()))
  );

drop policy if exists "Users read their attachments" on public.attachments;
create policy "Users read their attachments" on public.attachments
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Users create attachments in their conversations" on public.attachments;
create policy "Users create attachments in their conversations" on public.attachments
  for insert to authenticated with check (
    attachments.user_id = (select auth.uid()) and exists (
      select 1 from public.conversations c
      where c.id = attachments.conversation_id and c.user_id = (select auth.uid())
    ) and exists (
      select 1 from public.messages m
      where m.id = attachments.message_id and m.conversation_id = attachments.conversation_id and m.role = 'user'
    )
  );
drop policy if exists "Users delete their attachments" on public.attachments;
create policy "Users delete their attachments" on public.attachments
  for delete to authenticated using ((select auth.uid()) = user_id);

grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, bot_name, theme) on public.profiles to authenticated;
grant select, insert, update, delete on public.conversations to authenticated;
grant select, insert, delete on public.messages to authenticated;
grant update (rating) on public.messages to authenticated;
grant select, insert, delete on public.attachments to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-attachments', 'chat-attachments', false, 10485760,
  array['application/pdf', 'text/plain', 'text/markdown', 'text/csv', 'application/json'])
on conflict (id) do update set
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Users upload their chat attachments" on storage.objects;
create policy "Users upload their chat attachments" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[1] = (select auth.uid())::text
  );
drop policy if exists "Users read their chat attachments" on storage.objects;
create policy "Users read their chat attachments" on storage.objects
  for select to authenticated using (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[1] = (select auth.uid())::text
  );
drop policy if exists "Users delete their chat attachments" on storage.objects;
create policy "Users delete their chat attachments" on storage.objects
  for delete to authenticated using (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Deliberately grant no table access to anon. RLS stays enabled for all exposed tables.
