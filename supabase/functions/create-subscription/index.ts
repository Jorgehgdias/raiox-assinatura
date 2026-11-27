// Cria (ou retoma) a assinatura do usuário logado no Asaas e devolve o link da fatura.
// O pagamento acontece na página segura do Asaas (cartão, Pix ou boleto) — nenhum dado
// de cartão passa pelo nosso servidor.
import { adminClient, cors, json, PLAN_PRICE, todayBR, userFromRequest } from "../_shared/common.ts";
import { asaas, openInvoice } from "../_shared/asaas.ts";

const TYPES = ["CREDIT_CARD", "PIX", "BOLETO", "UNDEFINED"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = adminClient();
  try {
    const user = await userFromRequest(req, admin);
    if (!user) return json({ error: "Sessão expirada. Entre novamente." }, 401);

    const body = await req.json().catch(() => ({}));
    const billingType = TYPES.includes(body.billingType) ? body.billingType : "UNDEFINED";
    const doc = String(body.cpfCnpj ?? "").replace(/\D/g, "");
    const tel = String(body.telefone ?? "").replace(/\D/g, "");
    if (doc.length !== 11 && doc.length !== 14) return json({ error: "Informe um CPF ou CNPJ válido." }, 400);

    const { data: profile } = await admin.from("profiles").select("*").eq("id", user.id).single();
    await admin.from("profiles").update({ cpf_cnpj: doc, telefone: tel || profile?.telefone }).eq("id", user.id);

    const { data: sub } = await admin.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
    const now = new Date();
    const paidUntil = sub?.current_period_end ? new Date(sub.current_period_end) : null;

    if (sub?.status === "active" && paidUntil && paidUntil > now) return json({ already: true });

    // 1) Cliente no Asaas
    const customerData = {
      name: profile?.nome || user.email,
      email: user.email,
      cpfCnpj: doc,
      mobilePhone: tel || undefined,
      externalReference: user.id,
    };
    let customerId: string | undefined = sub?.provider_customer_id ?? undefined;
    if (customerId) {
      await asaas(`/customers/${customerId}`, { method: "PUT", body: JSON.stringify(customerData) }).catch(() => {});
    } else {
      customerId = (await asaas<{ id: string }>("/customers", { method: "POST", body: JSON.stringify(customerData) })).id;
    }

    // 2) Assinatura pendente/atrasada já existe: só troca a forma de pagamento e devolve a fatura aberta
    if (sub?.provider_subscription_id && (sub.status === "pending" || sub.status === "past_due")) {
      if (sub.billing_type !== billingType) {
        await asaas(`/subscriptions/${sub.provider_subscription_id}`, {
          method: "PUT",
          body: JSON.stringify({ billingType, updatePendingPayments: true }),
        });
      }
      const inv = await openInvoice(sub.provider_subscription_id);
      await admin.from("subscriptions").update({
        billing_type: billingType,
        provider_customer_id: customerId,
        pending_invoice_url: inv?.invoiceUrl ?? sub.pending_invoice_url,
        updated_at: now.toISOString(),
      }).eq("user_id", user.id);
      if (inv?.invoiceUrl) return json({ invoiceUrl: inv.invoiceUrl });
      // Sem fatura aberta: remove a assinatura antiga para não duplicar cobranças
      await asaas(`/subscriptions/${sub.provider_subscription_id}`, { method: "DELETE" }).catch(() => {});
    }

    // 3) Nova assinatura. Se ainda há período pago (cancelou e voltou), a 1ª cobrança vence no fim dele.
    const keepsTime = sub?.status === "canceled" && paidUntil && paidUntil > now;
    const nextDueDate = keepsTime
      ? paidUntil!.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" })
      : todayBR();

    const payload: Record<string, unknown> = {
      customer: customerId,
      billingType,
      value: PLAN_PRICE,
      nextDueDate,
      cycle: "MONTHLY",
      description: "Raio-X Financeiro — assinatura mensal",
      externalReference: user.id,
    };
    const appUrl = Deno.env.get("APP_URL");
    if (appUrl) {
      // O domínio precisa estar cadastrado na conta Asaas (Minha Conta > Informações)
      payload.callback = { successUrl: `${appUrl.replace(/\/$/, "")}/pagamento.html?retorno=1`, autoRedirect: true };
    }
    const created = await asaas<{ id: string }>("/subscriptions", { method: "POST", body: JSON.stringify(payload) });
    const inv = await openInvoice(created.id);

    const row = {
      user_id: user.id,
      provider: "asaas",
      provider_customer_id: customerId,
      provider_subscription_id: created.id,
      valor: PLAN_PRICE,
      billing_type: billingType,
      status: keepsTime ? "active" : "pending",
      pending_invoice_url: inv?.invoiceUrl ?? null,
      canceled_at: null,
      updated_at: now.toISOString(),
    };
    const { error } = await admin.from("subscriptions").upsert(row, { onConflict: "user_id" });
    if (error) throw error;

    return json({ invoiceUrl: inv?.invoiceUrl ?? null, keepsTime: !!keepsTime });
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message || "Não foi possível iniciar o pagamento." }, 500);
  }
});
