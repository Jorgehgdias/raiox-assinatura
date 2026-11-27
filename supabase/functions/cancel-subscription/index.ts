// Cancela a assinatura do usuário logado. O acesso continua até o fim do período já pago.
import { adminClient, cors, json, userFromRequest } from "../_shared/common.ts";
import { asaas } from "../_shared/asaas.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = adminClient();
  try {
    const user = await userFromRequest(req, admin);
    if (!user) return json({ error: "Sessão expirada." }, 401);

    const { data: sub } = await admin.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
    if (!sub?.provider_subscription_id) return json({ error: "Nenhuma assinatura encontrada." }, 404);
    if (sub.status === "canceled") return json({ ok: true, current_period_end: sub.current_period_end });

    // Remove a assinatura e as cobranças futuras em aberto no Asaas
    await asaas(`/subscriptions/${sub.provider_subscription_id}`, { method: "DELETE" });

    const paid = sub.current_period_end && new Date(sub.current_period_end) > new Date();
    await admin.from("subscriptions").update({
      status: "canceled",
      canceled_at: new Date().toISOString(),
      pending_invoice_url: null,
      current_period_end: paid ? sub.current_period_end : new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("id", sub.id);

    return json({ ok: true, current_period_end: paid ? sub.current_period_end : null });
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
