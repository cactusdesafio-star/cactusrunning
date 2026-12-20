const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const { q, one, run } = require('../src/db');
const u = require('../src/util');
const regras = require('../src/regras');
const mp = require('../src/mercadopago');
const strava = require('../src/strava');
const router = express.Router();

const precisaLogin = (req, res, next) => {
  if (req.session.atletaId) return next();
  req.flash('info', 'Entre na sua conta para continuar.');
  res.redirect('/entrar?voltar=' + encodeURIComponent(req.originalUrl));
};
// Atleta inscrito pela organização com login simples: completa o cadastro antes de usar a área
router.use((req, res, next) => {
  const at = res.locals.atleta;
  if (at && at.completar && !['/completar-cadastro', '/sair'].includes(req.path) && req.method === 'GET') return res.redirect('/completar-cadastro');
  next();
});
router.get('/completar-cadastro', precisaLogin, async (req, res, next) => {
  try {
    const at = await one('SELECT * FROM atletas WHERE id = ?', [req.session.atletaId]);
    if (!at.completar) return res.redirect('/minha-conta');
    const insc = await one('SELECT * FROM inscricoes WHERE atleta_id = ? ORDER BY id DESC LIMIT 1', [at.id]);
    res.render('completar', { titulo: 'Complete seu cadastro', b: { nome: at.nome }, e_: insc || {}, erro: null });
  } catch (e) { next(e); }
});
router.post('/completar-cadastro', precisaLogin, async (req, res, next) => {
  const b = req.body;
  const erro = (msg) => res.status(400).render('completar', { titulo: 'Complete seu cadastro', b, e_: b, erro: msg });
  try {
    const at = await one('SELECT * FROM atletas WHERE id = ?', [req.session.atletaId]);
    if (!at.completar) return res.redirect('/minha-conta');
    const nome = String(b.nome || '').trim().replace(/\s+/g, ' '), cpf = u.soDigitos(b.cpf), email = String(b.email || '').trim().toLowerCase(), whats = u.soDigitos(b.whatsapp);
    if (nome.split(' ').length < 2) return erro('Informe seu nome completo (nome e sobrenome).');
    if (!u.cpfValido(cpf)) return erro('CPF inválido.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return erro('E-mail inválido.');
    if (whats.length < 10) return erro('WhatsApp inválido. Coloque o DDD.');
    if (await one('SELECT id FROM atletas WHERE cpf = ? AND id != ?', [cpf, at.id])) return erro('Este CPF já tem cadastro. Fale com a Cactus para juntar as contas.');
    if (await one('SELECT id FROM atletas WHERE email = ? AND id != ?', [email, at.id])) return erro('Este e-mail já tem cadastro. Use outro ou fale com a Cactus.');
    const senha = String(b.senha || '');
    if (senha && senha.length < 6) return erro('A nova senha precisa ter pelo menos 6 caracteres.');
    if (senha && senha !== String(b.senha2 || '')) return erro('As duas senhas não são iguais.');
    if (u.soDigitos(b.cep).length !== 8 || !b.rua || !b.numero || !b.bairro || !b.cidade || String(b.uf || '').trim().length !== 2) return erro('Preencha o endereço completo para o envio da medalha.');
    await run('UPDATE atletas SET nome = ?, cpf = ?, email = ?, whatsapp = ?, completar = 0 WHERE id = ?', [nome, cpf, email, whats, at.id]);
    if (senha) await run('UPDATE atletas SET senha_hash = ? WHERE id = ?', [await bcrypt.hash(senha, 10), at.id]);
    await run("UPDATE inscricoes SET cep = ?, rua = ?, numero = ?, complemento = ?, bairro = ?, cidade = ?, uf = ?, referencia = ? WHERE atleta_id = ? AND entrega_status IN ('correndo', 'concluiu')",
      [u.soDigitos(b.cep), b.rua.trim(), b.numero.trim(), String(b.complemento || '').trim(), b.bairro.trim(), b.cidade.trim(), b.uf.trim().toUpperCase(), String(b.referencia || '').trim(), at.id]);
    req.flash('ok', `Cadastro completo! Agora você também pode entrar com seu e-mail ou CPF.`);
    res.redirect('/minha-conta');
  } catch (e) { next(e); }
});
// Certificado de conclusão (desafio) ou participação (treino), com o nome do inscrito
router.get('/certificado/:id/:codigo', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!id || String(req.params.codigo).toUpperCase() !== u.codigoCertificado(id)) return res.status(404).render('erro', { titulo: 'Certificado não encontrado', msg: 'Esse link de certificado não é válido.' });
    const c = await one(`SELECT i.*, at.nome, d.titulo, d.slug, d.meta_km, d.categoria, d.treino_data, d.treino_hora, d.local_nome, d.medalha_id, d.cert_arte_id, d.cert_y, d.cert_cor
      FROM inscricoes i JOIN atletas at ON at.id = i.atleta_id JOIN desafios d ON d.id = i.desafio_id WHERE i.id = ?`, [id]);
    if (!c || c.status !== 'pago') return res.status(404).render('erro', { titulo: 'Certificado não disponível', msg: 'Essa inscrição não está confirmada.' });
    if (!u.certificadoLiberado(c)) {
      return res.status(403).render('erro', { titulo: 'Certificado ainda não liberado', msg: u.ehTreino(c) ? `O certificado do treino fica disponível a partir do dia ${u.dataBR(c.treino_data)}.` : 'O certificado fica disponível assim que você concluir o desafio.' });
    }
    const prog = u.ehTreino(c) ? null : await regras.progresso(c.id);
    res.render('certificado', { titulo: `Certificado · ${c.titulo}`, c, prog, link: u.linkCertificado(`${req.protocol}://${req.get('host')}`, c.id) });
  } catch (e) { next(e); }
});
// Comprovante de inscrição: abre pelo link com código (o responsável recebe pelo WhatsApp)
router.get('/comprovante/:id/:codigo', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!id || String(req.params.codigo).toUpperCase() !== u.codigoComprovante(id)) return res.status(404).render('erro', { titulo: 'Comprovante não encontrado', msg: 'Esse link de comprovante não é válido.' });
    const c = await one(`SELECT i.*, at.nome, at.cpf, at.whatsapp, d.titulo, d.slug, d.meta_km, d.duracao_dias, d.modalidade AS mod_desafio, d.categoria, d.treino_data, d.treino_hora, d.local_nome
      FROM inscricoes i JOIN atletas at ON at.id = i.atleta_id JOIN desafios d ON d.id = i.desafio_id WHERE i.id = ?`, [id]);
    if (!c || c.status !== 'pago') return res.status(404).render('erro', { titulo: 'Comprovante não disponível', msg: 'O comprovante aparece quando o pagamento é confirmado.' });
    res.render('comprovante', { titulo: `Comprovante #${c.id}`, c, codigo: u.codigoComprovante(id) });
  } catch (e) { next(e); }
});
const voltarSeguro = (v) => (typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') ? v : '/minha-conta');

async function desafioPorSlug(slug, admin) {
  return one(`SELECT * FROM desafios WHERE slug = ? ${admin ? '' : 'AND publicado = 1'}`, [slug]);
}
async function salvarImagem(dataUrl, privado) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  if (m[2].length > 2.2e6) throw new Error('Imagem muito grande');
  const r = await run('INSERT INTO midias (mime, dados, privado) VALUES (?, ?, ?)', [m[1], m[2], privado ? 1 : 0]);
  return r.lastId;
}

