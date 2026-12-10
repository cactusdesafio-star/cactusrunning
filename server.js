require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');

const { migrar, one, q, run, getConfig } = require('./src/db');
const { TursoStore, limparExpiradas } = require('./src/sessao');
const util = require('./src/util');
const regras = require('./src/regras');
const mp = require('./src/mercadopago');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(express.urlencoded({ extended: false, limit: '6mb' }));
app.use(express.json({ limit: '1mb' }));
app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: '7d' }));

app.use(session({
  store: new TursoStore(),
  secret: process.env.SESSION_SECRET || 'troque-esta-chave-no-render',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 864e5 },
}));

// Variáveis disponíveis em todas as telas
app.use(async (req, res, next) => {
  res.locals.frete = { faixas: {}, ativo: false };
  try {
    res.locals.u = util;
    res.locals.caminho = req.path;
    res.locals.flash = req.session.flash || null;
    delete req.session.flash;
    res.locals.atleta = req.session.atletaId ? await one('SELECT id, nome, email, cpf, whatsapp, login, completar FROM atletas WHERE id = ?', [req.session.atletaId]) : null;
    res.locals.admin = req.session.adminId ? await one('SELECT id, nome, email, papel FROM admins WHERE id = ?', [req.session.adminId]) : null;
    res.locals.marca = {
      whatsapp: (await getConfig('whatsapp_responsavel')) || process.env.CACTUS_WHATSAPP || '',
      instagram: process.env.CACTUS_INSTAGRAM || 'cactusrunning_br',
    };
    res.locals.frete = await util.tabelaFrete();
    res.locals.musica = (await getConfig('musica_ativa')) === '1' ? { versao: await getConfig('musica_versao', '1') } : null;
    req.flash = (tipo, msg) => { req.session.flash = { tipo, msg }; };
    next();
  } catch (e) { next(e); }
});

// Música de fundo do site (guardada em partes no banco). Responde a Range, que o iPhone exige para tocar áudio.
let musicaCache = null;
app.get('/musica.mp3', async (req, res, next) => {
  try {
    const versao = await getConfig('musica_versao');
    if (!versao) return res.status(404).end();
    if (!musicaCache || musicaCache.versao !== versao) {
      const partes = await q('SELECT dados FROM musica_partes ORDER BY ordem');
      musicaCache = { versao, buf: Buffer.from(partes.map((p) => p.dados).join(''), 'base64') };
    }
    const { buf } = musicaCache, total = buf.length;
    res.set({ 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=604800' });
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const ini = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
      const fim = m[1] && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (ini >= total || ini > fim) return res.status(416).set('Content-Range', `bytes */${total}`).end();
      res.status(206).set({ 'Content-Range': `bytes ${ini}-${fim}/${total}`, 'Content-Length': fim - ini + 1 });
      return res.end(buf.subarray(ini, fim + 1));
    }
    res.set('Content-Length', total).end(buf);
  } catch (e) { next(e); }
});

// Mídias (capas e medalhas são públicas; comprovantes só o painel vê)
app.get('/midia/:id', async (req, res, next) => {
  try {
    const m = await one('SELECT mime, dados, privado FROM midias WHERE id = ?', [Number(req.params.id)]);
    if (!m || (m.privado && !req.session.adminId)) return res.status(404).end();
    res.set('Content-Type', m.mime);
    res.set('Cache-Control', m.privado ? 'private, no-store' : 'public, max-age=604800, immutable');
    res.send(Buffer.from(m.dados, 'base64'));
  } catch (e) { next(e); }
});

app.use('/webhooks', require('./routes/webhooks'));
app.use('/admin', require('./routes/admin'));
app.use('/', require('./routes/publico'));

app.use((req, res) => res.status(404).render('erro', { titulo: 'Página não encontrada', msg: 'O endereço que você abriu não existe ou foi removido.' }));
app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).render('erro', { titulo: 'Algo deu errado', msg: 'Tivemos um problema ao abrir esta página. Tente de novo em instantes.' });
});

async function iniciar() {
  await migrar();
  // Usuário master (Impulso Esportivo): criado a partir das variáveis de ambiente.
  // Só o master cria e remove os acessos da organização no painel.
  const emailMaster = (process.env.ADMIN_EMAIL || 'admin@impulsoesportivo.com.br').trim().toLowerCase();
  const master = await one('SELECT id FROM admins WHERE email = ?', [emailMaster]);
  if (!master) {
    const senha = (process.env.ADMIN_SENHA || '').trim() || crypto.randomBytes(6).toString('base64url');
    await run("INSERT INTO admins (nome, email, senha_hash, papel) VALUES (?, ?, ?, 'master')", ['Impulso Esportivo', emailMaster, await bcrypt.hash(senha, 10)]);
    console.log(`\n>> Usuário master criado: ${emailMaster} / senha: ${process.env.ADMIN_SENHA ? '(a de ADMIN_SENHA)' : senha}\n`);
  } else {
    await run("UPDATE admins SET papel = 'master' WHERE id = ?", [master.id]);
  }
  const porta = process.env.PORT || 3000;
  app.listen(porta, () => console.log(`Cactus Running rodando na porta ${porta}`));

  // Conciliação: a cada 2 minutos confere pagamentos pendentes das últimas 24h
  setInterval(async () => {
    try {
      const pend = await q("SELECT * FROM inscricoes WHERE status = 'pendente' AND (mp_payment_id IS NOT NULL OR mp_preference_id IS NOT NULL) AND criado_em > datetime('now', '-1 day')");
      for (const i of pend) await regras.verificarInscricao(i).catch((e) => console.warn('conciliação', i.id, e.message));
      await mp.renovarSePreciso().catch(() => {});
      await limparExpiradas();
    } catch (e) { console.warn('conciliação', e.message); }
  }, 120000);
}

iniciar();
