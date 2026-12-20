// Regras do negócio: confirmação de pagamento, progresso, conclusão e ranking.
const { q, one, run } = require('./db');
const mp = require('./mercadopago');
const u = require('./util');

// Confirma uma inscrição paga (idempotente).
async function confirmarPagamento(inscId, paymentId, metodo) {
  // O período do atleta começa no dia em que a inscrição é paga.
  const d = await one('SELECT d.duracao_dias, d.categoria, d.treino_data FROM inscricoes i JOIN desafios d ON d.id = i.desafio_id WHERE i.id = ?', [inscId]);
  // Treino presencial: o "período" é o próprio dia do treino.
  const ini = u.ehTreino(d) && d.treino_data ? d.treino_data : u.hojeISO();
  const fim = u.ehTreino(d) ? ini : u.somarDias(ini, ((d && d.duracao_dias) || 1) - 1);
  const r = await run(`UPDATE inscricoes SET status = 'pago', pago_em = datetime('now'), periodo_inicio = ?, periodo_fim = ?,
    mp_payment_id = COALESCE(?, mp_payment_id), metodo = COALESCE(?, metodo)
    WHERE id = ? AND status != 'pago'`, [ini, fim, paymentId ? String(paymentId) : null, metodo || null, inscId]);
  return r.changes > 0;
}

// Consulta o Mercado Pago e atualiza a inscrição. Usado pelo webhook, pelo polling e pela conciliação.
async function verificarInscricao(insc) {
  if (insc.status === 'pago') return 'pago';
  if (await mp.modoDemo()) {
    // Modo demo: o PIX fictício se confirma sozinho 8 segundos depois de gerado.
    const demoId = insc.metodo === 'cartao' ? insc.mp_preference_id : insc.mp_payment_id;
    if (demoId && demoId.startsWith('demo-')) {
      const gerado = Number(demoId.split('-')[1]);
      if (Date.now() - gerado > 8000) { await confirmarPagamento(insc.id, null, insc.metodo === 'cartao' ? 'cartao' : 'pix'); return 'pago'; }
    }
    return insc.status;
  }
  let pagamentos = [];
  if (insc.mp_payment_id && !insc.mp_payment_id.startsWith('demo-')) pagamentos.push(await mp.consultarPagamento(insc.mp_payment_id));
  if (!pagamentos.some((p) => p.status === 'approved')) pagamentos = pagamentos.concat(await mp.buscarPorReferencia(insc.id));
  const ok = pagamentos.find((p) => p.status === 'approved' && String(p.ref) === String(insc.id));
  if (ok) { await confirmarPagamento(insc.id, ok.id, ok.metodo === 'bank_transfer' ? 'pix' : 'cartao'); return 'pago'; }
  return insc.status;
}

// Km aprovados dentro do período do atleta.
async function progresso(inscId) {
  const r = await one(`SELECT COALESCE(SUM(a.km), 0) AS km, COUNT(a.id) AS corridas
    FROM atividades a JOIN inscricoes i ON i.id = a.inscricao_id JOIN desafios d ON d.id = i.desafio_id
    WHERE a.inscricao_id = ? AND a.status = 'aprovado' AND a.data BETWEEN COALESCE(i.periodo_inicio, d.data_inicio) AND COALESCE(i.periodo_fim, d.data_fim)`, [inscId]);
  return { km: Number(r.km), corridas: Number(r.corridas) };
}

// Marca como concluída quando a meta é batida (e desfaz se um registro for recusado depois).
async function atualizarConclusao(inscId) {
  const insc = await one('SELECT i.*, d.meta_km, d.categoria FROM inscricoes i JOIN desafios d ON d.id = i.desafio_id WHERE i.id = ?', [inscId]);
  if (!insc || insc.status !== 'pago' || u.ehTreino(insc)) return;
  const { km } = await progresso(inscId);
  // KM Livre: basta ter pelo menos uma corrida registrada.
  const meta = Number(insc.meta_km) > 0 ? insc.meta_km : 0.01;
  if (km >= meta && insc.entrega_status === 'correndo') {
    await run("UPDATE inscricoes SET entrega_status = 'concluiu', concluido_em = datetime('now') WHERE id = ?", [inscId]);
  } else if (km < meta && insc.entrega_status === 'concluiu') {
    await run("UPDATE inscricoes SET entrega_status = 'correndo', concluido_em = NULL WHERE id = ?", [inscId]);
  }
}

// Ranking único: soma de km aprovados no período, só de inscrições pagas.
async function ranking(desafioId, limite = 500) {
  const rows = await q(`SELECT i.id AS inscricao_id, at.id AS atleta_id, at.nome, i.cidade, i.uf,
      COALESCE(SUM(CASE WHEN a.status = 'aprovado' AND a.data BETWEEN COALESCE(i.periodo_inicio, d.data_inicio) AND COALESCE(i.periodo_fim, d.data_fim) THEN a.km END), 0) AS km,
      MAX(CASE WHEN a.status = 'aprovado' THEN a.criado_em END) AS ultimo
    FROM inscricoes i JOIN atletas at ON at.id = i.atleta_id JOIN desafios d ON d.id = i.desafio_id
    LEFT JOIN atividades a ON a.inscricao_id = i.id
    WHERE i.desafio_id = ? AND i.status = 'pago'
    GROUP BY i.id ORDER BY km DESC, ultimo ASC, i.id ASC LIMIT ?`, [desafioId, limite]);
  return rows.map((r, idx) => ({ ...r, km: Number(r.km), posicao: idx + 1 }));
}

module.exports = { confirmarPagamento, verificarInscricao, progresso, atualizarConclusao, ranking };
