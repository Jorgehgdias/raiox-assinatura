// Utilidades compartilhadas pelas Edge Functions
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";

export const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("APP_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

export function adminClient(): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );
}

/** Usuário dono do JWT enviado pelo front (Authorization: Bearer ...) */
export async function userFromRequest(req: Request, admin: SupabaseClient) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}

export const GRACE_DAYS = Number(Deno.env.get("GRACE_DAYS") ?? "1");

/** Hoje no fuso de Brasília, formato AAAA-MM-DD */
export const todayBR = () =>
  new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });

/** Fim do período pago: vencimento + 1 mês + tolerância, às 23:59 de Brasília */
export function periodEndFromDue(dueDate: string, ciclo = "MONTHLY"): Date {
  const d = new Date(`${dueDate}T23:59:59-03:00`);
  d.setUTCMonth(d.getUTCMonth() + (ciclo === "YEARLY" ? 12 : 1));
  d.setUTCDate(d.getUTCDate() + GRACE_DAYS);
  return d;
}

type Sub = { status: string; current_period_end: string | null; ciclo?: string | null };
type Payment = { status: string; dueDate: string; invoiceUrl?: string };

/**
 * Converte o status de uma cobrança do gateway em alterações na assinatura.
 * Usado pelo webhook e pela sincronização manual.
 */
export function changesFromPayment(sub: Sub, p: Payment): Record<string, unknown> | null {
  const now = new Date().toISOString();
  switch (p.status) {
    case "CONFIRMED":
    case "RECEIVED":
    case "RECEIVED_IN_CASH": {
      const end = periodEndFromDue(p.dueDate, sub.ciclo ?? "MONTHLY");
      const cur = sub.current_period_end ? new Date(sub.current_period_end) : null;
      return {
        status: sub.status === "canceled" ? "canceled" : "active",
        current_period_end: (!cur || end > cur ? end : cur).toISOString(),
        last_payment_at: now,
        pending_invoice_url: null,
      };
    }
    case "OVERDUE":
      // Não pagou no vencimento: bloqueia o acesso
      return { status: "past_due", pending_invoice_url: p.invoiceUrl ?? null };
    case "PENDING":
      return { pending_invoice_url: p.invoiceUrl ?? null };
    case "REFUNDED":
    case "REFUND_REQUESTED":
    case "CHARGEBACK_REQUESTED":
    case "CHARGEBACK_DISPUTE":
      return { status: "suspended", current_period_end: now };
    default:
      return null;
  }
}
