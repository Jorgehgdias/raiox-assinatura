// Cria, retoma ou troca a assinatura do usuário logado no Asaas.
// - Preço e limite vêm da tabela "planos" (nunca do navegador).
// - Durante o teste grátis, a 1ª cobrança vence no fim do teste.
// - Quem já é assinante e escolhe outro plano/ciclo: a troca vale na hora para o limite
//   e o novo valor entra a partir da próxima cobrança.
import { adminClient, cors, json, todayBR, userFromRequest } from "../_shared/common.ts";
import { asaas, openInvoice } from "../_shared/asaas.ts";

const TYPES = ["CREDIT_CARD", "PIX", "BOLETO", "UNDEFINED"];
const CICLOS = ["MONTHLY", "YEARLY"];
const dataBR = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = adminClient();
  try {
    const user = await userFromRequest(req, admin);
    if (!user) return json({ error: "Sessão expirada. Entre novamente." }, 401);

    const body = await req.json().catch(() => ({}));
    const billingType = TYPES.includes(body.billingType) ? body.billingType : "UNDEFINED";
    const ciclo = CICLOS.includes(body.ciclo) ? body.ciclo : "MONTHLY";
    const doc = String(body.cpfCnpj ?? "").replace(/\D/g, "");
    const tel = String(body.telefone ?? "").replace(/\D/g, "");
    if (doc.length !== 11 && doc.length !== 14) return json({ error: "Informe um CPF ou CNPJ válido." }, 400);

    const { data: plano } = await admin.from("planos").select("*").eq("id", String(body.plano ?? "essencial")).eq("ativo", true).maybeSingle();
    if (!plano) return json({ error: "Plano inválido." }, 400);
    const valor = Number(ciclo === "YEARLY" ? plano.preco_anual : plano.preco_mensal);
    const descricao = `Raio-X Financeiro — plano ${plano.nome} ${ciclo === "YEARLY" ? "anual" : "mensal"}`;

    const { data: profile } = await admin.from("profiles").select("*").eq("id", user.id).single();
    await admin.from("profiles").update({ cpf_cnpj: doc, telefone: tel || profile?.telefone }).eq("id", user.id);

    // Downgrade: não pode ficar abaixo do número de empresas já cadastradas
    if (plano.limite_empresas != null) {
      const { data: rows } = await admin.from("raiox_empresas").select("grupo,id").eq("user_id", user.id);
      const uso = new Set((rows ?? []).map((r: any) => r.grupo ?? r.id)).size;
      if (uso > plano.limite_empresas) {
        return json({ error: `Você tem ${uso} empresas cadastradas e o plano ${plano.nome} permite até ${plano.limite_empresas}. Escolha um plano maior ou exclua empresas antes de trocar.` }, 400);
      }
    }

    const { data: sub } = await admin.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
    const now = new Date();
    const paidUntil = sub?.current_period_end ? new Date(sub.current_period_end) : null;
    const trialAte = profile?.trial_ate ? new Date(profile.trial_ate) : null;
    const emTeste = !!trialAte && trialAte > now;

    // 1) Cliente no Asaas
    const customerData = { name: profile?.nome || user.email, email: user.email, cpfCnpj: doc, mobilePhone: tel || undefined, externalReference: user.id };
    let customerId: string | undefined = sub?.provider_customer_id ?? undefined;
    if (customerId) {
      await asaas(`/customers/${customerId}`, { method: "PUT", body: JSON.stringify(customerData) }).catch(() => {});
    } else {
      customerId = (await asaas<{ id: string }>("/customers", { method: "POST", body: JSON.stringify(customerData) })).id;
    }

    const mudouPlano = sub && (sub.plano !== plano.id || sub.ciclo !== ciclo || Number(sub.valor) !== valor);

    // 2) Assinatura existente (ativa, pendente ou atrasada): atualiza plano/ciclo/forma de pagamento
    if (sub?.provider_subscription_id && ["active", "pending", "past_due"].includes(sub.status)) {
      if (mudouPlano || sub.billing_type !== billingType) {
        await asaas(`/subscriptions/${sub.provider_subscription_id}`, {
          method: "PUT",
          body: JSON.stringify({ billingType, value: valor, cycle: ciclo, description: descricao, updatePendingPayments: true }),
        });
      }
      const ativo = sub.status === "active" && paidUntil && paidUntil > now;
      const inv = ativo ? undefined : await openInvoice(sub.provider_subscription_id);
      await admin.from("subscriptions").update({
        plano: plano.id, ciclo, valor, billing_type: billingType, provider_customer_id: customerId,
        pending_invoice_url: inv?.invoiceUrl ?? (ativo ? null : sub.pending_invoice_url),
        updated_at: now.toISOString(),
      }).eq("user_id", user.id);
      if (ativo) return json({ changed: true, plano: plano.nome, already: !mudouPlano });
      if (inv?.invoiceUrl) return json({ invoiceUrl: inv.invoiceUrl, trial: emTeste });
      // Sem fatura aberta: remove a assinatura antiga para não duplicar cobranças
      await asaas(`/subscriptions/${sub.provider_subscription_id}`, { method: "DELETE" }).catch(() => {});
    }

    // 3) Nova assinatura. Vencimento da 1ª cobrança:
    //    fim do período já pago (voltou após cancelar) > fim do teste grátis > hoje
    const keepsTime = sub?.status === "canceled" && paidUntil && paidUntil > now;
    const nextDueDate = keepsTime ? dataBR(paidUntil!) : emTeste ? dataBR(trialAte!) : todayBR();

    const payload: Record<string, unknown> = {
      customer: customerId, billingType, value: valor, nextDueDate, cycle: ciclo,
      description: descricao, externalReference: user.id,
    };
    const appUrl = Deno.env.get("APP_URL");
    if (appUrl) payload.callback = { successUrl: `${appUrl.replace(/\/$/, "")}/pagamento.html?retorno=1`, autoRedirect: true };

    const created = await asaas<{ id: string }>("/subscriptions", { method: "POST", body: JSON.stringify(payload) });
    const inv = await openInvoice(created.id);

    const row = {
      user_id: user.id, provider: "asaas", provider_customer_id: customerId, provider_subscription_id: created.id,
      plano: plano.id, ciclo, valor, billing_type: billingType,
      status: keepsTime ? "active" : "pending",
      pending_invoice_url: inv?.invoiceUrl ?? null, canceled_at: null, updated_at: now.toISOString(),
    };
    const { error } = await admin.from("subscriptions").upsert(row, { onConflict: "user_id" });
    if (error) throw error;

    return json({ invoiceUrl: inv?.invoiceUrl ?? null, keepsTime: !!keepsTime, trial: emTeste, primeiraCobranca: nextDueDate });
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message || "Não foi possível iniciar o pagamento." }, 500);
  }
});