// ---------- Início: lista de desafios ----------
router.get('/', async (req, res, next) => {
  try {
    const desafios = await q(`SELECT d.*, (SELECT COUNT(*) FROM inscricoes i WHERE i.desafio_id = d.id AND i.status = 'pago') AS inscritos
      FROM desafios d WHERE publicado = 1 ORDER BY d.data_fim DESC`);
    const peso = { abertas: 0, andamento: 1, 'em-breve': 2, aguardando: 3, encerrado: 4 };
    desafios.forEach((d) => { d.fase = u.fase(d); });
    desafios.sort((a, b) => peso[a.fase.chave] - peso[b.fase.chave]);
    const hoje = u.hojeISO();
    const treinos = desafios.filter((d) => u.ehTreino(d) && d.treino_data >= hoje).sort((a, b) => (a.treino_data + a.treino_hora).localeCompare(b.treino_data + b.treino_hora));
    res.render('inicio', { titulo: 'Desafios virtuais e treinos', desafios: desafios.filter((d) => !u.ehTreino(d)), treinos });
  } catch (e) { next(e); }
});

// ---------- Contas ----------
router.get('/entrar', (req, res) => res.render('entrar', { titulo: 'Entrar', voltar: req.query.voltar || '', erro: null, login: '' }));
router.post('/entrar', async (req, res, next) => {
  try {
    const login = String(req.body.login || '').trim().toLowerCase();
    const cpf = u.soDigitos(login);
    const at = await one('SELECT * FROM atletas WHERE email = ? OR login = ? OR (cpf = ? AND ? != \'\')', [login, login, cpf, cpf]);
    if (!at || !(await bcrypt.compare(String(req.body.senha || ''), at.senha_hash))) {
      return res.status(401).render('entrar', { titulo: 'Entrar', voltar: req.body.voltar || '', erro: 'Login ou senha incorretos.', login: req.body.login });
    }
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.atletaId = at.id;
      res.redirect(voltarSeguro(req.body.voltar));
    });
  } catch (e) { next(e); }
});
router.get('/sair', (req, res) => { delete req.session.atletaId; res.redirect('/'); });
router.get('/esqueci-senha', (req, res) => res.render('esqueci', { titulo: 'Esqueci minha senha' }));

