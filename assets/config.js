// Configuração pública do site.
// Com SUPABASE_URL e SUPABASE_ANON_KEY vazios o site roda em MODO DEMONSTRAÇÃO
// (login, cadastro e pagamento simulados no navegador) — útil para aprovar as telas.
// Preencha com os dados do seu projeto (Supabase > Project Settings > API) para ativar de verdade.
// A chave "anon" é pública por natureza; a proteção real está nas regras RLS do banco.
window.RXF_CONFIG = {
  SUPABASE_URL: "https://uruosuuteeuavtggqyku.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_gqnyvep3p9_e0xzBSsBcQQ_xLB-lw3b",
  PLANO: { nome: "Mensal", preco: 59.9 },
  SUPORTE_EMAIL: "suporte@seudominio.com.br",
};
