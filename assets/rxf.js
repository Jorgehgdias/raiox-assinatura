// Raio-X Financeiro — autenticação, assinatura e acesso.
// Uma única API (RXF.api) usada por todas as páginas. Em modo demonstração
// (config sem Supabase) tudo é simulado no navegador; com Supabase configurado
// usa Auth, banco (RLS) e as Edge Functions de pagamento.
(function () {
  const C = window.RXF_CONFIG || {};
  const DEMO = !C.SUPABASE_URL || !C.SUPABASE_ANON_KEY;
  const here = (p) => new URL(p, location.href).href;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------------------------------------------------------------- mensagens
  const MSG = [
    [/Invalid login credentials/i, "E-mail ou senha incorretos."],
    [/Email not confirmed/i, "Confirme seu e-mail pelo link que enviamos antes de entrar."],
    [/already registered|already been registered/i, 'Este e-mail já tem cadastro. Use "Entrar".'],
    [/Password should be at least/i, "A senha precisa ter pelo menos 8 caracteres."],
    [/email rate limit/i, "O limite de envio de e-mails de confirmação foi atingido. Tente novamente em cerca de 1 hora."],
    [/rate limit|security purposes/i, "Muitas tentativas seguidas. Aguarde um minuto e tente de novo."],
    [/Unable to validate email|invalid format/i, "E-mail inválido."],
    [/Failed to fetch|NetworkError/i, "Sem conexão com o servidor. Verifique sua internet."],
  ];
  const tr = (e) => {
    const m = String((e && (e.message || e.error_description)) || e || "");
    for (const [r, t] of MSG) if (r.test(m)) return t;
    return m || "Algo deu errado. Tente novamente.";
  };

  // ---------------------------------------------------------------- Supabase
  let clientP = null;
  const sb = () =>
    (clientP ||= import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm").then((m) =>
      m.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
      })
    ));

  async function fn(name, body) {
    const c = await sb();
    const { data, error } = await c.functions.invoke(name, { body: body || {} });
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).error || msg; } catch (_) {}
      throw new Error(tr(msg));
    }
    if (data && data.error) throw new Error(tr(data.error));
    return data;
  }

  const Real = {
    async session() { const c = await sb(); return (await c.auth.getSession()).data.session; },
    async user() { const s = await this.session(); return s ? s.user : null; },
    async signIn(email, senha) {
      const c = await sb();
      const { error } = await c.auth.signInWithPassword({ email: email.trim(), password: senha });
      if (error) throw new Error(tr(error));
    },
    async signUp(d) {
      const c = await sb();
      const { data, error } = await c.auth.signUp({
        email: d.email.trim(),
        password: d.senha,
        options: {
          data: { nome: d.nome, telefone: d.telefone, perfil: d.perfil, instituicao: d.instituicao },
          emailRedirectTo: here("entrar.html"),
        },
      });
      if (error) throw new Error(tr(error));
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0)
        throw new Error('Este e-mail já tem cadastro. Use "Entrar".');
      return { confirmar: !data.session };
    },
    async google() {
      const c = await sb();
      const { error } = await c.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: here("entrar.html?oauth=1"), queryParams: { prompt: "select_account" } },
      });
      if (error) throw new Error(tr(error));
    },
    async recuperar(email) {
      const c = await sb();
      const { error } = await c.auth.resetPasswordForEmail(email.trim(), { redirectTo: here("redefinir.html") });
      if (error) throw new Error(tr(error));
    },
    async novaSenha(senha) {
      const c = await sb();
      const { error } = await c.auth.updateUser({ password: senha });
      if (error) throw new Error(tr(error));
    },
    async signOut() { const c = await sb(); await c.auth.signOut(); },
    async status() {
      const c = await sb();
      const { data, error } = await c.rpc("access_status");
      if (error) throw new Error(tr(error));
      return data || {};
    },
    async salvarPerfil(p) {
      const c = await sb(); const u = await this.user();
      const { error } = await c.from("profiles").update(p).eq("id", u.id);
      if (error) throw new Error(tr(error));
    },
    checkout: (b) => fn("create-subscription", b),
    sync: () => fn("sync-subscription"),
    cancelar: () => fn("cancel-subscription"),
    async adminList() {
      const c = await sb();
      const { data, error } = await c.rpc("admin_list");
      if (error) throw new Error(tr(error));
      return data || [];
    },
    async adminSet(id, o) {
      const c = await sb();
      const { error } = await c.rpc("admin_set_access", {
        p_target: id, p_role: o.role ?? null, p_cortesia_ate: o.cortesia ?? null, p_limpar_cortesia: !!o.limpar,
      });
      if (error) throw new Error(tr(error));
    },
  };

  // ---------------------------------------------------------------- Demonstração
  const DK = "rxf.demo";
  function dl() {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(DK)); } catch (_) {}
    if (!d || !d.users) d = { users: {}, cur: null };
    if (!d.users["master@demo.com"])
      d.users["master@demo.com"] = { id: "u-master", nome: "Usuário Master", email: "master@demo.com", senha: "demo123", role: "master", perfil: "outro", sub: null, criado: Date.now() };
    return d;
  }
  const ds = (d) => { try { localStorage.setItem(DK, JSON.stringify(d)); } catch (_) {} };
  const hasAcc = (u) => {
    const s = u.sub || {};
    return u.role === "master" || (u.cortesia && new Date(u.cortesia) > new Date()) ||
      (["active", "canceled"].includes(s.status) && s.end && new Date(s.end) > new Date());
  };
  const Demo = {
    async user() { const d = dl(); const u = d.cur && d.users[d.cur]; return u ? { id: u.id, email: u.email } : null; },
    async session() { const u = await this.user(); return u ? { user: u } : null; },
    async signIn(email, senha) {
      await wait(350); const d = dl(); const u = d.users[email.trim().toLowerCase()];
      if (!u || u.senha !== senha) throw new Error("E-mail ou senha incorretos. Na demonstração use master@demo.com / demo123 ou crie um cadastro.");
      d.cur = u.email; ds(d);
    },
    async signUp(x) {
      await wait(400); const d = dl(); const e = x.email.trim().toLowerCase();
      if (d.users[e]) throw new Error('Este e-mail já tem cadastro. Use "Entrar".');
      d.users[e] = { id: "u-" + Date.now().toString(36), nome: x.nome, email: e, senha: x.senha, telefone: x.telefone, perfil: x.perfil, instituicao: x.instituicao, role: "user", sub: null, criado: Date.now() };
      d.cur = e; ds(d); return { confirmar: false };
    },
    async google() {
      await wait(300); const d = dl(); const e = "conta.google@demo.com";
      if (!d.users[e]) d.users[e] = { id: "u-google", nome: "Conta Google (demonstração)", email: e, senha: null, role: "user", sub: null, criado: Date.now() };
      d.cur = e; ds(d); location.href = here("entrar.html?oauth=1");
    },
    async recuperar() { await wait(300); },
    async novaSenha() { await wait(300); },
    async signOut() { const d = dl(); d.cur = null; ds(d); },
    async status() {
      const d = dl(); const u = d.cur && d.users[d.cur]; if (!u) return {};
      const s = u.sub || {};
      return {
        has_access: !!hasAcc(u), role: u.role, nome: u.nome, email: u.email, telefone: u.telefone || null,
        cpf_cnpj: u.cpf_cnpj || null, perfil: u.perfil || null, instituicao: u.instituicao || null,
        cortesia_ate: u.cortesia || null, status: s.status || null, current_period_end: s.end || null,
        billing_type: s.billing || null, valor: C.PLANO.preco,
        invoice_url: s.status === "pending" || s.status === "past_due" ? "pagamento.html#fatura" : null,
      };
    },
    async salvarPerfil(p) { const d = dl(); Object.assign(d.users[d.cur], p); ds(d); },
    async checkout(b) {
      await wait(700); const d = dl(); const u = d.users[d.cur]; const s = u.sub || {};
      u.cpf_cnpj = b.cpfCnpj; u.telefone = b.telefone || u.telefone;
      if (s.status === "active" && new Date(s.end) > new Date()) return { already: true };
      u.sub = { ...s, status: s.status === "past_due" ? "past_due" : "pending", billing: b.billingType };
      ds(d); return { invoiceUrl: "#fatura" };
    },
    async sync() { const st = await this.status(); return { status: st.status, current_period_end: st.current_period_end }; },
    async cancelar() {
      await wait(400); const d = dl(); const s = d.users[d.cur].sub;
      if (!s) throw new Error("Nenhuma assinatura encontrada.");
      s.status = "canceled"; ds(d); return { ok: true, current_period_end: s.end };
    },
    demoPagar() {
      const d = dl(); const u = d.users[d.cur]; const end = new Date();
      end.setMonth(end.getMonth() + 1); end.setDate(end.getDate() + 1);
      u.sub = { ...(u.sub || {}), status: "active", end: end.toISOString() }; ds(d);
    },
    demoAtrasar() {
      const d = dl(); const u = d.users[d.cur];
      u.sub = { ...(u.sub || {}), status: "past_due", end: new Date(Date.now() - 864e5).toISOString() }; ds(d);
    },
    async adminList() {
      await wait(200); const d = dl();
      return Object.values(d.users).sort((a, b) => (b.criado || 0) - (a.criado || 0)).map((u) => ({
        id: u.id, nome: u.nome, email: u.email, perfil: u.perfil || null, instituicao: u.instituicao || null,
        role: u.role, cortesia_ate: u.cortesia || null, status: u.sub ? u.sub.status : null,
        current_period_end: u.sub ? u.sub.end || null : null, has_access: !!hasAcc(u),
      }));
    },
    async adminSet(id, o) {
      const d = dl(); const u = Object.values(d.users).find((x) => x.id === id);
      if (!u) throw new Error("Usuário não encontrado.");
      if (u.email === d.cur && o.role === "user") throw new Error("Você não pode remover o seu próprio acesso master");
      if (o.role) u.role = o.role;
      if (o.limpar) u.cortesia = null; else if (o.cortesia) u.cortesia = o.cortesia;
      ds(d);
    },
  };

  const api = DEMO ? Demo : Real;

  // ---------------------------------------------------------------- utilidades
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const brl = (v) => (v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const data = (v) => (v ? new Date(v).toLocaleDateString("pt-BR") : "—");
  const safeNext = (n) => (n && /^[a-z-]+\.html(#[\w-]*)?$/.test(n) ? n : null);

  function validDoc(v) {
    const d = String(v || "").replace(/\D/g, "");
    if (/^(\d)\1+$/.test(d)) return false;
    if (d.length === 11) {
      for (const t of [9, 10]) {
        let s = 0; for (let i = 0; i < t; i++) s += +d[i] * (t + 1 - i);
        if (((s * 10) % 11) % 10 !== +d[t]) return false;
      }
      return true;
    }
    if (d.length === 14) {
      for (const t of [12, 13]) {
        let s = 0, w = t - 7;
        for (let i = 0; i < t; i++) { s += +d[i] * w--; if (w < 2) w = 9; }
        const r = s % 11 < 2 ? 0 : 11 - (s % 11);
        if (r !== +d[t]) return false;
      }
      return true;
    }
    return false;
  }
  const maskDoc = (v) => {
    const d = String(v || "").replace(/\D/g, "").slice(0, 14);
    return d.length <= 11
      ? d.replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d{1,2})$/, "$1-$2")
      : d.replace(/(\d{2})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1/$2").replace(/(\d{4})(\d{1,2})$/, "$1-$2");
  };
  const maskTel = (v) => {
    const d = String(v || "").replace(/\D/g, "").slice(0, 11);
    return d.length > 10 ? d.replace(/(\d{2})(\d{5})(\d{0,4})/, "($1) $2-$3")
      : d.replace(/(\d{2})(\d{0,4})(\d{0,4})/, (m, a, b, c) => (a ? "(" + a + ") " : "") + b + (c ? "-" + c : "")).trim();
  };

  const STATUS = {
    pending: ["Aguardando pagamento", "at"],
    active: ["Ativa", "ok"],
    past_due: ["Pagamento em atraso — acesso bloqueado", "cr"],
    canceled: ["Cancelada", "at"],
    suspended: ["Suspensa (estorno)", "cr"],
  };

  // ---------------------------------------------------------------- navegação e guardas
  async function destino(next) {
    const st = await api.status();
    if (st.has_access) return safeNext(next) || "app.html";
    return "planos.html";
  }
  async function requireUser() {
    const u = await api.user();
    if (!u) {
      const n = location.pathname.split("/").pop() || "app.html";
      location.replace("entrar.html?next=" + encodeURIComponent(n));
      return null;
    }
    return u;
  }
  async function requireAccess() {
    const u = await requireUser(); if (!u) return null;
    let st = await api.status();
    // Antes de bloquear, confere direto no gateway (caso um aviso de pagamento tenha se perdido)
    if (!st.has_access && ["active", "past_due", "pending"].includes(st.status)) {
      try { await api.sync(); st = await api.status(); } catch (_) {}
    }
    if (!st.has_access) { location.replace(st.status === "past_due" ? "conta.html?bloqueado=1" : "planos.html"); return null; }
    return { user: u, status: st };
  }
  async function requireMaster() {
    const u = await requireUser(); if (!u) return null;
    const st = await api.status();
    if (st.role !== "master") { location.replace("app.html"); return null; }
    return { user: u, status: st };
  }

  // Faz o Raio-X salvar na nuvem (tabela raiox_empresas) usando a mesma interface do protótipo
  async function installCloud(user) {
    if (DEMO) return;
    const c = await sb();
    const T = "raiox_empresas";
    const chk = ({ error, data }) => { if (error) throw Object.assign(new Error(error.message), { code: error.code }); return data; };
    const db = {
      collection: () => ({
        async get() {
          const rows = chk(await c.from(T).select("id,nome,atualizado,json").eq("user_id", user.id));
          return { docs: rows.map((r) => ({ id: r.id, data: () => ({ nome: r.nome, atualizado: r.atualizado, json: r.json }) })) };
        },
        doc: (id) => ({
          async set(o) { chk(await c.from(T).upsert({ user_id: user.id, id, nome: o.nome, atualizado: o.atualizado, json: o.json, updated_at: new Date().toISOString() })); },
          async delete() { chk(await c.from(T).delete().eq("user_id", user.id).eq("id", id)); },
        }),
      }),
    };
    window.claude = { use: async (n) => (n === "db" ? db : n === "user" ? { id: async () => user.id } : null) };
  }

  // Dados locais do Raio-X pertencem a um usuário: limpa ao trocar de conta
  function bindLocalData(userId) {
    try {
      if (localStorage.getItem("rxf.owner") !== userId) {
        localStorage.removeItem("rxf.empresas"); localStorage.removeItem("rxf.atual");
        localStorage.setItem("rxf.owner", userId);
      }
    } catch (_) {}
  }
  async function sair() {
    await api.signOut();
    try { localStorage.removeItem("rxf.empresas"); localStorage.removeItem("rxf.atual"); localStorage.removeItem("rxf.owner"); } catch (_) {}
    location.href = "entrar.html";
  }

  function demoBanner() {
    if (!DEMO || document.getElementById("demoBar")) return;
    const b = document.createElement("div");
    b.id = "demoBar"; b.className = "demobar";
    b.innerHTML = "Modo demonstração: login, cadastro e pagamento são simulados neste navegador. Master de teste: <b>master@demo.com</b> / <b>demo123</b>";
    document.body.prepend(b);
  }
  document.addEventListener("DOMContentLoaded", demoBanner);

  window.RXF = { DEMO, cfg: C, api, esc, brl, data, validDoc, maskDoc, maskTel, STATUS, safeNext, destino, requireUser, requireAccess, requireMaster, installCloud, bindLocalData, sair, tr };
})();
