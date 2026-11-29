// Integração Mercado Pago (marketplace):
// - A Cactus conecta a conta dela via OAuth (botão no painel).
// - Os pagamentos são criados com o token da Cactus; a taxa da plataforma (Impulso)
//   é separada automaticamente com application_fee (PIX) / marketplace_fee (cartão).
// - Sem conta conectada, a plataforma roda em MODO DEMO (PIX fictício que confirma sozinho).
const { getConfig, setConfig } = require('./db');

const API = 'https://api.mercadopago.com';
const CLIENT_ID = () => process.env.MP_CLIENT_ID;
const CLIENT_SECRET = () => process.env.MP_CLIENT_SECRET;
const BASE_URL = () => (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');

async function conta() {
  const token = await getConfig('mp_access_token');
  if (!token) return null;
  return {
    token, userId: await getConfig('mp_user_id'), nome: await getConfig('mp_nome'),
    conectadoEm: await getConfig('mp_conectado_em'), expira: Number(await getConfig('mp_expira', '0')),
  };
}
async function modoDemo() { return !(await getConfig('mp_access_token')); }

function urlConectar(state) {
  const p = new URLSearchParams({ client_id: CLIENT_ID(), response_type: 'code', platform_id: 'mp', state, redirect_uri: `${BASE_URL()}/admin/mercadopago/retorno` });
  return `https://auth.mercadopago.com.br/authorization?${p}`;
}
const oauthDisponivel = () => Boolean(CLIENT_ID() && CLIENT_SECRET());

async function trocarCodigo(code) {
  const r = await fetch(`${API}/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID(), client_secret: CLIENT_SECRET(), grant_type: 'authorization_code', code, redirect_uri: `${BASE_URL()}/admin/mercadopago/retorno` }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.message || 'Falha ao conectar o Mercado Pago');
  await salvarTokens(j);
  try {
    const me = await (await fetch(`${API}/users/me`, { headers: { Authorization: `Bearer ${j.access_token}` } })).json();
    await setConfig('mp_nome', me.nickname || [me.first_name, me.last_name].filter(Boolean).join(' ') || me.email || '');
  } catch (_) { /* nome é só informativo */ }
}
async function salvarTokens(j) {
  await setConfig('mp_access_token', j.access_token);
  if (j.refresh_token) await setConfig('mp_refresh_token', j.refresh_token);
  await setConfig('mp_user_id', String(j.user_id || ''));
  await setConfig('mp_expira', String(Date.now() + Number(j.expires_in || 15552000) * 1000));
  await setConfig('mp_conectado_em', new Date().toISOString());
}
async function renovarSePreciso() {
  const exp = Number(await getConfig('mp_expira', '0'));
  const refresh = await getConfig('mp_refresh_token');
  if (!refresh || !oauthDisponivel() || exp - Date.now() > 15 * 864e5) return;
  const r = await fetch(`${API}/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID(), client_secret: CLIENT_SECRET(), grant_type: 'refresh_token', refresh_token: refresh }),
  });
  if (r.ok) await salvarTokens(await r.json());
}
async function desconectar() {
  for (const k of ['mp_access_token', 'mp_refresh_token', 'mp_user_id', 'mp_expira', 'mp_conectado_em', 'mp_nome']) await setConfig(k, null);
}

async function chamar(caminho, opcoes = {}) {
  const token = await getConfig('mp_access_token');
  const r = await fetch(`${API}${caminho}`, {
    ...opcoes,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opcoes.headers || {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (j.cause && j.cause[0] && j.cause[0].description) || j.message || `Erro ${r.status} no Mercado Pago`;
    throw new Error(msg);
  }
  return j;
}

const real = (c) => Math.round(c) / 100;

// PIX transparente: devolve QR Code e copia-e-cola.
async function criarPix({ insc, atleta, desafio }) {
  const [nome, ...resto] = atleta.nome.trim().split(/\s+/);
  const j = await chamar('/v1/payments', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': `pix-${insc.id}-${insc.total}-${Date.now()}` },
    body: JSON.stringify({
      transaction_amount: real(insc.total),
      application_fee: real(insc.taxa_plataforma),
      description: `${desafio.titulo} — inscrição #${insc.id} — ${atleta.nome}`.slice(0, 250),
      payment_method_id: 'pix',
      external_reference: String(insc.id),
      notification_url: `${BASE_URL()}/webhooks/mercadopago`,
      date_of_expiration: new Date(Date.now() + 30 * 60000).toISOString().replace('Z', '-00:00'),
      payer: {
        email: atleta.email, first_name: nome, last_name: resto.join(' ') || nome,
        identification: { type: 'CPF', number: atleta.cpf },
      },
      additional_info: { items: [{ id: `desafio-${desafio.id}`, title: desafio.titulo, description: `Desafio virtual — inscrição #${insc.id}`, category_id: 'sports', quantity: 1, unit_price: real(insc.total) }] },
    }),
  });
  const t = j.point_of_interaction && j.point_of_interaction.transaction_data;
  return { paymentId: String(j.id), qr: t && t.qr_code_base64, copia: t && t.qr_code, expira: j.date_of_expiration };
}

// Cartão: Checkout Pro (página segura do Mercado Pago).
async function criarPreferenciaCartao({ insc, atleta, desafio }) {
  const j = await chamar('/checkout/preferences', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ id: `desafio-${desafio.id}`, title: `${desafio.titulo} — inscrição #${insc.id}`, description: `Desafio virtual — ${atleta.nome}`, category_id: 'sports', quantity: 1, currency_id: 'BRL', unit_price: real(insc.total) }],
      marketplace_fee: real(insc.taxa_plataforma),
      external_reference: String(insc.id),
      payer: { name: atleta.nome, email: atleta.email, identification: { type: 'CPF', number: atleta.cpf }, phone: { area_code: atleta.whatsapp.slice(0, 2), number: atleta.whatsapp.slice(2) } },
      payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'bank_transfer' }], installments: 1 },
      back_urls: { success: `${BASE_URL()}/pagamento/${insc.id}/retorno`, pending: `${BASE_URL()}/pagamento/${insc.id}/retorno`, failure: `${BASE_URL()}/pagamento/${insc.id}/retorno` },
      notification_url: `${BASE_URL()}/webhooks/mercadopago`,
      statement_descriptor: 'CACTUS RUNNING',
    }),
  });
  return { preferenceId: String(j.id), url: j.init_point };
}

async function consultarPagamento(id) {
  const j = await chamar(`/v1/payments/${encodeURIComponent(String(id))}`);
  return { id: String(j.id), status: j.status, detalhe: j.status_detail, ref: j.external_reference, metodo: j.payment_type_id };
}
async function buscarPorReferencia(ref) {
  const j = await chamar(`/v1/payments/search?external_reference=${encodeURIComponent(String(ref))}&sort=date_created&criteria=desc&limit=10`);
  return (j.results || []).map((p) => ({ id: String(p.id), status: p.status, detalhe: p.status_detail, ref: p.external_reference, metodo: p.payment_type_id }));
}

module.exports = { conta, modoDemo, urlConectar, oauthDisponivel, trocarCodigo, renovarSePreciso, desconectar, criarPix, criarPreferenciaCartao, consultarPagamento, buscarPorReferencia };
