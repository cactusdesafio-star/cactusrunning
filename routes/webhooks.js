const express = require('express');
const { one } = require('../src/db');
const mp = require('../src/mercadopago');
const regras = require('../src/regras');
const router = express.Router();

// Notificação do Mercado Pago: buscamos o pagamento e usamos o external_reference
// (o id da inscrição) que o próprio Mercado Pago devolve.
router.post('/mercadopago', async (req, res) => {
  res.sendStatus(200);
  try {
    const id = (req.body && req.body.data && req.body.data.id) || req.query['data.id'] || req.query.id;
    const tipo = (req.body && (req.body.type || req.body.topic)) || req.query.type || req.query.topic;
    if (!id || (tipo && !String(tipo).includes('payment'))) return;
    if (await mp.modoDemo()) return;
    const pag = await mp.consultarPagamento(id);
    if (!pag.ref) return;
    const insc = await one('SELECT * FROM inscricoes WHERE id = ?', [Number(pag.ref)]);
    if (!insc) return;
    if (pag.status === 'approved') await regras.confirmarPagamento(insc.id, pag.id, pag.metodo === 'bank_transfer' ? 'pix' : 'cartao');
  } catch (e) { console.warn('webhook', e.message); }
});

module.exports = router;