router.get('/minha-conta', precisaLogin, async (req, res, next) => {
  try {
    const inscricoes = await q(`SELECT i.*, d.titulo, d.slug, d.meta_km, d.data_inicio, d.data_fim, d.capa_id, d.insc_inicio, d.insc_fim, d.publicado, d.categoria, d.treino_data, d.treino_hora, d.local_nome
      FROM inscricoes i JOIN desafios d ON d.id = i.desafio_id WHERE i.atleta_id = ? ORDER BY i.criado_em DESC`, [req.session.atletaId]);
    for (const i of inscricoes) { i.prog = await regras.progresso(i.id); i.fase = u.fase(i); }
    res.render('minha-conta', { titulo: 'Minha conta', inscricoes, stravaOn: strava.disponivel(), stravaConectado: await strava.conectado(req.session.atletaId) });
  } catch (e) { next(e); }
});
router.post('/minha-conta/senha', precisaLogin, async (req, res, next) => {
  try {
    const at = await one('SELECT senha_hash FROM atletas WHERE id = ?', [req.session.atletaId]);
    const nova = String(req.body.nova || '');
    if (!(await bcrypt.compare(String(req.body.atual || ''), at.senha_hash))) req.flash('erro', 'Senha atual incorreta.');
    else if (nova.length < 6) req.flash('erro', 'A nova senha precisa ter pelo menos 6 caracteres.');
    else { await run('UPDATE atletas SET senha_hash = ? WHERE id = ?', [await bcrypt.hash(nova, 10), req.session.atletaId]); req.flash('ok', 'Senha alterada.'); }
    res.redirect('/minha-conta');
  } catch (e) { next(e); }
});

// ---------- Página do desafio (abas) ----------
const ABAS = ['visao', 'regulamento', 'medalha', 'ranking', 'avisos', 'meus-km', 'entrega'];
router.get(['/desafio/:slug', '/treino/:slug'], async (req, res, next) => {
  try {
    const desafio = await desafioPorSlug(req.params.slug, Boolean(req.session.adminId));
    if (!desafio) return res.status(404).render('erro', { titulo: 'Desafio não encontrado', msg: 'Esse desafio não existe ou ainda não foi publicado.' });
    desafio.fase = u.fase(desafio);
    const aba = ABAS.includes(req.query.aba) ? req.query.aba : 'visao';
    const inscritos = Number((await one("SELECT COUNT(*) AS n FROM inscricoes WHERE desafio_id = ? AND status = 'pago'", [desafio.id])).n);
    let insc = null, prog = null, atividades = [], minhaPos = null;
    if (req.session.atletaId) {
      insc = await one('SELECT * FROM inscricoes WHERE desafio_id = ? AND atleta_id = ?', [desafio.id, req.session.atletaId]);
      if (insc && insc.status === 'pago') {
        prog = await regras.progresso(insc.id);
        atividades = await q('SELECT * FROM atividades WHERE inscricao_id = ? ORDER BY data DESC, id DESC', [insc.id]);
      }
    }
    const rank = await regras.ranking(desafio.id);
    if (insc) minhaPos = rank.find((r) => r.inscricao_id === insc.id) || null;
    const avisos = await q('SELECT * FROM avisos WHERE desafio_id = ? OR desafio_id IS NULL ORDER BY criado_em DESC LIMIT 30', [desafio.id]);
    const vagasEsgotadas = desafio.vagas && inscritos >= desafio.vagas;
    if (u.ehTreino(desafio) && req.path.startsWith('/desafio/')) return res.redirect(301, req.originalUrl.replace('/desafio/', '/treino/'));
    res.render(u.ehTreino(desafio) ? 'treino' : 'desafio', {
      titulo: desafio.titulo, desafio, aba, inscritos, insc, prog, atividades, rank, minhaPos, avisos,
      abertas: u.inscricoesAbertas(desafio) && !vagasEsgotadas, vagasEsgotadas,
      stravaOn: strava.disponivel(), stravaConectado: req.session.atletaId ? await strava.conectado(req.session.atletaId) : false,
      hoje: u.hojeISO(), query: req.query,
      certificado: insc && u.certificadoLiberado({ ...insc, categoria: desafio.categoria, treino_data: desafio.treino_data }) ? u.linkCertificado(process.env.BASE_URL || `${req.protocol}://${req.get('host')}`, insc.id) : null,
      comprovante: insc && insc.status === 'pago' ? `${(process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')}/comprovante/${insc.id}/${u.codigoComprovante(insc.id)}` : null,
    });
  } catch (e) { next(e); }
});

