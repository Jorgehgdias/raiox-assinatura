// Confere direto no Asaas a situação da assinatura do usuário logado.
// Rede de segurança caso algum webhook atrase; chamada pela tela de pagamento.
import { adminClient, changesFromPayment, cors, json, userFromRequest } from "../_shared/common.ts";
import { subscriptionPayments } from "../_shared/asaas.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = adminClient();
  try {
    const user = await userFromRequest(req, admin);
    if (!user) return json({ error: "Sessão expirada." }, 401);

    const { data: sub } = await admin.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
    if (!sub?.provider_subscription_id) return json({ status: sub?.status ?? null });

    const pays = await subscriptionPayments(sub.provider_subscription_id);
    let state = { ...sub };
    for (const p of pays) {
      const ch = changesFromPayment(state, p);
      if (ch) state = { ...state, ...ch };
    }
    const changed = ["status", "current_period_end", "pending_invoice_url"].some((k) => state[k] !== sub[k]);
    if (changed) {
      await admin.from("subscriptions").update({
        status: state.status,
        current_period_end: state.current_period_end,
        pending_invoice_url: state.pending_invoice_url,
        last_payment_at: state.last_payment_at,
        updated_at: new Date().toISOString(),
      }).eq("id", sub.id);
    }
    return json({ status: state.status, current_period_end: state.current_period_end });
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
