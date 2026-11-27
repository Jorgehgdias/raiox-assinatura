# Raio-X Financeiro — versão por assinatura

Site estático (HTML/JS puro, sem build) + Supabase (login, banco e Edge Functions) + Asaas (assinatura recorrente por cartão, Pix ou boleto).

```
index.html          Landing page de oferta
cadastro.html       Cadastro com Google ou formulário
entrar.html         Login (e-mail/senha ou Google) e "esqueci minha senha"
redefinir.html      Criação de nova senha (link do e-mail)
planos.html         Plano mensal R$ 59,90
pagamento.html      CPF/CNPJ + forma de pagamento → fatura segura do Asaas → aguarda confirmação
app.html            O Raio-X (só abre com acesso vigente; dados salvos no Supabase)
conta.html          Situação da assinatura, fatura em aberto, cancelamento, dados pessoais
admin.html          Painel do usuário master (assinantes, liberar master, cortesia de 30 dias)
assets/config.js    URL e chave pública do Supabase, preço exibido
assets/rxf.js       Autenticação, assinatura, guardas de acesso e modo demonstração
supabase/migrations/…_init.sql      Tabelas, regras de acesso (RLS), master, funções de admin
supabase/functions/create-subscription   Cria a assinatura no Asaas e devolve o link da fatura
supabase/functions/asaas-webhook         Recebe os eventos do Asaas e libera/bloqueia o acesso
supabase/functions/sync-subscription     Confere a situação direto no Asaas (rede de segurança)
supabase/functions/cancel-subscription   Cancela (acesso segue até o fim do período pago)
```

**Modo demonstração:** com `SUPABASE_URL` vazio em `assets/config.js`, tudo roda simulado no navegador
(master de teste: `master@demo.com` / `demo123`). Serve para aprovar as telas antes de ligar os serviços.

## Como o bloqueio funciona

| Evento do Asaas | Efeito |
|---|---|
| `PAYMENT_CONFIRMED` / `PAYMENT_RECEIVED` | assinatura **ativa**; acesso pago até vencimento + 1 mês + `GRACE_DAYS` |
| `PAYMENT_OVERDUE` (fatura venceu sem pagamento) | **bloqueia** na hora (`past_due`) e guarda o link da fatura para o cliente pagar |
| `PAYMENT_REFUNDED` / `PAYMENT_CHARGEBACK_*` | **suspende** imediatamente |
| `SUBSCRIPTION_DELETED` / cancelamento pelo cliente | mantém acesso até o fim do período já pago |

O acesso é decidido no banco pela função `has_access()`: **master**, **cortesia vigente** ou **assinatura ativa/cancelada com período pago no futuro**.
Mesmo que um webhook se perca, a data `current_period_end` expira sozinha. A tabela de levantamentos tem RLS exigindo `has_access()`,
então um usuário bloqueado não lê nem grava dados, mesmo burlando a tela.

## Passo a passo para colocar no ar

### 1. Supabase
1. Crie um projeto em supabase.com (região São Paulo).
2. **SQL Editor** → cole e rode `supabase/migrations/20261127000000_init.sql`.
3. **Authentication → URL Configuration**: *Site URL* = endereço do site (ex.: `https://raioxfinanceiro.com.br`);
   em *Redirect URLs* adicione `https://raioxfinanceiro.com.br/**` e, para testes locais, `http://localhost:5500/**`.
4. **Authentication → Providers → Email**: mantenha "Confirm email" ligado (recomendado). Ajuste a senha mínima para 8.
5. **Project Settings → API**: copie *Project URL* e a chave *anon public* para `assets/config.js`.

### 2. Login com Google
1. Google Cloud Console → *APIs e serviços → Credenciais → Criar ID do cliente OAuth* (tipo **Aplicativo da Web**).
2. *URIs de redirecionamento autorizados*: `https://SEU-PROJETO.supabase.co/auth/v1/callback`.
3. Configure a *Tela de consentimento OAuth* (nome do app, e-mail de suporte, domínio) e publique.
4. Supabase → **Authentication → Providers → Google**: ative e cole o Client ID e o Client Secret.

### 3. Asaas
1. Crie a conta (PJ) e, para testar, uma conta no **sandbox** (`sandbox.asaas.com`).
2. *Integrações → Chaves de API*: gere a chave.
3. *Integrações → Webhooks*: adicione a URL `https://SEU-PROJETO.supabase.co/functions/v1/asaas-webhook`,
   informe um **token de autenticação** (invente um valor longo) e marque os eventos de **Cobranças** e de **Assinaturas**.
4. *Minha conta → Informações*: cadastre o domínio do site (necessário para o redirecionamento automático após o pagamento).

### 4. Edge Functions
Com a [Supabase CLI](https://supabase.com/docs/guides/cli):
```bash
supabase login
supabase link --project-ref SEU-PROJETO
supabase secrets set ASAAS_API_KEY='$aact_...' ASAAS_ENV=sandbox ASAAS_WEBHOOK_TOKEN='o-mesmo-token-do-webhook' \
  APP_URL='https://raioxfinanceiro.com.br' APP_ORIGIN='https://raioxfinanceiro.com.br' PLAN_PRICE=59.90 GRACE_DAYS=1
supabase functions deploy create-subscription
supabase functions deploy sync-subscription
supabase functions deploy cancel-subscription
supabase functions deploy asaas-webhook --no-verify-jwt
```
Para produção, troque `ASAAS_ENV=production` e a chave de API pela da conta real.

### 5. Usuário master
Cadastre-se normalmente no site e rode no SQL Editor:
```sql
update public.profiles set role = 'master' where email = 'seu@email.com.br';
```
Depois disso, novos masters ou cortesias podem ser dados pelo painel `admin.html`.

### 6. GitHub e hospedagem
```bash
git init && git add . && git commit -m "Raio-X Financeiro: assinatura"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/raiox-financeiro.git
git push -u origin main
```
Hospede como site estático (sem comando de build, pasta raiz `/`): **Vercel**, **Netlify**, **Cloudflare Pages** ou **GitHub Pages**.
Aponte o domínio próprio e atualize as URLs no Supabase (passo 1.3), no Google (se mudar) e no Asaas (passo 3.4).

### 7. Teste de ponta a ponta (sandbox)
1. Cadastro → plano → pagamento com cartão de teste do Asaas → volta para `pagamento.html` e libera o acesso.
2. No painel sandbox do Asaas, force o vencimento/atraso de uma cobrança → o acesso ao `app.html` deve bloquear.
3. Pague a cobrança atrasada → o acesso volta.
4. Cancele em *Minha conta* → acesso continua até a data paga.

## Antes de vender
- Escreva **Termos de uso** e **Política de privacidade** (LGPD): a ferramenta guarda dados financeiros de empresas clientes.
  O cadastro já pede o aceite; crie as páginas e coloque os links no texto do aceite.
- O cálculo do Raio-X roda no navegador. Os dados ficam protegidos, mas o código da página é visível para quem tem acesso.