// ---------- Inscrição ----------
async function precos() {
  const t = await u.taxas();
  return { t, calc: (d) => ({ pix: u.calcularInscricao(d.valor_centavos, d.taxa_servico_pct, t.pix, d.taxa_org_pct), cartao: u.calcularInscricao(d.valor_centavos, d.taxa_servico_pct, t.cartao, d.taxa_org_pct) }) };
}
router.get(['/desafio/:slug/inscrever', '/treino/:slug/inscrever'], async (req, res, next) => {
  try {
    const desafio = await desafioPorSlug(req.params.slug);
    if (!desafio) return res.redirect('/');
    if (req.session.atletaId) {
      const ex = await one('SELECT * FROM inscricoes WHERE desafio_id = ? AND atleta_id = ?', [desafio.id, req.session.atletaId]);
      if (ex && ex.status === 'pago') return res.redirect(`/desafio/${desafio.slug}`);
      if (ex && ex.status === 'pendente') return res.redirect(`/pagamento/${ex.id}`);
    }
    const inscritos = Number((await one("SELECT COUNT(*) AS n FROM inscricoes WHERE desafio_id = ? AND status = 'pago'", [desafio.id])).n);
    if (!u.inscricoesAbertas(desafio) || (desafio.vagas && inscritos >= desafio.vagas)) {
      req.flash('erro', 'As inscrições deste desafio não estão abertas.');
      return res.redirect(`/desafio/${desafio.slug}`);
    }
    const { calc } = await precos();
    res.render('inscrever', { titulo: `Inscrição — ${desafio.titulo}`, desafio, valores: calc(desafio), dados: {}, erro: null });
  } catch (e) { next(e); }
});

