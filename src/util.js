const { getConfig } = require('./db');

// ---------- dinheiro ----------
const brl = (centavos) => 'R$ ' + (Number(centavos || 0) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
function parseReais(txt) {
  const n = Number(String(txt || '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

// Taxas: plataforma (Impulso) e Mercado Pago, ambas repassadas ao atleta.
async function taxas() {
  return {
    plataforma: Number(process.env.TAXA_PLATAFORMA || '5') / 100,
    pix: Number(await getConfig('taxa_mp_pix', '0.99')) / 100,
    cartao: Number(await getConfig('taxa_mp_cartao', '4.98')) / 100,
  };
}
// Inscrição com taxa de serviço por cima do preço (paga pelo atleta, toda para a Impulso).
// O Mercado Pago cobra a tarifa dele sobre o total; ela sai da parte da Cactus.
// Taxa de serviço = parte da Impulso (taxa_servico_pct) + parte da organizadora (taxa_org_pct).
// O atleta vê só a soma, como "taxa de serviço". A parte da organizadora fica no líquido dela (valor_base).
function calcularInscricao(preco, taxaServicoPct, taxaMp, taxaOrgPct) {
  const taxa = Math.round(preco * (Number(taxaServicoPct) || 0) / 100);
  const taxaOrg = Math.round(preco * (Number(taxaOrgPct) || 0) / 100);
  const total = preco + taxa + taxaOrg;
  const mp = Math.round(total * (taxaMp || 0));
  return { valor_base: preco + taxaOrg - mp, taxa_plataforma: taxa, taxa_org: taxaOrg, taxa_servico: taxa + taxaOrg, taxa_mp: mp, total, preco };
}
const pctServico = (d) => (Number(d && d.taxa_servico_pct) || 0) + (Number(d && d.taxa_org_pct) || 0);
const taxaServicoInsc = (i) => (Number(i && i.taxa_plataforma) || 0) + (Number(i && i.taxa_org) || 0);
const ehTreino = (d) => d && d.categoria === 'treino';
const urlItem = (d) => `/${ehTreino(d) ? 'treino' : 'desafio'}/${d.slug}`;
// Calcula o total para que o organizador receba o valor base inteiro.
// O Mercado Pago cobra a taxa dele sobre o total pago; a taxa da plataforma é separada no split.
// O preço do desafio é o valor final pago pelo atleta (igual no PIX e no cartão).
// As taxas saem de dentro dele: Impulso (% da plataforma) e Mercado Pago. O resto é da organização.
function calcular(preco, taxaPlataforma, taxaMp) {
  const plataforma = Math.round(preco * taxaPlataforma);
  const mp = Math.round(preco * taxaMp);
  return { valor_base: preco - plataforma - mp, taxa_plataforma: plataforma, taxa_mp: mp, total: preco };
}

// ---------- datas (sempre no fuso de Brasília na exibição) ----------
const TZ = 'America/Sao_Paulo';
function hojeISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}
function dataBR(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
function dataHoraBR(utc) {
  if (!utc) return '';
  const d = new Date(String(utc).replace(' ', 'T') + (String(utc).includes('Z') ? '' : 'Z'));
  return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
}
function diasEntre(a, b) {
  return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000);
}
// Modalidade do desafio: corrida, ciclismo ou ambos.
const MODALIDADES = { corrida: 'Corrida', ciclismo: 'Ciclismo', ambos: 'Corrida e ciclismo' };
const modalidade = (d) => (MODALIDADES[d && d.modalidade] ? d.modalidade : 'corrida');
// palavra usada nos textos: "corrida", "pedal" ou "atividade"
const termo = (d, plural) => ({ corrida: plural ? 'corridas' : 'corrida', ciclismo: plural ? 'pedais' : 'pedal', ambos: plural ? 'atividades' : 'atividade' })[modalidade(d)];
const nomeAtiv = (m) => (m === 'ciclismo' ? 'Ciclismo' : 'Corrida');
// KM Livre: desafio sem meta fixa (meta_km = 0). Qualquer distância registrada conclui.
const livre = (d) => !(Number(d && d.meta_km) > 0);
const pctMeta = (km, meta) => (Number(meta) > 0 ? Math.min(100, km / meta * 100) : (km > 0 ? 100 : 0));
const textoMeta = (d) => (livre(d) ? 'KM Livre' : `${km(d.meta_km)} km`);
function somarDias(iso, n) {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// Cada atleta tem o próprio período: começa no dia em que a inscrição é paga e dura "duracao_dias".
function periodoDe(inscricao, desafio) {
  const ini = inscricao && inscricao.periodo_inicio;
  return ini ? { inicio: ini, fim: inscricao.periodo_fim || somarDias(ini, (desafio.duracao_dias || 1) - 1) } : null;
}
function fase(desafio) {
  const hoje = hojeISO();
  if (hoje < desafio.insc_inicio) return { chave: 'em-breve', rotulo: 'Em breve' };
  if (hoje <= desafio.insc_fim) return { chave: 'abertas', rotulo: 'Inscrições abertas' };
  if (hoje <= desafio.data_fim) return { chave: 'andamento', rotulo: 'Em andamento · inscrições encerradas' };
  return { chave: 'encerrado', rotulo: 'Encerrado' };
}
function inscricoesAbertas(desafio) {
  const hoje = hojeISO();
  return desafio.publicado && hoje >= desafio.insc_inicio && hoje <= desafio.insc_fim;
}

// ---------- texto ----------
const km = (n) => Number(n || 0).toFixed(1).replace('.', ',');
function slugify(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}
const soDigitos = (s) => String(s || '').replace(/\D/g, '');
function cpfValido(cpf) {
  cpf = soDigitos(cpf);
  if (cpf.length !== 11 || /^(\d)\1+$/.test(cpf)) return false;
  for (let t = 9; t < 11; t++) {
    let s = 0;
    for (let i = 0; i < t; i++) s += Number(cpf[i]) * (t + 1 - i);
    if (((s * 10) % 11) % 10 !== Number(cpf[t])) return false;
  }
  return true;
}
const EMAIL_PROVISORIO = '@a-completar.cactus';
// Código que acompanha o link do comprovante (impede abrir comprovantes de outros pelo número)
function codigoComprovante(id) {
  return require('crypto').createHmac('sha256', process.env.SESSION_SECRET || 'troque-esta-chave-no-render').update('comprovante:' + id).digest('hex').slice(0, 10).toUpperCase();
}
function codigoCertificado(id) {
  return require('crypto').createHmac('sha256', process.env.SESSION_SECRET || 'troque-esta-chave-no-render').update('certificado:' + id).digest('hex').slice(0, 10).toUpperCase();
}
// Certificado: desafio concluído (meta batida / KM livre com corrida) ou treino depois do dia marcado.
function certificadoLiberado(i) {
  if (!i || i.status !== 'pago') return false;
  if (ehTreino(i)) return Boolean(i.treino_data) && i.treino_data <= hojeISO();
  return Boolean(i.concluido_em) || Boolean(i.entrega_status && i.entrega_status !== 'correndo');
}
const linkCertificado = (base, id) => `${String(base || '').replace(/\/$/, '')}/certificado/${id}/${codigoCertificado(id)}`;
const emailReal = (e) => (e && !String(e).endsWith(EMAIL_PROVISORIO) ? e : '');
function formatarCpf(c) { if (!/^\d{11}$/.test(soDigitos(c)) || String(c).startsWith('L:')) return 'a completar'; c = soDigitos(c); return c.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4'); }
function formatarFone(f) {
  f = soDigitos(f).replace(/^55(?=\d{10,11}$)/, '');
  return f.length === 11 ? f.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3') : f.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3');
}
function linkWhats(f, msg = '') {
  let n = soDigitos(f); if (n.length <= 11) n = '55' + n;
  return `https://wa.me/${n}${msg ? '?text=' + encodeURIComponent(msg) : ''}`;
}
function iniciais(nome) {
  const p = String(nome || '').trim().split(/\s+/);
  return ((p[0] || '')[0] + ((p.length > 1 ? p[p.length - 1] : '')[0] || '')).toUpperCase();
}
function nomeCurto(nome) {
  const p = String(nome || '').trim().split(/\s+/);
  return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0];
}
function csv(linhas) {
  const esc = (v) => { const s = v == null ? '' : String(v); return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return '﻿' + linhas.map((l) => l.map(esc).join(';')).join('\r\n');
}

const STATUS_ENTREGA = {
  correndo: 'Correndo',
  concluiu: 'Concluiu — aguardando separação',
  separando: 'Medalha em separação',
  enviada: 'Medalha enviada',
  entregue: 'Medalha entregue',
};

// ---------- Frete da medalha (tabela por região, preenchida pela Cactus) ----------
const FAIXAS_FRETE = [
  ['mesmo_estado', 'Mesmo estado da Cactus'], ['nordeste', 'Nordeste'], ['norte', 'Norte'],
  ['centro_oeste', 'Centro-Oeste'], ['sudeste', 'Sudeste'], ['sul', 'Sul'],
];
const REGIAO_UF = {};
[['nordeste', 'AL BA CE MA PB PE PI RN SE'], ['norte', 'AC AM AP PA RO RR TO'], ['centro_oeste', 'DF GO MS MT'], ['sudeste', 'ES MG RJ SP'], ['sul', 'PR RS SC']]
  .forEach(([r, ufs]) => ufs.split(' ').forEach((uf) => { REGIAO_UF[uf] = r; }));
async function tabelaFrete() {
  let t = {};
  try { t = JSON.parse(await getConfig('frete_tabela', '{}')) || {}; } catch (_) { t = {}; }
  const faixas = {};
  FAIXAS_FRETE.forEach(([k]) => { const f = (t.faixas || {})[k] || {}; faixas[k] = { valor: Number.isInteger(f.valor) ? f.valor : null, prazo: f.prazo || '' }; });
  return { origem: t.origem || 'PE', faixas, regioes: REGIAO_UF, ativo: Object.values(faixas).some((f) => f.valor != null) };
}

module.exports = { calcularInscricao, pctServico, taxaServicoInsc, ehTreino, urlItem, codigoComprovante, codigoCertificado, certificadoLiberado, linkCertificado, EMAIL_PROVISORIO, emailReal, FAIXAS_FRETE, REGIAO_UF, tabelaFrete, MODALIDADES, modalidade, termo, nomeAtiv, livre, pctMeta, textoMeta, brl, parseReais, taxas, calcular, hojeISO, dataBR, dataHoraBR, diasEntre, somarDias, periodoDe, fase, inscricoesAbertas, km, slugify, soDigitos, cpfValido, formatarCpf, formatarFone, linkWhats, iniciais, nomeCurto, csv, STATUS_ENTREGA };
