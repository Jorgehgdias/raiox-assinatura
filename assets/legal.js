// Preenche os dados do responsável (assets/config.js > EMPRESA) nos Termos e na Política de privacidade
{
  const C = window.RXF_CONFIG || {};
  const E = C.EMPRESA || {};
  const val = {
    ...E,
    email: E.email || "",
    TERMOS_ATUALIZADOS_EM: C.TERMOS_ATUALIZADOS_EM || "",
    preco: (C.PLANO?.preco || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) + " por mês",
  };
  const NOMES = { nome: "nome do responsável", documento: "CNPJ ou CPF", endereco: "endereço", email: "e-mail de contato", foro: "cidade do foro" };
  document.querySelectorAll("[data-e]").forEach((el) => {
    const k = el.dataset.e, v = String(val[k] ?? "").trim();
    if (v) el.textContent = v;
    else { el.textContent = "[" + (NOMES[k] || k) + " a preencher]"; el.classList.add("fill"); }
  });
  const ano = document.getElementById("ano");
  if (ano) ano.textContent = new Date().getFullYear();
}
