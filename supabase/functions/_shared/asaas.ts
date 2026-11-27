// Cliente mínimo da API v3 do Asaas.
// Trocar de gateway = reescrever este arquivo + o mapeamento de eventos no webhook.

const BASE = Deno.env.get("ASAAS_ENV") === "production"
  ? "https://api.asaas.com/v3"
  : "https://api-sandbox.asaas.com/v3";

export async function asaas<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const key = Deno.env.get("ASAAS_API_KEY");
  if (!key) throw new Error("Pagamento ainda não configurado (ASAAS_API_KEY ausente).");
  const res = await fetch(BASE + path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "raiox-financeiro",
      access_token: key,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: any;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const msg = data?.errors?.map((e: any) => e.description).join("; ") || `Asaas respondeu ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export type AsaasPayment = {
  id: string;
  subscription?: string;
  status: string;
  dueDate: string;
  value: number;
  invoiceUrl?: string;
};

/** Cobranças de uma assinatura, da mais antiga para a mais recente */
export async function subscriptionPayments(subId: string): Promise<AsaasPayment[]> {
  const r = await asaas<{ data: AsaasPayment[] }>(`/subscriptions/${subId}/payments?limit=100`);
  return (r.data ?? []).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

/** Primeira fatura em aberto (pendente ou atrasada) — espera alguns segundos se ainda não foi gerada */
export async function openInvoice(subId: string): Promise<AsaasPayment | undefined> {
  for (let i = 0; i < 4; i++) {
    const pays = await subscriptionPayments(subId);
    const open = pays.find((p) => p.status === "OVERDUE") ?? pays.find((p) => p.status === "PENDING");
    if (open) return open;
    await new Promise((r) => setTimeout(r, 900));
  }
  return undefined;
}