router.post(['/desafio/:slug/inscrever', '/treino/:slug/inscrever'], async (req, res, next) => {
  const desafio = await desafioPorSlug(req.params.slug).catch(() => null);
  if (!desafio) return res.redirect('/');
  const { calc } = await precos();
  const valores = calc(desafio);
  const b = req.body;
  const erroTela = (msg) => res.status(400).render('inscrever', { titulo: `Inscrição — ${desafio.titulo}`, desafio, valores, dados: b, erro: msg });
  try {
    const inscritos = Number((await one("SELECT COUNT(*) AS n FROM inscricoes WHERE desafio_id = ? AND status = 'pago'", [desafio.id])).n);
    if (!u.inscricoesAbertas(desafio) || (desafio.vagas && inscritos >= desafio.vagas)) return erroTela('As inscrições deste desafio estão encerradas.');

    // 1. Atleta: logado ou conta nova
    let atletaId = req.session.atletaId;
    if (!atletaId) {
      const nome = String(b.nome || '').trim().replace(/\s+/g, ' ');
      const cpf = u.soDigitos(b.cpf), email = String(b.email || '').trim().toLowerCase(), whats = u.soDigitos(b.whatsapp).replace(/^55(?=\d{10,11}$)/, '');
      if (nome.split(' ').length < 2) return erroTela('Informe seu nome completo.');
      if (!u.cpfValido(cpf)) return erroTela('CPF inválido.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return erroTela('E-mail inválido.');
      if (whats.length < 10 || whats.length > 11) return erroTela('WhatsApp inválido. Use DDD + número.');
      if (String(b.senha || '').length < 6) return erroTela('Crie uma senha com pelo menos 6 caracteres.');
      const existe = await one('SELECT id FROM atletas WHERE cpf = ? OR email = ?', [cpf, email]);
      if (existe) return erroTela('Já existe uma conta com esse CPF ou e-mail. Clique em "Já tenho conta" para entrar.');
      const r = await run('INSERT INTO atletas (nome, cpf, email, whatsapp, senha_hash) VALUES (?, ?, ?, ?, ?)', [nome, cpf, email, whats, await bcrypt.hash(String(b.senha), 10)]);
      atletaId = r.lastId;
      req.session.atletaId = atletaId;
    }
    const atleta = await one('SELECT * FROM atletas WHERE id = ?', [atletaId]);

    // 2. Endereço de entrega da medalha (obrigatório)
    const end = {
      cep: u.soDigitos(b.cep), rua: String(b.rua || '').trim(), numero: String(b.numero || '').trim(), complemento: String(b.complemento || '').trim(),
      bairro: String(b.bairro || '').trim(), cidade: String(b.cidade || '').trim(), uf: String(b.uf || '').trim().toUpperCase().slice(0, 2), referencia: String(b.referencia || '').trim(),
    };
    if (!u.ehTreino(desafio) && (end.cep.length !== 8 || !end.rua || !end.numero || !end.bairro || !end.cidade || end.uf.length !== 2)) return erroTela('Preencha o endereço completo para a entrega da medalha.');

    // 3. Valores conforme a forma de pagamento
    const metodo = b.metodo === 'cartao' ? 'cartao' : 'pix';
    const v = valores[metodo];
    const ex = await one('SELECT * FROM inscricoes WHERE desafio_id = ? AND atleta_id = ?', [desafio.id, atletaId]);
    if (ex && ex.status === 'pago') return res.redirect(`/desafio/${desafio.slug}`);
    let inscId;
    if (ex) {
      inscId = ex.id;
      await run(`UPDATE inscricoes SET status = 'pendente', metodo = ?, valor_base = ?, taxa_plataforma = ?, taxa_org = ?, taxa_mp = ?, total = ?,
        cep = ?, rua = ?, numero = ?, complemento = ?, bairro = ?, cidade = ?, uf = ?, referencia = ?, mp_payment_id = NULL, mp_preference_id = NULL, pix_qr = NULL, pix_copia = NULL WHERE id = ?`,
      [metodo, v.valor_base, v.taxa_plataforma, v.taxa_org, v.taxa_mp, v.total, end.cep, end.rua, end.numero, end.complemento, end.bairro, end.cidade, end.uf, end.referencia, inscId]);
    } else {
      const r = await run(`INSERT INTO inscricoes (desafio_id, atleta_id, metodo, valor_base, taxa_plataforma, taxa_org, taxa_mp, total, cep, rua, numero, complemento, bairro, cidade, uf, referencia)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [desafio.id, atletaId, metodo, v.valor_base, v.taxa_plataforma, v.taxa_org, v.taxa_mp, v.total, end.cep, end.rua, end.numero, end.complemento, end.bairro, end.cidade, end.uf, end.referencia]);
      inscId = r.lastId;
    }
    const insc = await one('SELECT * FROM inscricoes WHERE id = ?', [inscId]);
    await gerarCobranca(insc, atleta, desafio, res);
  } catch (e) {
    console.error(e);
    return erroTela('Não foi possível gerar o pagamento agora: ' + e.message);
  }
});

async function gerarCobranca(insc, atleta, desafio, res) {
  if (await mp.modoDemo()) {
    if (insc.metodo === 'cartao') {
      await run('UPDATE inscricoes SET mp_preference_id = ? WHERE id = ?', [`demo-${Date.now()}`, insc.id]);
      return res.redirect(`/pagamento/${insc.id}`);
    }
    const copia = `DEMO-PIX-CACTUS-${insc.id}-${u.brl(insc.total)}`;
    const qr = (await QRCode.toDataURL(copia, { margin: 1, width: 360 })).split(',')[1];
    await run('UPDATE inscricoes SET mp_payment_id = ?, pix_qr = ?, pix_copia = ? WHERE id = ?', [`demo-${Date.now()}`, qr, copia, insc.id]);
    return res.redirect(`/pagamento/${insc.id}`);
  }
  if (insc.metodo === 'cartao') {
    const p = await mp.criarPreferenciaCartao({ insc, atleta, desafio });
    await run('UPDATE inscricoes SET mp_preference_id = ? WHERE id = ?', [p.preferenceId, insc.id]);
    return res.redirect(p.url);
  }
  const p = await mp.criarPix({ insc, atleta, desafio });
  await run('UPDATE inscricoes SET mp_payment_id = ?, pix_qr = ?, pix_copia = ?, pix_expira = ? WHERE id = ?', [p.paymentId, p.qr, p.copia, p.expira, insc.id]);
  return res.redirect(`/pagamento/${insc.id}`);
}

// ---------- Pagamento ----------
async function minhaInscricao(req) {
  return one(`SELECT i.*, d.titulo, d.slug FROM inscricoes i JOIN desafios d ON d.id = i.desafio_id WHERE i.id = ? AND i.atleta_id = ?`, [Number(req.params.id), req.session.atletaId || 0]);
}
router.get('/pagamento/:id', precisaLogin, async (req, res, next) => {
  try {
    const insc = await minhaInscricao(req);
    if (!insc) return res.redirect('/minha-conta');
    if (insc.status === 'pago') return res.redirect(`/desafio/${insc.slug}?inscrito=1`);
    const { calc } = await precos();
    const desafio = await one('SELECT * FROM desafios WHERE id = ?', [insc.desafio_id]);
    res.render('pagamento', { titulo: 'Pagamento', insc, valores: calc(desafio), demo: await mp.modoDemo() });
  } catch (e) { next(e); }
});
router.get('/pagamento/:id/status', precisaLogin, async (req, res) => {
  try {
    const insc = await minhaInscricao(req);
    if (!insc) return res.json({ status: 'erro' });
    res.json({ status: await regras.verificarInscricao(insc) });
  } catch (e) { res.json({ status: 'pendente' }); }
});
router.get('/pagamento/:id/retorno', precisaLogin, async (req, res, next) => {
  try {
    const insc = await minhaInscricao(req);
    if (!insc) return res.redirect('/minha-conta');
    const st = await regras.verificarInscricao(insc).catch(() => insc.status);
    if (st === 'pago') return res.redirect(`/desafio/${insc.slug}?inscrito=1`);
    if (req.query.status === 'rejected' || req.query.collection_status === 'rejected') req.flash('erro', 'O cartão foi recusado. Tente outro cartão ou pague com PIX.');
    else req.flash('info', 'Ainda não recebemos a confirmação do pagamento. Assim que o Mercado Pago confirmar, sua inscrição é liberada.');
    res.redirect(`/pagamento/${insc.id}`);
  } catch (e) { next(e); }
});
router.post('/pagamento/:id/trocar', precisaLogin, async (req, res, next) => {
  try {
    const insc = await minhaInscricao(req);
    if (!insc || insc.status === 'pago') return res.redirect('/minha-conta');
    const desafio = await one('SELECT * FROM desafios WHERE id = ?', [insc.desafio_id]);
    if (!u.inscricoesAbertas(desafio)) { req.flash('erro', 'As inscrições deste desafio estão encerradas.'); return res.redirect('/minha-conta'); }
    const metodo = req.body.metodo === 'cartao' ? 'cartao' : 'pix';
    const v = (await precos()).calc(desafio)[metodo];
    await run(`UPDATE inscricoes SET metodo = ?, valor_base = ?, taxa_plataforma = ?, taxa_org = ?, taxa_mp = ?, total = ?, mp_payment_id = NULL, mp_preference_id = NULL, pix_qr = NULL, pix_copia = NULL WHERE id = ?`,
      [metodo, v.valor_base, v.taxa_plataforma, v.taxa_org, v.taxa_mp, v.total, insc.id]);
    const atleta = await one('SELECT * FROM atletas WHERE id = ?', [req.session.atletaId]);
    try { await gerarCobranca(await one('SELECT * FROM inscricoes WHERE id = ?', [insc.id]), atleta, desafio, res); }
    catch (e) { req.flash('erro', 'Não foi possível gerar o pagamento: ' + e.message); res.redirect(`/pagamento/${insc.id}`); }
  } catch (e) { next(e); }
});
router.post('/pagamento/:id/cancelar', precisaLogin, async (req, res, next) => {
  try {
    const insc = await minhaInscricao(req);
    if (insc && insc.status === 'pendente') await run('DELETE FROM inscricoes WHERE id = ?', [insc.id]);
    req.flash('ok', 'Inscrição pendente cancelada.');
    res.redirect('/minha-conta');
  } catch (e) { next(e); }
});

// ---------- Registro de km ----------
async function inscricaoPaga(req) {
  const d = await desafioPorSlug(req.params.slug);
  if (!d || u.ehTreino(d)) return {}; // treino presencial não tem registro de km
  const insc = await one("SELECT * FROM inscricoes WHERE desafio_id = ? AND atleta_id = ? AND status = 'pago'", [d.id, req.session.atletaId]);
  return { d, insc };
}
router.post('/desafio/:slug/km', precisaLogin, async (req, res, next) => {
  try {
    const { d, insc } = await inscricaoPaga(req);
    if (!insc) return res.redirect('/');
    const volta = `/desafio/${d.slug}?aba=meus-km`;
    const data = String(req.body.data || '');
    const kmv = Math.round(Number(String(req.body.km || '').replace(',', '.')) * 100) / 100;
    const per = u.periodoDe(insc, d) || { inicio: d.data_inicio, fim: d.data_fim };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data < per.inicio || data > per.fim || data > u.hojeISO()) { req.flash('erro', `A data precisa estar dentro do seu período (${u.dataBR(per.inicio)} a ${u.dataBR(per.fim)}) e não pode ser no futuro.`); return res.redirect(volta); }
    const modD = u.modalidade(d);
    const mod = modD === 'ambos' ? (['corrida', 'ciclismo'].includes(req.body.modalidade) ? req.body.modalidade : null) : modD;
    if (!mod) { req.flash('erro', 'Escolha se foi corrida ou ciclismo.'); return res.redirect(volta); }
    const maxKm = mod === 'ciclismo' ? 400 : 100;
    if (!(kmv >= 0.5 && kmv <= maxKm)) { req.flash('erro', `Informe uma distância entre 0,5 e ${maxKm} km.`); return res.redirect(volta); }
    let comp;
    try { comp = await salvarImagem(req.body.comprovante, true); } catch (_) { comp = null; }
    if (!comp) { req.flash('erro', 'Anexe o print do aplicativo ou do relógio como comprovante.'); return res.redirect(volta); }
    // Validação automática: o km entra no total na hora. A organização pode conferir e corrigir depois.
    await run('INSERT INTO atividades (inscricao_id, data, km, origem, modalidade, comprovante_id, status) VALUES (?, ?, ?, \'manual\', ?, ?, \'aprovado\')', [insc.id, data, kmv, mod, comp]);
    await regras.atualizarConclusao(insc.id);
    req.flash('ok', `${u.km(kmv)} km registrados e somados ao seu total!`);
    res.redirect(volta);
  } catch (e) { next(e); }
});
router.post('/desafio/:slug/arquivos', precisaLogin, async (req, res, next) => {
  try {
    const { d, insc } = await inscricaoPaga(req);
    if (!insc) return res.redirect('/');
    const volta = `/desafio/${d.slug}?aba=meus-km`;
    let lista;
    try { lista = JSON.parse(String(req.body.atividades || '[]')); } catch (_) { lista = []; }
    if (!Array.isArray(lista) || !lista.length) { req.flash('erro', 'Escolha pelo menos um arquivo de atividade.'); return res.redirect(volta); }
    const per = u.periodoDe(insc, d) || { inicio: d.data_inicio, fim: d.data_fim };
    const modD = u.modalidade(d);
    const hoje = u.hojeISO();
    const existentes = await q("SELECT data, km, strava_id FROM atividades WHERE inscricao_id = ? AND status != 'recusado'", [insc.id]);
    let ok = 0, kmTot = 0; const problemas = [];
    for (const a of lista.slice(0, 40)) {
      const data = String(a.data || '');
      const kmv = Math.round(Number(a.km) * 100) / 100;
      const seg = Math.max(0, Math.round(Number(a.segundos) || 0));
      const ini = new Date(String(a.inicio || ''));
      const mod = modD === 'ambos' ? (['corrida', 'ciclismo'].includes(a.modalidade) ? a.modalidade : 'corrida') : modD;
      const maxKm = mod === 'ciclismo' ? 400 : 100;
      const vel = seg > 0 ? kmv / (seg / 3600) : 0;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || isNaN(ini) || data < per.inicio || data > per.fim || data > hoje) { problemas.push(`${data ? u.dataBR(data) : 'sem data'}: fora do período`); continue; }
      if (!(kmv >= 0.5 && kmv <= maxKm)) { problemas.push(`${u.dataBR(data)}: distância inválida`); continue; }
      if (vel > (mod === 'ciclismo' ? 60 : 25)) { problemas.push(`${u.dataBR(data)}: velocidade incompatível`); continue; }
      const chave = `arq:${ini.toISOString().slice(0, 16)}`;
      // Mesma atividade já registrada (pelo arquivo, Strava ou manual com o mesmo km no mesmo dia)
      if (existentes.some((e) => e.strava_id === chave || (e.data === data && Math.abs(e.km - kmv) <= Math.max(0.15, kmv * 0.03)))) { problemas.push(`${u.dataBR(data)} (${u.km(kmv)} km): já estava registrada`); continue; }
      const pace = mod === 'corrida' && seg ? ` · ritmo ${Math.floor(seg / kmv / 60)}:${String(Math.round(seg / kmv % 60)).padStart(2, '0')}/km` : '';
      const detalhe = `${String(a.nome || 'arquivo').slice(0, 80)}${seg ? ` · ${Math.floor(seg / 3600) ? Math.floor(seg / 3600) + 'h' : ''}${String(Math.floor(seg % 3600 / 60)).padStart(2, '0')}min` : ''}${pace}`;
      const r = await run("INSERT OR IGNORE INTO atividades (inscricao_id, data, km, origem, modalidade, strava_id, detalhe, status) VALUES (?, ?, ?, 'arquivo', ?, ?, ?, 'aprovado')", [insc.id, data, kmv, mod, chave, detalhe]);
      if (r.changes) { ok++; kmTot += kmv; existentes.push({ data, km: kmv, strava_id: chave }); }
    }
    await regras.atualizarConclusao(insc.id);
    const naoEntraram = problemas.length ? `Não entraram: ${problemas.slice(0, 6).join('; ')}${problemas.length > 6 ? '…' : ''}` : '';
    if (ok) req.flash('ok', `${ok} atividade${ok > 1 ? 's' : ''} importada${ok > 1 ? 's' : ''}: ${u.km(kmTot)} km somados ao seu total!${naoEntraram ? ' ' + naoEntraram : ''}`);
    else req.flash('erro', naoEntraram || 'Nenhuma atividade foi importada.');
    res.redirect(volta);
  } catch (e) { next(e); }
});
router.post('/desafio/:slug/km/:id/excluir', precisaLogin, async (req, res, next) => {
  try {
    const { d, insc } = await inscricaoPaga(req);
    if (!insc) return res.redirect('/');
    await run("DELETE FROM atividades WHERE id = ? AND inscricao_id = ? AND origem IN ('manual', 'arquivo')", [Number(req.params.id), insc.id]);
    await regras.atualizarConclusao(insc.id);
    req.flash('ok', 'Registro removido.');
    res.redirect(`/desafio/${d.slug}?aba=meus-km`);
  } catch (e) { next(e); }
});
router.post('/desafio/:slug/endereco', precisaLogin, async (req, res, next) => {
  try {
    const { d, insc } = await inscricaoPaga(req);
    if (!insc) return res.redirect('/');
    if (!['correndo', 'concluiu'].includes(insc.entrega_status)) { req.flash('erro', 'A medalha já está em separação. Fale com a Cactus para alterar o endereço.'); return res.redirect(`/desafio/${d.slug}?aba=entrega`); }
    const b = req.body;
    if (u.soDigitos(b.cep).length !== 8 || !b.rua || !b.numero || !b.bairro || !b.cidade || String(b.uf || '').length !== 2) { req.flash('erro', 'Preencha o endereço completo.'); return res.redirect(`/desafio/${d.slug}?aba=entrega`); }
    await run('UPDATE inscricoes SET cep = ?, rua = ?, numero = ?, complemento = ?, bairro = ?, cidade = ?, uf = ?, referencia = ? WHERE id = ?',
      [u.soDigitos(b.cep), b.rua.trim(), b.numero.trim(), String(b.complemento || '').trim(), b.bairro.trim(), b.cidade.trim(), b.uf.trim().toUpperCase(), String(b.referencia || '').trim(), insc.id]);
    req.flash('ok', 'Endereço de entrega atualizado.');
    res.redirect(`/desafio/${d.slug}?aba=entrega`);
  } catch (e) { next(e); }
});

// ---------- Strava ----------
router.get('/strava/conectar', precisaLogin, (req, res) => {
  if (!strava.disponivel()) return res.redirect('/minha-conta');
  const state = crypto.randomBytes(12).toString('hex');
  req.session.stravaState = state;
  req.session.stravaVoltar = voltarSeguro(req.query.voltar);
  res.redirect(strava.urlConectar(state));
});
router.get('/strava/retorno', precisaLogin, async (req, res) => {
  const voltar = req.session.stravaVoltar || '/minha-conta';
  try {
    if (!req.query.code || req.query.state !== req.session.stravaState) throw new Error('Conexão cancelada.');
    if (!String(req.query.scope || '').includes('activity:read')) throw new Error('Autorize a leitura das atividades para conectar.');
    await strava.trocarCodigo(req.session.atletaId, req.query.code);
    req.flash('ok', 'Strava conectado! Toque em "Sincronizar" para trazer suas corridas.');
  } catch (e) { req.flash('erro', e.message); }
  res.redirect(voltar);
});
router.post('/desafio/:slug/strava/sincronizar', precisaLogin, async (req, res) => {
  const { d, insc } = await inscricaoPaga(req);
  if (!insc) return res.redirect('/');
  try {
    const n = await strava.sincronizar(req.session.atletaId, insc, d);
    await regras.atualizarConclusao(insc.id);
    req.flash('ok', n ? `${n} corrida(s) importada(s) do Strava.` : 'Nenhuma corrida nova no Strava dentro do período do desafio.');
  } catch (e) { req.flash('erro', e.message); }
  res.redirect(`/desafio/${d.slug}?aba=meus-km`);
});
router.post('/strava/desconectar', precisaLogin, async (req, res) => {
  await strava.desconectar(req.session.atletaId);
  req.flash('ok', 'Strava desconectado.');
  res.redirect('/minha-conta');
});

module.exports = router;
