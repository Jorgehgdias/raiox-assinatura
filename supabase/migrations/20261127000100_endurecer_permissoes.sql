-- Funções só para usuários logados; gatilhos não expostos na API
revoke execute on function public.access_status() from public, anon;
revoke execute on function public.admin_list() from public, anon;
revoke execute on function public.admin_set_access(uuid, text, timestamptz, boolean) from public, anon;
revoke execute on function public.has_access() from public, anon;
revoke execute on function public.is_master(uuid) from public, anon;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.protect_profile_fields() from public, anon, authenticated;
grant execute on function public.access_status() to authenticated;
grant execute on function public.admin_list() to authenticated;
grant execute on function public.admin_set_access(uuid, text, timestamptz, boolean) to authenticated;
grant execute on function public.has_access() to authenticated;
grant execute on function public.is_master(uuid) to authenticated;
