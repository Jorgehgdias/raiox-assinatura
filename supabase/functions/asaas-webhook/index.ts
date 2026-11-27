// Recebe os eventos do Asaas e libera/bloqueia o acesso.
// Configure no Asaas: Integrações > Webhooks > URL desta função + token de autenticação
// (o mesmo valor de ASAAS_WEBHOOK_TOKEN). Publicar com --no-verify-jwt.
import { adminClient, changesFromPayment } from "../_shared/common.ts";

const ok = (msg = "ok") => new Response(msg, { status: 200 });

Deno.serve(async (req) => {
  if (req.method !== "POST") return ok();

  const expected = Deno.env.get("ASAAS_WEBHOOK_TOKEN");
  if (!expected || req.headers.get("asaas-access-token") !== expected) {
    return new Response("unauthorized", { status: 401 });
  }

  const ev = await req.json().catch(() => null);
  if (!ev?.event) return ok("ignorado");

  const admin = adminClient();

  // Idempotência: o Asaas pode reenviar o mesmo evento
  const evId = ev.id ?? `${ev.event}:${ev.payment?.id ?? ev.subscription?.id}:${ev.dateCreated ?? ""}`;
  const { error: dupErr } = await admin.from("payment_events").insert({ id: evId, event: ev.event, payload: ev });
  if (dupErr?.code === "23505") return ok("duplicado");

  const subId: string | undefined = ev.payment?.subscription ?? ev.subscription?.id;
  if (!subId) return ok("sem assinatura");

  const { data: sub, error } = await admin
    .from("subscriptions").select("*").eq("provider_subscription_id", subId).maybeSingle();
  if (error) return new Response("erro de banco", { status: 500 }); // Asaas reenviará
  if (!sub) return ok("assinatura desconhecida");

  let changes: Record<string, unknown> | null = null;

  if (ev.event.startsWith("PAYMENT_")) {
    const p = ev.payment;
    if (ev.event === "PAYMENT_DELETED") {
      changes = null;
    } else {
      changes = changesFromPayment(sub, p);
    }
  } else if (ev.event === "SUBSCRIPTION_DELETED" || ev.event === "SUBSCRIPTION_INACTIVATED") {
    // Cancelada: mantém o acesso até o fim do período já pago
    changes = { status: "canceled", canceled_at: new Date().toISOString(), pending_invoice_url: null };
  }

  if (!changes) return ok("sem alteração");

  const { error: upErr } = await admin
    .from("subscriptions")
    .update({ ...changes, updated_at: new Date().toISOString() })
    .eq("id", sub.id);
  if (upErr) {
    // libera o evento para ser processado de novo no reenvio
    await admin.from("payment_events").delete().eq("id", evId);
    return new Response("erro ao atualizar", { status: 500 });
  }
  return ok();
});
